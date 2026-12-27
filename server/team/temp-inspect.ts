// What a team's temporary folder holds and who uses it. Read-only, and every doubt is a reason to
// keep the folder: a command that fails, answers partly or takes too long never reads as "free".
import { createHash } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import { lstat, open, readdir, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { MAX_TEMP_EXAMPLES, MAX_TEMP_REPOSITORIES, type TeamTempReason } from "../../shared/team/temp-rpc";
import { run, type ExecResult } from "../core/exec";
import type { TempOwner } from "./temp-folder";

export interface TempInspectDependencies {
  runCommand: typeof run;
  /** Holds the folder open so the process list can prove it reports this folder at all. */
  probe(folder: string): Promise<{ fd: number; close(): Promise<void> }>;
  now(): number;
  walkTimeoutMs: number;
}
export const inspectDependencies: TempInspectDependencies = {
  runCommand: run,
  async probe(folder) { const handle = await open(folder, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NONBLOCK); return { fd: handle.fd, close: () => handle.close() }; },
  now: Date.now,
  walkTimeoutMs: 10 * 60_000,
};

/** Reasons found so far, each with how often and a few examples. */
export class TempReasons {
  private readonly found = new Map<TeamTempReason, Set<string>>();
  add(code: TeamTempReason, example = ""): void {
    const examples = this.found.get(code) ?? new Set<string>();
    examples.add(example);
    this.found.set(code, examples);
  }
  merge(other: TempReasons): void { for (const [code, examples] of other.found) for (const example of examples) this.add(code, example); }
  has(code: TeamTempReason): boolean { return this.found.has(code); }
  get codes(): TeamTempReason[] { return [...this.found.keys()]; }
  list(): TempOwner["reasons"] {
    return [...this.found].map(([code, examples]) => ({ code, count: examples.size, examples: [...examples].filter(Boolean).slice(0, MAX_TEMP_EXAMPLES) }));
  }
}

/** A failed check, or one that ran out of time. */
export class TempCheckError extends Error {
  constructor(readonly code: "check-failed" | "check-timeout") { super(code); }
}
export function checkFailure(error: unknown): "check-failed" | "check-timeout" {
  return error instanceof TempCheckError ? error.code : "check-failed";
}

export function inside(path: string, directory: string): boolean {
  const suffix = relative(directory, path);
  return suffix === "" || (!isAbsolute(suffix) && suffix !== ".." && !suffix.startsWith(".." + sep));
}

/** Complete output of a command, or an error. */
export function complete(result: ExecResult): string {
  if (result.timedOut) throw new TempCheckError("check-timeout");
  if (result.spawnError || result.truncated || result.code !== 0 || result.stderr.trim()) throw new TempCheckError("check-failed");
  return result.stdout;
}

export const LIST_LIMIT = { timeoutMs: 30_000, maxOutputBytes: 64 * 1024 * 1024, env: { LC_ALL: "C" } };
// A daemon started by the desktop app may have no /usr/sbin in PATH.
export const tool = (name: "lsof" | "ps") => process.platform !== "darwin" ? name : name === "lsof" ? "/usr/sbin/lsof" : "/bin/ps";

/**
 * Processes that use the folder: a working directory, an open or mapped file, a socket, or its path
 * on the command line. `folder` is where it is now; `names` are all spellings it is or was known by
 * (a socket keeps the path it was bound with, also after a rename). `sockets` are the
 * socket files in the folder. A socket reported under another path may be one of them, bound by a
 * relative path or through a link, so one with such a name counts unless it is shown to be elsewhere:
 * every Chromium app has its own "SingletonSocket".
 *
 * Processes of root and other users are missing from the list without any warning. Nobody else can
 * enter the folder's 0700 parent, but root is a limit the probe below does not cover.
 */
export async function findProcesses(dep: TempInspectDependencies, folder: string, names: readonly string[], sockets: readonly TempSocket[]): Promise<TempReasons> {
  const reasons = new TempReasons();
  const all = [...new Set([folder, ...names])];
  const within = (path: string) => all.some(name => path === name || path.startsWith(name + "/"));
  const probe = await dep.probe(folder);
  let listed: ExecResult;
  // `+D` is no use here: it exits with 1 both when it finds something and when it does not.
  try { listed = await dep.runCommand(tool("lsof"), ["-nP", "-w", "-F", "pcftn"], LIST_LIMIT); }
  finally { await probe.close(); }
  let pid = 0, command = "", fd = "", type = "", proved = false;
  for (const line of complete(listed).split("\n")) {
    const value = line.slice(1);
    if (line[0] === "p") { pid = Number(value); command = ""; }
    else if (line[0] === "c") command = value;
    else if (line[0] === "f") { fd = value; type = ""; }
    else if (line[0] === "t") type = value;
    else if (line[0] === "n") {
      if (pid === process.pid && fd === String(probe.fd) && within(value)) { proved = true; continue; }
      // lsof may append details such as " type=STREAM" to a socket's name.
      const socket = type === "unix" ? sockets.find(({ name }) => basename(value) === name || basename(value).startsWith(name + " ")) : undefined;
      if (within(value) || (socket && !await socketElsewhere(join(dirname(value), socket.name), within, sockets))) reasons.add("process", `${command} (${pid})`);
    }
  }
  // The folder was open in this very process; a list without it cannot say who else has it open.
  if (!proved) throw new TempCheckError("check-failed");
  for (const line of complete(await dep.runCommand(tool("ps"), ["-axww", "-o", "pid=,command="], LIST_LIMIT)).split("\n")) {
    const match = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (!match || Number(match[1]) === process.pid) continue;
    const named = all.some(name => {
      for (let at = match[2].indexOf(name); at >= 0; at = match[2].indexOf(name, at + 1))
        if (!/[\w.-]/.test(match[2][at + name.length] ?? "")) return true;
      return false;
    });
    if (named) reasons.add("process", `${basename(match[2].split(" ")[0])} (${match[1]})`);
  }
  return reasons;
}

/** Only a socket that is there now, outside the folder, is somebody else's. A relative path says
 * nothing: the process may have left the directory it was bound in. Nor does one that leads nowhere,
 * such as a link to the folder's name before it was moved aside. The file itself is compared as well:
 * one directory can have several names that realpath keeps, as /System/Volumes/Data does on macOS. */
async function socketElsewhere(path: string, within: (path: string) => boolean, sockets: readonly TempSocket[]): Promise<boolean> {
  if (!isAbsolute(path)) return false;
  try {
    const actual = await realpath(path);
    const found = await stat(actual, { bigint: true });
    return !within(actual) && found.isSocket() && !sockets.some(socket => socket.id === fileId(found));
  } catch { return false; }
}

const fileId = (stat: Pick<BigIntStats, "dev" | "ino">) => `${stat.dev}:${stat.ino}`;
export interface TempSocket { name: string; /** Device and inode. */ id: string }

export interface TempWalk {
  reasons: TempReasons;
  bytes: number;
  /** Every entry below the folder with its identity, size and times. The folder itself is left
   * out: renaming it changes its own ctime and nothing else. */
  digest: string;
  /** Paths relative to the folder ("" is the folder). */
  dotGit: { parent: string; path: string; kind: "directory" | "file" | "link" | "special" }[];
  gitDirectories: string[];
  /** Pipes and devices: whoever opens one may wait forever. */
  special: string[];
  sockets: TempSocket[];
  /** Newest creation time in ms, or null when the file system does not record one. */
  newest: number | null;
}

/** One pass over everything below `folder`, never through a link. The change time of the paths in
 * `marked` is left out of the digest: setting a read mark (temp-reclaim-use.ts) changes it. */
export async function walkFolder(dep: TempInspectDependencies, folder: string, uid: number, marked: ReadonlySet<string> = new Set()): Promise<TempWalk> {
  const root = await lstat(folder, { bigint: true });
  if (!root.isDirectory()) throw new TempCheckError("check-failed");
  const deadline = dep.now() + dep.walkTimeoutMs;
  const reasons = new TempReasons();
  const hash = createHash("sha256");
  const linked = new Set<string>();
  const result: TempWalk = { reasons, bytes: 0, digest: "", dotGit: [], gitDirectories: [], special: [], sockets: [], newest: 0 };
  let blocks = root.blocks;
  const pending = [""];
  while (pending.length) {
    if (dep.now() > deadline) throw new TempCheckError("check-timeout");
    const parent = pending.pop()!;
    const names = (await readdir(join(folder, parent))).sort();
    const lower = new Set(names.map(name => name.toLowerCase()));
    if (["head", "objects", "refs"].every(name => lower.has(name))) result.gitDirectories.push(parent);
    const children: string[] = [];
    for (let at = 0; at < names.length; at += 64) {
      const batch = names.slice(at, at + 64);
      const stats: BigIntStats[] = await Promise.all(batch.map(name => lstat(join(folder, parent, name), { bigint: true })));
      stats.forEach((stat, index) => {
        const path = join(parent, batch[index]);
        hash.update(JSON.stringify([path, ...[stat.dev, stat.ino, stat.mode, stat.size, stat.mtimeNs, marked.has(path) ? "marked" : stat.ctimeNs].map(String)]));
        if (stat.uid !== BigInt(uid)) reasons.add("owner", path);
        if (stat.dev !== root.dev) reasons.add("mount", path);
        if (stat.birthtimeNs <= 0n) result.newest = null;
        else if (result.newest !== null) result.newest = Math.max(result.newest, Number(stat.birthtimeNs / 1_000_000n));
        const inode = fileId(stat);
        if (stat.isDirectory() || stat.nlink < 2n || !linked.has(inode)) blocks += stat.blocks;
        if (!stat.isDirectory() && stat.nlink > 1n) linked.add(inode);
        if (stat.isSocket()) result.sockets.push({ name: batch[index], id: inode });
        else if (!stat.isFile() && !stat.isDirectory() && !stat.isSymbolicLink()) result.special.push(path);
        // On a file system that ignores case, Git opens ".GIT" as a repository too.
        if (batch[index].toLowerCase() === ".git")
          result.dotGit.push({ parent, path, kind: kindOfStats(stat) });
        // A mounted volume is already a reason to stay; do not read through it.
        if (stat.isDirectory() && stat.dev === root.dev) children.push(path);
      });
    }
    pending.push(...children.reverse());
  }
  result.bytes = Number(blocks * 512n);
  result.digest = hash.digest("hex");
  return result;
}

/** Settings that cannot make the commands below run a program or read another repository. Anything
 * else keeps the folder, so a setting a later Git adds is never trusted by accident. */
const ALLOWED_KEYS: Record<string, readonly string[] | true> = {
  // hookspath and fsmonitor are overridden on every call. worktree is checked where it is used.
  core: ["repositoryformatversion", "filemode", "bare", "logallrefupdates", "ignorecase", "precomposeunicode", "symlinks", "autocrlf",
    "eol", "safecrlf", "sparsecheckout", "sparsecheckoutcone", "untrackedcache", "preloadindex", "commitgraph", "multipackindex",
    "longpaths", "quotepath", "hookspath", "fsmonitor", "worktree"],
  extensions: ["objectformat", "refstorage", "partialclone", "worktreeconfig"],
  remote: ["url", "fetch", "tagopt", "prune", "prunetags", "mirror", "promisor", "partialclonefilter", "gh-resolved", "pushdefault"],
  submodule: ["url", "active", "update", "branch", "ignore", "fetchrecursesubmodules"],
  commit: ["gpgsign"], tag: ["gpgsign"], lfs: ["repositoryformatversion"],
  user: true, branch: true, init: true, pull: true, push: true, fetch: true, rebase: true, gc: true, maintenance: true,
  advice: true, color: true, alias: true,
};
type Setting = { section: string; name: string; key: string; value: string };
export const allowedSetting = ({ section, key }: Setting) => ALLOWED_KEYS[section] === true ||
  (Object.hasOwn(ALLOWED_KEYS, section) && (ALLOWED_KEYS[section] as readonly string[]).includes(key));

/** Files Git reads through a link; following one would judge a repository somewhere else. */
export const GIT_FILES = ["HEAD", "objects", "refs", "config", "config.worktree", "commondir", "gitdir", "index", "packed-refs"];
/** An operation stopped halfway keeps work outside every branch, status and stash. */
const UNFINISHED = ["rebase-merge", "rebase-apply", "MERGE_HEAD", "MERGE_AUTOSTASH", "CHERRY_PICK_HEAD", "REVERT_HEAD", "BISECT_LOG", "sequencer"];
/** Those of them that are refs, and so not files in every repository. */
const UNFINISHED_REFS = ["MERGE_AUTOSTASH", "CHERRY_PICK_HEAD", "REVERT_HEAD"];

type Repository = {
  /** Absolute repository directory and its path inside the folder. */
  directory: string; path: string;
  settings: Setting[];
  /** Checkouts of it inside the folder, with the directory holding each one's HEAD and index. */
  checkouts: { directory: string; path: string }[];
  linkedDirectories: string[];
};
export type NoRemoteRepository = TempOwner["noRemoteRepositories"]["items"][number];
export interface GitFindings {
  reasons: TempReasons;
  noRemote: { directory: string; repository: NoRemoteRepository }[];
}

type Kind = "link" | "directory" | "file" | "special";
function kindOfStats(stat: Pick<BigIntStats, "isSymbolicLink" | "isDirectory" | "isFile">): Kind {
  return stat.isSymbolicLink() ? "link" : stat.isDirectory() ? "directory" : stat.isFile() ? "file" : "special";
}
export async function kindOf(path: string): Promise<Kind | "missing"> {
  try { return kindOfStats(await lstat(path)); }
  catch (error) {
    if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return "missing";
    throw error;
  }
}

export function createGitReader(dep: TempInspectDependencies, folder: string) {
  const clean = Object.fromEntries(Object.keys(process.env).filter(key => key.startsWith("GIT_")).map(key => [key, undefined]));
  const env = { ...clean, LC_ALL: "C", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0",
    // Never answer for a repository above the folder, such as a home directory kept in Git.
    GIT_CEILING_DIRECTORIES: dirname(folder) };
  const limits = { timeoutMs: 60_000, maxOutputBytes: 64 * 1024 * 1024 };

  /** Settings of one file, read as a plain file: outside any repository and without includes. */
  async function settings(file: string): Promise<Setting[]> {
    const text = complete(await dep.runCommand("git", ["config", "--file", file, "--no-includes", "--null", "--list"], { ...limits, cwd: "/", env }));
    return text.split("\0").filter(Boolean).map(entry => {
      const end = entry.indexOf("\n");
      const full = end < 0 ? entry : entry.slice(0, end);
      const first = full.indexOf("."), last = full.lastIndexOf(".");
      return { section: full.slice(0, first), name: first === last ? "" : full.slice(first + 1, last), key: full.slice(last + 1), value: end < 0 ? "true" : entry.slice(end + 1) };
    });
  }

  /**
   * Runs one of config, rev-parse, rev-list, for-each-ref, ls-files and status, on exactly this
   * repository. Others are off limits: `git log`, for one, runs a program the repository names.
   */
  function git(directory: string, checkout: string | null, args: readonly string[], stdin?: string): Promise<ExecResult> {
    return dep.runCommand("git", ["--git-dir=" + directory, ...(checkout === null ? [] : ["--work-tree=" + checkout]),
      "--no-optional-locks", "--no-replace-objects", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null",
      "-c", "core.untrackedCache=false", "-c", "protocol.allow=never", ...args], { ...limits, cwd: checkout ?? directory, env, stdin });
  }
  const read = async (...args: Parameters<typeof git>) => complete(await git(...args));
  /** Null for the "no such revision" answer; every other failure is an error. */
  async function revision(directory: string, name: string): Promise<string | null> {
    const result = await git(directory, null, ["rev-parse", "--verify", "--quiet", name]);
    if (result.code === 1 && !result.spawnError && !result.timedOut && !result.stderr.trim()) return null;
    return complete(result).trim();
  }
  return { settings, read, revision };
}
type GitReader = ReturnType<typeof createGitReader>;

/** The text of a small regular file. A pipe under that name would never finish being read. */
export async function readPlainFile(path: string): Promise<string> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const { size, isFile } = await handle.stat().then(stat => ({ size: stat.size, isFile: stat.isFile() }));
    if (!isFile || size > 1024 * 1024) throw new TempCheckError("check-failed");
    return await handle.readFile("utf8");
  } finally { await handle.close(); }
}
const lines = (text: string) => text.split("\n").filter(Boolean);
/** "gitdir: <path>" of a .git file, or the path in a commondir or gitdir file, made absolute. */
export async function pointer(file: string, prefix = ""): Promise<string | null> {
  const text = (await readPlainFile(file)).replace(/[\r\n]+$/, "");
  if (!text.startsWith(prefix) || text.length === prefix.length || text.includes("\n") || text.includes("\0")) return null;
  return resolve(dirname(file), text.slice(prefix.length));
}
const real = (path: string) => realpath(path).catch(() => null);

/** The remotes whose copy survives this folder. */
async function acceptedRemotes(repository: Repository, doomed: string): Promise<{ any: boolean; accepted: string[]; refused: string[] }> {
  const urls = new Map<string, string[]>();
  const fetches = new Map<string, string[]>();
  for (const { section, name, key, value } of repository.settings) {
    if (section !== "remote" || key === "pushdefault") continue;
    urls.set(name, urls.get(name) ?? []);
    if (key === "url") urls.get(name)!.push(value);
    if (key === "fetch") fetches.set(name, [...fetches.get(name) ?? [], value]);
  }
  const survives = async (url: string): Promise<boolean> => {
    let path = url;
    if (/^file:\/\//i.test(url)) { try { path = fileURLToPath(url); } catch { return false; } }
    else if (/^(?:https?|ssh|git|git\+ssh|ssh\+git):\/\//i.test(url)) return true;
    else if (url.includes("::") || url.includes("://")) return false;
    else if (/^[^/]+:/.test(url)) return true; // host:path
    const base = repository.checkouts[0]?.path ?? repository.directory;
    // It must be there now and be a repository. Every team's temporary folder is as good as gone.
    for (const candidate of [path, join(path, ".git"), path + ".git"].map(item => resolve(base, item))) {
      const found = await real(candidate);
      if (found && await kindOf(join(found, "HEAD")) === "file" && await kindOf(join(found, "objects")) === "directory") return !inside(found, doomed);
    }
    return false;
  };
  const accepted: string[] = [], refused: string[] = [];
  for (const [name, list] of urls) {
    const keep = list.length > 0 && (await Promise.all(list.map(survives))).every(Boolean);
    for (const spec of fetches.get(name) ?? []) {
      const target = /^\+?[^:^]+:(refs\/.+)$/.exec(spec)?.[1];
      if (target) (keep && target.startsWith("refs/remotes/") ? accepted : refused).push(target);
    }
  }
  return { any: urls.size > 0, accepted, refused };
}
function matchesRef(pattern: string, ref: string): boolean {
  const star = pattern.indexOf("*");
  return star < 0 ? pattern === ref : ref.length >= pattern.length - 1 && ref.startsWith(pattern.slice(0, star)) && ref.endsWith(pattern.slice(star + 1));
}

/** Work in the folder's repositories that exists nowhere else. */
export async function inspectRepositories(dep: TempInspectDependencies, folder: string, walk: Pick<TempWalk, "dotGit" | "gitDirectories" | "special">): Promise<GitFindings> {
  const reasons = new TempReasons();
  const findings: GitFindings = { reasons, noRemote: [] };
  const git = createGitReader(dep, folder);
  const shown = (path: string) => relative(folder, path) || ".";
  const unknown = (path: string) => reasons.add("git-unknown", shown(path));
  const attempt = async (path: string, check: () => Promise<void>) => {
    try { await check(); }
    catch (error) { if (error instanceof TempCheckError && error.code === "check-timeout") reasons.add("check-timeout"); else unknown(path); }
  };

  const repositories = new Map<string, Repository>();
  for (const path of walk.gitDirectories) {
    const directory = join(folder, path);
    // A repository's own parts are not repositories, but its submodules' are, under modules/.
    repositories.set(directory, { directory, path, settings: [], checkouts: [], linkedDirectories: [] });
  }
  let links = false;
  for (const repository of repositories.values()) await attempt(repository.directory, async () => {
    const worktrees = join(repository.directory, "worktrees");
    const kind = await kindOf(worktrees);
    if (kind !== "missing" && kind !== "directory") throw new TempCheckError("check-failed");
    if (kind === "directory") for (const name of await readdir(worktrees)) repository.linkedDirectories.push(join(worktrees, name));
    for (const directory of [repository.directory, ...repository.linkedDirectories]) {
      if (await kindOf(directory) !== "directory") throw new TempCheckError("check-failed");
      for (const name of GIT_FILES) if (await kindOf(join(directory, name)) === "link") { links = true; unknown(directory); }
    }
    if (walk.special.some(path => inside(join(folder, path), repository.directory))) return unknown(repository.directory);
    // Git reads the settings, refs and objects of the directory a commondir file names instead of
    // this one's. It writes that file for linked worktrees only, and there it names this directory.
    if (await kindOf(join(repository.directory, "commondir")) !== "missing") return unknown(repository.directory);
    for (const directory of repository.linkedDirectories) {
      const common = await pointer(join(directory, "commondir"));
      if (!common || await real(common) !== repository.directory) return unknown(repository.directory);
    }
  });

  // Which checkout belongs to which repository, from the files themselves and never by asking Git.
  for (const { parent, path, kind } of walk.dotGit) await attempt(join(folder, parent), async () => {
    const checkout = join(folder, parent), entry = join(folder, path);
    if (kind === "link") { links = true; return unknown(checkout); }
    if (kind === "special") return unknown(checkout);
    if (kind === "directory") {
      const repository = repositories.get(entry);
      // Whatever core.bare says, this is a checkout: Git asked without one would miss its changes.
      if (repository) repository.checkouts.push({ directory: entry, path: checkout }); else unknown(checkout);
      return;
    }
    const target = await pointer(entry, "gitdir: ");
    const directory = target && await real(target);
    if (!directory) return unknown(checkout);
    if (!inside(directory, folder)) return reasons.add("git-linked-worktree", shown(checkout));
    let common: string | null = directory;
    if (await kindOf(join(directory, "commondir")) !== "missing") {
      const shared = await pointer(join(directory, "commondir"));
      common = shared && await real(shared);
      if (!common) return unknown(checkout);
      if (!inside(common, folder)) return reasons.add("git-linked-worktree", shown(checkout));
      const back = await pointer(join(directory, "gitdir"));
      if (!back || await real(back) !== await real(entry)) return unknown(checkout);
    }
    const repository = repositories.get(common);
    // Only these directories' settings are read below, and Git also reads those of the one named here.
    if (!repository || (directory !== repository.directory && !repository.linkedDirectories.includes(directory))) return unknown(checkout);
    repository.checkouts.push({ directory, path: checkout });
  });

  // Read every repository's settings before running anything in one of them: asking a repository can
  // make Git run a filter that only its submodule's settings name.
  for (const repository of repositories.values()) await attempt(repository.directory, async () => {
    for (const directory of [repository.directory, ...repository.linkedDirectories]) for (const name of ["config", "config.worktree"]) {
      const file = join(directory, name);
      const kind = await kindOf(file);
      if (kind === "missing" && (name !== "config" || directory !== repository.directory)) continue;
      if (kind !== "file") throw new TempCheckError("check-failed");
      repository.settings.push(...await git.settings(file));
    }
    if (!repository.settings.every(allowedSetting)) return unknown(repository.directory);
    for (const { value } of repository.settings.filter(item => item.section === "core" && item.key === "worktree")) {
      // Only a submodule may name its checkout, and that checkout must name it back.
      const path = await real(resolve(repository.directory, value));
      if (!path || !inside(path, folder) || !repository.checkouts.some(checkout => checkout.path === path)) return unknown(repository.directory);
    }
    const bare = repository.settings.filter(item => item.section === "core" && item.key === "bare").at(-1)?.value === "true";
    // An index without a checkout belongs to one kept somewhere else.
    if (!repository.checkouts.length && (!bare || await kindOf(join(repository.directory, "index")) !== "missing")) return unknown(repository.directory);
    // A worktree registered here may be outside the folder and would lose its repository.
    for (const directory of repository.linkedDirectories) {
      const back = await pointer(join(directory, "gitdir"));
      if (!back) return unknown(repository.directory);
      if (inside(await real(back) ?? back, folder)) continue;
      const kind = await kindOf(back);
      // A copied repository still lists the original's worktrees; those name the original instead.
      const claims = kind === "file" ? await pointer(back, "gitdir: ") : null;
      if (await kindOf(join(directory, "locked")) !== "missing" || (kind !== "missing" && (!claims || await real(claims) === directory)))
        reasons.add("git-linked-worktree", shown(repository.directory));
    }
  });
  // One untrusted repository is enough: asking any other could still reach it.
  if (links || reasons.has("git-unknown") || reasons.has("git-linked-worktree") || reasons.has("check-timeout")) return findings;

  const heads = new Map([...repositories.values()].flatMap(repository => repository.checkouts.map(checkout => [checkout.path, checkout.directory] as const)));
  for (const repository of repositories.values()) await attempt(repository.directory, async () => {
    const { directory } = repository;
    // Only for people to read: its own checkout's name, not that of a linked worktree found first.
    const name = shown(repository.checkouts.find(checkout => checkout.directory === directory)?.path ?? directory);
    for (const holder of [directory, ...repository.linkedDirectories]) for (const marker of UNFINISHED)
      if (await kindOf(join(holder, marker)) !== "missing") reasons.add("git-uncommitted", name);
    if (repository.settings.some(item => item.section === "extensions" && item.key === "refstorage" && item.value !== "files"))
      for (const holder of [directory, ...repository.linkedDirectories]) for (const marker of UNFINISHED_REFS)
        if (await git.revision(holder, marker) !== null) reasons.add("git-uncommitted", name);
    // Not a file check: packed refs and reftable keep the stash elsewhere.
    if (await git.revision(directory, "refs/stash") !== null) reasons.add("git-stash", name);
    for (const checkout of repository.checkouts) if (await changedCheckout(git, checkout, heads)) reasons.add("git-uncommitted", shown(checkout.path));

    const remotes = await acceptedRemotes(repository, dirname(folder));
    if (!remotes.any) {
      const commits = Number((await git.read(directory, null, ["rev-list", "--count", "--all"])).trim());
      if (!Number.isSafeInteger(commits)) throw new TempCheckError("check-failed");
      if (!commits) return;
      const time = Number((await git.read(directory, null, ["rev-list", "--timestamp", "--max-count=1", "--all"])).split(" ")[0]);
      reasons.add("git-no-remote", name);
      findings.noRemote.push({ directory, repository: { path: name, commits, lastCommitAt: time > 0 && time < 8e12 ? new Date(time * 1000).toISOString() : null } });
      return;
    }
    const exclude: string[] = [];
    for (const line of lines(await git.read(directory, null, ["for-each-ref", "--format=%(objectname) %(refname)"]))) {
      const at = line.indexOf(" "), ref = line.slice(at + 1);
      if (remotes.accepted.some(pattern => matchesRef(pattern, ref)) && !remotes.refused.some(pattern => matchesRef(pattern, ref))) exclude.push("^" + line.slice(0, at));
    }
    if ((await git.read(directory, null, ["rev-list", "--max-count=1", "--all", "--stdin"], exclude.join("\n") + "\n")).trim()) reasons.add("git-unpushed", name);
  });
  findings.noRemote.sort((a, b) => a.repository.path < b.repository.path ? -1 : 1);
  return findings;
}

async function changedCheckout(git: GitReader, checkout: Repository["checkouts"][number], heads: ReadonlyMap<string, string>): Promise<boolean> {
  const { directory, path } = checkout;
  // Submodules are left out, because looking into one runs its filters; each is checked by itself.
  if (await git.read(directory, path, ["status", "--porcelain", "-z", "--untracked-files=all", "--ignore-submodules=all"])) return true;
  // assume-unchanged and skip-worktree hide changes from status.
  const flagged = await git.read(directory, path, ["ls-files", "-v", "-z"]);
  if (flagged.split("\0").filter(Boolean).some(entry => !/^[A-Z] /.test(entry) || entry.startsWith("S "))) return true;
  const staged = await git.read(directory, path, ["ls-files", "--stage", "-z"]);
  for (const entry of staged.split("\0").filter(item => item.startsWith("160000 "))) {
    const [, commit, name] = /^160000 ([0-9a-f]+) \d\t([\s\S]+)$/.exec(entry) ?? [];
    if (!commit) throw new TempCheckError("check-failed");
    if (await git.revision(directory, "HEAD:" + name) !== commit) return true;
    const submodule = heads.get(join(path, name));
    if (submodule && await git.revision(submodule, "HEAD") !== commit) return true;
  }
  return false;
}

/**
 * Stands for exactly the repositories without a remote and every commit they reach. The folder may
 * have been renamed since they were found, so they are addressed by their path inside it. A HEAD is
 * not among the refs, and Git is asked for it: not every repository keeps it in the HEAD file.
 */
export async function noRemoteToken(dep: TempInspectDependencies, folder: string, key: readonly string[], found: readonly string[]): Promise<string> {
  const git = createGitReader(dep, folder);
  const parts: unknown[] = [];
  for (const path of [...found].sort()) {
    const directory = join(folder, path);
    const heads = [["", await git.revision(directory, "HEAD")]];
    if (await kindOf(join(directory, "worktrees")) === "directory")
      for (const name of (await readdir(join(directory, "worktrees"))).sort()) heads.push([name, await git.revision(join(directory, "worktrees", name), "HEAD")]);
    parts.push([path, await git.read(directory, null, ["for-each-ref"]), await git.read(directory, null, ["rev-list", "--count", "--all"]), heads]);
  }
  return createHash("sha256").update(JSON.stringify(["atrium-team-tmp-no-remote", 1, ...key, parts])).digest("hex");
}

export const shownRepositories = (found: GitFindings["noRemote"]): TempOwner["noRemoteRepositories"] =>
  ({ total: found.length, items: found.slice(0, MAX_TEMP_REPOSITORIES).map(item => item.repository) });
