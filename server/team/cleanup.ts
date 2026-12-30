import { lstat, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type { TeamMember, TeamRecord, TeamSession, TeamWorktree } from "../../shared/team/model";
import { agentFamily } from "../../shared/agent-family";
import { failure, run } from "../core/exec";
import { ownHostId } from "../core/host-id";
import type { TeamClosureIssue, TeamWorktreeInspectionSchema } from "../../shared/team/operations-rpc";
import type { z } from "zod";
import type { TeamStore } from "./store";
import { createTeamSessionAdapter, plannedAgentId, plannedTeamWorkspaceId, matchesPlannedTeamBranch, plannedTeamWorktreeSlug, plannedWorktreeSlug, plannedWorktreeWorkspaceId, verifyPrimaryWorktree, TeamSdkError, type TeamSessionTarget, type TeamWorktreeTarget } from "./sessions";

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

export async function allAgents(paseo: Paseo): Promise<Agent[]> {
  return (await allPages(cursor => paseo.agents.list({
    filter: { includeArchived: true, includeBackground: true, includeInternal: true },
    includeBackground: true, page: { limit: 200, cursor },
  }), entry => entry.agent.id)).map(entry => entry.agent);
}

export async function allWorkspaces(paseo: Paseo): Promise<Workspace[]> {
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

type Inspection = z.infer<typeof TeamWorktreeInspectionSchema>;
type Candidate = { id: string; workspaceId: string; path: string; branch: string; baseRef: string; kind: "member" | "primary" };

async function gitState(dep: CleanupDependencies, worktree: Candidate, path: string, projectRoot: string): Promise<Inspection["state"]> {
  if (!isAbsolute(projectRoot)) return "unknown";
  const projectGit = line(await readGit(dep, projectRoot, "rev-parse", "--path-format=absolute", "--git-common-dir"));
  const worktreeGit = line(await readGit(dep, path, "rev-parse", "--path-format=absolute", "--git-common-dir"));
  if (!isAbsolute(projectGit) || !isAbsolute(worktreeGit) || await dep.realPath(projectGit) !== await dep.realPath(worktreeGit)) return "unknown";
  const root = line(await readGit(dep, path, "rev-parse", "--show-toplevel"));
  if (await dep.realPath(root) !== path) return "unknown";
  const entries = await listGitWorktrees(dep, path);
  const currentBranch = line(await readGit(dep, path, "symbolic-ref", "--quiet", "HEAD"));
  if (currentBranch !== "refs/heads/" + worktree.branch) return "unknown";
  const current: typeof entries = [];
  for (const entry of entries) {
    if (await canonicalPath(entry.path, dep) === path) current.push(entry);
  }
  if (current.length !== 1 || current[0] === entries[0] || !current[0].fields.includes("branch " + currentBranch) ||
      current[0].fields.some(field => /^(?:locked|prunable)(?: |$)/.test(field))) return "unknown";
  const baseRef = worktree.kind === "primary"
    ? line(await readGit(dep, projectRoot, "symbolic-ref", "--quiet", "HEAD"))
    : worktree.baseRef;
  if (worktree.kind === "primary" && !baseRef.startsWith("refs/heads/")) return "unknown";
  // A base recorded as a commit, or a branch since deleted, cannot be compared against. The
  // checkout can still be proven kept without it: clean, and its work on a remote branch or
  // already on the remote's default branch. Otherwise it stays unknown, as before.
  const base = await checkedBaseRef(dep, path, baseRef, currentBranch);
  // Git status can hide changes under assume-unchanged or skip-worktree. Gitlinks
  // can hide ignored/untracked data in a submodule. Preserve these checkouts rather
  // than clearing index flags or trying to recursively prove all submodules clean.
  const flagged = await readGit(dep, path, "ls-files", "-v", "-z");
  if (flagged && (!flagged.endsWith("\0") || flagged.split("\0").filter(Boolean).some(entry =>
    !/^[A-Z] /.test(entry) || entry.startsWith("S ")))) return "unknown";
  const staged = await readGit(dep, path, "ls-files", "--stage", "-z");
  if (staged && (!staged.endsWith("\0") || staged.split("\0").filter(Boolean).some(entry =>
    !/^\d{6} [0-9a-f]+ [0-3]\t/.test(entry) || entry.startsWith("160000 ")))) return "unknown";
  // Check ignored files as well: archive can remove user data not tracked by Git. Only
  // dependency and build folders a fresh checkout recreates are not counted as changes.
  const status = await readGit(dep, path, "status", "--porcelain", "-z", "--untracked-files=all", "--ignored=matching", "--ignore-submodules=none");
  if (status.split("\0").filter(Boolean).some(entry => !regenerableIgnored(entry))) return "dirty";
  if (!base) return await patchMerged(dep, path, null) || await pushed(dep, path) ? "safe" : "unknown";
  const result = await git(dep, path, "merge-base", "--is-ancestor", "HEAD", base);
  if (failure(result) === null && !result.stderr.trim()) return "safe";
  if (result.code !== 1 || result.spawnError || result.timedOut || result.truncated || result.stderr.trim()) return "unknown";
  return await contentMerged(dep, path, base) || await patchMerged(dep, path, base) || await pushed(dep, path) ? "safe" : "unmerged";
}

/** A cherry-pick or a squash that went through another branch leaves every commit's change on
 * the base under another commit. `git cherry` matches them by patch; the remote's default branch
 * counts too, since a team's own base branch is often merged there and then left behind. */
async function patchMerged(dep: CleanupDependencies, cwd: string, base: string | null): Promise<boolean> {
  const bases = base ? [base] : [];
  const fallback = await git(dep, cwd, "symbolic-ref", "--quiet", "refs/remotes/origin/HEAD");
  const remoteDefault = fallback.stdout.trim();
  if (failure(fallback) === null && /^refs\/remotes\/origin\/\S+$/.test(remoteDefault) && remoteDefault !== base) bases.push(remoteDefault);
  for (const candidate of bases) {
    const result = await git(dep, cwd, "cherry", candidate, "HEAD");
    if (failure(result) !== null || result.stderr.trim()) continue;
    const lines = result.stdout.split("\n").filter(Boolean);
    if (lines.length && lines.every(entry => /^- [0-9a-f]{40,64}$/.test(entry))) return true;
  }
  return false;
}

/** Work that is on a remote branch survives the folder: Paseo keeps the local branch too. A
 * branch merged elsewhere (another base, a pull request still open) is often only pushed. */
async function pushed(dep: CleanupDependencies, cwd: string): Promise<boolean> {
  const result = await git(dep, cwd, "for-each-ref", "--contains", "HEAD", "--format=%(refname)", "refs/remotes/");
  if (failure(result) !== null || result.stderr.trim()) return false;
  return result.stdout.split("\n").some(ref => /^refs\/remotes\/\S+$/.test(ref) && !ref.endsWith("/HEAD"));
}

/** Folders a checkout recreates (dependency installs, build output, caches) and the few files
 * build tools write beside the sources. Anything inside such a folder is regenerated too. Any
 * other ignored entry, such as `.env`, is user data. */
const REGENERABLE_DIRECTORIES = new Set([
  "node_modules", ".pnpm-store", ".yarn-cache", "bower_components", ".venv", "venv", "__pycache__",
  ".pytest_cache", ".mypy_cache", ".ruff_cache", ".tox", ".gradle", ".next", ".nuxt", ".svelte-kit",
  ".turbo", ".parcel-cache", ".cache", ".expo", "dist", "build", "out", "coverage", "target",
  "test-results", "playwright-report", "blob-report",
]);
const REGENERABLE_FILES = new Set(["next-env.d.ts", ".eslintcache", ".DS_Store"]);
/** Agent runtime state written into a checkout while a session ran there. */
const AGENT_STATE = [".codex/state/", ".agents/state/", ".claude/state/"];
/** Generated folders that only make sense beside the files that generate them. */
const GENERATED_PATHS = ["src-tauri/gen/"];

export function regenerableIgnored(entry: string): boolean {
  if (!entry.startsWith("!! ")) return false;
  const path = entry.slice(3);
  if (AGENT_STATE.some(prefix => path.startsWith(prefix))) return true;
  if (GENERATED_PATHS.some(part => path.startsWith(part) || path.includes("/" + part))) return true;
  const parts = entry.slice(3).replace(/\/$/, "").split("/");
  const name = parts[parts.length - 1] ?? "";
  if (parts.slice(0, entry.endsWith("/") ? parts.length : -1).some(part => REGENERABLE_DIRECTORIES.has(part))) return true;
  return !entry.endsWith("/") && (REGENERABLE_FILES.has(name) || name.endsWith(".tsbuildinfo"));
}

/** A squash or rebase merge leaves the branch's commits off the base. The branch is still
 * merged when replaying it onto the base changes nothing: a clean merge whose tree is the
 * base's own tree. Any conflict or difference keeps it unmerged. */
async function contentMerged(dep: CleanupDependencies, cwd: string, base: string): Promise<boolean> {
  const merged = await git(dep, cwd, "merge-tree", "--write-tree", "--no-messages", base, "HEAD");
  if (failure(merged) !== null || merged.stderr.trim()) return false;
  const tree = merged.stdout.split("\n")[0]?.trim();
  const baseTree = await git(dep, cwd, "rev-parse", "--verify", "--quiet", base + "^{tree}");
  if (failure(baseTree) !== null || baseTree.stderr.trim()) return false;
  return !!tree && /^[0-9a-f]{40,64}$/.test(tree) && tree === baseTree.stdout.trim();
}

export interface TeamClosureOptions {
  store: Pick<TeamStore, "get" | "list" | "mutate">;
  adapter: Pick<Adapter, "reconcileSession" | "archive" | "reconcileWorktree">;
  paseo: Paseo;
  hostId: string;
  teamId: string;
  /** The user asked again to close a team that is already closing: archive sessions at work too. */
  force?: boolean;
  overrides?: Partial<CleanupDependencies>;
}

/** Diagnose the current blockers without issuing archive or cleanup commands. */
export async function inspectRecordedClosure(options: TeamClosureOptions, team: TeamRecord): Promise<TeamClosureIssue[]> {
  const { adapter, paseo, hostId } = options;
  const dep = { ...dependencies, ...options.overrides };
  if (team.hostId !== hostId || team.id !== options.teamId || await dep.getOwnHostId(paseo) !== hostId)
    throw new TeamClosureError("other-host");
  if (team.status !== "closing") return [];
  let snapshot: Agent[];
  try { snapshot = await allAgents(paseo); } catch { return [{ reason: "lookup" }]; }
  const issues: TeamClosureIssue[] = [];
  const ownedIds = new Set(sessions(team).map(({ session }) => plannedAgentId(hostId, team.id, session.id)));
  for (const entry of sessions(team)) {
    const session = entry.session;
    const id = plannedAgentId(hostId, team.id, session.id);
    const item = snapshot.find(agent => agent.id === id);
    const report = (reason: TeamClosureIssue["reason"]) => issues.push({ sessionId: session.id, reason });
    if (session.agentId && session.agentId !== id) { report("ownership"); continue; }
    if (!item && terminalSession(session)) continue;
    const target = sessionTarget(team, entry);
    if (!target) { report(!item && session.status === "queued" && !session.agentId ? "pending" : "lookup"); continue; }
    try {
      const observed = await adapter.reconcileSession(target, true);
      if (!observed) { report(item ? "lookup" : "pending"); continue; }
      if (observed.agentId !== id || observed.workspaceId !== target.workspaceId) { report("ownership"); continue; }
      if (!item) { report("lookup"); continue; }
      if (observed.status === "archived" && item.archivedAt && !item.activeTurn &&
          !["running", "initializing"].includes(item.status) && !item.pendingPermissions.length) {
        if (!terminalSession(session)) report("pending");
        continue;
      }
      const family = agentFamily([id], snapshot, hostId);
      if (family.collision || family.members.some(child => child.id !== id && !child.archivedAt && !ownedIds.has(child.id))) report("descendants");
      else report("pending");
    } catch (error) {
      report(error instanceof TeamSdkError && error.code === "ownership-mismatch" ? "ownership" : "lookup");
    }
  }
  if (!issues.length && sessions(team).every(entry => terminalSession(entry.session))) {
    for (const worktree of team.worktrees) {
      if (!terminalWorktree(worktree)) issues.push({ worktreeId: worktree.id, reason: "worktree" });
    }
  }
  return issues;
}

async function verifyUnused(options: TeamClosureOptions, team: TeamRecord, worktree: Candidate, path: string): Promise<string | null> {
  const { store, adapter, paseo, hostId, teamId } = options;
  const dep = { ...dependencies, ...options.overrides };
  const sessionTargets = new Map(sessions(team).map(entry => [plannedAgentId(hostId, teamId, entry.session.id), sessionTarget(team, entry)]));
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
  if (!current || !current.projectRootPath || current.workspaceDirectory !== worktree.path || current.projectId !== team.projectId ||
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
    if (!ownedTarget || !agent.archivedAt || agent.activeTurn || ["running", "initializing"].includes(agent.status) || agent.pendingPermissions.length) return null;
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

async function confirmAbsent(options: TeamClosureOptions, worktree: TeamWorktree): Promise<boolean> {
  const id = plannedWorktreeWorkspaceId(options.hostId, options.teamId, worktree.id);
  return worktree.workspaceId === id && !!worktree.path &&
    basename(worktree.path) === plannedWorktreeSlug(options.hostId, options.teamId, worktree.id) &&
    await candidateAbsent(options, id, worktree.path, worktree.branch);
}


/** Close team sessions only. Preserve all worktrees and unknown resources for explicit reconciliation. */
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
      try { observed = await adapter.reconcileSession(target, true); } catch { continue; }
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
      const family = agentFamily([id], snapshot, hostId);
      if (family.collision || family.members.some(child => child.id !== id && !child.archivedAt)) continue;
      let actual: Awaited<ReturnType<Adapter["archive"]>>;
      // Approving a completion report means that the work is done: a session at work after all is archived
      // once it rests. Ending a team without a report archives whatever its sessions do.
      try { actual = await adapter.archive(target, !options.force && team.completionReport !== null); } catch { continue; }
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
  for (const entry of sessions(team)) {
    const id = plannedAgentId(hostId, team.id, entry.session.id);
    if (entry.session.agentId && entry.session.agentId !== id) return team;
    const actual = snapshot.find(agent => agent.id === id);
    if (!actual) continue; // The archived historical record can remain even if it is later deleted manually.
    if (!actual.archivedAt || actual.activeTurn || ["running", "initializing"].includes(actual.status) || actual.pendingPermissions.length) return team;
    const target = sessionTarget(team, entry);
    if (!target) return team;
    try {
      const observed = await adapter.reconcileSession(target, true);
      if (observed?.agentId !== id || observed.workspaceId !== target.workspaceId || observed.status !== "archived") return team;
    } catch { return team; }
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
          return { ...worktree, status: await confirmAbsent(options, worktree) ? "deleted" : "retained" };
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
    // Closure never archives workspaces. The recorded path is preserved for a
    // separate, explicit, revision-checked cleanup request.
    return { ...known, status: "retained" };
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

type Checked = { inspection: Inspection; candidate?: Candidate };
function terminalTeam(team: TeamRecord): boolean {
  return team.status === "closed" || team.status === "cancelled";
}

/** The worktree Atrium made for this team under this ID, proved by the record, Paseo's own metadata and
 * the path. A candidate comes back only with all three; what is in it was not looked at. */
async function locateCandidate(options: TeamClosureOptions, team: TeamRecord, kind: Candidate["kind"], id: string): Promise<Checked> {
  const { paseo, adapter, hostId } = options;
  const dep = { ...dependencies, ...options.overrides };
  const inspection: Inspection = { id, kind, state: "unknown" };
  const result = (state: Inspection["state"]): Checked => ({ inspection: { ...inspection, state } });
  try {
    if (await dep.getOwnHostId(paseo) !== hostId || team.hostId !== hostId) return result("unknown");
    let candidate: Candidate;
    if (kind === "primary") {
      if (id !== team.id) return result("unknown");
      const expected = plannedTeamWorkspaceId(hostId, team.id);
      const primary = await paseo.workspaces.ref(expected).refresh();
      const evidence = team.primaryWorktreeCleanup;
      if (evidence) {
        inspection.branch = evidence.branch;
        inspection.path = evidence.path;
        if (evidence.workspaceId !== expected || !matchesPlannedTeamBranch(hostId, team.id, evidence.branch) ||
            basename(evidence.path) !== plannedTeamWorktreeSlug(hostId, team.id)) return result("unknown");
        if (!primary) return result(await candidateAbsent(options, expected, evidence.path, evidence.branch) ? "deleted" : "unknown");
        if (evidence.status === "deleted") return result("unknown"); // a deleted workspace reappeared
      }
      if (team.workspaceOwnership !== "dedicated") {
        // An unbound ambiguous creation may have provisioned the exact reservation.
        // Preserve it rather than dropping the only ownership record.
        return result(!primary && !(await allWorkspaces(paseo)).some(ws => ws.id === expected) && await registrationAbsent(options, team, plannedTeamWorktreeSlug(hostId, team.id), branch => matchesPlannedTeamBranch(hostId, team.id, branch)) ? "not-applicable" : "unknown");
      }
      if (!primary || team.workspaceId !== expected) return result("unknown");
      const { projects } = await paseo.projects.list();
      const project = projects.find(project => project.projectId === team.projectId);
      if (!project) return result("unknown");
      const verified = verifyPrimaryWorktree(hostId, team.id, team.projectId, primary, project);
      if (verified.mode === "directory") return result(evidence ? "unknown" : "not-applicable");
      if (evidence && (verified.path !== evidence.path || verified.branch !== evidence.branch)) return result("unknown");
      candidate = { id, kind, workspaceId: expected, ...verified };
    } else {
      const worktree = team.worktrees.find(worktree => worktree.id === id);
      if (!worktree) return result("unknown");
      inspection.branch = worktree.branch;
      if (worktree.path) inspection.path = worktree.path;
      if (worktree.status === "cancelled") {
        const workspace = await paseo.workspaces.ref(plannedWorktreeWorkspaceId(hostId, team.id, id)).refresh();
        return result(workspace === null && !(await allWorkspaces(paseo)).some(ws => ws.id === plannedWorktreeWorkspaceId(hostId, team.id, id)) && await registrationAbsent(options, team, plannedWorktreeSlug(hostId, team.id, id), worktree.branch) ? "not-applicable" : "unknown");
      }
      if (worktree.status === "deleted") return result(await confirmAbsent(options, worktree) ? "deleted" : "unknown");
      if (!worktree.path || !worktree.workspaceId) return result("unknown");
      const actual = await adapter.reconcileWorktree(worktreeTarget(team, worktree));
      if (!actual && await confirmAbsent(options, worktree)) return result("deleted");
      if (actual?.workspaceId !== worktree.workspaceId || actual.path !== worktree.path ||
          actual.workspaceId !== plannedWorktreeWorkspaceId(hostId, team.id, id)) return result("unknown");
      candidate = { id, kind, path: worktree.path, workspaceId: worktree.workspaceId, branch: worktree.branch, baseRef: worktree.baseRef };
    }
    inspection.branch = candidate.branch;
    inspection.path = candidate.path;
    const slug = kind === "primary" ? plannedTeamWorktreeSlug(hostId, team.id) : plannedWorktreeSlug(hostId, team.id, id);
    if (!isAbsolute(candidate.path) || await dep.realPath(candidate.path) !== resolve(candidate.path) || basename(candidate.path) !== slug)
      return result("unknown");
    return { inspection, candidate };
  } catch { return result("unknown"); }
}

async function readCandidate(options: TeamClosureOptions, team: TeamRecord, kind: Candidate["kind"], id: string): Promise<Checked> {
  const dep = { ...dependencies, ...options.overrides };
  const located = await locateCandidate(options, team, kind, id);
  const { inspection, candidate } = located;
  if (!candidate) return located;
  const result = (state: Inspection["state"]): Checked => ({ inspection: { ...inspection, state } });
  try {
    if (!terminalTeam(team) || !sessions(team).every(entry => terminalSession(entry.session))) return result("in-use");
    const projectRoot = await verifyUnused(options, team, candidate, candidate.path);
    if (!projectRoot) return result("in-use");
    const state = await gitState(dep, candidate, candidate.path, projectRoot);
    return { inspection: { ...inspection, state }, candidate };
  } catch { return result("unknown"); }
}

/** Worktrees Atrium itself made for this team, whether it still works or has ended. Never the project's
 * own checkout, nor a folder the team was only given. */
export async function ownedWorktrees(options: TeamClosureOptions, team: TeamRecord): Promise<string[]> {
  const found: Checked[] = [];
  if (team.workspaceOwnership === "dedicated" && team.primaryWorktreeCleanup?.status !== "deleted") found.push(await locateCandidate(options, team, "primary", team.id));
  for (const { id, status } of team.worktrees) if (status === "created" || status === "retained") found.push(await locateCandidate(options, team, "member", id));
  return found.flatMap(({ candidate }) => candidate ? [candidate.path] : []);
}

/** A missing descriptor/path is insufficient if Git still registers the reservation. */
async function registrationAbsent(options: TeamClosureOptions, team: TeamRecord, slug: string, branch: string | ((name: string) => boolean), path?: string): Promise<boolean> {
  const dep = { ...dependencies, ...options.overrides };
  const { projects } = await options.paseo.projects.list();
  const matches = projects.filter(project => project.projectId === team.projectId);
  if (matches.length !== 1 || !matches[0].projectRootPath) return false;
  const project = matches[0];
  if (project.projectKind !== "git") return !path; // Non-Git cannot prove an old Git worktree gone.
  const entries = await listGitWorktrees(dep, project.projectRootPath);
  if (!entries.length) return false;
  for (const entry of entries) {
    // The predicate is used only to refuse claiming an unbound reservation is absent; it never
    // authorizes a cleanup. Known candidates still require the exact persisted branch name.
    const prefix = "branch refs/heads/";
    if (basename(entry.path) === slug || entry.fields.some(field => field.startsWith(prefix) &&
          (typeof branch === "string" ? field.slice(prefix.length) === branch : branch(field.slice(prefix.length)))) ||
        (path && await canonicalPath(entry.path, dep) === await canonicalPath(path, dep))) return false;
  }
  return true;
}

async function candidateAbsent(options: TeamClosureOptions, workspaceId: string, path: string, branch: string): Promise<boolean> {
  const dep = { ...dependencies, ...options.overrides };
  try {
    const team = await options.store.get(options.teamId);
    if (!team || team.hostId !== options.hostId || await dep.getOwnHostId(options.paseo) !== options.hostId ||
        !isAbsolute(path) || await canonicalPath(path, dep) !== resolve(path) ||
        !await pathAbsent(path, dep) ||
        (await allWorkspaces(options.paseo)).some(ws => ws.id === workspaceId) ||
        await options.paseo.workspaces.ref(workspaceId).refresh() !== null) return false;
    return await registrationAbsent(options, team, basename(path), branch, path);
  } catch { return false; }
}

export async function inspectRecordedWorktrees(options: TeamClosureOptions, team: TeamRecord): Promise<Inspection[]> {
  const results = [await readCandidate(options, team, "primary", team.id)];
  for (const worktree of team.worktrees) results.push(await readCandidate(options, team, "member", worktree.id));
  return results.map(result => result.inspection);
}

/** User-requested cleanup, or the sweep after closure. Caller holds the team operation lock.
 * Paseo removes the folder but keeps the branch, so committed work survives: with
 * `allowUnmerged` the user may remove a checkout whose commits are not on the base yet.
 * Uncommitted changes are never removed. */
export async function cleanRecordedWorktree(options: TeamClosureOptions, team: TeamRecord, id: string, kind: Candidate["kind"], allowUnmerged = false): Promise<TeamRecord> {
  const removable = (state: Inspection["state"]) => state === "safe" || (allowUnmerged && state === "unmerged");
  if (!terminalTeam(team)) throw new TeamClosureError("invalid-state");
  async function markDeleted(record: TeamRecord): Promise<TeamRecord> {
    if (kind === "primary" && record.primaryWorktreeCleanup?.status === "deleted") return record;
    if (kind === "member" && record.worktrees.find(worktree => worktree.id === id)?.status === "deleted") return record;
    const saved = await options.store.mutate(record.id, record.revision, current => {
      if (!terminalTeam(current)) throw new TeamClosureError("invalid-state");
      return kind === "primary" && current.primaryWorktreeCleanup
        ? { ...current, primaryWorktreeCleanup: { ...current.primaryWorktreeCleanup, status: "deleted" } }
        : { ...current, worktrees: current.worktrees.map(worktree => worktree.id === id ? { ...worktree, status: "deleted" } : worktree) };
    });
    if (saved.status !== "saved") throw new TeamClosureError("request-conflict");
    return saved.team;
  }
  const first = await readCandidate(options, team, kind, id);
  if (first.inspection.state === "deleted") return markDeleted(team);
  if (!removable(first.inspection.state) || !first.candidate) throw new TeamClosureError("invalid-state");
  let current = await options.store.get(team.id);
  if (!current || current.revision !== team.revision) throw new TeamClosureError("request-conflict");
  if (kind === "primary" && !current.primaryWorktreeCleanup) {
    const candidate = first.candidate;
    const saved = await options.store.mutate(team.id, team.revision, record => ({
      ...record, primaryWorktreeCleanup: { workspaceId: candidate.workspaceId, path: candidate.path, branch: candidate.branch, status: "cleaning" },
    }));
    if (saved.status !== "saved") throw new TeamClosureError("request-conflict");
    current = saved.team;
  }
  const fresh = await readCandidate(options, current, kind, id);
  if (fresh.inspection.state === "deleted") return markDeleted(current);
  const candidate = fresh.candidate;
  if (!removable(fresh.inspection.state) || !candidate || JSON.stringify(candidate) !== JSON.stringify(first.candidate))
    throw new TeamClosureError("invalid-state");
  const dep = { ...dependencies, ...options.overrides };
  if ((await options.store.get(team.id))?.revision !== current.revision) throw new TeamClosureError("request-conflict");
  if (await dep.getOwnHostId(options.paseo) !== options.hostId) throw new TeamClosureError("other-host");
  try {
    const result = await options.paseo.workspaces.archive(candidate.workspaceId);
    if (result.workspaceId !== candidate.workspaceId) throw new Error("archive-mismatch");
  } catch { /* An ambiguous response is not evidence of successful removal. */ }
  if (!await candidateAbsent(options, candidate.workspaceId, candidate.path, candidate.branch)) throw new TeamClosureError("invalid-state");
  return markDeleted(current);
}

/** After a team closes, remove the worktrees that hold nothing the base lacks (clean and
 * merged, squash merges included), so no client keeps showing them as active workspaces.
 * Anything else stays for the user to inspect. Caller holds the team operation lock. */
export async function cleanMergedWorktrees(options: TeamClosureOptions): Promise<TeamRecord | null> {
  let team = await options.store.get(options.teamId);
  if (!team || !terminalTeam(team)) return team;
  for (const item of await inspectRecordedWorktrees(options, team)) {
    if (item.state !== "safe") continue;
    try { team = await cleanRecordedWorktree(options, team, item.id, item.kind); }
    catch { team = await options.store.get(options.teamId) ?? team; }
  }
  return team;
}

/** Every session the record names is archived or gone, on the daemon as well as in the record. The
 * planned IDs also find one whose creation answer was lost. Throws when the daemon cannot say. */
export async function recordedSessionsSettled(options: Pick<TeamClosureOptions, "adapter" | "paseo">, team: TeamRecord, agents?: readonly Agent[]): Promise<boolean> {
  if (!terminalTeam(team) || !sessions(team).every(entry => terminalSession(entry.session))) return false;
  const listed = agents ?? await allAgents(options.paseo);
  for (const entry of sessions(team)) {
    const id = plannedAgentId(team.hostId, team.id, entry.session.id);
    if (entry.session.agentId !== null && entry.session.agentId !== id) return false;
    const agent = listed.find(agent => agent.id === id);
    if (!agent) continue;
    const target = sessionTarget(team, entry);
    if (!target || !agent.archivedAt || agent.activeTurn || ["running", "initializing"].includes(agent.status) ||
        (await options.adapter.reconcileSession(target))?.status !== "archived") return false;
  }
  return true;
}

// This check must be read-only. The store removes goal images under its write lock
// after this check passes and the replacement collection has been staged.
export async function canDeleteRecordedTeam(options: TeamClosureOptions, team: TeamRecord): Promise<boolean> {
  try {
    return await recordedSessionsSettled(options, team) &&
      (await inspectRecordedWorktrees(options, team)).every(item => item.state === "deleted" || item.state === "not-applicable");
  } catch { return false; }
}

export type LooseWorktreeState = Inspection["state"];

/** A worktree no team record owns (another tool's, or a team record since deleted). Removable
 * only with the same proof a team worktree needs: Paseo made it, nothing runs or opens a
 * terminal in it, nothing is uncommitted, and the project's current branch already has its
 * work. Its own branch is the one checked out; the base is the project checkout's branch. */
export async function inspectLooseWorktree(paseo: Paseo, workspace: Workspace, agents: readonly Agent[], terminals: readonly { workspaceId: string; cwd: string }[], overrides?: Partial<CleanupDependencies>): Promise<LooseWorktreeState> {
  const dep = { ...dependencies, ...overrides };
  try {
    const path = workspace.workspaceDirectory;
    const root = workspace.projectRootPath;
    if (workspace.workspaceKind !== "worktree" || workspace.projectKind !== "git" || !workspace.gitRuntime?.isPaseoOwnedWorktree ||
        !path || !root || !isAbsolute(path) || !isAbsolute(root)) return "unknown";
    const real = await canonicalPath(path, dep);
    if (real === await canonicalPath(root, dep)) return "unknown";
    for (const agent of agents) {
      if (agent.archivedAt) continue;
      if (agent.workspaceId === workspace.id || isInside(await canonicalPath(agent.cwd, dep), real)) return "in-use";
    }
    for (const terminal of terminals) {
      if (terminal.workspaceId === workspace.id || isInside(await canonicalPath(terminal.cwd, dep), real)) return "in-use";
    }
    const branch = line(await readGit(dep, real, "symbolic-ref", "--quiet", "HEAD"));
    if (!branch.startsWith("refs/heads/")) return "unknown";
    const candidate: Candidate = { id: workspace.id, kind: "primary", workspaceId: workspace.id, path: real, branch: branch.slice(11), baseRef: "" };
    return await gitState(dep, candidate, real, root);
  } catch { return "unknown"; }
}
