// Call getWorktreeInfo(absoluteCwd) for a session directory. The result can be
// cached for five seconds. Call clearWorktreeCache() before a test needs a fresh lookup.
import { realpathSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import type { WorktreeInfo } from "../../shared/project-rpc.ts";
import { checkedCwd } from "./cwd.ts";
import { failure, run } from "./exec.ts";

export type { WorktreeInfo } from "../../shared/project-rpc.ts";

const CACHE_TTL_MS = 5_000;
const MAX_CACHE_ENTRIES = 512;
const GIT_TIMEOUT_MS = 2_000;
const WORKTREE_PREFIX = "worktree ";
const BRANCH_PREFIX = "branch refs/heads/";
const HEAD_PREFIX = "HEAD ";
const ORIGIN_PREFIX = "refs/remotes/origin/";
const GIT_CONFIG_ENV = new Set(["GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM", "GIT_CONFIG_NOSYSTEM"]);
const gitLineEnding = process.platform === "win32" ? /\r?\n$/ : /\n$/;
const cached = new Map<string, { info: WorktreeInfo; expiresAt: number }>();
const inFlight = new Map<string, Promise<WorktreeInfo>>();
/** Running repository lookups by common Git directory. */
const repositories = new Map<string, Promise<Repository | null>>();

function git(cwd: string, ...args: string[]) {
  // Discover the repository from cwd even when the daemon was launched by Git or a hook.
  const env = Object.fromEntries(Object.keys(process.env)
    .filter((key) => key.startsWith("GIT_") && !GIT_CONFIG_ENV.has(key))
    .map((key) => [key, undefined]));
  return run("git", ["-C", cwd, ...args], { timeoutMs: GIT_TIMEOUT_MS, env: { ...env, LC_ALL: "C" } });
}

async function canonicalGitPath(value: string): Promise<string | null> {
  if (!isAbsolute(value)) return null;
  // The primary worktree can be unavailable while a linked worktree is still in use.
  return realpath(value).catch(() => resolve(value));
}

async function findDefaultBranch(cwd: string): Promise<string | null> {
  const remote = await git(cwd, "symbolic-ref", "--quiet", `${ORIGIN_PREFIX}HEAD`);
  if (failure(remote) === null) {
    const target = remote.stdout.replace(gitLineEnding, "");
    if (target.startsWith(ORIGIN_PREFIX)) return target.slice(ORIGIN_PREFIX.length) || null;
  } else if (remote.timedOut || remote.spawnError || remote.truncated || remote.code === null) {
    return null;
  }

  const main = "refs/heads/main";
  const master = "refs/heads/master";
  const local = await git(cwd, "for-each-ref", "--format=%(refname)", main, master);
  if (failure(local) !== null) return null;
  const refs = new Set(local.stdout.split(/\r?\n/));
  if (refs.has(main)) return "main";
  if (refs.has(master)) return "master";
  return null;
}

/** `git worktree list --porcelain` as entries of fields, or null when Git fails. */
async function listWorktrees(cwd: string): Promise<string[][] | null> {
  // NUL delimiters preserve newlines and whitespace in paths.
  const nul = await git(cwd, "worktree", "list", "--porcelain", "-z");
  if (failure(nul) === null) return nul.stdout.split("\0\0").filter(Boolean).map((entry) => entry.split("\0"));
  // Git before 2.36 (Ubuntu 22.04 ships 2.34) has no -z and exits 129 for the unknown option.
  // Its newline output is right for every path without a newline in it.
  if (nul.code !== 129) return null;
  const lines = await git(cwd, "worktree", "list", "--porcelain");
  if (failure(lines) !== null) return null;
  return lines.stdout.split(/\r?\n\r?\n/).filter(Boolean).map((entry) => entry.split(/\r?\n/));
}

/** Where a folder is: its worktree's top level, and what its repository's lookup is shared under. */
async function locate(cwd: string): Promise<{ worktreePath: string; shared: string | null } | null> {
  const both = await git(cwd, "rev-parse", "--show-toplevel", "--git-common-dir");
  if (failure(both) !== null) return null;
  const lines = both.stdout.replace(gitLineEnding, "").split(/\r?\n/);
  if (lines.length === 2) {
    const worktreePath = await canonicalGitPath(lines[0]);
    // The common directory is relative to cwd. One that does not exist is only not shared.
    return worktreePath === null ? null : { worktreePath, shared: await realpath(resolve(cwd, lines[1])).catch(() => null) };
  }
  // A path with a newline in it: ask for the top level alone, so that it is the whole output.
  const topLevel = await git(cwd, "rev-parse", "--show-toplevel");
  if (failure(topLevel) !== null) return null;
  const worktreePath = await canonicalGitPath(topLevel.stdout.replace(gitLineEnding, ""));
  return worktreePath === null ? null : { worktreePath, shared: null };
}

/** What Git answers the same in every worktree of a repository. */
interface Repository {
  mainEntry: string[];
  mainPath: string | null;
  /** Linked worktrees by canonical path, without prunable ones. */
  linked: ReadonlyMap<string, string[]>;
  defaultBranch: string | null;
}

async function inspectRepository(cwd: string): Promise<Repository | null> {
  const entries = await listWorktrees(cwd);
  // Git emits the primary entry first.
  const mainEntry = entries?.[0];
  if (!entries || !mainEntry?.[0].startsWith(WORKTREE_PREFIX)) return null;
  const pathOf = (entry: string[]) => canonicalGitPath(entry[0].slice(WORKTREE_PREFIX.length));
  const live = entries.slice(1).filter((entry) => entry[0].startsWith(WORKTREE_PREFIX) &&
    !entry.some((field) => field === "prunable" || field.startsWith("prunable ")));
  const [mainPath, defaultBranch, ...paths] = await Promise.all([pathOf(mainEntry), findDefaultBranch(cwd), ...live.map(pathOf)]);
  const linked = new Map<string, string[]>();
  paths.forEach((path, index) => { if (path !== null && !linked.has(path)) linked.set(path, live[index]); });
  return { mainEntry, mainPath, linked, defaultBranch };
}

function entryOf(repository: Repository | null, worktreePath: string): string[] | undefined {
  return repository?.mainPath === worktreePath ? repository.mainEntry : repository?.linked.get(worktreePath);
}

/**
 * The repository lookup, shared by the folders of one repository that ask at the same time (the
 * sidebar asks about all of them together). Only a running lookup is shared, never a finished one,
 * so sharing makes no answer older. One that started before this folder asked can still have missed
 * it (a worktree added just now) or have failed for a reason of its own folder: then ask from here.
 */
async function repositoryOf(cwd: string, shared: string | null, worktreePath: string): Promise<Repository | null> {
  const running = shared === null ? undefined : repositories.get(shared);
  if (running) {
    const repository = await running.catch(() => null);
    if (entryOf(repository, worktreePath)) return repository;
  }
  const lookup = inspectRepository(cwd);
  if (shared === null) return lookup;
  repositories.set(shared, lookup);
  try { return await lookup; }
  finally { if (repositories.get(shared) === lookup) repositories.delete(shared); }
}

async function inspectWorktree(cwd: string): Promise<WorktreeInfo> {
  const located = await locate(cwd);
  if (located === null) return { kind: "none" };
  const { worktreePath } = located;
  const repository = await repositoryOf(cwd, located.shared, worktreePath);
  if (repository === null) return { kind: "none" };

  const { mainEntry, mainPath } = repository;
  let current = entryOf(repository, worktreePath);
  if (!current) {
    // For a separate Git directory, Git can list that directory as the primary path.
    const gitDir = await git(cwd, "rev-parse", "--absolute-git-dir");
    if (failure(gitDir) !== null) return { kind: "none" };
    const gitPath = await canonicalGitPath(gitDir.stdout.replace(gitLineEnding, ""));
    if (gitPath === null || gitPath !== mainPath) return { kind: "none" };
    current = mainEntry;
  }

  if (current.includes("bare")) return { kind: "none" };
  const isMain = current === mainEntry;
  const mainWorktreePath = isMain ? worktreePath : mainPath;
  if (mainWorktreePath === null) return { kind: "none" };

  const branch = current.find((field) => field.startsWith(BRANCH_PREFIX));
  const detached = current.includes("detached");
  const objectId = current.find((field) => field.startsWith(HEAD_PREFIX))?.slice(HEAD_PREFIX.length);
  if ((!branch && !detached) || !objectId) return { kind: "none" };

  return {
    kind: "git",
    worktreePath,
    mainWorktreePath,
    isMain,
    branch: detached ? null : (branch?.slice(BRANCH_PREFIX.length) ?? null),
    defaultBranch: repository.defaultBranch,
    head: /^0+$/.test(objectId) ? null : objectId.slice(0, 7),
    detached,
  };
}

export function getWorktreeInfo(cwd: string): Promise<WorktreeInfo> {
  let key: string;
  try {
    const directory = checkedCwd(cwd);
    if (directory === null) return Promise.resolve({ kind: "none" });
    key = realpathSync.native(directory);
  } catch {
    return Promise.resolve({ kind: "none" });
  }

  const pending = inFlight.get(key);
  if (pending) return pending;

  const previous = cached.get(key);
  cached.delete(key);
  if (previous && previous.expiresAt > performance.now()) {
    cached.set(key, previous);
    return Promise.resolve(previous.info);
  }

  const lookup = inspectWorktree(key)
    .catch((): WorktreeInfo => ({ kind: "none" }))
    .then((info) => {
      // Clearing the cache also invalidates lookups that were already running.
      if (inFlight.get(key) === lookup) {
        inFlight.delete(key);
        cached.set(key, { info, expiresAt: performance.now() + CACHE_TTL_MS });
        if (cached.size > MAX_CACHE_ENTRIES) {
          const oldest = cached.keys().next();
          if (!oldest.done) cached.delete(oldest.value);
        }
      }
      return info;
    });
  inFlight.set(key, lookup);
  return lookup;
}

export function clearWorktreeCache(): void {
  cached.clear();
  inFlight.clear();
  repositories.clear();
}

/** A destructive-action guard, deliberately uncached. Never treat a failed Git command as clean.
 * "clean" includes non-repository directories; "unknown" means deletion must not proceed.
 */
export async function checkWorktreeDirty(cwd: string): Promise<"clean" | "dirty" | "unknown"> {
  try {
    if (checkedCwd(cwd) === null) return "unknown";
    const result = await git(cwd, "--no-optional-locks", "-c", "core.quotePath=false",
      "status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none");
    if (failure(result) === null) return result.stdout.length > 0 ? "dirty" : "clean";
    if (result.code === 128 && !result.timedOut && !result.spawnError && !result.truncated &&
        /^fatal: not a git repository(?: \(or any of the parent directories\))?[:\r\n]/i.test(result.stderr)) {
      return "clean";
    }
    return "unknown";
  } catch {
    return "unknown";
  }
}
