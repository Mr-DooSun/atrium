// Empty folders of daemons that are gone: a test's or a measurement's daemon with a home of its own
// whose Atrium kept its teams' folders here (up to 0.52.0 all of them did). No daemon looks after them.
//
// Only an empty folder goes, with rmdir, which refuses any other. The home must be gone for certain:
// its parent directory is there and lists other entries, so it is not on a disk that is not mounted, or
// it was itself in a team's folder here. A home can also be away for a moment, so nothing goes before a
// day has passed without a change.
import { constants } from "node:fs";
import { lstat, open, readdir, rmdir, unlink } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { directoryState, rootState, TempOwnerSchema, teamTempPaths, type TempBase, type TempOwner, type TempPaths } from "./temp-folder";
import { findProcesses, inside, type TempInspectDependencies } from "./temp-inspect";
import type { createRunners } from "./temp-runner";

const SETTLED_MS = 24 * 60 * 60_000;
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";
/** Where disks are mounted: a home right here is a disk that is not connected. */
const MOUNTS = new Set(["/", "/Volumes", "/mnt", "/media", "/run/media", "/net", "/home"]);

/** `root` holds the teams' folders. A home that was in one of them is on this disk for certain, also
 * when the directories around it went with it. */
export async function homeGone(home: string, root: string): Promise<boolean> {
  const parent = dirname(home);
  if (!isAbsolute(home) || MOUNTS.has(parent)) return false;
  try { await lstat(home); return false; } catch (error) { if (!missing(error)) return false; }
  if (inside(home, root)) return true;
  // An empty one may be where a disk is mounted at other times.
  try { return (await lstat(parent)).isDirectory() && (await readdir(parent)).length > 0; } catch { return false; }
}

async function readOwner(file: string): Promise<TempOwner | null> {
  try {
    const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try { return (await handle.stat()).isFile() ? TempOwnerSchema.parse(JSON.parse(await handle.readFile("utf8"))) : null; }
    finally { await handle.close(); }
  } catch { return null; }
}

/** Returns how many were removed. `home` is this daemon's own, whose folders the cleaner looks after. */
export async function reclaimOrphans(base: TempBase, home: string, dep: TempInspectDependencies, running: ReturnType<typeof createRunners>["running"]): Promise<number> {
  if (await rootState(base) !== "directory") return 0;
  const { root } = teamTempPaths(base.path, "", "");
  const settled = async (path: string) => {
    const stat = await lstat(path);
    return dep.now() - Math.max(stat.mtimeMs, stat.ctimeMs) >= SETTLED_MS;
  };
  /** The team's folder around a home may be aside right now, for a cleanup, and come back. */
  async function moving(path: string): Promise<boolean> {
    if (!inside(path, root)) return false;
    const around = join(root, relative(root, path).split(sep)[0]);
    if (await directoryState(around + ".del", base.uid) !== "missing") return true;
    if (await directoryState(around + ".json", base.uid) === "missing") return false;
    const owner = await readOwner(around + ".json");
    return !owner || owner.state === "checking" || owner.state === "deleting" || await running(owner.runner);
  }
  // Asked again after the look at the folder around it: that one may have come back in between.
  const gone = async (path: string) => await homeGone(path, root) && !await moving(path) && await homeGone(path, root);
  /** Read anew each time: another daemon may be doing the same. */
  async function orphan(file: string): Promise<TempPaths & { home: string } | null> {
    const owner = await readOwner(join(root, file));
    if (!owner || owner.home === home) return null;
    const at = teamTempPaths(base.path, owner.hostId, owner.teamId);
    if (at.owner !== join(root, file) || !await gone(owner.home) || await running(owner.runner) || !await settled(at.owner)) return null;
    // Without a folder only the file is left, as after a removal that stopped halfway.
    const state = await directoryState(at.folder, base.uid);
    if (await directoryState(at.trash, base.uid) !== "missing" || (state !== "missing" && (state !== "directory" || (await readdir(at.folder)).length || !await settled(at.folder)))) return null;
    return { ...at, home: owner.home };
  }
  const found = new Map<string, { folder: string; home: string }>();
  for (const file of await readdir(root)) if (/^[0-9a-f]{12}\.json$/.test(file)) {
    const at = await orphan(file).catch(() => null);
    if (at) found.set(file, at);
  }
  /** Without those a process uses. The list of processes takes a while, so it is asked for many at once. */
  async function unused(files: string[]): Promise<string[]> {
    const there: string[] = [];
    for (const file of files) if (await directoryState(found.get(file)!.folder, base.uid) === "directory") there.push(file);
    if (!there.length) return files;
    const names = there.map(file => found.get(file)!.folder);
    const reasons = await findProcesses(dep, names[0], names.flatMap(name => [name, ...base.aliases.map(alias => join(alias, relative(base.path, name)))]), []);
    if (!reasons.codes.length) return files;
    if (files.length === 1) return [];
    const half = Math.ceil(files.length / 2);
    return [...await unused(files.slice(0, half)), ...await unused(files.slice(half))];
  }
  let removed = 0;
  for (const file of await unused([...found.keys()])) {
    try {
      const home = found.get(file)!.home, at = await orphan(file);
      if (!at) continue;
      await rmdir(at.folder).catch(error => { if (!missing(error)) throw error; });
      // With its file, a daemon that is back after all makes the folder again.
      if (!await gone(home)) continue;
      for (const path of [at.reclaimed, at.owner]) await unlink(path).catch(error => { if (!missing(error)) throw error; });
      removed++;
    } catch { /* Not empty any more, or not ours to remove: it stays. */ }
  }
  return removed;
}
