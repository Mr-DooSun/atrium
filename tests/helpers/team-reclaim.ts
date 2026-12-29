// A working team's temporary folder with projects whose packages can be shown to come from a lock
// file. uv, its interpreter, both package caches and the process list are the test's own; Git, touch
// and the files are real. No package manager runs and nothing is downloaded.
import "./disposable.ts";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { gzipSync } from "node:zlib";
import { run, type ExecResult } from "../../server/core/exec.ts";
import { createTempFolders } from "../../server/team/temp-folder.ts";
import { createTempReclaimer, type ReclaimDependencies, type ReclaimOptions } from "../../server/team/temp-reclaim.ts";
import { asidePath, readRecord, writeRecord, type ReclaimRecord } from "../../server/team/temp-reclaim-record.ts";
import { git, ok, put } from "./team-temp.ts";

export const hostId = "host-a", teamId = "team-a";
const digest = (data: string | Buffer, algorithm = "sha256") => createHash(algorithm).update(data);
const recordHash = (data: string | Buffer) => "sha256=" + digest(data).digest("base64url");

/** A program that makes the same empty environments uv does, as far as the check looks. */
const UV = (pythons: string, log: string) => `#!/bin/sh
echo "$@" >> '${log}'
if [ "$1" = --version ]; then echo "uv 0.9.9 (test)"; exit 0; fi
prompt=
for arg; do case "$arg" in --prompt=*) prompt="\${arg#--prompt=}";; esac; to="$arg"; done
mkdir -p "$to/bin" "$to/lib/python3.13/site-packages"
ln -s '${pythons}/cpython-3.13/bin/python3.13' "$to/bin/python"
ln -s python "$to/bin/python3"
printf 'home = %s\\nimplementation = CPython\\nuv = 0.9.9\\nversion_info = 3.13\\ninclude-system-site-packages = false\\n' '${pythons}/cpython-3.13/bin' > "$to/pyvenv.cfg"
[ -z "$prompt" ] || printf 'prompt = %s\\n' "$prompt" >> "$to/pyvenv.cfg"
printf 'VIRTUAL_ENV=%s\\n' "$to" > "$to/bin/activate"
printf '*' > "$to/.gitignore"
: > "$to/.lock"
echo 'import sys' > "$to/lib/python3.13/site-packages/_virtualenv.py"
`;

type Files = Record<string, string>;
export function reclaimWorld() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "atrium-reclaim-")));
  const uvCache = join(base, "uv-cache"), npmCache = join(base, "npm-cache"), programs = join(base, "programs"), pythons = join(base, "pythons");
  const uvLog = join(base, "uv.log");
  chmodSync(put(join(programs, "uv"), UV(pythons, uvLog)), 0o755);
  chmodSync(put(join(pythons, "cpython-3.13", "bin", "python3.13"), "interpreter"), 0o755);
  put(uvLog, "");

  /** Puts a wheel into uv's cache and returns the lock's lines for it. */
  function wheel(name: string, version: string, files: Files): string {
    const info = `${name}-${version}.dist-info`, hash = digest(name + version + JSON.stringify(files)).digest("hex");
    const all: Files = { ...files, [`${info}/METADATA`]: `Name: ${name}\nVersion: ${version}\n` };
    const store = join(uvCache, "archive-v0", hash.slice(0, 16));
    for (const [path, data] of Object.entries(all)) put(join(store, path), data);
    put(join(store, info, "RECORD"), Object.entries(all).map(([path, data]) => `${path},${recordHash(data)},${data.length}\n`).join("") + `${info}/RECORD,,\n`);
    const entry = join(uvCache, "wheels-v8", "pypi", name, `${version}-py3-none-any`);
    put(entry + ".http", "\x01policy\x02" + hash);
    if (!existsSync(entry)) symlinkSync(store, entry);
    return `[[package]]\nname = "${name}"\nversion = "${version}"\nsource = { registry = "https://pypi.org/simple" }\nwheels = [\n    { url = "https://files.pythonhosted.org/${name}-${version}-py3-none-any.whl", hash = "sha256:${hash}", size = 1 },\n]\n`;
  }
  /** Installs files the way uv does, with a RECORD that matches them. */
  function install(environment: string, name: string, version: string, files: Files): void {
    const site = join(environment, "lib", "python3.13", "site-packages"), info = `${name}-${version}.dist-info`;
    const all: Files = { ...files, [`${info}/METADATA`]: `Name: ${name}\nVersion: ${version}\n`, [`${info}/INSTALLER`]: "uv" };
    for (const [path, data] of Object.entries(all)) put(join(site, path), data);
    put(join(site, info, "RECORD"), Object.entries(all).map(([path, data]) => `${path},${recordHash(data)},${data.length}\n`).join("") + `${info}/RECORD,,\n`);
  }
  const demo: Files = { "demo/__init__.py": "value = 1\n", "demo/data.txt": "x" };
  function checkout(path: string, files: Files): string {
    mkdirSync(path, { recursive: true });
    git(path, "init", "-q", "-b", "main");
    for (const [name, data] of Object.entries(files)) put(join(path, name), data);
    git(path, "add", ".");
    git(path, "commit", "-qm", "first");
    return path;
  }
  /** A checkout with an installed .venv, its own package included when `own` says how. */
  function uvProject(path: string, own?: { editable: boolean; url?: string }): string {
    const lock = 'version = 1\n\n' + wheel("demo", "1.0", demo) + (own ? '\n[[package]]\nname = "mine"\nversion = "0.1"\nsource = { editable = "." }\n' : "");
    checkout(path, { "uv.lock": lock, "app.py": "import demo\n", ".gitignore": ".venv\n__pycache__\nnode_modules\n.ruff_cache\n.mypy_cache\n" });
    const environment = join(path, ".venv");
    execFileSync(join(programs, "uv"), ["venv", "--prompt=project", environment]);
    install(environment, "demo", "1.0", demo);
    if (own) install(environment, "mine", "0.1", { ...(own.editable ? { "mine.pth": path } : { "mine/__init__.py": "own = 1\n" }),
      "mine-0.1.dist-info/direct_url.json": JSON.stringify({ url: own.url ?? "file://" + path, dir_info: own.editable ? { editable: true } : {} }) });
    return path;
  }
  /** Bytecode as Python would leave it beside a source. */
  function compiled(source: string, name = "cpython-313"): string {
    const { mtimeMs, size } = lstatSync(source);
    const header = Buffer.alloc(16);
    header.writeUInt32LE(0x0a0d0df3, 0); header.writeUInt32LE(Math.floor(mtimeMs / 1000) >>> 0, 8); header.writeUInt32LE(size, 12);
    const path = join(dirname(source), "__pycache__", basename(source, ".py") + `.${name}.pyc`);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, Buffer.concat([header, Buffer.from("code")]));
    return path;
  }

  function archive(files: Files): Buffer {
    const parts: Buffer[] = [];
    for (const [name, data] of Object.entries(files)) {
      const header = Buffer.alloc(512);
      header.write("package/" + name, 0); header.write("0000644\0", 100); header.write(Buffer.byteLength(data).toString(8).padStart(11, "0") + "\0", 124); header.write("0", 156); header.write("ustar\0", 257);
      const body = Buffer.alloc(Math.ceil(Buffer.byteLength(data) / 512) * 512);
      body.write(data);
      parts.push(header, body);
    }
    return gzipSync(Buffer.concat([...parts, Buffer.alloc(1024)]));
  }
  type NpmPackage = { version: string; files: Files; installed?: Files };
  const npmPackages = (): Record<string, NpmPackage> => ({
    left: { version: "1.0.0", files: { "package.json": '{"name":"left","version":"1.0.0"}', "index.js": "module.exports = 1;\n", "cli.js": "#!/usr/bin/env node\n" } },
    "@scope/right": { version: "2.0.0", files: { "package.json": '{"name":"@scope/right"}', "index.js": "module.exports = 2;\n" } },
    esbuild: { version: "0.25.0", files: { "package.json": '{"name":"esbuild"}', "bin/esbuild": "starter\n", "lib/main.js": "main\n" }, installed: { "bin/esbuild": "binary\n" } },
    [`@esbuild/${process.platform}-${process.arch}`]: { version: "0.25.0", files: { "package.json": '{"name":"esbuild-binary"}', "bin/esbuild": "binary\n" } },
  });
  function npmProject(path: string, packages = npmPackages()): string {
    const lock: Record<string, object> = { "": {} };
    for (const [name, item] of Object.entries(packages)) {
      const data = archive(item.files), hash = digest(data, "sha512").digest();
      const hex = hash.toString("hex");
      mkdirSync(join(npmCache, "_cacache/content-v2/sha512", hex.slice(0, 2), hex.slice(2, 4)), { recursive: true });
      writeFileSync(join(npmCache, "_cacache/content-v2/sha512", hex.slice(0, 2), hex.slice(2, 4), hex.slice(4)), data);
      lock["node_modules/" + name] = { version: item.version, resolved: `https://registry.npmjs.org/${name}/-/x.tgz`, integrity: "sha512-" + hash.toString("base64") };
      for (const [file, text] of Object.entries({ ...item.files, ...item.installed })) put(join(path, "node_modules", name, file), text);
    }
    mkdirSync(join(path, "node_modules/.bin"), { recursive: true });
    symlinkSync("../left/cli.js", join(path, "node_modules/.bin/left"));
    put(join(path, "node_modules/.package-lock.json"), "{}");
    return checkout(path, { "package-lock.json": JSON.stringify({ lockfileVersion: 3, packages: lock }), "index.js": "require('left');\n", ".gitignore": "node_modules\n" });
  }
  return { base, uvCache, npmCache, programs, pythons, uvLog, demo, wheel, install, checkout, uvProject, compiled, npmProject,
    dispose: () => rmSync(base, { recursive: true, force: true }) };
}
export type ReclaimWorld = ReturnType<typeof reclaimWorld>;

export const HALF_HOUR = 30 * 60_000;

/** A working team, with sessions, processes and time the test controls. */
export async function reclaimFixture(overrides: Partial<ReclaimDependencies> = {}) {
  const world = reclaimWorld();
  const folders = createTempFolders({ path: world.base, aliases: [], uid: process.getuid!() }, "/paseo-home");
  const folder = (await folders.ensure(hostId, teamId, true))!;
  const paths = folders.paths(hostId, teamId);
  const state = {
    active: true, used: [] as string[], team: [] as string[], failPlaces: false, uptime: 1_000_000,
    /** Processes: what lsof and ps say about each. */
    processes: [] as { pid: number; cwd?: string; open?: string[]; command?: string; environment?: string }[],
    lsof: null as ((complete: string) => ExecResult) | null, ps: null as ((complete: string) => ExecResult) | null,
    steps: {} as Partial<Record<string, () => void | Promise<void>>>, seen: [] as string[],
  };
  let probed = "";
  const dep: Partial<ReclaimDependencies> = {
    caches: { uv: world.uvCache, npm: world.npmCache }, programs: [world.programs], pythons: world.pythons,
    uptime: () => state.uptime,
    probe: async path => { probed = path; return { fd: 99, close: async () => {} }; },
    runCommand: async (command, args, options) => {
      if (command.endsWith("lsof")) {
        const text = `p${process.pid}\nf99\ntDIR\nn${probed}\n` + state.processes.map(item => `p${item.pid}\n` + (item.cwd ? `fcwd\nn${item.cwd}\n` : "") + (item.open ?? []).map(path => `ftxt\nn${path}\n`).join("")).join("");
        return state.lsof ? state.lsof(text) : ok(text);
      }
      if (command.endsWith("ps") && args[0] !== "-o") {
        const all = args[0] !== "-axww";
        const text = `${process.pid} node\n` + state.processes.map(item => `${item.pid} ${item.command ?? "x"}${all ? " " + (item.environment ?? "") : ""}\n`).join("");
        return state.ps ? state.ps(text) : ok(text);
      }
      return run(command, args, options);
    },
    step: async name => { state.seen.push(name); await state.steps[name]?.(); },
    ...overrides,
  };
  const open = (more: Partial<ReclaimDependencies> = {}) => createTempReclaimer(folders, (_host, work) => work(), { ...dep, runCommand: (...input) => dep.runCommand!(...input), ...more });
  let reclaimer = open();
  const options: ReclaimOptions = { hostId, teamId, active: async () => state.active,
    places: async () => { if (state.failPlaces) throw new Error("unavailable"); return { used: state.used, team: state.team }; } };
  const check = async (after = HALF_HOUR) => { state.uptime += after; await reclaimer.check(options); };
  return {
    ...world, folders, folder, paths, state, options, dep, open, check,
    /** Until everything left alone has been so for two hours, and that check done. */
    idle: async (rounds = 5) => { for (let at = 0; at < rounds; at++) await check(); },
    /** The plugin starts anew, with nothing in memory. */
    restart: () => { reclaimer = open(); },
    missing: () => reclaimer.missing(hostId, teamId),
    stop: () => reclaimer.stop(),
    record: () => readRecord(paths, process.getuid!()),
    write: (record: ReclaimRecord) => writeRecord(paths, record),
    notice: () => existsSync(join(folder, "ATRIUM-REMOVED.md")) ? readFileSync(join(folder, "ATRIUM-REMOVED.md"), "utf8") : null,
    aside: (moving: NonNullable<ReclaimRecord["moving"]>, index = 0) => asidePath(folder, moving, index),
    at: (path: string) => join(folder, path),
  };
}
export type ReclaimFixture = Awaited<ReturnType<typeof reclaimFixture>>;
export const sameTimes = (path: string, change: () => void) => { const { atime, mtime } = lstatSync(path); change(); utimesSync(path, atime, mtime); };
export { existsSync, relative };
