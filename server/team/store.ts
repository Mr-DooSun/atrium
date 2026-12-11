import { z } from "zod";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { canTransitionTeam, cloneTeamDraft, createTeamDraft } from "../../shared/team/lifecycle";
import { TeamCollectionSchema, TeamCompositionSchema, TeamIdSchema, TeamRecordSchema, type TeamCollection, type TeamComposition, type TeamRecord, type TeamOrigin } from "../../shared/team/model";
import type { TeamMutationResult, TeamRpcErrorCode } from "../../shared/team/rpc";

export class TeamStoreError extends Error {
  constructor(readonly code: TeamRpcErrorCode) { super(code); }
}

type WriteResult = Exclude<TeamMutationResult, { status: "error" }>;
type TeamListener = (collection: TeamCollection) => void;
type DraftInput = { id: string; projectId: string; workspaceId: string | null; composition: TeamComposition; origin?: TeamOrigin };
type CloneInput = { id: string; sourceId: string; expectedRevision: number; projectId: string; name?: string };

const queues = new Map<string, Promise<unknown>>();
const listeners = new Map<string, Set<TeamListener>>();

/** All instances for the same daemon path share their write queue. */
function serialize<T>(file: string, fn: () => Promise<T>): Promise<T> {
  const next = (queues.get(file) ?? Promise.resolve()).then(fn);
  const tail = next.catch(() => {});
  queues.set(file, tail);
  void tail.then(() => { if (queues.get(file) === tail) queues.delete(file); });
  return next;
}

const Envelope = z.object({ version: z.literal(1), hostId: z.string(), teams: z.array(z.unknown()) });
const reported = new Set<string>();

/** Records saved before the lead had its own selection only had a planner. That planner's settings
 * were the lead, so read them as an unchosen (inherited) lead rather than rejecting the record. */
function migrateRecord(entry: unknown): unknown {
  if (!entry || typeof entry !== "object") return entry;
  const record = entry as { composition?: Record<string, unknown> };
  const composition = record.composition;
  if (!composition || typeof composition !== "object" || "leaderAi" in composition || !("plannerAi" in composition)) return entry;
  return { ...record, composition: { ...composition, leaderAi: composition.plannerAi, leaderAiSource: "inherited" } };
}

function recordId(entry: unknown): string | null {
  const id = entry && typeof entry === "object" ? (entry as { id?: unknown }).id : undefined;
  return typeof id === "string" ? id : null;
}

/** Split stored entries into readable records and unreadable ones that are kept verbatim. */
function readEntries(text: string, hostId: string): { teams: TeamRecord[]; kept: unknown[] } {
  const envelope = Envelope.safeParse(JSON.parse(text));
  if (!envelope.success || envelope.data.hostId !== hostId) throw new Error("envelope");
  const teams: TeamRecord[] = [];
  const kept: unknown[] = [];
  for (const entry of envelope.data.teams) {
    const parsed = TeamRecordSchema.safeParse(migrateRecord(entry));
    if (parsed.success) teams.push(parsed.data); else kept.push(entry);
  }
  return { teams, kept };
}

export function teamStorePath(home: string, hostId: string): string {
  // The host ID is never a raw path component; each daemon host gets its own record file.
  return join(home, "atrium", "team", createHash("sha256").update(hostId).digest("hex") + ".json");
}

export function createTeamStore(path: string, hostId: string, now: () => string = () => new Date().toISOString()) {
  const file = resolve(path);
  const empty = TeamCollectionSchema.parse({ version: 1, hostId, teams: [] });

  async function list(): Promise<TeamCollection> {
    let text: string;
    try { text = await readFile(file, "utf8"); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return structuredClone(empty);
      throw new TeamStoreError("storage-unavailable");
    }
    // A bad version, identity, JSON payload or a conflict between records is corruption of the
    // whole file. One unreadable record only hides that record: it is logged, kept verbatim on
    // every later write and its ID stays reserved. Never reset or drop records.
    try {
      const { teams, kept } = readEntries(text, hostId);
      const stored = TeamCollectionSchema.parse({ version: 1, hostId, teams });
      for (const entry of kept) {
        const key = file + "\0" + (recordId(entry) ?? "?");
        if (reported.has(key)) continue;
        reported.add(key);
        console.warn(`Atrium team store: skipped an unreadable team record (${String(recordId(entry) ?? "no ID").slice(0, 128)}); it is kept unchanged.`);
      }
      return stored;
    } catch { throw new TeamStoreError("storage-corrupt"); }
  }

  /** Unreadable entries currently in the file, to be written back unchanged. */
  async function keptEntries(): Promise<unknown[]> {
    let text: string;
    try { text = await readFile(file, "utf8"); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw new TeamStoreError("storage-unavailable");
    }
    try { return readEntries(text, hostId).kept; } catch { throw new TeamStoreError("storage-corrupt"); }
  }

  async function get(id: string): Promise<TeamRecord | null> {
    return (await list()).teams.find(team => team.id === id) ?? null;
  }

  async function write(collection: TeamCollection): Promise<void> {
    const data = TeamCollectionSchema.safeParse(collection);
    if (!data.success || data.data.hostId !== hostId) throw new TeamStoreError("invalid-team");
    const kept = await keptEntries();
    const reserved = new Set(kept.map(recordId).filter((id): id is string => id !== null));
    if (data.data.teams.some(team => reserved.has(team.id))) throw new TeamStoreError("invalid-team");
    const temp = file + "." + randomUUID() + ".tmp";
    try {
      await mkdir(dirname(file), { recursive: true, mode: 0o700 });
      const handle = await open(temp, "wx", 0o600);
      try { await handle.writeFile(JSON.stringify({ ...data.data, teams: [...data.data.teams, ...kept] }), "utf8"); await handle.sync(); }
      finally { await handle.close(); }
      await rename(temp, file);
      if (process.platform !== "win32") {
        try {
          const directory = await open(dirname(file), "r");
          try { await directory.sync(); } finally { await directory.close(); }
        } catch (error) {
          if (!["EINVAL", "ENOTSUP", "EOPNOTSUPP", "EBADF"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
        }
      }
    } catch { throw new TeamStoreError("storage-unavailable"); }
    finally {
      await unlink(temp).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw new TeamStoreError("storage-unavailable");
      });
    }
    for (const listener of listeners.get(file) ?? []) {
      // A subscriber may fail or mutate its snapshot; neither can affect the committed write.
      try { listener(structuredClone(data.data)); } catch { /* subscriber failure */ }
    }
  }

  function create(input: DraftInput): Promise<WriteResult> {
    const draft = createTeamDraft({ ...input, hostId, createdAt: now() });
    return serialize(file, async () => {
      const collection = await list();
      const existing = collection.teams.find(team => team.id === draft.id);
      if (existing) return { status: "conflict", team: existing };
      await write({ ...collection, teams: [...collection.teams, draft] });
      return { status: "saved", team: draft };
    });
  }

  function clone(input: CloneInput): Promise<WriteResult> {
    const snapshot = { ...input, id: TeamIdSchema.parse(input.id), sourceId: TeamIdSchema.parse(input.sourceId) };
    return serialize(file, async () => {
      const collection = await list();
      const existing = collection.teams.find(team => team.id === snapshot.id);
      if (existing) return { status: "conflict", team: existing };
      const source = collection.teams.find(team => team.id === snapshot.sourceId);
      if (!source) return { status: "not-found" };
      if (source.revision !== snapshot.expectedRevision) return { status: "conflict", team: source };
      const draft = cloneTeamDraft(source, { ...snapshot, createdAt: now() });
      await write({ ...collection, teams: [...collection.teams, draft] });
      return { status: "saved", team: draft };
    });
  }

  /** Only server operations use this transaction. A null revision requests the latest committed state. */
  function mutate(id: string, expectedRevision: number | null, change: (team: TeamRecord) => TeamRecord): Promise<WriteResult> {
    return serialize(file, async () => {
      const collection = await list();
      const current = collection.teams.find(team => team.id === id);
      if (!current) return { status: "not-found" };
      if (expectedRevision !== null && expectedRevision !== current.revision) return { status: "conflict", team: current };
      if (current.revision >= Number.MAX_SAFE_INTEGER) throw new TeamStoreError("invalid-team");
      const next = change(structuredClone(current));
      // A transaction cannot move records across teams or hosts, or bypass lifecycle transitions.
      if (next.id !== current.id || next.hostId !== current.hostId || next.projectId !== current.projectId ||
          next.createdAt !== current.createdAt || (current.workspaceId !== null && (next.workspaceId !== current.workspaceId || next.workspaceOwnership !== current.workspaceOwnership)) ||
          JSON.stringify(next.origin) !== JSON.stringify(current.origin) ||
          (next.status !== current.status && !canTransitionTeam(current.status, next.status))) {
        throw new TeamStoreError("invalid-team");
      }
      const updatedAt = now();
      // Stamp terminal transitions at the transaction boundary, including callers
      // that do not use transitionTeam. Never rewrite a historical closure time.
      const closedAt = current.status === "closed" || current.status === "cancelled"
        ? current.closedAt ?? current.updatedAt
        : next.status === "closed" || next.status === "cancelled" ? updatedAt : undefined;
      const { closedAt: _ignored, ...record } = next;
      const parsed = TeamRecordSchema.safeParse({ ...record, updatedAt, ...(closedAt ? { closedAt } : {}), revision: current.revision + 1 });
      if (!parsed.success) throw new TeamStoreError("invalid-team");
      await write({ ...collection, teams: collection.teams.map(team => team.id === id ? parsed.data : team) });
      return { status: "saved", team: parsed.data };
    });
  }

  /** Drop only a terminal record after a fresh, caller-provided resource check. */
  function deleteRecord(id: string, revision: number, verify: (team: TeamRecord) => Promise<boolean>) {
    return serialize(file, async () => {
      const collection = await list();
      const current = collection.teams.find(team => team.id === id);
      if (!current) return { status: "not-found" as const };
      if (revision !== current.revision) return { status: "conflict" as const, team: current };
      if (!["closed", "cancelled"].includes(current.status) ||
          !current.worktrees.every(worktree => ["deleted", "cancelled"].includes(worktree.status)) ||
          !await verify(current)) return { status: "error" as const, code: "invalid-state" as const };
      await write({ ...collection, teams: collection.teams.filter(team => team.id !== id) });
      return { status: "deleted" as const };
    });
  }

  function saveDraft(id: string, expectedRevision: number, composition: TeamComposition): Promise<WriteResult> {
    const snapshot = TeamCompositionSchema.parse(composition);
    return mutate(id, expectedRevision, team => {
      if (team.status !== "draft") throw new TeamStoreError("not-draft");
      return { ...team, composition: snapshot };
    });
  }

  /** The initial snapshot and listener attachment use the same queue as writes, so no update is lost. */
  function subscribe(listener: TeamListener, signal: AbortSignal): Promise<void> {
    return serialize(file, async () => {
      const collection = await list();
      if (signal.aborted) return;
      const set = listeners.get(file) ?? new Set<TeamListener>();
      listeners.set(file, set);
      set.add(listener);
      const remove = () => {
        set.delete(listener);
        if (!set.size && listeners.get(file) === set) listeners.delete(file);
      };
      signal.addEventListener("abort", remove, { once: true });
      try { listener(collection); }
      catch (error) {
        signal.removeEventListener("abort", remove);
        remove();
        throw error;
      }
    });
  }

  return { list, get, create, clone, mutate, deleteRecord, saveDraft, subscribe };
}
export type TeamStore = ReturnType<typeof createTeamStore>;
