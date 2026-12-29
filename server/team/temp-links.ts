// What has to stay with the repositories that keep an ended team's folder, so that the rest can go.
//
// Kept is every group of repositories with work that exists nowhere else (temp-inspect.ts), with its
// whole checkouts, and whatever those lead to inside the folder: a symbolic link, the objects of
// another repository, a remote or any other path in the settings. That is followed until nothing new
// turns up. A link elsewhere that leads to something kept stays as well. All of it is worked out from
// files as they are, before anything moves; a doubt means no plan, and then the whole folder stays.
import { lstat, readdir, readlink, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { MAX_TEMP_REPOSITORIES, TEMP_KEPT_LINKED } from "../../shared/team/temp-rpc";
import { disposableRoots } from "./temp-disposable";
import { borrowedObjects, type GitFindings, type Repository, type TempWalk } from "./temp-inspect";
import type { TempOwner } from "./temp-folder";

export interface TempPlan {
  /** Paths relative to the folder, none inside another. Together with their parents, and what proves a
   * test run around them to be one, they are all that stays. */
  keep: { path: string; reasons: string[] }[];
  /** The rest, each as high up as possible. */
  remove: string[];
}

/** Both are plain absolute paths here, and there can be very many of them. */
const inside = (path: string, directory: string) => path === directory || path.startsWith(directory + sep);

/** Follows paths one step at a time, so that every link on the way is known, not only the end. */
function createFollower(folder: string) {
  const known = new Map<string, Promise<string | false | null>>();
  /** What a link says, false for anything else, null for nothing there. */
  const look = (path: string) => {
    let answer = known.get(path);
    if (!answer) known.set(path, answer = (async () => {
      try { return (await lstat(path)).isSymbolicLink() ? await readlink(path) : false; }
      catch (error) { if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return null; throw error; }
    })());
    return answer;
  };
  const identities = new Map<string, Promise<string>>();
  const identity = (path: string) => {
    let answer = identities.get(path);
    if (!answer) identities.set(path, answer = lstat(path, { bigint: true }).then(stat => `${stat.dev}:${stat.ino}`));
    return answer;
  };
  /** The same place under the folder's own name: it can have others that no link accounts for, such as
   * /System/Volumes/Data/… or another spelling where case does not matter. Null outside the folder. */
  async function here(path: string): Promise<string | null> {
    const actual = await realpath(dirname(path));
    for (let at = actual; ; at = dirname(at)) {
      if (at === folder || await identity(at) === await identity(folder)) return join(folder, relative(at, actual), basename(path));
      if (at === dirname(at)) return null;
    }
  }
  /** The links on the way to an absolute path and where it ends; no end when it leads nowhere. */
  async function steps(path: string): Promise<{ links: string[]; end: string | null }> {
    const links: string[] = [];
    let at: string = sep, rest = path.split(sep).filter(Boolean);
    while (rest.length) {
      const [name, ...after] = rest;
      rest = after;
      if (name === ".") continue;
      if (name === "..") { at = dirname(at); continue; }
      const next = join(at, name), target = await look(next);
      if (target === null) return { links, end: null };
      if (target === false) { at = next; continue; }
      links.push(next);
      if (links.length > 40) return { links, end: null }; // As the system does: a loop.
      if (target.startsWith(sep)) at = sep;
      rest = [...target.split(sep).filter(Boolean), ...rest];
    }
    return { links, end: at };
  }
  /** Those of them that are in the folder. The folder itself as an end is everything. */
  return async function follow(path: string): Promise<string[]> {
    const { links, end } = await steps(path);
    const found = await Promise.all(links.map(here));
    if (end !== null) found.push(await identity(end) === await identity(folder) ? folder : await here(await realpath(end)));
    return found.filter(item => item !== null);
  };
}

/** Settings that are only text for people. Every other value may name a place. */
const TEXT = new Set(["user", "color", "advice"]);
/** Every path a repository's settings and object store may mean, whatever Git would make of it. */
async function named(repository: Repository): Promise<string[]> {
  const bases = [repository.directory, ...repository.checkouts.map(checkout => checkout.path)];
  const found: string[] = [];
  for (const { section, name, value } of repository.settings) {
    if (TEXT.has(section)) continue;
    // url.<base>.insteadOf and the like carry a path in the name.
    for (const text of [name, value]) for (const part of new Set([text, ...text.split(/[\s"'`=;|&()<>,]+/)])) {
      const path = part.replace(/^file:\/\/(?:localhost(?=\/))?/i, "").replace(/^~(?=\/)/, homedir());
      if (!path || path.includes("\0")) continue;
      let decoded = path;
      try { decoded = decodeURIComponent(path); } catch { /* Not a URL then. */ }
      for (const item of new Set([path, path + ".git", decoded])) for (const base of bases) found.push(resolve(base, item));
    }
  }
  return [...found, ...await borrowedObjects(repository)];
}

/** Null when what belongs together cannot be told, or everything does. */
export async function planKept(folder: string, walk: TempWalk, findings: GitFindings): Promise<TempPlan | null> {
  const waiting = findings.groups.filter(group => group.found.length);
  if (findings.unresolved || !waiting.length) return null;
  const follow = createFollower(folder);
  const kept = new Set<string>();
  const covered = (path: string) => { for (let at = path; ; at = dirname(at)) { if (kept.has(at)) return true; if (at === folder || !inside(at, folder)) return false; } };
  const pending = waiting.flatMap(group => group.paths);
  const seen = new Set<GitFindings["groups"][number]>();
  const links = walk.links.map(path => join(folder, path));
  while (pending.length) {
    const path = pending.pop()!;
    if (covered(path)) continue;
    if (path === folder) return null;
    kept.add(path);
    // Part of a repository or checkout is no use without the rest of its group.
    for (const group of findings.groups) if (!seen.has(group) && group.paths.some(item => inside(item, path) || inside(path, item))) {
      seen.add(group);
      pending.push(...group.paths);
      for (const repository of group.repositories) for (const item of await named(repository)) pending.push(...await follow(item));
    }
    for (const link of links) if (inside(link, path)) pending.push(...await follow(link));
  }
  // Links that lead to something kept. One in a repository or a test run that goes, goes with it.
  const loose = links.filter(link => !covered(link) && !findings.groups.some(group => group.paths.some(path => inside(link, path))));
  const { uid } = await lstat(folder);
  const tests = await disposableRoots(folder, uid, walk.markers, loose.map(link => relative(folder, link)));
  for (const link of loose) if (!tests.has(relative(folder, link))) {
    if ((await follow(link)).some(item => item !== link && covered(item))) kept.add(link);
  }

  // What stays of a test run keeps the proof that it is one. Else it would be taken for work once
  // nothing leads to it any more. It is no work itself, so it is not listed.
  const proofs = new Set<string>();
  for (const { proof } of (await disposableRoots(folder, uid, walk.markers, [...kept].map(path => relative(folder, path)))).values())
    if (!covered(join(folder, proof))) proofs.add(join(folder, proof));
  for (const path of proofs) kept.add(path);

  const top = [...kept].filter(path => path !== folder && !covered(dirname(path))).sort();
  const parents = new Set<string>();
  for (const path of top) for (let at = dirname(path); !parents.has(at); at = dirname(at)) { parents.add(at); if (at === folder) break; }
  const remove: string[] = [];
  const own = new Set(top);
  const met = new Set<string>();
  for (const parent of parents) for (const name of await readdir(parent)) {
    const path = join(parent, name);
    if (own.has(path) || parents.has(path)) met.add(path); else remove.push(relative(folder, path));
  }
  // One that is not there under exactly this name would be deleted under its real one.
  if (![...top, ...parents].every(path => path === folder || met.has(path))) return null;
  const reasons = (path: string) => [...new Set(waiting.flatMap(group => group.found).filter(item => inside(item.path, path)).map(item => item.code as string))];
  const keep = top.filter(path => !proofs.has(path)).map(path => ({ path: relative(folder, path), reasons: reasons(path) }));
  return { remove: remove.sort(), keep: [...keep.filter(item => item.reasons.length), ...keep.filter(item => !item.reasons.length).map(item => ({ ...item, reasons: [TEMP_KEPT_LINKED] }))] };
}

export const shownKept = ({ keep }: TempPlan): NonNullable<TempOwner["kept"]> => ({ total: keep.length, items: keep.slice(0, MAX_TEMP_REPOSITORIES) });
