// Whether a folder is a Cargo target directory and holds nothing else. Read-only. Everything Cargo puts
// there it can make again; whatever an agent, a bundler or a test tool added may exist nowhere else.
// So each name down to a profile's own folders has to be one Cargo uses, and any other keeps the whole.
import type { Dirent } from "node:fs";
import { lstat, readdir, readlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { inside, TempCheckError } from "./temp-inspect";
import { readText, unproved } from "./temp-proof";
import { leadsTo } from "./temp-reclaim-scan";

const TAG = "CACHEDIR.TAG", INFO = ".rustc_info.json";
/** Cargo writes this file only into a directory it creates itself. */
const SIGNATURE = /^Signature: 8a477f597d28d172789f06886806bc55\r?\n# This file is a cache directory tag created by cargo\./;
export const isCargoTarget = (folder: string): Promise<boolean> => readText(join(folder, TAG)).then(text => SIGNATURE.test(text), () => false);
/** A target handing out more programs than this is left alone rather than watched in part. */
const MAX_PROGRAMS = 1000;
/** Files whose access time tells of a use that changed nothing, relative to the target. Every run of
 * Cargo reads the first; the others are the programs it puts at the top of each profile, which are often
 * run without it. */
export async function readInUse(folder: string): Promise<string[]> {
  const found = [INFO];
  const profile = async (path: string): Promise<boolean> => {
    const entries = await list(join(folder, path));
    if (!isProfile(entries)) return false;
    for (const entry of entries) if (entry.isFile() && (await lstat(join(folder, path, entry.name))).mode & 0o111) found.push(join(path, entry.name));
    return true;
  };
  for (const entry of await list(folder)) if (entry.isDirectory() && !await profile(entry.name))
    for (const child of await list(join(folder, entry.name))) if (child.isDirectory()) await profile(join(entry.name, child.name));
  return found.length <= MAX_PROGRAMS ? found : unproved("too many programs to watch");
}

const list = (folder: string) => readdir(folder, { withFileTypes: true });
const TOP_FILES = new Set([TAG, INFO, ".future-incompat-report.json", ".rustdoc_fingerprint.json", ".DS_Store"]);
/** What marksWork (temp-reclaim-use.ts) may leave behind when it is killed. */
const OWN_PROBE = /^probe-[0-9a-f-]{36}$/;
/** Of `cargo package` and for the scratch files of integration tests. Cargo makes the second with every
 * build that has such tests; a file in either may be somebody's result. */
const EMPTY_FOLDERS = new Set(["package", "tmp"]);
/** What rustdoc puts beside a folder per crate. */
const DOC_FILES = new Set([".lock", ".DS_Store", "crates.js", "help.html", "settings.html", "search-index.js", "src-files.js"]);
const DOC_FOLDERS = new Set(["search.desc", "search.index", "src", "static.files", "trait.impl", "type.impl"]);
const PROFILE_FOLDERS = new Set(["deps", "build", "examples", "incremental", ".fingerprint"]);
const LOCKS = [".cargo-lock", ".cargo-build-lock"];

/** Throws unless `folder` is one. */
export async function proveCargoTarget(folder: string): Promise<void> {
  if (!await isCargoTarget(folder)) unproved("no mark of Cargo");
  const entries = await list(folder);
  if (!entries.some(entry => entry.name === INFO && entry.isFile())) unproved("no compiler record");
  let profiles = 0;
  for (const entry of entries) {
    if (entry.isFile() && (TOP_FILES.has(entry.name) || OWN_PROBE.test(entry.name))) continue;
    if (!entry.isDirectory()) unproved("not made by Cargo: " + entry.name);
    const path = join(folder, entry.name);
    if (EMPTY_FOLDERS.has(entry.name)) { await proveEmpty(path); continue; }
    if (entry.name === "doc") { await proveDoc(path); continue; }
    const inner = await list(path);
    if (await proveProfile(path, inner)) { profiles++; continue; }
    // Built with --target: a folder per platform, with the profiles in it.
    for (const child of inner) {
      if (child.isFile() && TOP_FILES.has(child.name)) continue;
      if (child.isDirectory() && child.name === "doc") { await proveDoc(join(path, child.name)); continue; }
      if (!child.isDirectory() || !await proveProfile(join(path, child.name), await list(join(path, child.name)))) unproved("not made by Cargo: " + join(entry.name, child.name));
      profiles++;
    }
  }
  if (!profiles) unproved("nothing built");
}

/** Folders are all it may hold. */
async function proveEmpty(folder: string): Promise<void> {
  for (const entry of await list(folder)) if (entry.isDirectory()) await proveEmpty(join(folder, entry.name)); else unproved("may be a result: " + entry.name);
}
/** What `cargo doc` made: rustdoc lists its crates in crates.js, and has a folder for each. */
async function proveDoc(folder: string): Promise<void> {
  const entries = await list(folder);
  if (!entries.length) return;
  const text = await readText(join(folder, "crates.js")).catch(() => unproved("no list of crates in doc"));
  const crates = /^window\.ALL_CRATES = \[((?:"\w+",?)+)\];/.exec(text)?.[1].match(/\w+/g) ?? unproved("unknown list of crates in doc");
  if (!entries.some(entry => entry.name === "static.files" && entry.isDirectory())) unproved("not made by rustdoc");
  for (const entry of entries) if (!(entry.isFile() ? DOC_FILES.has(entry.name) : entry.isDirectory() && (DOC_FOLDERS.has(entry.name) || crates.includes(entry.name)))) unproved("not made by rustdoc: " + entry.name);
}

const isProfile = (entries: readonly Dirent[]) => entries.some(entry => entry.isFile() && LOCKS.includes(entry.name));
/** False for a folder that is no profile; throws for one with something else in it, such as the
 * installers a bundler leaves in release/bundle. */
async function proveProfile(folder: string, entries: Dirent[]): Promise<boolean> {
  if (!isProfile(entries)) return false;
  // Beside each program or library it hands out, Cargo writes what it was made from: app and app.d.
  const spelled = (name: string) => name.replaceAll("-", "_");
  const made = new Set(entries.filter(entry => entry.isFile() && entry.name.endsWith(".d")).map(entry => spelled(entry.name.slice(0, -2))));
  for (const entry of entries) {
    const { name } = entry;
    if (entry.isDirectory() ? PROFILE_FOLDERS.has(name) : entry.isFile() && (/^\.cargo-[a-z-]*lock$/.test(name) || name === ".DS_Store")) continue;
    // The debug symbols beside a program are a folder on macOS, or a link to the one in deps.
    if (entry.isSymbolicLink() && !(name.endsWith(".dSYM") && inside(resolve(folder, await readlink(join(folder, name))), folder))) unproved("a link: " + name);
    if (entry.isDirectory() && !name.endsWith(".dSYM")) unproved("not made by Cargo: " + name);
    const stem = spelled(name.replace(/\.(?:d|rlib|rmeta|a|so|dylib|dll|lib|exe|pdb|wasm|dwp|dSYM)$/, ""));
    if (!made.has(stem) && !made.has(stem.replace(/^lib/, "")) && !made.has("lib" + stem)) unproved("not made by Cargo: " + name);
  }
  return true;
}

export interface FoundTargets {
  /** Absolute paths of real folders with Cargo's mark. */
  targets: string[];
  /** Checkouts passed on the way, relative to the folder searched. */
  checkouts: string[];
  /** Where links lead. */
  links: string[];
}
const CLOSED = new Set([".git", "node_modules", ".venv", "venv", "__pycache__"]);
/** Looks through a team's temporary folder. A disk mounted in it is left alone. */
export async function findTargets(folder: string, deadline: () => boolean): Promise<FoundTargets> {
  const found: FoundTargets = { targets: [], checkouts: [], links: [] };
  const { dev } = await lstat(folder);
  const pending = [""];
  while (pending.length) {
    if (deadline()) throw new TempCheckError("check-timeout");
    const parent = pending.pop()!;
    if ((await lstat(join(folder, parent)).catch(() => null))?.dev !== dev) continue;
    const entries = await list(join(folder, parent)).catch((error: NodeJS.ErrnoException) => {
      // A running team deletes folders of its own meanwhile.
      if (parent && error.code === "ENOENT") return [] as Dirent[];
      throw error;
    });
    if (entries.some(entry => entry.name.toLowerCase() === ".git")) found.checkouts.push(parent);
    if (parent && entries.some(entry => entry.name === TAG) && await isCargoTarget(join(folder, parent))) { found.targets.push(join(folder, parent)); continue; }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) found.links.push(...await leadsTo(join(folder, parent, entry.name)));
      else if (entry.isDirectory() && !CLOSED.has(entry.name)) pending.push(join(parent, entry.name));
    }
  }
  return found;
}
