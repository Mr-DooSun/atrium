import "./helpers/isolated-home.ts";
import assert from "node:assert/strict";
import { appendFileSync, cpSync, mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { scanFolder } from "../server/team/temp-reclaim-scan.ts";
import { existsSync, reclaimFixture, type ReclaimFixture } from "./helpers/team-reclaim.ts";
import { git, put, repository } from "./helpers/team-temp.ts";

const withFixture = (run: (f: ReclaimFixture) => Promise<void>) => async () => {
  const f = await reclaimFixture();
  try { await run(f); } finally { f.dispose(); }
};

test("nothing below results, repositories, our own folder or another candidate is ever a candidate", withFixture(async f => {
  f.uvProject(f.at("co"));
  const closed = ["dist", "build", "out", "coverage", "test-results", "playwright-report", "target", ".next", "Dist"];
  for (const name of closed) { cpSync(f.at("co/.venv"), f.at(`co/${name}/app/.venv`), { recursive: true }); f.compiled(put(f.at(`co/${name}/app/a.py`), "x\n")); }
  // Whole projects, with a lock file Git tracks, in the same places.
  const inside = ["co/dist/project", "co/.git/project", ".atrium-reclaim/project", "co/node_modules/project"];
  mkdirSync(f.at(".atrium-reclaim"), { mode: 0o700 });
  for (const path of inside) f.uvProject(f.at(path));
  await f.idle();
  assert.equal(existsSync(f.at("co/.venv")), false);
  for (const name of closed) { assert.ok(existsSync(f.at(`co/${name}/app/.venv/pyvenv.cfg`)), name); assert.ok(existsSync(f.at(`co/${name}/app/__pycache__`)), name); }
  for (const path of inside) assert.ok(existsSync(f.at(path + "/.venv/pyvenv.cfg")), path);
  assert.deepEqual((await f.record()).removals.map(item => item.path), ["co/.venv"]);
}));

test("tracked files protect a folder, also from a repository further out and in another spelling", withFixture(async f => {
  const plain = f.uvProject(f.at("plain"));
  const own = f.uvProject(f.at("own"));
  git(own, "add", "-f", ".venv/pyvenv.cfg"); git(own, "commit", "-qm", "environment");
  const outer = f.checkout(f.at("outer"), { "file.txt": "x" });
  const inner = f.uvProject(join(outer, "inner"));
  renameSync(join(inner, ".git"), join(f.base, "inner-git"));
  git(outer, "add", "-f", "inner"); git(outer, "commit", "-qm", "all");
  renameSync(join(f.base, "inner-git"), join(inner, ".git"));
  const caches = f.checkout(f.at("caches"), { "a.py": "a = 1\n", "b/b.py": "b = 1\n" });
  f.compiled(join(caches, "a.py")); f.compiled(join(caches, "b/b.py"));
  git(caches, "add", "a.py", "__pycache__"); git(caches, "commit", "-qm", "bytecode");
  git(caches, "-c", "core.ignorecase=false", "mv", "__pycache__", "x"); git(caches, "-c", "core.ignorecase=false", "mv", "x", "__PYCACHE__"); git(caches, "commit", "-qm", "spelling");
  renameSync(join(caches, "__PYCACHE__"), join(caches, "__pycache__"));
  await f.idle();
  assert.equal(existsSync(join(plain, ".venv")), false);
  assert.ok(existsSync(join(own, ".venv/pyvenv.cfg")));
  assert.ok(existsSync(join(inner, ".venv/pyvenv.cfg")));
  assert.ok(existsSync(join(caches, "__pycache__")));
  assert.equal(existsSync(join(caches, "b/__pycache__")), false);
}));

test("an environment needs its lock file in Git; outside a checkout only bytecode goes", withFixture(async f => {
  const untracked = f.uvProject(f.at("untracked"));
  git(untracked, "rm", "-q", "--cached", "uv.lock"); git(untracked, "commit", "-qm", "no lock");
  const none = f.uvProject(f.at("none"));
  renameSync(join(none, "uv.lock"), join(none, "requirements.txt"));
  const copy = f.uvProject(f.at("copy"));
  renameSync(join(copy, ".git"), join(f.base, "copy-git"));
  f.compiled(join(copy, "app.py"));
  put(join(copy, ".ruff_cache/CACHEDIR.TAG"), "Signature: 8a477f597d28d172789f06886806bc55\n");
  const named = f.uvProject(f.at("named"));
  renameSync(join(named, ".venv"), join(named, "venv"));
  await f.idle();
  for (const path of ["untracked/.venv", "none/.venv", "copy/.venv", "copy/.ruff_cache", "named/venv"]) assert.ok(existsSync(f.at(path)), path);
  assert.equal(existsSync(f.at("copy/__pycache__")), false);
}));

test("a folder of another user, or with a name the notice could not show, is no candidate", withFixture(async f => {
  for (const name of ["co", "a\nb", "a\x1bb"]) f.uvProject(f.at(name));
  const candidates = async (uid: number) => (await scanFolder({ now: Date.now, walkTimeoutMs: 60_000 }, f.folder, uid)).groups.flatMap(group => group.candidates.map(item => item.path));
  assert.deepEqual(await candidates(process.getuid!()), ["co/.venv"]);
  assert.deepEqual(await candidates(process.getuid!() + 1), []);
}));

test("in a checkout the caches of mypy and ruff go as well", withFixture(async f => {
  const project = f.checkout(f.at("co"), { "a.py": "a = 1\n" });
  for (const file of [".ruff_cache/0.14.1/1", ".mypy_cache/3.13/a.meta.json"]) put(join(project, file));
  for (const name of [".ruff_cache", ".mypy_cache"]) put(join(project, name, "CACHEDIR.TAG"), "Signature: 8a477f597d28d172789f06886806bc55\n");
  put(join(project, ".pytest_cache/CACHEDIR.TAG"), "Signature: 8a477f597d28d172789f06886806bc55\n");
  await f.idle();
  assert.deepEqual([".ruff_cache", ".mypy_cache", ".pytest_cache"].map(name => existsSync(join(project, name))), [false, false, true]);
  assert.equal((await f.record()).caches[0].count, 2);
}));

test("Git is never asked in a repository whose settings could make it run something", withFixture(async f => {
  const ran = join(f.base, "ran");
  for (const [name, setting] of [["filter", `[filter "x"]\n\tclean = touch '${ran}'\n`], ["include", `[include]\n\tpath = /dev/null\n`], ["unknown", "[future]\n\tcommand = x\n"]]) {
    f.uvProject(f.at(name));
    appendFileSync(f.at(name + "/.git/config"), setting);
  }
  const linked = f.uvProject(f.at("linked"));
  renameSync(join(linked, ".git/config"), join(f.base, "config"));
  symlinkSync(join(f.base, "config"), join(linked, ".git/config"));
  const objects = f.uvProject(f.at("objects"));
  renameSync(join(objects, ".git/objects"), join(f.base, "objects"));
  symlinkSync(join(f.base, "objects"), join(objects, ".git/objects"));
  await f.idle();
  for (const name of ["filter", "include", "unknown", "linked", "objects"]) assert.ok(existsSync(f.at(name + "/.venv")), name);
  assert.equal(existsSync(ran), false);
}));

test("a worktree of a repository outside the folder is judged by that repository's settings", withFixture(async f => {
  for (const [name, extra] of [["good", ""], ["bad", "[filter \"x\"]\n\tclean = false\n"]]) {
    const source = f.uvProject(join(f.base, "repositories", name));
    git(source, "worktree", "add", "-q", "--detach", f.at(name));
    renameSync(join(source, ".venv"), f.at(name + "/.venv"));
    writeFileSync(f.at(name + "/.venv/bin/activate"), readFileSync(f.at(name + "/.venv/bin/activate"), "utf8").replaceAll(source, f.at(name)));
    appendFileSync(join(source, ".git/config"), extra);
  }
  await f.idle();
  assert.equal(existsSync(f.at("good/.venv")), false);
  assert.ok(existsSync(f.at("bad/.venv")));
}));

test("a team whose folder is itself a checkout is left alone, without a file of ours in it", withFixture(async f => {
  repository(f.folder);
  f.uvProject(f.at("co"));
  await f.idle();
  assert.ok(existsSync(f.at("co/.venv")));
  assert.equal(git(f.folder, "status", "--porcelain").trim(), "?? co/");
}));

test("a candidate that is a link stays, and so does what it points at", withFixture(async f => {
  const real = f.uvProject(join(f.base, "elsewhere"));
  const project = f.checkout(f.at("co"), { "uv.lock": readFileSync(join(real, "uv.lock"), "utf8") });
  symlinkSync(join(real, ".venv"), join(project, ".venv"));
  mkdirSync(f.at("top"));
  symlinkSync(join(real, "node_modules"), f.at("top/node_modules"));
  await f.idle();
  assert.ok(existsSync(join(project, ".venv/pyvenv.cfg")));
  assert.ok(existsSync(join(real, ".venv/pyvenv.cfg")));
}));
