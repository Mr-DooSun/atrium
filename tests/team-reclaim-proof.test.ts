import "./helpers/isolated-home.ts";
import assert from "node:assert/strict";
import { appendFileSync, chmodSync, copyFileSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, truncateSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { run } from "../server/core/exec.ts";
import { compiledFrom, provePythonCache, proveToolCache } from "../server/team/temp-proof.ts";
import { archiveFiles, proveNpmModules } from "../server/team/temp-proof-npm.ts";
import { proveUvEnvironment, type UvProofDependencies } from "../server/team/temp-proof-uv.ts";
import { existsSync, reclaimWorld, sameTimes, type ReclaimWorld } from "./helpers/team-reclaim.ts";
import { put } from "./helpers/team-temp.ts";

let world: ReclaimWorld;
before(() => { world = reclaimWorld(); });
after(() => world.dispose());
let count = 0;
const place = () => join(world.base, "work", String(++count));
const uv = (project: string, change: Partial<UvProofDependencies> = {}) => proveUvEnvironment({ runCommand: run, cache: world.uvCache, programs: [world.programs], pythons: world.pythons, untrusted: [join(world.base, "work")], ...change }, join(project, ".venv"));
const site = (project: string, path = "") => join(project, ".venv/lib/python3.13/site-packages", path);
const uvRuns = () => readFileSync(world.uvLog, "utf8").split("\n").filter(line => line.startsWith("venv -q")).length;

test("a .venv exactly as its lock file has it can be made again, and only uv itself runs for the proof", async () => {
  const project = world.uvProject(place(), { editable: true });
  world.compiled(site(project, "demo/__init__.py"));
  writeFileSync(world.uvLog, "");
  const proof = await uv(project);
  assert.equal(proof.python, "3.13");
  assert.equal(proof.editable, true);
  assert.match(proof.requirements, /^demo==1\.0 \\\n {4}--hash=sha256:[0-9a-f]{64}\n$/);
  const commands = readFileSync(world.uvLog, "utf8").trim().split("\n");
  assert.equal(commands.length, 2);
  assert.equal(commands[0], "--version");
  assert.match(commands[1], /^venv -q --no-project --managed-python --python 3\.13 --prompt=project /);
});

const uvCases: [string, (project: string) => void, RegExp, Partial<UvProofDependencies>?][] = [
  ["a package built here under a released version's number", project => world.install(join(project, ".venv"), "demo", "1.0", { ...world.demo, "demo/__init__.py": "value = 2\n" }), /differs from the locked package/],
  ["a package file edited by hand, its time put back", project => { const file = site(project, "demo/__init__.py"); sameTimes(file, () => writeFileSync(file, "value = 9\n")); }, /changed after it was installed/],
  ["a package the lock does not have", project => world.install(join(project, ".venv"), "extra", "3.0", { "extra.py": "" }), /extra 3\.0: not in the lock/],
  ["a package in another version than the lock's", project => { rmSync(site(project, "demo-1.0.dist-info"), { recursive: true }); world.install(join(project, ".venv"), "demo", "1.1", world.demo); }, /demo 1\.1: not in the lock/],
  ["a file no package has", project => { put(site(project, "notes.txt")); }, /file no package has: .*notes\.txt/],
  ["a file added to a package's own list", project => world.install(join(project, ".venv"), "demo", "1.0", { ...world.demo, "demo/more.py": "" }), /file the locked package does not have: demo\/more\.py/],
  ["an edited activate script", project => appendFileSync(join(project, ".venv/bin/activate"), "export TOKEN=1\n"), /environment file changed: bin\/activate/],
  ["an unknown setting", project => appendFileSync(join(project, ".venv/pyvenv.cfg"), "extra = 1\n"), /unknown setting/],
  ["bytecode without its source", project => { const file = world.compiled(site(project, "demo/__init__.py")); renameSync(file, join(dirname(file), "gone.cpython-313.pyc")); }, /file no package has/],
  ["a link to a folder elsewhere", project => symlinkSync(world.base, site(project, "linked")), /file no package has/],
  ["a package file that became a link", project => { const file = site(project, "demo/data.txt"); copyFileSync(file, join(project, "data.txt")); unlinkSync(file); symlinkSync(join(project, "data.txt"), file); }, /./],
  ["a repository inside", project => { mkdirSync(site(project, "demo/.git")); }, /repository inside/],
  ["packages from another index", project => { const lock = join(project, "uv.lock"); writeFileSync(lock, readFileSync(lock, "utf8").replace("https://pypi.org/simple", "https://packages.example.invalid/simple")); }, /not from PyPI/],
  ["a lock that names another file of the same version", project => { const lock = join(project, "uv.lock"); writeFileSync(lock, readFileSync(lock, "utf8").replace(/sha256:[0-9a-f]{64}/, "sha256:" + "0".repeat(64))); }, /original not in the cache/],
  ["an empty package cache", () => {}, /original not in the cache/, { cache: "/nonexistent" }],
  ["an interpreter uv does not manage", project => { const link = join(project, ".venv/bin/python"); unlinkSync(link); symlinkSync("/bin/sh", link); }, /not a Python that uv manages/],
  ["a package that lists a file outside the environment", project => world.install(join(project, ".venv"), "demo", "1.0", { ...world.demo, "../../../../outside.txt": "x" }), /file outside the environment/],
  ["a lock that has the same version twice", project => { const lock = join(project, "uv.lock"), text = readFileSync(lock, "utf8"); writeFileSync(lock, text + text.slice(text.indexOf("[[package]]"))); }, /demo 1\.0: not in the lock/],
  ["something written into its lock", project => writeFileSync(join(project, ".venv/.lock"), "x"), /environment file changed: \.lock/],
  ["no package in it", project => { rmSync(site(project, "demo"), { recursive: true }); rmSync(site(project, "demo-1.0.dist-info"), { recursive: true }); }, /nothing installed/],
  ["an environment of another uv version", project => { const file = join(project, ".venv/pyvenv.cfg"); writeFileSync(file, readFileSync(file, "utf8").replace("0.9.9", "0.9.8")); }, /not made by the installed uv/],
];
for (const [name, change, reason, dependencies] of uvCases) test("a .venv stays: " + name, async () => {
  const project = world.uvProject(place());
  await uv(project);
  change(project);
  await assert.rejects(uv(project, dependencies), reason);
});

test("of a package's script only the first line may differ", async () => {
  const project = world.uvProject(place());
  const lock = world.wheel("tool", "1.0", { "tool.py": "", "tool-1.0.data/scripts/run": "#!python\nprint(1)\n" });
  appendFileSync(join(project, "uv.lock"), "\n" + lock);
  const install = (script: string) => world.install(join(project, ".venv"), "tool", "1.0", { "tool.py": "", "../../../bin/run": script });
  install("#!/somewhere/.venv/bin/python\nprint(1)\n");
  await uv(project);
  install("#!/somewhere/.venv/bin/python\nprint(2)\n");
  await assert.rejects(uv(project), /script differs from the locked package/);
});

test("the checkout's own package counts only as a link to this very checkout", async () => {
  await uv(world.uvProject(place(), { editable: true }));
  await assert.rejects(uv(world.uvProject(place(), { editable: false })), /own package installed as a copy/);
  const plain = world.uvProject(place(), { editable: true });
  world.install(join(plain, ".venv"), "mine", "0.1", { "mine.pth": plain, "mine-0.1.dist-info/direct_url.json": JSON.stringify({ url: "file://" + plain, dir_info: {} }) });
  await assert.rejects(uv(plain), /own package installed as a copy/);
  const other = place();
  mkdirSync(other, { recursive: true });
  await assert.rejects(uv(world.uvProject(place(), { editable: true, url: "file://" + other })), /own package installed as a copy/);
  const mixed = world.uvProject(place(), { editable: true });
  world.install(join(mixed, ".venv"), "mine", "0.1", { "mine/__init__.py": "state = 'only here'\n", "mine-0.1.dist-info/direct_url.json": JSON.stringify({ url: "file://" + mixed, dir_info: { editable: true } }) });
  await assert.rejects(uv(mixed), /own package installed as a copy/);
});

test("the program an environment points at is never run", async () => {
  const project = world.uvProject(place()), ran = join(project, "ran");
  const trap = put(join(project, "trap"), `#!/bin/sh\ntouch '${ran}'\n`);
  chmodSync(trap, 0o755);
  unlinkSync(join(project, ".venv/bin/python"));
  symlinkSync(trap, join(project, ".venv/bin/python"));
  const before = uvRuns();
  await assert.rejects(uv(project), /not a Python that uv manages/);
  await assert.rejects(uv(project, { untrusted: [] }), /not a Python that uv manages/);
  assert.equal(existsSync(ran), false);
  assert.equal(uvRuns(), before);
});

test("neither uv nor its interpreters may lie in a team's or a working folder, by their real paths", async () => {
  const project = world.uvProject(place());
  const link = join(place(), "bin");
  mkdirSync(link, { recursive: true });
  symlinkSync(join(world.programs, "uv"), join(link, "uv"));
  await uv(project, { programs: [link] });
  const before = readFileSync(world.uvLog, "utf8");
  await assert.rejects(uv(project, { programs: [link], untrusted: [world.programs] }), /not made by the installed uv/);
  await assert.rejects(uv(project, { untrusted: [world.pythons] }), /not a Python that uv manages/);
  const alias = join(world.base, "alias");
  symlinkSync(world.programs, alias);
  await assert.rejects(uv(project, { untrusted: [alias] }), /not made by the installed uv/);
  assert.equal(readFileSync(world.uvLog, "utf8"), before);
});

test("an original with a file missing in the cache is no original", async () => {
  const own = reclaimWorld();
  try {
    const project = own.uvProject(join(own.base, "work"));
    const prove = () => proveUvEnvironment({ runCommand: run, cache: own.uvCache, programs: [own.programs], pythons: own.pythons, untrusted: [] }, join(project, ".venv"));
    await prove();
    truncateSync(join(own.uvCache, "archive-v0", readFileSync(join(project, "uv.lock"), "utf8").match(/sha256:([0-9a-f]{16})/)![1], "demo/data.txt"), 0);
    await assert.rejects(prove(), /original incomplete/);
  } finally { own.dispose(); }
});

const npm = (project: string, cache = world.npmCache) => proveNpmModules(cache, join(project, "node_modules"));
test("a node_modules folder exactly as its lock file has it can be made again, esbuild's own binary included", async () => {
  assert.match((await npm(world.npmProject(place()))).lock, /^[0-9a-f]{64}$/);
});
const editLock = (project: string, change: (packages: Record<string, Record<string, unknown>>) => void) => {
  const file = join(project, "package-lock.json"), lock = JSON.parse(readFileSync(file, "utf8"));
  change(lock.packages);
  writeFileSync(file, JSON.stringify(lock));
};
const npmCases: [string, (modules: string, project: string) => void, RegExp, string?][] = [
  ["a file edited by hand, its time put back", modules => { const file = join(modules, "left/index.js"); sameTimes(file, () => writeFileSync(file, "module.exports = 9;\n")); }, /differs from the locked package: left\/index\.js/],
  ["a file emptied", modules => truncateSync(join(modules, "left/index.js"), 0), /differs from the locked package/],
  ["a file with the contents of another package's", modules => copyFileSync(join(modules, "@scope/right/index.js"), join(modules, "left/index.js")), /differs from the locked package/],
  ["a file deleted", modules => unlinkSync(join(modules, "left/index.js")), /./],
  ["a package the lock does not have", modules => { put(join(modules, "extra/package.json"), "{}"); }, /file no package has: extra/],
  ["the cache of a tool", modules => { put(join(modules, ".cache/tool/1")); }, /file no package has: \.cache/],
  ["a package linked from elsewhere", (modules, project) => { rmSync(join(modules, "left"), { recursive: true }); symlinkSync(project, join(modules, "left")); }, /./],
  ["a command that leads outside", modules => symlinkSync("/bin/sh", join(modules, ".bin/sh")), /file no package has: \.bin\/sh/],
  ["a link between packages that is no command", modules => symlinkSync("index.js", join(modules, "left/alias.js")), /file no package has: left\/alias\.js/],
  ["a folder of commands inside a package", modules => { mkdirSync(join(modules, "left/.bin")); symlinkSync("../index.js", join(modules, "left/.bin/x")); }, /file no package has: left\/\.bin\/x/],
  ["no hash in the lock", (_modules, project) => editLock(project, packages => { delete packages["node_modules/left"].integrity; }), /no hash in the lock/],
  ["a package file that became a link", modules => { const file = join(modules, "left/index.js"); unlinkSync(file); symlinkSync("../@scope/right/index.js", file); }, /./],
  ["esbuild's binary changed once more", modules => writeFileSync(join(modules, "esbuild/bin/esbuild"), "patched\n"), /differs from the locked package: esbuild\/bin\/esbuild/],
  ["another version of esbuild's binary", (_modules, project) => editLock(project, packages => { packages["node_modules/esbuild"].version = "0.24.0"; }), /differs from the locked package: esbuild/],
  ["another file of esbuild with that binary's contents", modules => writeFileSync(join(modules, "esbuild/lib/main.js"), "binary\n"), /differs from the locked package: esbuild\/lib\/main\.js/],
  ["a workspace of the project", (_modules, project) => editLock(project, packages => { packages["node_modules/left"].link = true; }), /not from the npm registry/],
  ["another registry", (_modules, project) => editLock(project, packages => { packages["node_modules/left"].resolved = "https://registry.npmjs.org.example.invalid/left.tgz"; }), /not from the npm registry/],
  ["a lock path that leads out", (_modules, project) => editLock(project, packages => { packages["node_modules/../../x"] = {}; }), /unknown package path/],
  ["an empty package cache", () => {}, /original not in the cache/, "/nonexistent"],
];
for (const [name, change, reason, cache] of npmCases) test("a node_modules folder stays: " + name, async () => {
  const project = world.npmProject(place());
  await npm(project);
  change(join(project, "node_modules"), project);
  await assert.rejects(npm(project, cache), reason);
});
test("a damaged archive in npm's cache proves nothing", async () => {
  const own = reclaimWorld();
  try {
    const project = own.npmProject(join(own.base, "work"));
    const integrity = JSON.parse(readFileSync(join(project, "package-lock.json"), "utf8")).packages["node_modules/left"].integrity;
    const hex = Buffer.from(integrity.slice(7), "base64").toString("hex");
    appendFileSync(join(own.npmCache, "_cacache/content-v2/sha512", hex.slice(0, 2), hex.slice(2, 4), hex.slice(4)), "x");
    await assert.rejects(npm(project, own.npmCache), /original damaged/);
  } finally { own.dispose(); }
});
test("a cut-off archive is refused instead of read as a shorter one", () => {
  const header = Buffer.alloc(512);
  header.write("package/a"); header.write("00000002000\0", 124); header.write("0", 156);
  assert.throws(() => [...archiveFiles(header)], /unreadable package archive/);
});

test("bytecode counts only while its header names the source beside it", async () => {
  const folder = place(), source = put(join(folder, "a.py"), "x = 1\n"), file = world.compiled(source);
  await provePythonCache(dirname(file));
  assert.equal(await compiledFrom(world.compiled(source, "cpython-313-pytest-8.3.4"), true), true);
  await assert.rejects(provePythonCache(dirname(file)), /not compiled/);
  rmSync(dirname(file), { recursive: true });
  world.compiled(source);
  utimesSync(source, new Date(), new Date(Date.now() - 100_000));
  await assert.rejects(provePythonCache(dirname(file)), /not compiled/);
  world.compiled(source);
  writeFileSync(source, "x = 1234\n");
  await assert.rejects(provePythonCache(dirname(file)), /not compiled/);
  world.compiled(source);
  sameTimes(source, () => writeFileSync(source, "x = 12345\n"));
  await assert.rejects(provePythonCache(dirname(file)), /not compiled/);
  world.compiled(source);
  // A header that names a hash of the source instead, and the right name in another folder.
  const bytes = readFileSync(file); bytes[4] = 1; writeFileSync(file, bytes);
  await assert.rejects(provePythonCache(dirname(file)), /not compiled/);
  world.compiled(source);
  assert.equal(await compiledFrom(file), true);
  mkdirSync(join(folder, "elsewhere")); copyFileSync(file, join(folder, "elsewhere", "a.cpython-313.pyc"));
  assert.equal(await compiledFrom(join(folder, "elsewhere", "a.cpython-313.pyc")), false);
  put(join(dirname(file), "notes.txt"));
  await assert.rejects(provePythonCache(dirname(file)), /not compiled/);
  unlinkSync(join(dirname(file), "notes.txt"));
  unlinkSync(source);
  await assert.rejects(provePythonCache(dirname(file)), /not compiled/);
  mkdirSync(join(folder, "empty/__pycache__"), { recursive: true });
  await assert.rejects(provePythonCache(join(folder, "empty/__pycache__")), /empty/);
});

test("a tool's cache needs the tool's mark and nothing else in it", async () => {
  const mark = "Signature: 8a477f597d28d172789f06886806bc55\n";
  for (const [name, files] of [[".ruff_cache", ["0.14.1/123456", ".gitignore"]], [".mypy_cache", ["3.13/app.meta.json", "missing_stubs"]]] as const) {
    const folder = join(place(), name);
    for (const file of files) put(join(folder, file));
    await assert.rejects(proveToolCache(folder), /ENOENT/);
    put(join(folder, "CACHEDIR.TAG"), "Signature: other\n");
    await assert.rejects(proveToolCache(folder), /no cache mark/);
    put(join(folder, "CACHEDIR.TAG"), mark);
    await proveToolCache(folder);
    put(join(folder, "notes.md"));
    await assert.rejects(proveToolCache(folder), /unknown file/);
  }
});
