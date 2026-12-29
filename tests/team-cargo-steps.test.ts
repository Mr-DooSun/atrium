import "./helpers/isolated-home.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { cargoAside } from "../server/team/cargo-cleaner.ts";
import { measureGroups } from "../server/team/reclaimable.ts";
import { build, withFixture, type Fixture } from "./helpers/team-cargo.ts";
import { git, ok, put } from "./helpers/team-temp.ts";

const processes: [string, (f: Fixture) => Fixture["state"]["processes"][number]][] = [
  ["cargo at work in the workspace", f => ({ pid: 7, cwd: join(f.tree, "server/src"), command: "/opt/homebrew/bin/cargo watch" })],
  ["rust-analyzer in the workspace", f => ({ pid: 7, cwd: join(f.tree, "server"), command: "rust-analyzer" })],
  ["cargo told of the workspace from outside", f => ({ pid: 7, cwd: "/", command: `cargo build --manifest-path ${f.tree}/server/Cargo.toml` })],
  ["cargo at an unknown place", () => ({ pid: 7, command: "cargo build" })],
  ["another checkout's build with the lock open", f => ({ pid: 7, cwd: "/elsewhere", open: [join(f.target, "debug/.cargo-lock")] })],
  ["a program started from it", f => ({ pid: 7, cwd: f.tree, command: "server/target/debug/my-app --port 1" })],
  ["a shell standing in it", f => ({ pid: 7, cwd: join(f.target, "debug") })],
  ["a process that names it in its environment", f => ({ pid: 7, cwd: "/", environment: `CARGO_TARGET_DIR=${f.target}` })],
];
for (const [name, process_] of processes) test(`${name} keeps it`, withFixture(async f => {
  build(f.target);
  await f.check(4);
  f.state.processes = [process_(f)];
  await f.check(2);
  assert.ok(existsSync(f.target));
  assert.equal(f.kept(), "busy");
  // The two hours begin when that has ended.
  f.state.processes = [];
  await f.check(3);
  assert.ok(existsSync(f.target));
}));

const asideOf = (f: Fixture) => join(f.tree, "server", f.aside()[0], "target");
const races: [string, string, (f: Fixture) => void][] = [
  ["journaled", "it is replaced", f => { renameSync(f.target, f.target + "-old"); build(f.target); }],
  ["moved", "a build has it open", f => { f.state.processes = [{ pid: 7, cwd: "/", open: [join(asideOf(f), "debug/.cargo-lock")] }]; }],
  ["moved", "a build starts beside it", f => { f.state.processes = [{ pid: 7, cwd: join(f.tree, "server"), command: "cargo build" }]; }],
  ["moved", "a session begins to work there", f => { f.state.working = [f.tree]; }],
  ["moved", "its contents change", f => { put(join(asideOf(f), "debug/deps/new.rlib")); }],
  ["moved", "it is read", f => { execFileSync("cat", [join(asideOf(f), ".rustc_info.json")]); }],
  ["moved", "the worktree is the team's no more", f => { f.state.still = false; }],
  ["moved", "processes cannot be listed", f => { f.state.lsof = () => ({ ...ok(""), code: 1 }); }],
  ["checked", "the plugin stops", f => f.cleaner().stop()],
];
for (const [step, name, change] of races) test(`it is put back when, once ${step}, ${name}`, withFixture(async f => {
  build(f.target);
  const { ino } = lstatSync(f.target);
  await f.check(4);
  f.state.steps[step] = () => { delete f.state.steps[step]; change(f); };
  await f.check();
  assert.ok(existsSync(join(f.target, "debug/deps/my_app-1")));
  if (name !== "it is replaced") assert.equal(lstatSync(f.target).ino, ino);
  assert.ok(!f.state.seen.includes("committed"));
  assert.deepEqual([(await f.record()).moving, (await f.record()).removals, f.aside()], [null, [], []]);
}));

test("nothing slow comes between the last look at the processes and the move", withFixture(async f => {
  build(f.target);
  await f.check(4);
  const order: string[] = [];
  const { runCommand } = f.dep;
  f.restart({ runCommand: (command, ...rest) => { if (command.endsWith("lsof")) order.push("processes"); return runCommand!(command, ...rest); },
    measure: (...input) => { order.push("measure"); return measureGroups(...input); }, step: async name => { order.push(name); } });
  // The first check after a start counts no time.
  await f.check(2);
  assert.equal(existsSync(f.target), false);
  const moved = order.indexOf("moved");
  assert.deepEqual(order.slice(moved - 4, moved + 3), ["measure", "journaled", "processes", "free", "moved", "processes", "checked"]);
}));

test("a build that starts while the target is measured keeps it where it is", withFixture(async f => {
  build(f.target);
  await f.check(4);
  let measured = 0;
  f.restart({ measure: async (...input) => { const sizes = await measureGroups(...input); if (++measured === 3) f.state.processes = [{ pid: 7, cwd: join(f.tree, "server"), command: "cargo build" }]; return sizes; } });
  f.state.steps.moved = () => assert.fail("moved");
  f.state.uptime += 1;
  await f.check(1);
  await f.check(1);
  assert.ok(existsSync(f.target));
  assert.equal(f.kept(), "busy");
  assert.deepEqual([(await f.record()).moving, f.aside(), f.state.seen.at(-1)], [null, [], "journaled"]);
}));

test("while an earlier move cannot be settled, the others that are ready say so", withFixture(async f => {
  await interrupted(f, "moved");
  build(f.target);
  const other = build(join(f.temporary, "target"));
  // The old copy is in use, and its place is taken.
  f.state.processes = [{ pid: 7, cwd: "/", open: [join(asideOf(f), "debug/my-app")] }];
  await f.check(6);
  assert.ok(existsSync(other));
  assert.equal(f.kept("target", f.temporary), "unsettled");
  assert.equal(f.kept("server/" + f.aside()[0]), "unsettled");
  f.state.processes = [];
  await f.check();
  assert.deepEqual([f.aside(), existsSync(other), f.kept("target", f.temporary)], [[], false, undefined]);
}));

test("nothing moves before the journal is written, and Git sees nothing new meanwhile", withFixture(async f => {
  build(f.target);
  const seen: unknown[] = [];
  f.state.steps.journaled = async () => { seen.push((await f.record()).moving!.state, existsSync(f.target)); };
  f.state.steps.moved = () => { seen.push(git(f.tree, "status", "--porcelain")); };
  f.state.steps.committed = async () => { const { moving } = await f.record(); seen.push(moving!.state, existsSync(cargoAside(moving!))); };
  await f.idle();
  assert.deepEqual(seen, ["moving", true, "", "deleting", true]);
}));

/** Stops as a killed process would: without the cleaning up that follows an error. */
async function interrupted(f: Fixture, step: string): Promise<void> {
  build(f.target);
  await f.check(4);
  const saved = join(f.base, "saved.json");
  f.state.steps[step] = () => { delete f.state.steps[step]; writeFileSync(saved, readFileSync(f.file)); renameSync(dirname(f.target), join(f.base, "kept")); mkdirSync(dirname(f.target)); };
  await f.check();
  rmSync(dirname(f.target), { recursive: true }); renameSync(join(f.base, "kept"), dirname(f.target));
  writeFileSync(f.file, JSON.stringify({ ...JSON.parse(readFileSync(saved, "utf8")), runner: null }));
  f.restart();
}
test("after a restart, a move is undone", withFixture(async f => {
  await interrupted(f, "moved");
  assert.equal(existsSync(f.target), false);
  // Otherwise the same check, with the two hours over, would remove it properly.
  f.state.working = [f.tree];
  await f.check();
  assert.ok(existsSync(join(f.target, "debug/deps/my_app-1")));
  assert.deepEqual([(await f.record()).moving, f.aside()], [null, []]);
}));
test("after a restart, a move is undone also where the cleanup is switched off", withFixture(async f => {
  await interrupted(f, "moved");
  f.restart({ limit: null });
  await f.check();
  assert.ok(existsSync(f.target));
  assert.equal((await f.record()).moving, null);
}));
test("after a restart, an old copy goes once nothing uses it when a new build took its place", withFixture(async f => {
  await interrupted(f, "moved");
  build(f.target);
  const { ino } = lstatSync(f.target);
  f.state.processes = [{ pid: 7, cwd: "/", open: [join(asideOf(f), "debug/my-app")] }];
  await f.check();
  assert.equal(f.aside().length, 1);
  f.state.processes = [];
  await f.check();
  assert.deepEqual([f.aside(), lstatSync(f.target).ino, (await f.record()).moving], [[], ino, null]);
}));
test("after a restart, a deletion is finished, unless something is new in what is left", withFixture(async f => {
  await interrupted(f, "committed");
  const aside = asideOf(f);
  rmSync(join(aside, "CACHEDIR.TAG"));
  await f.check();
  assert.deepEqual([f.aside(), existsSync(f.target), (await f.record()).removals.length], [[], false, 1]);
}));
test("what is left of a deletion stays, and is shown, when something was put into it", withFixture(async f => {
  await interrupted(f, "committed");
  put(join(asideOf(f), "mine.txt"), "mine\n");
  const { warn } = console;
  console.warn = () => {};
  try { await f.check(3); } finally { console.warn = warn; }
  assert.equal(readFileSync(join(asideOf(f), "mine.txt"), "utf8"), "mine\n");
  assert.equal((await f.record()).moving, null);
  assert.equal(f.cleaner().kept(f.tree, "server/" + f.aside()[0], 1), "unknown");
}));
