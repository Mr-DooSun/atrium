// Shows that a folder can be made again exactly as it is, one kind at a time. Read-only. A proof
// either returns or throws, and whatever it throws means the same: keep the folder.
//
// "It looks installed" is no proof: an agent may have patched a package, or built one locally under
// a released version's number. So every file is compared with what the tools would put there.
import { createHash } from "node:crypto";
import { constants, type Dirent } from "node:fs";
import { lstat, open, readdir, type FileHandle } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

/** Why a folder stays. The text is for logs and tests, and never names a path outside it. */
export class Unproved extends Error {}
export function unproved(reason: string): never { throw new Unproved(reason); }

export interface PackageCaches { uv: string; npm: string }

/** Runs `work` for every item, a few at a time, and stops at the first failure. */
export async function eachOf<T>(items: readonly T[], limit: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0, failed = false;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (!failed && next < items.length) {
      try { await work(items[next++]); } catch (error) { failed = true; throw error; }
    }
  }));
}

/** Opens a regular file: never through a link, and never a pipe that would not finish. */
async function withFile<T>(path: string, use: (handle: FileHandle, size: number) => Promise<T>, flags = 0): Promise<T> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK | flags);
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) unproved("not a regular file");
    return await use(handle, stat.size);
  } finally { await handle.close(); }
}
export const readFile = (path: string, limit = 256 * 1024 * 1024, flags = 0) => withFile(path, async (handle, size) => {
  if (size > limit) unproved("file too large");
  return handle.readFile();
}, flags);
export const readText = async (path: string) => (await readFile(path, 64 * 1024 * 1024)).toString("utf8");
/** In pieces, so that a library of hundreds of megabytes neither fills memory nor holds up the plugin. */
export const hashFile = (path: string) => withFile(path, async handle => {
  const hash = createHash("sha256"), piece = Buffer.allocUnsafe(1024 * 1024);
  for (;;) {
    const { bytesRead } = await handle.read(piece, 0, piece.length, null);
    if (!bytesRead) return hash.digest("base64url");
    hash.update(piece.subarray(0, bytesRead));
  }
});
export const sha256 = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");

/** Every entry below `root` that is not a directory, by its path inside. Links are not followed. */
export async function filesBelow(root: string): Promise<{ path: string; entry: Dirent }[]> {
  const found: { path: string; entry: Dirent }[] = [];
  const pending = [""];
  while (pending.length) {
    const parent = pending.pop()!;
    for (const entry of await readdir(join(root, parent), { withFileTypes: true })) {
      const path = join(parent, entry.name);
      if (entry.name.toLowerCase() === ".git") unproved("repository inside");
      if (entry.isDirectory()) pending.push(path); else found.push({ path, entry });
    }
  }
  return found;
}

/** Bytecode the interpreter wrote from the source beside it: its header names that source's time and
 * size. pytest writes its own version of a test module's, with the same header; `pytest` allows those. */
export async function compiledFrom(path: string, pytest = false): Promise<boolean> {
  const name = (pytest ? /^(.+)\.cpython-\d+(?:\.opt-[12]|-pytest-[\d.]+)?\.pyc$/ : /^(.+)\.cpython-\d+(?:\.opt-[12])?\.pyc$/).exec(basename(path))?.[1];
  if (!name || basename(dirname(path)) !== "__pycache__") return false;
  try {
    const source = await lstat(join(dirname(dirname(path)), name + ".py"));
    if (!source.isFile()) return false;
    const header = await withFile(path, async handle => {
      const buffer = Buffer.alloc(16);
      return (await handle.read(buffer, 0, 16, 0)).bytesRead === 16 ? buffer : null;
    });
    return !!header && header.readUInt32LE(4) === 0 && header.readUInt32LE(8) === (Math.floor(source.mtimeMs / 1000) >>> 0) &&
      header.readUInt32LE(12) === (source.size % 2 ** 32);
  } catch { return false; }
}

/** A __pycache__ folder. */
export async function provePythonCache(folder: string): Promise<void> {
  const entries = await readdir(folder, { withFileTypes: true });
  if (!entries.length) unproved("empty");
  await eachOf(entries, 16, async entry => {
    if (!entry.isFile() || !await compiledFrom(join(folder, entry.name))) unproved("not compiled from the source beside it");
  });
}

/** The standard mark by which a tool declares a folder to be a cache (bford.info/cachedir). */
const CACHE_SIGNATURE = "Signature: 8a477f597d28d172789f06886806bc55";
const TOOL_CACHES: Record<string, { top: RegExp; version: RegExp; file: RegExp }> = {
  ".mypy_cache": { top: /^(?:CACHEDIR\.TAG|\.gitignore|missing_stubs)$/, version: /^\d+\.\d+$/, file: /\.(?:json|ff|db)$/ },
  ".ruff_cache": { top: /^(?:CACHEDIR\.TAG|\.gitignore)$/, version: /^\d+\.\d+\.\d+$/, file: /^\d+$/ },
};
export const toolCacheNames = Object.keys(TOOL_CACHES);
/** A cache of mypy or ruff, holding nothing but what these tools write. */
export async function proveToolCache(folder: string): Promise<void> {
  const rule = TOOL_CACHES[basename(folder)] ?? unproved("unknown cache");
  if (!(await readText(join(folder, "CACHEDIR.TAG"))).startsWith(CACHE_SIGNATURE)) unproved("no cache mark");
  for (const { path, entry } of await filesBelow(folder)) {
    const parts = path.split("/");
    if (!entry.isFile() || !(parts.length === 1 ? rule.top.test(path) : rule.version.test(parts[0]) && rule.file.test(entry.name))) unproved("unknown file in a cache");
  }
}
