// Shows that a .venv holds exactly the packages its uv.lock names. The chain has no gap: the lock's
// hash of a distribution -> the entry of uv's cache that carries that hash -> the unpacked original
// it points at -> the installed files. The rest must be bytecode of those files or the frame uv
// itself makes, which is compared with a new one.
//
// uv's cache is only read. The formats read here are uv's own; when a later uv changes them, the
// proof fails and environments stay.
import { constants } from "node:fs";
import { access, lstat, mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { homedir, tmpdir, userInfo } from "node:os";
import { basename, dirname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import type { run } from "../core/exec";
import { inside } from "./temp-inspect";
import { compiledFrom, eachOf, filesBelow, hashFile, readFile, readText, sha256, unproved, Unproved } from "./temp-proof";

export interface UvProofDependencies {
  runCommand: typeof run;
  cache: string;
  /** Where uv may be installed. */
  programs: readonly string[];
  /** Where uv keeps the interpreters it manages. */
  pythons: string;
  /** Folders of teams and working folders: nothing in one of them is ever run. */
  untrusted: readonly string[];
  /** Reads a file of the environment. */
  read?: (path: string) => Promise<Buffer>;
}
export interface UvProof {
  python: string;
  /** Of the lock file the proof relied on. */
  lock: string;
  /** What was installed, as a requirements file with the lock's hashes. */
  requirements: string;
  /** The checkout's own package is installed as a link to it. */
  editable: boolean;
}

type LockedPackage = { source: string; at: string; wheels: string[]; sdists: string[] };
const normalName = (name: string) => name.replace(/[-_.]+/g, "-").toLowerCase();
const packageKey = (name: string, version: string) => normalName(name) + "\0" + version;

/** The packages of a uv.lock. uv writes the file itself, always in this layout; one that differs
 * leaves its package out, and with it the proof. */
function lockedPackages(text: string): Map<string, LockedPackage[]> {
  const packages = new Map<string, LockedPackage[]>();
  for (const block of text.split("[[package]]").slice(1)) {
    const field = (name: string) => new RegExp(`^${name} = "([^"]+)"`, "m").exec(block)?.[1] ?? "";
    const source = /^source = \{ (\w+) = "([^"]+)"/m.exec(block);
    const key = packageKey(field("name"), field("version"));
    packages.set(key, [...packages.get(key) ?? [], {
      source: source?.[1] ?? "", at: source?.[2] ?? "",
      wheels: [...block.matchAll(/url = "[^"]+\.whl", hash = "sha256:([0-9a-f]{64})"/g)].map(match => match[1]),
      sdists: [...block.matchAll(/^sdist = \{ url = "[^"]+", hash = "sha256:([0-9a-f]{64})"/gm)].map(match => match[1]),
    }]);
  }
  return packages;
}

/** Path and hash of every line of a RECORD file, which is CSV. */
function recordedFiles(text: string): Map<string, string> {
  const files = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    if (!line) continue;
    const match = /^(?:"((?:[^"]|"")*)"|([^",]*)),([^",]*),([^",]*)$/.exec(line) ?? unproved("unreadable RECORD");
    files.set((match[1]?.replaceAll('""', '"') ?? match[2]).replaceAll("\\", "/"), match[3]);
  }
  return files;
}

const missing = () => null;
const names = (path: string) => readdir(path).catch(() => [] as string[]);

/** Unpacked originals in uv's cache of exactly the distributions the lock names. */
async function originals(cache: string, name: string, version: string, locked: LockedPackage): Promise<string[]> {
  const store = await realpath(join(cache, "archive-v0")).catch(missing);
  if (!store) return [];
  const found: string[] = [];
  const unpacked = async (link: string) => {
    const path = await realpath(link).catch(missing);
    if (path && dirname(path) === store && (await lstat(path)).isDirectory()) found.push(path);
  };
  const wheels = join(cache, "wheels-v8", "pypi", normalName(name));
  // By the hash alone: uv shortens the name of an entry whose list of systems is long.
  for (const file of (await names(wheels)).filter(name => name.startsWith(version + "-") && /\.(?:http|msgpack)$/.test(name))) {
    const entry = await readFile(join(wheels, file)).catch(missing);
    if (entry && locked.wheels.some(hash => entry.includes(hash))) await unpacked(join(wheels, file.replace(/\.\w+$/, "")));
  }
  const built = join(cache, "sdists-v11", "pypi", normalName(name), version);
  const revision = locked.sdists.length ? await readFile(join(built, "revision.http")).catch(missing) : null;
  if (revision && locked.sdists.some(hash => revision.includes(hash)))
    // The file names the build it stands for; others may be left from earlier ones.
    for (const id of await names(built)) if (revision.includes(id)) for (const wheel of await names(join(built, id))) await unpacked(join(built, id, wheel));
  return found;
}

const DIFFERENT = "differs from the locked package";
const MADE_BY_INSTALLER = /\.dist-info\/(?:INSTALLER|REQUESTED|RECORD)$/;

/** Compares one installed package with an unpacked original of it. */
async function compareWithOriginal(site: string, info: string, installed: Map<string, string>, original: string, builtHere: boolean): Promise<void> {
  const title = info.slice(0, -".dist-info".length), packageName = title.slice(0, title.lastIndexOf("-"));
  const expected = recordedFiles(await readText(join(original, info, "RECORD")));
  /** Files the installer moves out of the package, by where they end up. */
  const moved = new Map<string, string>();
  await eachOf([...expected], 16, async ([path, hash]) => {
    const data = /^[^/]+\.data\/(\w+)\/(.+)$/.exec(path);
    if (!data) {
      if (!hash) return;
      if (installed.get(path) !== hash) unproved(DIFFERENT);
      // Reinstalling takes it from there, so it has to be there and whole.
      if ((await lstat(join(original, path))).size !== (await lstat(join(site, path))).size) unproved("original incomplete");
      return;
    }
    const [, area, rest] = data;
    const target = area === "scripts" ? "../../../bin/" + rest : area === "data" ? "../../../" + rest :
      area === "purelib" || area === "platlib" ? rest :
      area === "headers" ? `../../../include/site/${basename(dirname(site))}/${packageName}/${rest}` : unproved("unknown data folder");
    const at = installed.get(target);
    if (at === undefined) unproved("package file missing");
    moved.set(target, path);
    if (at === hash) return;
    // Only the first line of a script is written anew: it names this environment's interpreter.
    const [before, after] = area === "scripts" ? [await readFile(join(original, path)), await readFile(join(site, target))] : unproved(DIFFERENT);
    const end = before.indexOf("\n");
    if (!before.subarray(0, end).toString().startsWith("#!python") || end < 0 || !after.toString("latin1").endsWith(before.subarray(end).toString("latin1"))) unproved("script differs from the locked package");
  });
  const commands = new Set([...(await readText(join(original, info, "entry_points.txt")).catch(() => "")).matchAll(/^([\w.-]+)\s*=/gm)].map(match => match[1]));
  for (const path of installed.keys()) {
    if (expected.has(path) || moved.has(path) || MADE_BY_INSTALLER.test(path)) continue;
    const command = /^\.\.\/\.\.\/\.\.\/bin\/([^/]+)$/.exec(path)?.[1];
    if (command && (commands.has(command) || (packageName === "pip" && /^pip3\.\d+$/.test(command)))) continue;
    // Settings of a build on this computer; an empty one says it was built without any.
    if (builtHere && path.endsWith(".dist-info/uv_build.json") && ["", "{}"].includes((await readText(join(site, path))).trim())) continue;
    unproved("file the locked package does not have: " + path);
  }
}

const FRAME = /^(?:pyvenv\.cfg|CACHEDIR\.TAG|\.gitignore|\.lock|bin\/(?:activate(?:\.\w+|_this\.py)?|deactivate\.bat|pydoc\.bat|python[\d.]*)|lib\/[^/]+\/site-packages\/_virtualenv\.(?:py|pth)|lib64)$/;
const CONFIG_KEYS = new Set(["home", "implementation", "uv", "version_info", "include-system-site-packages", "prompt", "relocatable"]);

/**
 * Compares the files of an environment that belong to no package with those of a new, empty one.
 *
 * What the environment points at is compared by path and never run: its bin/python can be anything.
 * Only two programs run, uv and a Python uv manages itself, both outside every folder an agent works in.
 */
async function compareFrame(dep: UvProofDependencies, folder: string, frame: readonly string[]): Promise<string> {
  const read = dep.read ?? readFile;
  const config = new Map((await read(join(folder, "pyvenv.cfg"))).toString("utf8").split("\n").filter(line => line.trim()).map(line => {
    const at = line.indexOf(" = ");
    return at < 0 ? unproved("unknown setting") : [line.slice(0, at), line.slice(at + 3)] as const;
  }));
  if ([...config.keys()].some(key => !CONFIG_KEYS.has(key))) unproved("unknown setting");
  const python = config.get("version_info") ?? "", version = config.get("uv") ?? "";
  if (!/^3\.\d+(?:\.\d+)?$/.test(python) || !/^\d+\.\d+\.\d+$/.test(version)) unproved("unknown version");
  const home = userInfo().homedir;
  const untrusted = [...dep.untrusted, ...await Promise.all(dep.untrusted.map(path => realpath(path).catch(() => path)))];
  const trusted = (path: string) => !untrusted.some(other => inside(path, other));
  // Before anything runs: the interpreter is one of uv's own.
  const managed = await realpath(dep.pythons).catch(missing);
  const interpreter = await realpath(join(folder, "bin", "python"));
  if (!managed || !inside(interpreter, managed) || !trusted(interpreter) || !trusted(managed)) unproved("not a Python that uv manages");

  const scratch = await realpath(await mkdtemp(join(tmpdir(), "atrium-frame-")));
  try {
    const clean = Object.fromEntries(Object.keys(process.env).map(key => [key, undefined]));
    const env = { ...clean, PATH: "/usr/bin:/bin", HOME: home, UV_CACHE_DIR: join(scratch, "cache"), UV_NO_CONFIG: "1", UV_OFFLINE: "1", UV_PYTHON_DOWNLOADS: "never" };
    const uv = (program: string, ...args: string[]) => dep.runCommand(program, args, { env, cwd: scratch, timeoutMs: 20_000 });
    let program = "";
    for (const place of dep.programs) {
      const path = await realpath(join(place, "uv")).catch(missing);
      if (!path || !trusted(path) || await access(path, constants.X_OK).then(() => false, () => true)) continue;
      const answer = await uv(path, "--version");
      if (answer.code === 0 && answer.stdout.split(" ")[1]?.trim() === version) { program = path; break; }
    }
    if (!program) unproved("not made by the installed uv");
    const fresh = join(scratch, "new");
    const made = await uv(program, "venv", "-q", "--no-project", "--managed-python", "--python", python,
      ...(config.has("prompt") ? ["--prompt=" + config.get("prompt")] : []), fresh);
    if (made.code !== 0 || await realpath(join(fresh, "bin", "python")) !== interpreter) unproved("not a Python that uv manages");
    const own = (data: Buffer, root: string) => data.toString("latin1").replaceAll(Buffer.from(root).toString("latin1"), "@");
    for (const path of frame) {
      const here = join(folder, path), there = join(fresh, path);
      const stat = await lstat(here);
      if (path === ".lock") { if (!stat.isFile() || stat.size) unproved("environment file changed: " + path); continue; }
      const other = await lstat(there).catch(missing);
      if (!other || stat.isSymbolicLink() !== other.isSymbolicLink()) unproved("environment file changed: " + path);
      const same = stat.isSymbolicLink() ? await realpath(here) === await realpath(there) || (path === "lib64" && await realpath(here) === await realpath(join(folder, "lib")))
        : own(await read(here), folder) === own(await readFile(there), fresh);
      if (!same) unproved("environment file changed: " + path);
    }
    return python;
  } finally { await rm(scratch, { recursive: true, force: true }).catch(() => {}); }
}

/** Where uv is usually installed. A daemon started by the desktop app has a short PATH. */
export const uvPlaces = () => [...new Set([...(process.env.PATH ?? "").split(":").filter(path => path.startsWith("/")),
  join(homedir(), ".local", "bin"), join(homedir(), ".cargo", "bin"), "/opt/homebrew/bin", "/usr/local/bin"])];

/** `folder` is the .venv beside the project's uv.lock. */
export async function proveUvEnvironment(dep: UvProofDependencies, folder: string): Promise<UvProof> {
  const project = dirname(folder);
  const lock = await readFile(join(project, "uv.lock"));
  const locked = lockedPackages(lock.toString("utf8"));
  const libraries = (await readdir(join(folder, "lib"))).filter(name => name.startsWith("python"));
  if (libraries.length !== 1) unproved("unknown layout");
  const site = join(folder, "lib", libraries[0], "site-packages");
  const requirements: string[] = [];
  /** Files shown to be right, by absolute path. */
  const known = new Set<string>();
  let editable = false;

  for (const info of (await readdir(site)).filter(name => name.endsWith(".dist-info")).sort()) {
    const title = info.slice(0, -".dist-info".length), split = title.lastIndexOf("-");
    const name = title.slice(0, split), version = title.slice(split + 1);
    const installed = recordedFiles(await readText(join(site, info, "RECORD")));
    await eachOf([...installed], 16, async ([path, hash]) => {
      const at = normalize(join(site, path));
      if (!inside(at, folder)) unproved("file outside the environment");
      if (!hash) { if (path === info + "/RECORD") known.add(at); return; }
      if (hash !== "sha256=" + await hashFile(at)) unproved("changed after it was installed: " + path);
      known.add(at);
    });
    const entries = locked.get(packageKey(name, version)) ?? [];
    const entry = entries.length === 1 ? entries[0] : unproved(`${name} ${version}: not in the lock`);
    if (entry.source === "editable" && entry.at === ".") {
      // Only a link to this very checkout. A copy may hold a state that exists nowhere else.
      const origin = JSON.parse(await readText(join(site, info, "direct_url.json"))) as { url?: unknown; dir_info?: { editable?: unknown } };
      const url = typeof origin.url === "string" && origin.url.startsWith("file://") ? fileURLToPath(origin.url) : unproved("own package from elsewhere");
      if (origin.dir_info?.editable !== true || await realpath(url) !== await realpath(project)) unproved("own package installed as a copy");
      if ([...installed.keys()].some(path => !path.startsWith(info + "/") && !path.startsWith("../../../bin/") && !/^(?:[^/]+\.pth|_[^/]*editable[^/]*\.py)$/.test(path))) unproved("own package installed as a copy");
      editable = true;
      continue;
    }
    if (entry.source !== "registry" || entry.at !== "https://pypi.org/simple") unproved("not from PyPI");
    // The cache may also hold the same version for other systems.
    let proved = false, problem = "original not in the cache";
    for (const original of await originals(dep.cache, name, version, entry)) {
      try { await compareWithOriginal(site, info, installed, original, !entry.wheels.length); proved = true; break; }
      catch (error) { if (error instanceof Unproved && error.message !== DIFFERENT) problem = error.message; else if (problem === "original not in the cache") problem = DIFFERENT; }
    }
    if (!proved) unproved(`${name}: ${problem}`);
    requirements.push([`${name}==${version}`, ...[...entry.wheels, ...entry.sdists].map(hash => "    --hash=sha256:" + hash)].join(" \\\n"));
  }

  if (!requirements.length) unproved("nothing installed");

  const frame: string[] = [];
  await eachOf(await filesBelow(folder), 16, async ({ path, entry }) => {
    if (known.has(join(folder, path)) && entry.isFile()) return;
    if (FRAME.test(path)) { frame.push(path); return; }
    if (!entry.isFile() || !await compiledFrom(join(folder, path), true)) unproved("file no package has: " + path);
  });
  if (!frame.includes("pyvenv.cfg") || !frame.includes("bin/python")) unproved("unknown layout");
  return { python: await compareFrame(dep, folder, frame), lock: sha256(lock), requirements: requirements.join("\n") + "\n", editable };
}
