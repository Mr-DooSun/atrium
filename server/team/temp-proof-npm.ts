// Shows that a node_modules folder holds exactly the packages its package-lock.json names: every file
// is compared with the package archive in npm's cache that has the lock's own hash. That cache is only
// read. A folder made by another package manager, or with anything added, stays.
import { createHash } from "node:crypto";
import { lstat, realpath } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import { inside } from "./temp-inspect";
import { eachOf, filesBelow, readFile, sha256, unproved } from "./temp-proof";

const unzip = promisify(gunzip) as (data: Buffer, options: { maxOutputLength: number }) => Promise<Buffer>;
const text = (data: Buffer) => { const end = data.indexOf(0); return data.subarray(0, end < 0 ? data.length : end).toString("utf8"); };

/** Regular files of a tar archive. */
export function* archiveFiles(archive: Buffer): Generator<{ name: string; data: Buffer }> {
  let long: string | undefined;
  for (let at = 0; at + 512 <= archive.length;) {
    const header = archive.subarray(at, at + 512);
    if (!header[0]) return;
    const field = (start: number, length: number) => text(header.subarray(start, start + length));
    const size = parseInt(field(124, 12).trim() || "0", 8);
    if (!Number.isSafeInteger(size) || size < 0 || at + 512 + size > archive.length) unproved("unreadable package archive");
    const type = field(156, 1) || "0", data = archive.subarray(at + 512, at + 512 + size);
    // Both of these give the next entry a name too long for its own header.
    if (type === "x") long = /\d+ path=(.*)\n/.exec(data.toString("utf8"))?.[1] ?? long;
    else if (type === "L") long = text(data);
    else if (type !== "g") {
      const prefix = field(257, 5) === "ustar" ? field(345, 155) : "";
      if (type === "0") yield { name: long ?? (prefix && prefix + "/") + field(0, 100), data };
      long = undefined;
    }
    at += 512 + Math.ceil(size / 512) * 512;
  }
}

type LockedPackage = { version?: unknown; resolved?: unknown; integrity?: unknown; link?: unknown; inBundle?: unknown };
const PACKAGE_PATH = /^node_modules\/(?:@[^/]+\/)?[^/]+(?:\/node_modules\/(?:@[^/]+\/)?[^/]+)*$/;

/** `folder` is the node_modules beside the project's package-lock.json. */
export async function proveNpmModules(cache: string, folder: string, read: (path: string, limit?: number) => Promise<Buffer> = readFile): Promise<{ lock: string }> {
  const project = dirname(folder);
  const lock = await readFile(join(project, "package-lock.json"));
  const packages = (JSON.parse(lock.toString("utf8")) as { packages?: Record<string, LockedPackage> }).packages ?? unproved("old lock format");
  /** Contents each file must have, by absolute path. */
  const known = new Map<string, string>();
  const different: string[] = [];
  const installed: [string, LockedPackage][] = [];
  for (const [path, entry] of Object.entries(packages)) {
    if (!path.startsWith("node_modules/")) continue;
    if (!PACKAGE_PATH.test(path) || path.split("/").some(part => part === "." || part === "..")) unproved("unknown package path");
    // Not there: an optional package for another system. Bundled: part of the package around it.
    if (await lstat(join(project, path)).then(() => false, () => true) || entry.inBundle === true) continue;
    installed.push([path, entry]);
  }
  if (!installed.length) unproved("nothing installed");
  await eachOf(installed, 4, async ([path, entry]) => {
    if (entry.link || typeof entry.resolved !== "string" || !entry.resolved.startsWith("https://registry.npmjs.org/")) unproved("not from the npm registry");
    const wanted = /(?:^|\s)sha512-([A-Za-z0-9+/]{86}==)(?:\s|$)/.exec(typeof entry.integrity === "string" ? entry.integrity : "")?.[1] ?? unproved("no hash in the lock");
    const hash = Buffer.from(wanted, "base64").toString("hex");
    const archive = await readFile(join(cache, "_cacache", "content-v2", "sha512", hash.slice(0, 2), hash.slice(2, 4), hash.slice(4))).catch(() => unproved("original not in the cache"));
    if (createHash("sha512").update(archive).digest("hex") !== hash) unproved("original damaged");
    const root = join(project, path);
    await eachOf([...archiveFiles(await unzip(archive, { maxOutputLength: 1024 * 1024 * 1024 }))], 8, async ({ name, data }) => {
      const at = join(root, name.split("/").slice(1).join("/"));
      if (at === root || !inside(at, root)) unproved("unknown file name in a package");
      known.set(at, sha256(data));
      if (!(await read(at, 1024 * 1024 * 1024)).equals(data)) different.push(at);
    });
  });
  /** The one accepted change: esbuild's install script puts the binary of its own package for this
   * system, in the same version, over its starter script. */
  const esbuild = async (at: string) => {
    const root = dirname(dirname(at));
    if (basename(root) !== "esbuild" || at !== join(root, "bin", "esbuild")) return false;
    const own = root.slice(project.length + 1), side = join(dirname(own), "@esbuild", `${process.platform}-${process.arch}`);
    return typeof packages[own]?.version === "string" && packages[own].version === packages[side]?.version &&
      known.get(join(project, side, "bin", "esbuild")) === sha256(await readFile(at));
  };
  for (const at of different) if (!await esbuild(at)) unproved("differs from the locked package: " + at.slice(folder.length + 1));
  const real = await realpath(folder);
  for (const { path, entry } of await filesBelow(folder)) {
    if (path === ".package-lock.json" && entry.isFile()) continue;
    if (known.has(join(folder, path)) && entry.isFile()) continue;
    const place = dirname(path);
    if (entry.isSymbolicLink() && basename(place) === ".bin" && (place === ".bin" || basename(dirname(place)) === "node_modules") &&
        inside(await realpath(join(folder, path)), real)) continue;
    unproved("file no package has: " + path);
  }
  return { lock: sha256(lock) };
}
