// Repositories a test run made and nobody works in: an ended team's folder is not kept for them.
//
// Only what the test run itself left behind counts, never how a repository looks, and it must name this
// very directory, so that it does not follow a copy, a clone or a restore into real work:
//   - Atrium's own tests and smoke runs mark the directory they make (scripts/lib/disposable.mjs) with
//     the inode and creation time it has;
//   - pytest keeps a link beside each test's directory that spells out where it made it, in a layout of
//     private directories (pytest-of-<user>/pytest-<n>/<test><k>). A name like that alone is not enough.
// Whether such a repository has anything to do with one elsewhere is for temp-inspect.ts to find out.
import { lstat, readlink } from "node:fs/promises";
import { userInfo } from "node:os";
import { dirname, join, sep } from "node:path";
import { z } from "zod";
import { readPlainFile } from "./temp-inspect";

export const DISPOSABLE_MARKER = ".atrium-disposable";
const MarkerSchema = z.object({ v: z.literal(1), ino: z.string().regex(/^\d+$/), born: z.string().regex(/^[1-9]\d*$/) });

async function marked(directory: string): Promise<boolean> {
  try {
    const marker = MarkerSchema.parse(JSON.parse(await readPlainFile(join(directory, DISPOSABLE_MARKER))));
    const stat = await lstat(directory, { bigint: true });
    return stat.isDirectory() && String(stat.ino) === marker.ino && String(stat.birthtimeNs) === marker.born;
  } catch { return false; }
}

const ownPrivate = async (path: string, uid: number) => {
  const stat = await lstat(path);
  return stat.isDirectory() && stat.uid === uid && (stat.mode & 0o777) === 0o700;
};
/** The link that proves it. pytest makes <test>0, <test>1, … and points <test>current at the newest by its full path. */
async function madeByPytest(folder: string, parent: string, name: string, uid: number): Promise<string | null> {
  try {
    for (let path = parent, levels = parent.split(sep).at(-1)!.startsWith("popen-") ? 3 : 2; levels > 0; levels--, path = dirname(path))
      if (!await ownPrivate(join(folder, path), uid)) return null;
    if (!await ownPrivate(join(folder, parent, name), uid)) return null;
  } catch { return null; }
  // A test's own name may end in digits too, so there can be several ways to split it.
  for (let at = name.length - 1; at > 0 && /\d/.test(name[at]); at--) {
    const target = await readlink(join(folder, parent, name.slice(0, at) + "current")).catch(() => null);
    const start = join(folder, parent, name.slice(0, at));
    const newest = target?.startsWith(start) ? target.slice(start.length) : "";
    if (/^\d+$/.test(newest) && Number(name.slice(at)) <= Number(newest)) return join(parent, name.slice(0, at) + "current");
  }
  return null;
}

export interface TestRun { /** Its directory. */ root: string; /** The file or link that says so. Without it, nobody could tell later. */ proof: string }
/**
 * For each path (relative to the folder) the directory of the test run it belongs to, the outermost if
 * there are several. `markers`: the directories that hold a marker file. The folder itself never counts.
 */
export async function disposableRoots(folder: string, uid: number, markers: readonly string[], paths: Iterable<string>): Promise<Map<string, TestRun>> {
  const roots = new Set<string>();
  for (const directory of markers) if (directory && await marked(join(folder, directory))) roots.add(directory);
  const users = new Set(["pytest-of-" + userInfo().username, "pytest-of-unknown"]);
  const tests = new Map<string, Promise<string | null>>();
  const found = new Map<string, TestRun>();
  for (const path of paths) {
    const parts = path.split(sep);
    for (let at = 1; at <= parts.length; at++) {
      const root = parts.slice(0, at).join(sep);
      if (roots.has(root)) { found.set(path, { root, proof: join(root, DISPOSABLE_MARKER) }); break; }
      if (!users.has(parts[at - 2]) || !/^pytest-\d+$/.test(parts[at - 1])) continue;
      const test = /^popen-gw\d+$/.test(parts[at] ?? "") ? at + 1 : at; // pytest-xdist: one directory per worker.
      if (test >= parts.length) continue;
      const parent = parts.slice(0, test).join(sep), directory = join(parent, parts[test]);
      if (!tests.has(directory)) tests.set(directory, madeByPytest(folder, parent, parts[test], uid));
      const proof = await tests.get(directory);
      if (proof) { found.set(path, { root, proof }); break; }
    }
  }
  return found;
}
