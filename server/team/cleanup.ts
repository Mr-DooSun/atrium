import { lstat, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type { TeamMember, TeamRecord, TeamSession, TeamWorktree } from "../../shared/team/model";
import { collectDescendants } from "../delete";
import { failure, run } from "../core/exec";
import { ownHostId } from "../core/host-id";
import type { TeamStore } from "./store";
import { createTeamSessionAdapter, plannedAgentId, plannedWorktreeSlug, plannedWorktreeWorkspaceId, type TeamSessionTarget, type TeamWorktreeTarget } from "./sessions";

type Paseo = PluginHandlerContext["paseo"];
type Adapter = ReturnType<typeof createTeamSessionAdapter>;
type Agent = NonNullable<ReturnType<ReturnType<Paseo["agents"]["ref"]>["current"]>>;
type Workspace = NonNullable<ReturnType<ReturnType<Paseo["workspaces"]["ref"]>["current"]>>;
type Session = TeamSession | TeamMember;
type SessionEntry = { session: Session; kind: TeamSessionTarget["kind"] };

export class TeamClosureError extends Error {
  constructor(readonly code: "other-host" | "invalid-state" | "request-conflict" | "invalid-team") { super(code); }
}

const sessions = (team: TeamRecord): SessionEntry[] => [
  ...(team.planner ? [{ session: team.planner, kind: "planner" as const }] : []),
  ...(team.leader ? [{ session: team.leader, kind: "leader" as const }] : []),
  ...team.previousLeaders.map(session => ({ session, kind: "leader" as const })),
  ...team.members.map(session => ({ session, kind: "member" as const })),
];

function sessionTarget(team: TeamRecord, entry: SessionEntry): TeamSessionTarget | null {
  const { session, kind } = entry;
  if (!session.workspaceId) return null;
  return {
    teamId: team.id, projectId: team.projectId, sessionId: session.id, kind,
    workspaceId: session.workspaceId, ai: session.ai,
    ...("roleId" in session ? { roleId: session.roleId } : {}),
    ...("parentAgentId" in session && typeof session.parentAgentId === "string" ? { parentAgentId: session.parentAgentId } : {}),
  };
}

function worktreeTarget(team: TeamRecord, worktree: TeamWorktree): TeamWorktreeTarget {
  return { teamId: team.id, projectId: team.projectId, worktreeId: worktree.id, branch: worktree.branch, baseRef: worktree.baseRef };
}

function terminalSession(session: Session): boolean {
  return session.status === "archived" || session.status === "removed" || session.status === "cancelled";
}

function terminalWorktree(worktree: TeamWorktree): boolean {
  return ["retained", "deleted", "cancelled"].includes(worktree.status);
}

function replaceSession(team: TeamRecord, session: Session): TeamRecord {
  if ("roleId" in session) return { ...team, members: team.members.map(old => old.id === session.id ? session : old) };
  return {
    ...team,
    planner: team.planner?.id === session.id ? session : team.planner,
    leader: team.leader?.id === session.id ? session : team.leader,
    previousLeaders: team.previousLeaders.map(old => old.id === session.id ? session : old),
  };
}

function replaceWorktree(team: TeamRecord, worktree: TeamWorktree): TeamRecord {
  return { ...team, worktrees: team.worktrees.map(old => old.id === worktree.id ? worktree : old) };
}

interface Page<T> {
  entries: T[];
  pageInfo: { hasMore: boolean; nextCursor?: string | null };
}

/** An incomplete or repeated page is never proof of absence. */
async function allPages<T>(fetch: (cursor: string | undefined) => Promise<Page<T>>, id: (entry: T) => string): Promise<T[]> {
  const entries: T[] = [];
  const ids = new Set<string>();
  const cursors = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await fetch(cursor);
    for (const entry of page.entries) {
      const key = id(entry);
      if (!key || ids.has(key)) throw new Error("invalid-page");
      ids.add(key);
      entries.push(entry);
    }
    cursor = page.pageInfo.nextCursor ?? undefined;
    if (page.pageInfo.hasMore !== !!cursor || (cursor && cursors.has(cursor))) throw new Error("invalid-page");
    if (cursor) cursors.add(cursor);
  } while (cursor);
  return entries;
}

async function allAgents(paseo: Paseo): Promise<Agent[]> {
  return (await allPages(cursor => paseo.agents.list({
    filter: { includeArchived: true, includeBackground: true, includeInternal: true },
    includeBackground: true, page: { limit: 200, cursor },
  }), entry => entry.agent.id)).map(entry => entry.agent);
}

async function allWorkspaces(paseo: Paseo): Promise<Workspace[]> {
  return allPages(cursor => paseo.workspaces.list({
    filter: { includeBackground: true, includeInternal: true },
    includeBackground: true, page: { limit: 200, cursor },
  }), workspace => workspace.id);
}

interface CleanupDependencies {
  getOwnHostId: typeof ownHostId;
  runCommand: typeof run;
  realPath: typeof realpath;
  statPath: typeof lstat;
}

const dependencies: CleanupDependencies = { getOwnHostId: ownHostId, runCommand: run, realPath: realpath, statPath: lstat };

function isInside(path: string, directory: string): boolean {
  const suffix = relative(directory, path);
  return suffix === "" || (!isAbsolute(suffix) && suffix !== ".." && !suffix.startsWith(".." + sep));
}

/** Resolve even historical paths whose trailing components have been removed. Unknown I/O errors fail closed. */
async function canonicalPath(path: string, dep: CleanupDependencies): Promise<string> {
  if (!isAbsolute(path)) throw new Error("invalid-path");
  let candidate = resolve(path);
  const tail: string[] = [];
  for (;;) {
    try { return resolve(await dep.realPath(candidate), ...tail.reverse()); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" || dirname(candidate) === candidate) throw error;
      try {
        // A dangling symlink has a path but no trustworthy canonical target.
        await dep.statPath(candidate);
        throw new Error("unresolved-path");
      } catch (statError) {
        if ((statError as NodeJS.ErrnoException).code !== "ENOENT") throw statError;
      }
      tail.push(basename(candidate));
      candidate = dirname(candidate);
    }
  }
}

async function pathAbsent(path: string, dep: CleanupDependencies): Promise<boolean> {
  if (!isAbsolute(path)) return false;
  try { await dep.statPath(path); return false; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") return false;
    // A missing parent mount is not evidence that a worktree has been removed.
    return (await dep.realPath(dirname(path)).catch(() => null)) !== null;
  }
}

function git(dep: CleanupDependencies, cwd: string, ...args: string[]) {
  // Ignore inherited repository selectors. Commands are read-only, fixed argv and bounded.
  const configEnv = new Set(["GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM", "GIT_CONFIG_NOSYSTEM"]);
  const env = Object.fromEntries(Object.keys(process.env)
    .filter(key => key.startsWith("GIT_") && !configEnv.has(key)).map(key => [key, undefined]));
  return dep.runCommand("git", ["-C", cwd, "--no-optional-locks", "--no-replace-objects", "-c", "core.fsmonitor=false", ...args], {
    timeoutMs: 5_000, env: { ...env, LC_ALL: "C" },
  });
}

async function readGit(dep: CleanupDependencies, cwd: string, ...args: string[]): Promise<string> {
  const result = await git(dep, cwd, ...args);
  if (failure(result) !== null || result.stderr.trim()) throw new Error("git-unavailable");
  return result.stdout;
}

function line(output: string): string {
  return output.replace(/\r?\n$/, "");
}

async function listGitWorktrees(dep: CleanupDependencies, cwd: string): Promise<{ path: string; fields: string[] }[]> {
  const result = await readGit(dep, cwd, "worktree", "list", "--porcelain", "-z");
  return result.split("\0\0").filter(Boolean).map(entry => {
    const [path, ...fields] = entry.split("\0");
    if (!path?.startsWith("worktree ") || !isAbsolute(path.slice(9))) throw new Error("git-unavailable");
    return { path: path.slice(9), fields };
  });
}

async function checkedBaseRef(dep: CleanupDependencies, cwd: string, base: string, current: string): Promise<string | null> {
  // Resolve branch refs explicitly, never HEAD, arbitrary revisions or ambiguous branch/tag names.
  const choices = base.startsWith("refs/heads/") || base.startsWith("refs/remotes/")
    ? [base] : ["refs/heads/" + base, "refs/remotes/" + base];
  const found: string[] = [];
  for (const ref of choices) {
    const valid = await git(dep, cwd, "check-ref-format", ref);
    if (failure(valid) !== null) return null;
    const result = await git(dep, cwd, "show-ref", "--verify", "--quiet", ref);
    if (failure(result) === null) found.push(ref);
    else if (result.code !== 1 || result.spawnError || result.timedOut || result.truncated) return null;
  }
  if (found.length !== 1 || found[0] === current || found[0].endsWith("/HEAD")) return null;
  if (!base.startsWith("refs/")) {
    const tag = await git(dep, cwd, "show-ref", "--verify", "--quiet", "refs/tags/" + base);
    if (tag.code !== 1 || tag.spawnError || tag.timedOut || tag.truncated) return null;
  }
  // A symbolic ref could point back at the current branch and falsely prove a merge.
  const symbolic = await git(dep, cwd, "symbolic-ref", "--quiet", found[0]);
  return symbolic.code === 1 && !symbolic.spawnError && !symbolic.timedOut && !symbolic.truncated ? found[0] : null;
}

async function cleanAndMerged(dep: CleanupDependencies, worktree: TeamWorktree, path: string, projectRoot: string): Promise<boolean> {
  if (!isAbsolute(projectRoot)) return false;
  const projectGit = line(await readGit(dep, projectRoot, "rev-parse", "--path-format=absolute", "--git-common-dir"));
  const worktreeGit = line(await readGit(dep, path, "rev-parse", "--path-format=absolute", "--git-common-dir"));
  if (!isAbsolute(projectGit) || !isAbsolute(worktreeGit) || await dep.realPath(projectGit) !== await dep.realPath(worktreeGit)) return false;
  const root = line(await readGit(dep, path, "rev-parse", "--show-toplevel"));
  if (await dep.realPath(root) !== path) return false;
  const entries = await listGitWorktrees(dep, path);
  const currentBranch = line(await readGit(dep, path, "symbolic-ref", "--quiet", "HEAD"));
  if (currentBranch !== "refs/heads/" + worktree.branch) return false;
  const current: typeof entries = [];
  for (const entry of entries) {
    if (await canonicalPath(entry.path, dep) === path) current.push(entry);
  }
  if (current.length !== 1 || current[0] === entries[0] || !current[0].fields.includes("branch " + currentBranch) ||
      current[0].fields.some(field => /^(?:locked|prunable)(?: |$)/.test(field))) return false;
  const base = await checkedBaseRef(dep, path, worktree.baseRef, currentBranch);
  if (!base) return false;
  // Git status can hide changes under assume-unchanged or skip-worktree. Gitlinks
  // can hide ignored/untracked data in a submodule. Preserve these checkouts rather
  // than clearing index flags or trying to recursively prove all submodules clean.
  const flagged = await readGit(dep, path, "ls-files", "-v", "-z");
  if (flagged && (!flagged.endsWith("\0") || flagged.split("\0").filter(Boolean).some(entry =>
    !/^[A-Z] /.test(entry) || entry.startsWith("S ")))) return false;
  const staged = await readGit(dep, path, "ls-files", "--stage", "-z");
  if (staged && (!staged.endsWith("\0") || staged.split("\0").filter(Boolean).some(entry =>
    !/^\d{6} [0-9a-f]+ [0-3]\t/.test(entry) || entry.startsWith("160000 ")))) return false;
  // Check ignored files as well: archive can remove user data not tracked by Git.
  if (await readGit(dep, path, "status", "--porcelain", "--untracked-files=all", "--ignored=matching", "--ignore-submodules=none")) return false;
  const result = await git(dep, path, "merge-base", "--is-ancestor", "HEAD", base);
  return failure(result) === null && !result.stderr.trim();
}

export interface TeamClosureOptions {
  store: Pick<TeamStore, "get" | "list" | "mutate">;
  adapter: Pick<Adapter, "reconcileSession" | "archive" | "reconcileWorktree">;
  paseo: Paseo;
  hostId: string;
  teamId: string;
  overrides?: Partial<CleanupDependencies>;
}

/**
 * Finalize an explicitly requested closure (caller holds the team operation lock). Unknown
 * resources remain recorded; retries reconcile observations instead of issuing duplicate archives.
 * Public Paseo archive has no atomic descendant/worktree precondition. Repeated, complete
 * preflights reduce the race but cannot exclude external changes after the last read.
 */
export async function finalizeTeamClosure(options: TeamClosureOptions): Promise<TeamRecord> {
  const { store, adapter, paseo, hostId, teamId } = options;
  const dep = { ...dependencies, ...options.overrides };
  if (await dep.getOwnHostId(paseo) !== hostId) throw new TeamClosureError("other-host");
  let team = await store.get(teamId);
  if (!team || team.hostId !== hostId) throw new TeamClosureError("invalid-team");
  if (team.status === "closed") return team;
  if (team.status !== "closing") throw new TeamClosureError("invalid-state");

  async function save(change: (current: TeamRecord) => TeamRecord): Promise<void> {
    const next = await store.mutate(teamId, team!.revision, current => {
      if (current.status !== "closing") throw new TeamClosureError("invalid-state");
      return change(current);
    });
    if (next.status !== "saved") throw new TeamClosureError("request-conflict");
    team = next.team;
  }

  async function saveSession(session: Session): Promise<void> {
    const settled = terminalSession(session) && "pendingMessage" in session
      ? { ...session, pendingMessage: null } : session;
    await save(current => replaceSession(current, settled));
  }

  // Several passes let owned leaves settle before their parents, including a previous leader
  // whose real descendants remain under it. Foreign children never get archived by this code.
  const count = sessions(team).length;
  for (let pass = 0; pass <= count; pass++) {
    let changed = false;
    let snapshot: Agent[];
    try { snapshot = await allAgents(paseo); } catch { return team; }
    for (const entry of sessions(team)) {
      const session = entry.session;
      const id = plannedAgentId(hostId, team.id, session.id);
      const item = snapshot.find(agent => agent.id === id);
      if (session.status === "cancelled" && !item) continue;
      if (session.agentId && session.agentId !== id) continue;
      const target = sessionTarget(team, entry);
      if (!target) {
        // No target can be reconciled safely. Only an unused queued reservation can be cancelled.
        if (session.status === "queued" && !item && session.agentId === null) {
          await saveSession({ ...session, status: "cancelled" }); changed = true;
        }
        continue;
      }
      let observed: Awaited<ReturnType<Adapter["reconcileSession"]>>;
      try { observed = await adapter.reconcileSession(target); } catch { continue; }
      if (!observed) {
        if (!item && !terminalSession(session)) {
          // Both the complete daemon listing and exact-ID reconciliation confirmed
          // absence. A known session keeps its historical ID and workspace.
          await saveSession(session.agentId === null
            ? { ...session, status: "cancelled" }
            : { ...session, status: "removed" });
          changed = true;
        }
        continue;
      }
      if (observed.agentId !== id || observed.workspaceId !== target.workspaceId || !item) continue;
      if (observed.status === "archived" && item.archivedAt) {
        if (session.status !== "archived" || session.agentId !== observed.agentId) {
          await saveSession({ ...session, ...observed }); changed = true;
        }
        continue;
      }
      if (collectDescendants(id, snapshot).some(child => child.id !== id && !child.archivedAt)) continue;
      let actual: Awaited<ReturnType<Adapter["archive"]>>;
      try { actual = await adapter.archive(target); } catch { continue; }
      if (actual.status !== "archived" || actual.agentId !== id || actual.workspaceId !== target.workspaceId) continue;
      await saveSession({ ...session, ...actual }); changed = true;
    }
    if (!changed) break;
  }

  // Archived or cancelled in storage alone is insufficient when a known session has reappeared.
  // Never delete a worktree or close this record while the daemon still shows such a live agent.
  if (!sessions(team).every(entry => terminalSession(entry.session))) return team;
  let snapshot: Agent[];
  try { snapshot = await allAgents(paseo); } catch { return team; }
  const sessionTargets = new Map<string, TeamSessionTarget>();
  for (const entry of sessions(team)) {
    const id = plannedAgentId(hostId, team.id, entry.session.id);
    const actual = snapshot.find(agent => agent.id === id);
    if (!actual) continue; // The archived historical record can remain even if it is later deleted manually.
    if (!actual.archivedAt || actual.activeTurn || actual.status === "running") return team;
    const target = sessionTarget(team, entry);
    if (!target) return team;
    try {
      const observed = await adapter.reconcileSession(target);
      if (observed?.agentId !== id || observed.workspaceId !== target.workspaceId || observed.status !== "archived") return team;
      sessionTargets.set(id, target);
    } catch { return team; }
  }

  async function verifyUnused(worktree: TeamWorktree, path: string): Promise<string | null> {
    const teams = (await store.list()).teams;
    for (const other of teams) {
      if (other.id === teamId) continue;
      if (other.workspaceId === worktree.workspaceId || sessions(other).some(entry => entry.session.workspaceId === worktree.workspaceId)) return null;
      for (const owned of other.worktrees) {
        if (owned.status === "deleted" || owned.status === "cancelled") continue;
        if (owned.workspaceId === worktree.workspaceId || (owned.path && await canonicalPath(owned.path, dep) === path)) return null;
      }
    }
    const agents = await allAgents(paseo);
    const workspaces = await allWorkspaces(paseo);
    const current = workspaces.find(ws => ws.id === worktree.workspaceId);
    if (!current || !current.projectRootPath || current.workspaceDirectory !== worktree.path || current.projectId !== team!.projectId ||
        current.archivingAt || current.status === "running" || current.status === "needs_input" ||
        current.scripts?.some(script => script.lifecycle === "running")) return null;
    const overlaps = new Set<string>([current.id]);
    for (const ws of workspaces) {
      if (!ws.workspaceDirectory) return null;
      if (isInside(await canonicalPath(ws.workspaceDirectory, dep), path)) overlaps.add(ws.id);
    }
    if (overlaps.size !== 1) return null; // A second workspace using this path is foreign.
    for (const agent of agents) {
      const usesWorkspace = !!agent.workspaceId && overlaps.has(agent.workspaceId);
      const usesPath = isInside(await canonicalPath(agent.cwd, dep), path);
      if (!usesWorkspace && !usesPath) continue;
      const ownedTarget = sessionTargets.get(agent.id);
      if (!ownedTarget || !agent.archivedAt || agent.activeTurn || agent.status === "running" || agent.pendingPermissions.length) return null;
      const observed = await adapter.reconcileSession(ownedTarget);
      if (observed?.agentId !== agent.id || observed.workspaceId !== ownedTarget.workspaceId || observed.status !== "archived") return null;
    }
    // An idle workspace can still have a terminal with a live process. Check both
    // workspace ownership and the unfiltered host collection (a terminal owned by
    // another workspace may have been launched in this checkout or via a symlink).
    // The SDK returns no per-terminal host ID; the list is bound to this daemon.
    // An unsupported or malformed list is uncertainty, not proof of absence.
    if (await dep.getOwnHostId(paseo) !== hostId) return null;
    const scopedTerminals = await paseo.terminals.list({ workspaceId: current.id });
    if (!Array.isArray(scopedTerminals.entries) || scopedTerminals.entries.length > 0) return null;
    const terminals = await paseo.terminals.list();
    if (!Array.isArray(terminals.entries)) return null;
    const terminalIds = new Set<string>();
    const workspaceIds = new Set(workspaces.map(ws => ws.id));
    for (const terminal of terminals.entries) {
      if (!terminal.id.trim() || terminalIds.has(terminal.id) || !workspaceIds.has(terminal.workspaceId)) return null;
      terminalIds.add(terminal.id);
      if (overlaps.has(terminal.workspaceId) || isInside(await canonicalPath(terminal.cwd, dep), path)) return null;
    }
    if (await dep.getOwnHostId(paseo) !== hostId) return null;
    return current.projectRootPath;
  }

  async function confirmAbsent(worktree: TeamWorktree): Promise<boolean> {
    const id = plannedWorktreeWorkspaceId(hostId, teamId, worktree.id);
    if (worktree.workspaceId !== id) return false;
    const all = await allWorkspaces(paseo);
    if (all.some(ws => ws.id === id)) return false;
    if (!worktree.path || !await pathAbsent(worktree.path, dep)) return false;
    return (await paseo.workspaces.ref(id).refresh()) === null;
  }

  async function finalizeWorktree(worktree: TeamWorktree): Promise<TeamWorktree> {
    if (terminalWorktree(worktree)) return worktree;
    const target = worktreeTarget(team!, worktree);
    const expectedId = plannedWorktreeWorkspaceId(hostId, teamId, worktree.id);
    const expectedSlug = plannedWorktreeSlug(hostId, teamId, worktree.id);
    let observation: Awaited<ReturnType<Adapter["reconcileWorktree"]>>;
    try { observation = await adapter.reconcileWorktree(target); }
    catch { return worktree.path && worktree.workspaceId ? { ...worktree, status: "retained" } : worktree; }
    if (!observation) {
      try {
        if (worktree.path && worktree.workspaceId) {
          return { ...worktree, status: await confirmAbsent(worktree) ? "deleted" : "retained" };
        }
        if (worktree.path || worktree.workspaceId) return worktree;
        const all = await allWorkspaces(paseo);
        if (all.some(ws => ws.id === expectedId)) return worktree;
        // Queued worktrees have never been submitted. Failed/creating reservations may
        // have provisioned part of a workspace even when no descriptor can be read.
        if (String(worktree.status) === "queued") return { ...worktree, status: "cancelled" };
        // A failed creation may have provisioned a Git worktree without an SDK descriptor.
        // Check the original repository before dropping this reservation.
        const sourceId = "sourceWorkspaceId" in worktree && typeof worktree.sourceWorkspaceId === "string"
          ? worktree.sourceWorkspaceId : team!.workspaceId;
        const source = all.find(ws => ws.id === sourceId && ws.projectId === team!.projectId);
        if (!source?.workspaceDirectory) return worktree;
        const gitEntries = await listGitWorktrees(dep, source.workspaceDirectory);
        if (!gitEntries.length || gitEntries.some(entry =>
          basename(entry.path) === expectedSlug || entry.fields.includes("branch refs/heads/" + worktree.branch))) return worktree;
        return { ...worktree, status: "cancelled" };
      } catch { return worktree; }
    }
    if (observation.workspaceId !== expectedId ||
        (worktree.workspaceId !== null && worktree.workspaceId !== observation.workspaceId) ||
        (worktree.path !== null && worktree.path !== observation.path)) {
      return worktree.path && worktree.workspaceId ? { ...worktree, status: "retained" } : worktree;
    }
    const known: TeamWorktree = { ...worktree, ...observation, status: "created" };
    // Persist observed location before any irreversible side effect so a crash can reconcile it.
    if (worktree.status !== "created" || worktree.path !== known.path || worktree.workspaceId !== known.workspaceId) {
      await save(current => replaceWorktree(current, known));
    }
    const retain: TeamWorktree = { ...known, status: "retained" };
    if (!team!.completionReport?.trim()) return retain;
    const path = known.path!;
    try {
      if (!isAbsolute(path) || await dep.realPath(path) !== resolve(path) || basename(path) !== expectedSlug) return retain;
      // No force option. Read both policy state and Git state twice before invoking archive.
      const projectRoot = await verifyUnused(known, path);
      if (!projectRoot || !await cleanAndMerged(dep, known, path, projectRoot)) return retain;
      const fresh = await adapter.reconcileWorktree(target);
      if (fresh?.workspaceId !== expectedId || fresh.path !== path || !await cleanAndMerged(dep, known, path, projectRoot) ||
          await verifyUnused(known, path) !== projectRoot) return retain;
      if (await dep.getOwnHostId(paseo) !== hostId) return retain;
      // Archive response can be lost after completion; only observable absence establishes deletion.
      try {
        const result = await paseo.workspaces.archive(expectedId);
        if (result.workspaceId !== expectedId) return retain;
      } catch { /* Reconcile a possible completed archive. */ }
      return await confirmAbsent(known) ? { ...known, status: "deleted" } : retain;
    } catch { return retain; }
  }

  for (const old of team.worktrees) {
    const result = await finalizeWorktree(old);
    const latest = team.worktrees.find(worktree => worktree.id === old.id);
    if (latest && (result.status !== latest.status || result.path !== latest.path || result.workspaceId !== latest.workspaceId)) {
      await save(current => replaceWorktree(current, result));
    }
  }
  if (team.worktrees.every(terminalWorktree)) await save(current => ({ ...current, status: "closed" }));
  return team;
}
