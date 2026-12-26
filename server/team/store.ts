import { createHash, randomUUID } from "node:crypto";
import type { BigIntStats } from "node:fs";
import { mkdir, open, readFile, rename, stat, unlink } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { goalImageFiles, type DecodedGoalImage } from "./attachments";
import { canTransitionTeam, cloneTeamDraft, createTeamDraft } from "../../shared/team/lifecycle";
import { TeamCollectionSchema, TeamCompositionSchema, TeamIdSchema, TeamRecordSchema, withoutDefaultStaffing, type TeamCollection, type TeamComposition, type TeamRecord, type TeamOrigin } from "../../shared/team/model";
import type { TeamPlanning } from "../../shared/team/planning";
import type { TeamMutationResult, TeamRpcErrorCode } from "../../shared/team/rpc";

export class TeamStoreError extends Error {
  constructor(readonly code: TeamRpcErrorCode) { super(code); }
}

type WriteResult = Exclude<TeamMutationResult, { status: "error" }>;
/** Snapshots are frozen and shared, like everything the store reads (see `cached`). */
type TeamListener = (collection: TeamCollection) => void;
type DraftInput = { id: string; projectId: string; workspaceId: string | null; composition: TeamComposition; origin?: TeamOrigin; planning?: TeamPlanning };
type CloneInput = { id: string; sourceId: string; expectedRevision: number; projectId: string; name?: string };

const queues = new Map<string, Promise<unknown>>();
const listeners = new Map<string, Set<TeamListener>>();

/** Validated records by file, one per host this daemon keeps teams for. Every reader gets these same
 * objects, frozen: spread or clone a record to change it. Another process (the release and the
 * development Atrium share a home) may replace a file at any time, so an entry only counts while
 * the file on disk still is the one it came from. */
const cached = new Map<string, { identity: string; collection: TeamCollection }>();

/** Every write renames a new file into place. ctime also catches edits in place and lost permissions. */
const identityOf = (file: BigIntStats) => [file.ino, file.size, file.mtimeNs, file.ctimeNs].join(":");

/** Freezes a collection this module just built, and drops `undefined` fields so that it equals what
 * the file reads back as. */
function settle<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const [key, entry] of Object.entries(value)) {
      if (entry === undefined && !Array.isArray(value)) delete (value as Record<string, unknown>)[key];
      else settle(entry);
    }
    Object.freeze(value);
  }
  return value;
}

/** All instances for the same daemon path share their write queue. */
function serialize<T>(file: string, fn: () => Promise<T>): Promise<T> {
  const next = (queues.get(file) ?? Promise.resolve()).then(fn);
  const tail = next.catch(() => {});
  queues.set(file, tail);
  void tail.then(() => { if (queues.get(file) === tail) queues.delete(file); });
  return next;
}

/** Records saved before the lead had its own selection only had a planner. That planner's settings
 * were the lead, so read them as an unchosen (inherited) lead. This is an old format, not
 * corruption; every other invalid record still fails the whole store closed.
 * Once a team has left draft its lead already runs with those settings, so an "inherited" lead
 * there is the chosen lead; otherwise a started team could never approve configuration changes. */
function migrateRecord(entry: unknown): unknown {
  if (!entry || typeof entry !== "object") return entry;
  const record = entry as { status?: unknown; composition?: Record<string, unknown> };
  const composition = record.composition;
  if (!composition || typeof composition !== "object") return entry;
  const started = record.status !== undefined && record.status !== "draft";
  if (!("leaderAi" in composition)) {
    if (!("plannerAi" in composition)) return entry;
    return { ...record, composition: { ...composition, leaderAi: composition.plannerAi, leaderAiSource: started ? "user" : "inherited" } };
  }
  if (started && composition.leaderAiSource === "inherited") return { ...record, composition: { ...composition, leaderAiSource: "user" } };
  return entry;
}

function migrateCollection(data: unknown): unknown {
  if (!data || typeof data !== "object" || !Array.isArray((data as { teams?: unknown }).teams)) return data;
  const collection = data as { version?: unknown; teams: unknown[] };
  const teams = collection.teams.map(migrateRecord);
  if (collection.version !== 1) return { ...collection, teams };
  return {
    ...collection,
    version: 2,
    teams: teams.map(team => {
      if (!team || typeof team !== "object" || Array.isArray(team) || "tasks" in team) return team;
      return { ...team, tasks: [] };
    }),
  };
}

export function teamStorePath(home: string, hostId: string): string {
  // The host ID is never a raw path component; each daemon host gets its own record file.
  return join(home, "atrium", "team", createHash("sha256").update(hostId).digest("hex") + ".json");
}

export function createTeamStore(path: string, hostId: string, now: () => string = () => new Date().toISOString()) {
  const file = resolve(path);
  const attachments = goalImageFiles(file);
  const empty = settle(TeamCollectionSchema.parse({ version: 2, hostId, teams: [] }));

  const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

  /** The saved records, shared and frozen. */
  async function list(): Promise<TeamCollection> {
    let text: string, before: BigIntStats;
    try {
      before = await stat(file, { bigint: true });
      const hit = cached.get(file);
      if (hit?.identity === identityOf(before)) {
        if (hit.collection.hostId !== hostId) throw new TeamStoreError("storage-corrupt");
        return hit.collection;
      }
      text = await readFile(file, "utf8");
    } catch (error) {
      if (error instanceof TeamStoreError) throw error;
      if (missing(error)) { cached.delete(file); return empty; }
      throw new TeamStoreError("storage-unavailable");
    }
    // A bad schema, version, identity or JSON payload is corruption. Never reset or drop records.
    // (Record-level isolation is deferred: it must be designed together with cleanup ownership.)
    let collection: TeamCollection;
    try {
      collection = settle(TeamCollectionSchema.parse(migrateCollection(JSON.parse(text))));
      if (collection.hostId !== hostId) throw new Error("foreign-host");
    } catch { throw new TeamStoreError("storage-corrupt"); }
    // Reads do not wait for writes. Remember this one only if the file was not replaced meanwhile,
    // or it would be remembered under the wrong identity or push out what a write just stored.
    const after = await stat(file, { bigint: true }).catch(() => null);
    if (after && identityOf(after) === identityOf(before)) cached.set(file, { identity: identityOf(after), collection });
    return collection;
  }

  async function get(id: string): Promise<TeamRecord | null> {
    return (await list()).teams.find(team => team.id === id) ?? null;
  }

  async function write(collection: TeamCollection, beforeCommit?: () => Promise<void>): Promise<void> {
    // "pool" is the default staffing; leaving it out keeps the file readable by older versions.
    const data = TeamCollectionSchema.safeParse({ ...collection, teams: collection.teams.map(team => ({ ...team, composition: withoutDefaultStaffing(team.composition) })) });
    if (!data.success || data.data.hostId !== hostId) throw new TeamStoreError("invalid-team");
    const temp = file + "." + randomUUID() + ".tmp";
    let written: BigIntStats;
    try {
      await mkdir(dirname(file), { recursive: true, mode: 0o700 });
      const handle = await open(temp, "wx", 0o600);
      try { await handle.writeFile(JSON.stringify(data.data), "utf8"); await handle.sync(); written = await handle.stat({ bigint: true }); }
      finally { await handle.close(); }
      if (beforeCommit) await beforeCommit();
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
    // One snapshot for the cache and every listener. Validation above built it anew, so nothing else
    // holds its objects, and frozen, a subscriber that tries to change it only fails itself.
    const snapshot = settle(data.data);
    // Another process may have replaced the file right after the rename: remember only our own. The
    // rename itself changes ctime, so the identity comes from the file in place.
    const placed = await stat(file, { bigint: true }).catch(() => null);
    if (placed && placed.ino === written.ino && placed.size === written.size && placed.mtimeNs === written.mtimeNs) {
      cached.set(file, { identity: identityOf(placed), collection: snapshot });
    }
    for (const listener of listeners.get(file) ?? []) {
      try { listener(snapshot); } catch { /* A subscriber's failure cannot affect the committed write. */ }
    }
  }

  function create(input: DraftInput, images: DecodedGoalImage[] = []): Promise<WriteResult> {
    const draft = createTeamDraft({ ...input, composition: withoutDefaultStaffing(input.composition), hostId, createdAt: now() });
    return serialize(file, async () => {
      const collection = await list();
      const existing = collection.teams.find(team => team.id === draft.id);
      if (existing) return { status: "conflict", team: existing };
      if (images.length) {
        try { draft.goalImages = await attachments.save(draft.id, images); }
        catch { throw new TeamStoreError("storage-unavailable"); }
      }
      try { await write({ ...collection, teams: [...collection.teams, draft] }); }
      catch (error) {
        // The directory sync can fail after rename. Keep files if the record was committed.
        if (draft.goalImages && !await get(draft.id)) await attachments.remove(draft.id);
        throw error;
      }
      return { status: "saved", team: draft };
    });
  }

  async function readGoalImages(team: TeamRecord) {
    if (!team.goalImages?.length) return [];
    try { return await attachments.read(team.id, team.goalImages); }
    catch { throw new TeamStoreError("storage-unavailable"); }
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
          JSON.stringify(next.goalImages) !== JSON.stringify(current.goalImages) ||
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
      const { closedAt: _ignored, planning, ...record } = next;
      // Planner questions end with the draft. Leaving them out afterwards keeps the file readable by
      // an older version, whose strict schema would refuse every team of this host over the field.
      const keptPlanning = next.status === "draft" && planning && (planning.questions || planning.rounds?.length) ? { planning } : {};
      const parsed = TeamRecordSchema.safeParse({ ...record, ...keptPlanning, composition: withoutDefaultStaffing(record.composition), updatedAt, ...(closedAt ? { closedAt } : {}), revision: current.revision + 1 });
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
      // Only permanent deletion owns file cleanup. Stage and sync the new record first,
      // and keep the old record available for retry if the files cannot be removed.
      await write({ ...collection, teams: collection.teams.filter(team => team.id !== id) },
        current.goalImages?.length ? () => attachments.remove(current.id) : undefined);
      return { status: "deleted" as const };
    });
  }

  /** `questions` changes the saved planner-questions choice; its prompt fixes it once a planner is reserved. */
  function saveDraft(id: string, expectedRevision: number, composition: TeamComposition, questions?: "on" | "off"): Promise<WriteResult> {
    const snapshot = TeamCompositionSchema.parse(composition);
    return mutate(id, expectedRevision, team => {
      if (team.status !== "draft") throw new TeamStoreError("not-draft");
      if (questions === undefined) return { ...team, composition: snapshot };
      if (team.planner) throw new TeamStoreError("invalid-team");
      const { questions: _previous, ...planning } = team.planning ?? {};
      return { ...team, composition: snapshot, planning: { ...planning, ...(questions === "off" ? { questions } : {}) } };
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

  return { list, get, create, readGoalImages, clone, mutate, deleteRecord, saveDraft, subscribe };
}
export type TeamStore = ReturnType<typeof createTeamStore>;
