import "./helpers/isolated-home.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createTempFolders } from "../server/team/temp-folder.ts";
import type { ReclaimDependencies } from "../server/team/temp-reclaim.ts";
import { MAX_CACHE_BATCHES, MAX_REMOVALS, noticeText, type Removal } from "../server/team/temp-reclaim-record.ts";
import { run } from "../server/core/exec.ts";
import { existsSync, HALF_HOUR, hostId, reclaimFixture, teamId, type ReclaimFixture } from "./helpers/team-reclaim.ts";
import { git, ok, put } from "./helpers/team-temp.ts";

const withFixture = (work: (f: ReclaimFixture) => Promise<void>, overrides: Partial<ReclaimDependencies> = {}) => async () => {
  const f = await reclaimFixture(overrides);
  try { await work(f); } finally { f.dispose(); }
};
const read = (path: string) => execFileSync("cat", [path]);
const FIRST_LINE = "<!-- Written by Atrium. Changes to this file are lost. -->";
/** A project with an environment that would go at the next check. */
async function ready(f: ReclaimFixture, path = "co") {
  f.uvProject(f.at(path));
  await f.idle(4);
  return f.at(path + "/.venv");
}

test("an unused environment goes after two hours, recorded and explained; everything else stays", withFixture(async f => {
  const project = f.uvProject(f.at("co"), { editable: true });
  f.npmProject(f.at("web"));
  for (let at = 0; at < 50; at++) f.compiled(put(join(project, `package${at}`, "a.py"), "x = 1\n"));
  put(join(project, "work.txt"), "not committed");
  put(join(project, ".env"), "SECRET=1");
  put(join(project, "dist/app.js"));
  const before = git(project, "status", "--porcelain", "--ignored");
  await f.idle(4);
  assert.ok(existsSync(join(project, ".venv")));
  assert.equal(f.notice(), null);
  await f.check();
  assert.equal(existsSync(join(project, ".venv")), false);
  assert.equal(existsSync(f.at("web/node_modules")), false);
  assert.equal(existsSync(join(project, "package0/__pycache__")), false);
  assert.equal(git(project, "status", "--porcelain", "--ignored"), before.split("\n").filter(line => !line.includes(".venv") && !line.includes("__pycache__")).join("\n"));
  assert.deepEqual(readdirSync(f.at(".atrium-reclaim")), ["lists"]);
  const record = await f.record();
  assert.equal(record.moving, null);
  assert.equal(record.runner, null);
  assert.deepEqual(record.removals.map(item => [item.path, item.kind, item.python, item.editable, item.aside]), [["co/.venv", "uv-environment", "3.13", true, null], ["web/node_modules", "npm-modules", null, false, null]]);
  // One entry for all bytecode, not fifty.
  assert.equal(record.caches.length, 1);
  assert.equal(record.caches[0].count, 50);
  assert.equal(record.caches[0].examples.length, 5);
  const notice = f.notice()!;
  assert.ok(notice.startsWith(FIRST_LINE + "\n"));
  for (const text of [`cd ${project} && uv sync --frozen --python 3.13`, `cd ${f.at("web")} && npm ci`, f.uvCache, f.npmCache, "Python: 3.13", record.removals[0].at, "uv pip install --no-deps -e ."]) assert.ok(notice.includes(text), text);
  assert.match(readFileSync(f.at(record.removals[0].list!), "utf8"), /^demo==1\.0/);
  assert.equal(lstatSync(f.paths.reclaimed).mode & 0o777, 0o600);
}));

test("removing one environment is no use of the others beside it", withFixture(async f => {
  f.uvProject(f.at("co"));
  const tool = f.uvProject(join(f.base, "tool"));
  for (const name of ["uv.lock", ".venv"]) execFileSync("cp", ["-Rp", join(tool, name), f.at("co/tool-" + name)]);
  mkdirSync(f.at("co/tool"));
  for (const name of ["uv.lock", ".venv"]) renameSync(f.at("co/tool-" + name), f.at("co/tool/" + name));
  writeFileSync(f.at("co/tool/.venv/bin/activate"), readFileSync(f.at("co/tool/.venv/bin/activate"), "utf8").replaceAll(tool, f.at("co/tool")));
  git(f.at("co"), "add", "."); git(f.at("co"), "commit", "-qm", "tool");
  await f.idle(3);
  // Read, but nothing in the checkout changed.
  read(f.at("co/tool/.venv/pyvenv.cfg"));
  await f.idle(2);
  assert.deepEqual([existsSync(f.at("co/.venv")), existsSync(f.at("co/tool/.venv"))], [false, true]);
  await f.idle(2);
  assert.ok(existsSync(f.at("co/tool/.venv")));
  await f.check();
  assert.equal(existsSync(f.at("co/tool/.venv")), false);
}));

const uses: [string, (f: ReclaimFixture) => void][] = [
  ["a program read it", f => { read(f.at("co/.venv/pyvenv.cfg")); }],
  ["a file of the checkout changed", f => { put(f.at("co/new.txt")); }],
  ["a file came and went", f => { put(f.at("co/new.txt")); unlinkSync(f.at("co/new.txt")); }],
  ["it was installed again", f => { rmSync(f.at("co/.venv"), { recursive: true }); execFileSync(join(f.programs, "uv"), ["venv", "--prompt=project", f.at("co/.venv")]); f.install(f.at("co/.venv"), "demo", "1.0", f.demo); }],
  ["a commit was made", f => { git(f.at("co"), "commit", "-q", "--allow-empty", "-m", "more"); }],
];
for (const [name, use] of uses) test("the two hours start again when " + name, withFixture(async f => {
  const environment = await ready(f);
  use(f);
  await f.idle(4);
  assert.ok(existsSync(environment));
  await f.check();
  assert.equal(existsSync(environment), false);
}));

test("listing and measuring an environment is no use of it", withFixture(async f => {
  const environment = await ready(f);
  execFileSync("du", ["-sk", environment]); execFileSync("find", [environment, "-newer", "/etc/hosts"]);
  await f.check();
  assert.equal(existsSync(environment), false);
}));

test("Node reading any one package is a use of node_modules", withFixture(async f => {
  f.npmProject(f.at("web"));
  await f.idle(4);
  execFileSync(process.execPath, ["-e", "require('@scope/right')"], { cwd: f.at("web") });
  await f.idle(4);
  assert.ok(existsSync(f.at("web/node_modules")));
  await f.check();
  assert.equal(existsSync(f.at("web/node_modules")), false);
}));

test("a short use while the contents are compared", async () => {
  const f = await reclaimFixture();
  try {
    const environment = await ready(f), inner = f.dep.runCommand!;
    f.dep.runCommand = async (command, args, options) => {
      if (command.endsWith("/uv") && args[0] === "venv") read(join(environment, "pyvenv.cfg"));
      return inner(command, args, options);
    };
    f.restart();
    await f.check(0);
    await f.idle(6);
    assert.ok(existsSync(environment), "used seconds ago, yet removed");
  } finally { f.dispose(); }
});
test("a package read while node_modules is compared keeps it for two more hours", withFixture(async f => {
  f.npmProject(f.at("web"));
  await f.idle(4);
  f.state.steps.read = () => { delete f.state.steps.read; read(f.at("web/node_modules/@scope/right/package.json")); };
  await f.idle(5);
  assert.ok(existsSync(f.at("web/node_modules")));
  assert.ok(!f.state.seen.includes("journaled"));
  await f.check();
  assert.equal(existsSync(f.at("web/node_modules")), false);
}));

const occupants: [string, (f: ReclaimFixture) => void][] = [
  ["a session or terminal stands in the checkout", f => { f.state.used = [f.at("co")]; }],
  ["one stands there through a link", f => { symlinkSync(f.at("co"), join(f.base, "link")); f.state.used = [join(f.base, "link")]; }],
  ["a process works in the checkout", f => { f.state.processes = [{ pid: 7, cwd: f.at("co/sub") }]; }],
  ["a process has a file of it open", f => { f.state.processes = [{ pid: 7, open: [f.at("co/.venv/lib/x.so")] }]; }],
  ["a command line names the checkout", f => { f.state.processes = [{ pid: 7, cwd: "/", command: `node ${f.at("co/server.js")}` }]; }],
  ["a command line names it from its own folder", f => { f.state.processes = [{ pid: 7, cwd: f.folder, command: "node co/server.js" }]; }],
  ["an environment variable names it", f => { f.state.processes = [{ pid: 7, cwd: "/", command: "python -c x", environment: `PYTHONPATH=${f.at("co/.venv/lib")}` }]; }],
  ["a process runs the same interpreter and cannot be placed", f => { f.state.processes = [{ pid: 7, cwd: "/", command: "python -c x", open: [join(f.pythons, "cpython-3.13/bin/python3.13")] }]; }],
];
for (const [name, occupy] of occupants) test("an environment stays while " + name, withFixture(async f => {
  const environment = await ready(f);
  occupy(f);
  await f.idle(8);
  assert.ok(existsSync(environment));
  f.state.used = []; f.state.processes = [];
  await f.idle(4);
  assert.equal(existsSync(environment), false);
}));

test("processes of another checkout and one whose name only begins the same do not count", withFixture(async f => {
  const environment = await ready(f), other = f.uvProject(f.at("co-2"));
  f.state.used = [other, f.folder, "/"];
  f.state.processes = [{ pid: 7, cwd: other, command: `${other}/.venv/bin/python -c x`, open: [join(f.pythons, "cpython-3.13/bin/python3.13")], environment: `TMPDIR=${f.folder} PWD=${f.at("co")}` },
    { pid: 8, cwd: f.folder, command: "python -c x", environment: `PATH=/bin:${other}/.venv/bin`, open: [join(f.pythons, "cpython-3.13/bin/python3.13")] }];
  await f.check();
  assert.equal(existsSync(environment), false);
  assert.ok(existsSync(join(other, ".venv")));
}));

test("an environment other checkouts use through a link waits for all of them", withFixture(async f => {
  const environment = await ready(f);
  const other = f.checkout(f.at("other"), { "a.txt": "a" });
  symlinkSync(environment, join(other, ".venv"));
  symlinkSync(join(environment, "bin/python"), f.at("co-python"));
  await f.idle(4);
  assert.ok(existsSync(environment), "the link's own checkout was not quiet long enough, and one at the top belongs to nobody");
  unlinkSync(f.at("co-python"));
  put(join(other, "a.txt"), "b");
  await f.idle(4);
  assert.ok(existsSync(environment));
  await f.check();
  assert.equal(existsSync(environment), false);
}));
test("a link to it from a working folder of the team keeps an environment", withFixture(async f => {
  const environment = await ready(f), work = join(f.base, "work");
  mkdirSync(join(work, "tools"), { recursive: true });
  symlinkSync(join(environment, "bin/python"), join(work, "tools/python"));
  f.state.team = [work];
  await f.check();
  assert.ok(existsSync(environment));
  f.state.team = [join(f.base, "not-there")];
  await f.check();
  assert.ok(existsSync(environment), "a working folder that cannot be read");
  unlinkSync(join(work, "tools/python"));
  f.state.team = [work];
  await f.check();
  assert.equal(existsSync(environment), false);
}));

test("time counts only while checks run: neither sleep, the clock nor a stop adds any", withFixture(async f => {
  f.uvProject(f.at("co"));
  await f.check();
  await f.check(10 * HALF_HOUR);
  assert.equal((await f.record()).environments["co/.venv"].quiet, HALF_HOUR);
  f.restart();
  await f.check(10 * HALF_HOUR);
  assert.equal((await f.record()).environments["co/.venv"].quiet, HALF_HOUR, "the first check after a start");
  await f.check(-5 * HALF_HOUR);
  assert.equal((await f.record()).environments["co/.venv"].quiet, HALF_HOUR);
  await f.idle(3);
  assert.equal(existsSync(f.at("co/.venv")), false);
}));
test("a use while the daemon was off is noticed after it", withFixture(async f => {
  const environment = await ready(f);
  f.restart();
  read(join(environment, "pyvenv.cfg"));
  await f.idle(4);
  assert.ok(existsSync(environment));
}));

test("a command added to an environment starts its time anew, though nothing read it", withFixture(async f => {
  const environment = await ready(f);
  put(join(environment, "bin/tool"));
  await f.check();
  assert.equal((await f.record()).environments["co/.venv"].quiet, 0);
}));

test("what cannot be proved is not compared again until it changes", withFixture(async f => {
  const environment = await ready(f);
  const activate = join(environment, "bin/activate"), text = readFileSync(activate, "utf8");
  writeFileSync(activate, text + "export TOKEN=1\n");
  const proofs = () => readFileSync(f.uvLog, "utf8").length;
  const first = proofs();
  await f.check();
  assert.equal((await f.record()).environments["co/.venv"].refused, 4 * HALF_HOUR);
  const before = proofs();
  assert.ok(before > first);
  await f.idle(6);
  assert.equal(proofs(), before);
  assert.ok(existsSync(environment));
  writeFileSync(activate, text);
  read(join(environment, "pyvenv.cfg"));
  await f.idle(5);
  assert.equal(existsSync(environment), false);
}));

test("the notice never writes through a link and replaces only an earlier notice", withFixture(async f => {
  const environment = await ready(f), mine = put(join(f.base, "mine.txt"), "mine\n"), notice = f.at("ATRIUM-REMOVED.md");
  const keeps = async (name: string) => { await f.check(); assert.ok(existsSync(join(environment, "pyvenv.cfg")), name); };
  symlinkSync(mine, notice); await keeps("a link"); assert.equal(readFileSync(mine, "utf8"), "mine\n"); assert.ok(lstatSync(notice).isSymbolicLink());
  unlinkSync(notice); symlinkSync(join(f.base, "not-there"), notice); await keeps("a link to nothing"); assert.equal(existsSync(join(f.base, "not-there")), false);
  unlinkSync(notice); put(notice, "my notes\n"); await keeps("somebody's file"); assert.equal(readFileSync(notice, "utf8"), "my notes\n");
  unlinkSync(notice); mkdirSync(notice); await keeps("a folder");
  rmSync(notice, { recursive: true }); execFileSync("mkfifo", [notice]); await keeps("a pipe");
  unlinkSync(notice); put(notice, FIRST_LINE + "\nold\n");
  await f.check();
  assert.equal(existsSync(environment), false);
  assert.ok(f.notice()!.includes("co/.venv"));
}));
test("the notice names what is decided or done, never what is only being moved", () => {
  const removal: Removal = { path: "x/.venv", kind: "uv-environment", at: new Date().toISOString(), bytes: 1, cache: "/c", python: "3.13", list: null, editable: false, aside: null };
  const text = (state: "moving" | "deleting") => noticeText("/t", { removals: [], caches: [], moving: { nonce: "n", at: removal.at, state, items: [], removal } });
  assert.ok(!text("moving").includes("x/.venv"));
  assert.ok(text("deleting").includes("cd /t/x && uv sync --frozen --python 3.13`"));
  assert.ok(noticeText("/t it's", { removals: [removal], caches: [], moving: null }).includes("cd '/t it'\\''s/x' && uv sync --frozen --python 3.13`"));
});
test("our own folder must be a real one only this user can enter", withFixture(async f => {
  f.uvProject(f.at("co"));
  const away = join(f.base, "away");
  mkdirSync(away, { mode: 0o700 });
  symlinkSync(away, f.at(".atrium-reclaim"));
  await f.idle(6);
  assert.ok(existsSync(f.at("co/.venv")));
  assert.deepEqual(readdirSync(away), []);
  unlinkSync(f.at(".atrium-reclaim")); mkdirSync(f.at(".atrium-reclaim"), { mode: 0o755 }); chmodSync(f.at(".atrium-reclaim"), 0o755);
  await f.idle(6);
  assert.ok(existsSync(f.at("co/.venv")));
}));

const failures: [string, (f: ReclaimFixture) => void][] = [
  ["the list of open files fails", f => { f.state.lsof = () => ({ ...ok(""), code: 1 }); }],
  ["it misses our own process", f => { f.state.lsof = () => ok("p1\nfcwd\nn/\n"); }],
  ["it is cut off", f => { f.state.lsof = text => ({ ...ok(text), truncated: true }); }],
  ["it takes too long", f => { f.state.lsof = text => ({ ...ok(text), timedOut: true }); }],
  ["the process list warns", f => { f.state.ps = text => ({ ...ok(text), stderr: "some processes are missing" }); }],
  ["the process list is empty", f => { f.state.ps = () => ok(""); }],
  ["sessions cannot be listed", f => { f.state.failPlaces = true; }],
];
for (const [name, fail] of failures) test("nothing goes when " + name, withFixture(async f => {
  const environment = await ready(f);
  fail(f);
  await f.idle(6);
  assert.ok(existsSync(environment));
}));
const commands: [string, (command: string) => boolean][] = [["Git", command => command === "git"], ["uv", command => command.endsWith("/uv")], ["touch", command => command === "touch"], ["ps for our own start time", command => command.endsWith("ps")]];
for (const [name, matches] of commands) test(`nothing goes when ${name} fails`, async () => {
  let broken = false;
  const f = await reclaimFixture();
  try {
    const environment = await ready(f);
    const inner = f.dep.runCommand!;
    f.dep.runCommand = async (command, args, options) => broken && matches(command) ? { ...ok(""), code: 1 } : inner(command, args, options);
    f.restart();
    broken = true;
    await f.idle(6);
    assert.ok(existsSync(environment));
  } finally { f.dispose(); }
});
test("nothing goes on a disk that keeps no access times", async () => {
  const f = await reclaimFixture();
  try {
    f.uvProject(f.at("co"));
    const inner = f.dep.runCommand!;
    // As if every mark were gone at once, and as if none could be set.
    for (const answer of [ok(""), null]) {
      f.dep.runCommand = async (command, args, options) => command !== "touch" ? inner(command, args, options) :
        answer ?? run("touch", ["-t", "203001010000", args.at(-1)!], options);
      f.restart();
      await f.idle(6);
      assert.ok(existsSync(f.at("co/.venv")));
    }
  } finally { f.dispose(); }
});

test("only a working team's folder of this very daemon is looked at", withFixture(async f => {
  f.state.active = false;
  f.uvProject(f.at("co"));
  await f.idle(2);
  assert.deepEqual([existsSync(f.paths.reclaimed), existsSync(f.at(".atrium-reclaim"))], [false, false], "not even looked at");
  f.state.active = true;
  const environment = f.at("co/.venv");
  await f.idle(4);
  f.state.active = false;
  await f.idle(3);
  assert.ok(existsSync(environment));
  f.state.active = true;
  const foreign = createTempFolders({ path: f.base, aliases: [], uid: process.getuid!() }, "/another-home");
  assert.equal(await foreign.live(hostId, teamId), null);
  const owner = JSON.parse(readFileSync(f.paths.owner, "utf8"));
  writeFileSync(f.paths.owner, JSON.stringify({ ...owner, home: "/another-home" }));
  await f.idle(6);
  assert.ok(existsSync(environment));
  writeFileSync(f.paths.owner, JSON.stringify({ ...owner, state: "pending" }));
  await f.idle(6);
  assert.ok(existsSync(environment));
}));

test("the record keeps a bounded number of entries, never dropping the one in progress", withFixture(async f => {
  await ready(f);
  const removal: Removal = { path: "x/.venv", kind: "uv-environment", at: new Date().toISOString(), bytes: 1, cache: "/c", python: "3.13", list: null, editable: false, aside: null };
  const record = await f.record();
  await f.write({ ...record, removals: Array.from({ length: MAX_REMOVALS + 5 }, (_, at) => ({ ...removal, path: `x${at}/.venv` })),
    caches: Array.from({ length: MAX_CACHE_BATCHES + 5 }, () => ({ at: removal.at, count: 1, bytes: 1, examples: [] })) });
  f.state.steps.committed = async () => { assert.equal((await f.record()).moving!.items[0].path, "co/.venv"); };
  await f.check();
  const after = await f.record();
  assert.equal(after.removals.length, MAX_REMOVALS);
  assert.equal(after.removals.at(-1)!.path, "co/.venv");
  assert.equal(after.caches.length, MAX_CACHE_BATCHES);
}));

test("a removed environment counts as missing until it is made again or its project is gone", withFixture(async f => {
  await ready(f);
  f.npmProject(f.at("web"));
  await f.idle(5);
  assert.equal(await f.missing(), 2);
  mkdirSync(f.at("co/.venv"));
  assert.equal(await f.missing(), 1);
  rmSync(f.at("web"), { recursive: true });
  assert.equal(await f.missing(), 0);
}));

test("forgetting a deleted team removes its record too", withFixture(async f => {
  await ready(f);
  await f.check();
  assert.ok(existsSync(f.paths.reclaimed));
  await f.folders.forget(hostId, teamId);
  assert.ok(existsSync(f.paths.reclaimed), "its folder is still there");
  rmSync(f.folder, { recursive: true });
  await f.folders.forget(hostId, teamId);
  assert.deepEqual([existsSync(f.paths.reclaimed), existsSync(f.paths.owner)], [false, false]);
}));
