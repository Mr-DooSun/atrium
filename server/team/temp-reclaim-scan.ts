// What a running team's temporary folder holds that might be removed, and whether anything around it
// changed. One pass that reads names and times only.
import { createHash, type Hash } from "node:crypto";
import type { BigIntStats } from "node:fs";
import { lstat, readdir, readlink, realpath } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import { createGitReader, allowedSetting, GIT_FILES, inside, kindOf, pointer, TempCheckError, type TempInspectDependencies } from "./temp-inspect";
import { toolCacheNames, unproved } from "./temp-proof";

export type ReclaimKind = "uv-environment" | "npm-modules" | "python-cache" | "tool-cache";
/** By folder name. A kind can be added here together with its proof in temp-reclaim.ts. */
const KINDS = new Map<string, ReclaimKind>([[".venv", "uv-environment"], ["node_modules", "npm-modules"], ["__pycache__", "python-cache"],
  ...toolCacheNames.map(name => [name, "tool-cache"] as const)]);
export const isEnvironment = (kind: ReclaimKind) => kind === "uv-environment" || kind === "npm-modules";

/** Our own folder inside a team's temporary folder: what was moved aside, and package lists. */
export const ASIDE = ".atrium-reclaim";
/** Results of builds and tests always stay, with everything below them, whatever it is called. */
const CLOSED = new Set(["dist", "build", "out", "coverage", "test-results", "playwright-report", "target", ".next", ".git", ASIDE]);

export interface Candidate { kind: ReclaimKind; /** Inside the team's folder. */ path: string; dev: string; ino: string }
/** Files that belong together: a checkout, or a folder at the top that is none. */
export interface Group {
  path: string;
  checkout: boolean;
  candidates: Candidate[];
  /** Changes with every file: name, size, times and identity. */
  digest: string;
  /** The same without the times of folders, which our own removals change. */
  names: string;
}
export interface Scan { groups: Group[]; /** Links, and where each leads. */ links: { path: string; target: string }[] }

type Open = Omit<Group, "digest" | "names"> & { full: Hash; bare: Hash };

export async function scanFolder(dep: Pick<TempInspectDependencies, "now" | "walkTimeoutMs">, folder: string, uid: number): Promise<Scan> {
  const deadline = dep.now() + dep.walkTimeoutMs;
  const { dev } = await lstat(folder, { bigint: true });
  const groups: Open[] = [];
  const links: Scan["links"] = [];
  const pending: { path: string; group: Open | null }[] = [{ path: "", group: null }];
  while (pending.length) {
    if (dep.now() > deadline) throw new TempCheckError("check-timeout");
    const { path: parent, group: around } = pending.pop()!;
    const names = (await readdir(join(folder, parent)).catch((error: NodeJS.ErrnoException) => {
      // A running team deletes folders of its own meanwhile.
      if (error.code === "ENOENT" && parent) return [] as string[];
      throw error;
    })).sort();
    const checkout = names.some(name => name.toLowerCase() === ".git");
    // Our own files would show up in its Git status.
    if (!parent && checkout) unproved("the folder itself is a checkout");
    let group = around;
    if (parent && (checkout || !group)) {
      groups.push(group = { path: parent, checkout, candidates: [], full: createHash("sha256"), bare: createHash("sha256") });
      // Its own times tell of a file that came and went at its top.
      const own = await lstat(join(folder, parent), { bigint: true }).catch(() => null);
      if (own) note(group, "", own);
    }
    const children: typeof pending = [];
    for (let at = 0; at < names.length; at += 64) {
      const batch = names.slice(at, at + 64);
      const stats = await Promise.all(batch.map(name => lstat(join(folder, parent, name), { bigint: true }).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return null;
        throw error;
      })));
      for (const [index, stat] of stats.entries()) {
        const name = batch[index], path = join(parent, name);
        if (!stat) { group?.full.update(JSON.stringify([path, "gone"])); continue; }
        if (stat.isSymbolicLink()) for (const target of await leadsTo(join(folder, path))) links.push({ path, target });
        const kind = stat.isDirectory() ? KINDS.get(name) : undefined;
        if (kind) {
          // A name with a line break could not be shown in the notice as what it is.
          if (group && stat.uid === BigInt(uid) && stat.dev === dev && !/[\x00-\x1f\x7f]/.test(path)) group.candidates.push({ kind, path, dev: String(stat.dev), ino: String(stat.ino) });
          continue;
        }
        note(group, path, stat);
        if (stat.isDirectory() && stat.dev === dev && !CLOSED.has(name.toLowerCase())) children.push({ path, group });
      }
    }
    pending.push(...children.reverse());
  }
  return { links, groups: groups.map(({ full, bare, ...group }) => ({ ...group, digest: full.digest("hex"), names: bare.digest("hex") })) };
}
function note(group: Open | null, path: string, stat: BigIntStats): void {
  if (!group) return;
  const identity = [path, ...[stat.dev, stat.ino, stat.mode].map(String)];
  const times = [stat.size, stat.mtimeNs, stat.ctimeNs].map(String);
  group.full.update(JSON.stringify([...identity, ...times]));
  group.bare.update(JSON.stringify(stat.isDirectory() ? identity : [...identity, ...times]));
}

/** Where a link leads in the end, and the place it names itself: one to an environment's bin/python
 * ends at the interpreter, outside the environment. */
export async function leadsTo(path: string): Promise<string[]> {
  const end = await realpath(path).catch(() => null);
  const named = await readlink(path).then(async text => {
    const place = resolve(dirname(path), text);
    return join(await realpath(dirname(place)), basename(place));
  }).catch(() => null);
  return [...new Set([end, named])].filter(target => target !== null);
}

/** Links in a folder an agent works in, outside the team's temporary folder. Null when it is too
 * large to look through. */
export async function linksBelow(folder: string, limit = 200_000): Promise<Scan["links"] | null> {
  const links: Scan["links"] = [];
  const pending = [folder];
  let seen = 0;
  while (pending.length) {
    const parent = pending.pop()!;
    for (const entry of await readdir(parent, { withFileTypes: true })) {
      if (++seen > limit) return null;
      const path = join(parent, entry.name);
      if (entry.isSymbolicLink()) for (const target of await leadsTo(path)) links.push({ path, target });
      else if (entry.isDirectory() && !KINDS.has(entry.name) && !CLOSED.has(entry.name.toLowerCase())) pending.push(path);
    }
  }
  return links;
}

const spelled = (path: string) => path.normalize("NFC").toLowerCase();

/** Asks Git, for one checkout, which files it tracks. Only the index is read. */
async function trackedFiles(dep: TempInspectDependencies, folder: string, checkout: string): Promise<string[]> {
  const git = createGitReader(dep, folder);
  const entry = join(checkout, ".git");
  const kind = await kindOf(entry);
  const named = kind === "directory" ? entry : kind === "file" ? await pointer(entry, "gitdir: ") : null;
  const directory = named && await realpath(named);
  if (!directory) return unproved("unknown repository");
  let common = directory;
  if (await kindOf(join(directory, "commondir")) !== "missing") {
    const shared = kind === "file" ? await pointer(join(directory, "commondir")) : null;
    common = shared ? await realpath(shared) : unproved("unknown repository");
  }
  for (const place of new Set([directory, common])) for (const name of GIT_FILES)
    if (await kindOf(join(place, name)) === "link") unproved("unknown repository");
  // Read as plain files first: a setting can make Git run a program or read somewhere else.
  for (const place of new Set([directory, common])) for (const name of ["config", "config.worktree"]) {
    const file = join(place, name), found = await kindOf(file);
    if (found === "missing" && (name !== "config" || place !== common)) continue;
    if (found !== "file" || !(await git.settings(file)).every(allowedSetting)) unproved("unknown repository settings");
  }
  if (await kindOf(join(directory, "index")) !== "file") unproved("no index");
  return (await git.read(directory, checkout, ["ls-files", "-z"])).split("\0").filter(Boolean);
}

/** Answers for one check, asking Git once per checkout. */
export function createTracking(dep: TempInspectDependencies, folder: string, groups: readonly Pick<Group, "path" | "checkout">[]) {
  const answers = new Map<string, Promise<string[]>>();
  const files = (path: string) => {
    let answer = answers.get(path);
    if (!answer) answers.set(path, answer = trackedFiles(dep, folder, join(folder, path)));
    return answer;
  };
  /** Throws unless no checkout around `target` tracks anything in it. */
  async function tracksNone(target: string): Promise<typeof groups> {
    const around = groups.filter(group => group.checkout && inside(target, group.path)).sort((a, b) => b.path.length - a.path.length);
    for (const { path } of around) {
      const own = spelled(relative(path, target));
      if ((await files(path)).some(file => spelled(file) === own || spelled(file).startsWith(own + "/"))) unproved("holds tracked files");
    }
    return around;
  }
  /** The same and, for an environment, that the innermost one tracks the lock file beside it. */
  async function untracked(candidate: Pick<Candidate, "path" | "kind">): Promise<void> {
    const around = await tracksNone(candidate.path);
    if (!around.length && candidate.kind !== "python-cache") unproved("not in a checkout");
    if (!isEnvironment(candidate.kind)) return;
    const lock = candidate.kind === "uv-environment" ? "uv.lock" : "package-lock.json";
    if (!(await files(around[0].path)).includes(relative(around[0].path, join(dirname(candidate.path), lock)))) unproved("lock file not tracked");
    if (basename(candidate.path) !== (candidate.kind === "uv-environment" ? ".venv" : "node_modules")) unproved("unknown folder");
  }
  return Object.assign(untracked, { tracksNone });
}
