import "./helpers/isolated-home.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import type { ReclaimDependencies } from "../server/team/temp-reclaim.ts";
import { emptyRecord, type Moving } from "../server/team/temp-reclaim-record.ts";
import { runs } from "../server/team/temp-runner.ts";
import { existsSync, reclaimFixture, type ReclaimFixture } from "./helpers/team-reclaim.ts";
import { ok, put } from "./helpers/team-temp.ts";

const withFixture = (work: (f: ReclaimFixture) => Promise<void>, overrides: Partial<ReclaimDependencies> = {}) => async () => {
  const f = await reclaimFixture(overrides);
  try { await work(f); } finally { f.dispose(); }
};
const read = (path: string) => execFileSync("cat", [path]);
/** A project with an environment that would go at the next check. */
async function ready(f: ReclaimFixture, path = "co") {
  f.uvProject(f.at(path));
  await f.idle(4);
  return f.at(path + "/.venv");
}


// Between the steps of a removal.
const python = (f: ReclaimFixture) => ({ pid: 7, cwd: "/", command: `${f.at("co/.venv/bin/python")} -c x` });
const races: [string, string, (f: ReclaimFixture) => void][] = [
  ["proved", "a process starts", f => { f.state.processes = [python(f)]; }],
  ["proved", "a session opens there", f => { f.state.used = [f.at("co")]; }],
  ["journaled", "the environment is replaced", f => { renameSync(f.at("co/.venv"), f.at("co/old")); f.uvProject(join(f.base, "new")); renameSync(join(f.base, "new/.venv"), f.at("co/.venv")); }],
  ["moved", "a process that had started is seen", f => { f.state.processes = [python(f)]; }],
  ["moved", "a process holds a file at its new place", f => { f.state.processes = [{ pid: 7, open: [join(f.at(".atrium-reclaim"), readdirSync(f.at(".atrium-reclaim")).find(name => name !== "lists")!, "0/lib/x.so")] }]; }],
  ["moved", "a session opens there", f => { f.state.used = [f.at("co")]; }],
  ["moved", "sessions cannot be listed", f => { f.state.failPlaces = true; }],
  ["moved", "processes cannot be listed", f => { f.state.lsof = () => ({ ...ok(""), code: 1 }); }],
  ["moved", "its contents change", f => { const top = f.at(".atrium-reclaim"); put(join(top, readdirSync(top).find(name => name !== "lists")!, "0/lib/new.txt")); }],
  ["moved", "it is read", f => { const top = f.at(".atrium-reclaim"); read(join(top, readdirSync(top).find(name => name !== "lists")!, "0/pyvenv.cfg")); }],
  ["moved", "the lock file changes", f => { writeFileSync(f.at("co/uv.lock"), "version = 2\n"); }],
  ["checked", "the team ends", f => { f.state.active = false; }],
  ["checked", "the plugin stops", f => f.stop()],
  ["checked", "somebody takes the notice's name", f => { put(f.at("ATRIUM-REMOVED.md"), "mine\n"); }],
  ["committed", "the notice cannot be written", f => { put(f.at("ATRIUM-REMOVED.md"), "mine\n"); }],
];
for (const [step, name, change] of races) test(`put back when, once ${step}, ${name}`, withFixture(async f => {
  const environment = await ready(f), { ino } = lstatSync(environment);
  f.state.steps[step] = () => { delete f.state.steps[step]; change(f); };
  await f.check();
  assert.ok(existsSync(join(environment, "pyvenv.cfg")));
  // The next step was not even begun.
  const next = { proved: "journaled", moved: "checked", checked: "committed", committed: "noted" }[step];
  if (next) assert.ok(!f.state.seen.includes(next), next);
  if (name !== "the environment is replaced") assert.equal(lstatSync(environment).ino, ino);
  const record = await f.record();
  assert.equal(record.moving, null);
  assert.deepEqual(record.removals, []);
  assert.ok(!f.notice()?.includes("co/.venv"));
}));

test("nothing moves before the journal is written, and nothing is deleted before the decision is", withFixture(async f => {
  const environment = await ready(f);
  const seen: string[] = [];
  f.state.steps.journaled = async () => { seen.push((await f.record()).moving!.state, String(existsSync(environment))); };
  f.state.steps.committed = async () => { const { moving } = await f.record(); seen.push(moving!.state, String(existsSync(join(f.aside(moving!), "pyvenv.cfg"))), String(f.notice())); };
  f.state.steps.noted = async () => { const { moving } = await f.record(); seen.push(String(existsSync(join(f.aside(moving!), "pyvenv.cfg"))), String(f.notice()!.includes("co/.venv"))); };
  await f.check();
  assert.deepEqual(seen, ["moving", "true", "deleting", "true", "null", "true", "true"]);
}));

test("a parent that became a link moves nothing", withFixture(async f => {
  const away = join(f.base, "away");
  await ready(f);
  f.state.steps.journaled = () => { renameSync(f.at("co"), away); symlinkSync(away, f.at("co")); };
  await f.check();
  assert.ok(existsSync(join(away, ".venv/pyvenv.cfg")));
  assert.equal((await f.record()).moving, null);
}));
test("a place that is taken again is not overwritten, not even an empty folder", withFixture(async f => {
  const environment = await ready(f);
  f.state.steps.moved = () => { mkdirSync(environment); f.state.used = [f.at("co")]; };
  await f.check();
  assert.deepEqual(readdirSync(environment), []);
  const top = f.at(".atrium-reclaim"), nonce = readdirSync(top).find(name => name !== "lists")!;
  assert.ok(existsSync(join(top, nonce, "0/pyvenv.cfg")), "kept aside until the team ends");
  assert.equal((await f.record()).moving, null);
  assert.equal(f.notice(), null);
}));

/** The state a stop between two steps leaves behind. */
async function interrupted(f: ReclaimFixture, step: string): Promise<Moving> {
  await ready(f);
  let saved: { record: Awaited<ReturnType<typeof f.record>>; notice: string | null } | null = null;
  const frozen = join(f.base, "frozen");
  // Copy what is on disk at that moment, let the check finish, and put the copy back.
  f.state.steps[step] = async () => { delete f.state.steps[step]; saved = { record: await f.record(), notice: f.notice() }; execFileSync("cp", ["-Rp", f.folder, frozen]); throw new Error("stop here"); };
  await f.check();
  rmSync(f.folder, { recursive: true });
  renameSync(frozen, f.folder);
  const { record } = saved! as { record: Awaited<ReturnType<typeof f.record>> };
  // A copy has other identities; the record names those of the copy.
  const moving = record.moving!;
  const place = existsSync(f.aside(moving)) ? f.aside(moving) : f.at(moving.items[0].path);
  const { dev, ino } = lstatSync(place);
  Object.assign(moving.items[0], { dev: String(dev), ino: String(ino) });
  moving.at = new Date(Date.now() + 1000).toISOString();
  record.runner = { pid: 2 ** 22 + 1, startedAt: "never", nonce: "dead" };
  await f.write(record);
  f.restart();
  return moving;
}
test("interrupted before the move: only the journal is dropped", withFixture(async f => {
  await interrupted(f, "journaled");
  await f.check(0);
  assert.ok(existsSync(f.at("co/.venv/pyvenv.cfg")));
  const record = await f.record();
  assert.deepEqual([record.moving, record.removals], [null, []]);
  assert.equal(f.notice(), null);
}));
for (const step of ["moved", "checked"]) test(`interrupted once ${step}: put back, and never called removed`, withFixture(async f => {
  const moving = await interrupted(f, step);
  await f.check(0);
  assert.ok(existsSync(f.at("co/.venv/pyvenv.cfg")));
  assert.equal(existsSync(dirname(f.aside(moving))), false);
  const record = await f.record();
  assert.deepEqual([record.moving, record.removals], [null, []]);
  assert.equal(f.notice(), null);
  await f.idle(5);
  assert.equal(existsSync(f.at("co/.venv")), false);
}));
test("interrupted while moved, with its place taken again: both stay", withFixture(async f => {
  const moving = await interrupted(f, "moved");
  mkdirSync(f.at("co/.venv"));
  await f.check(0);
  assert.deepEqual(readdirSync(f.at("co/.venv")), []);
  assert.ok(existsSync(join(f.aside(moving), "pyvenv.cfg")));
  assert.equal((await f.record()).moving, null);
}));
for (const step of ["committed", "noted"]) test(`interrupted once ${step}: the deletion is finished and explained`, withFixture(async f => {
  const moving = await interrupted(f, step);
  rmSync(join(f.aside(moving), "bin"), { recursive: true });
  await f.check(0);
  assert.equal(existsSync(f.aside(moving)), false);
  const record = await f.record();
  assert.deepEqual([record.moving, record.removals.length, record.removals[0].aside], [null, 1, null]);
  assert.ok(f.notice()!.includes("co/.venv"));
}));
const doubts: [string, (f: ReclaimFixture, moving: Moving) => void][] = [
  ["a newer file in it", (f, moving) => { put(join(f.aside(moving), "work.txt")); }],
  ["another folder in its place", (f, moving) => { renameSync(f.aside(moving), join(f.base, "x")); mkdirSync(f.aside(moving)); }],
  ["a process that uses it", (f, moving) => { f.state.processes = [{ pid: 7, cwd: f.aside(moving) }]; }],
];
for (const [name, change] of doubts) test("interrupted while deleting, with " + name + ": it stays and the notice says where", withFixture(async f => {
  const moving = await interrupted(f, "noted");
  moving.at = new Date(name === "a newer file in it" ? Date.now() - 60_000 : Date.now() + 1000).toISOString();
  await f.write({ ...await f.record(), moving });
  change(f, moving);
  await f.check(0);
  assert.ok(existsSync(f.aside(moving)));
  const record = await f.record();
  assert.equal(record.moving, null);
  assert.ok(record.removals[0].aside);
  assert.ok(f.notice()!.includes("What is left of it is in `" + record.removals[0].aside));
}));
test("interrupted right after the deletion: recorded as deleted", withFixture(async f => {
  const moving = await interrupted(f, "noted");
  rmSync(f.aside(moving), { recursive: true });
  await f.check(0);
  const record = await f.record();
  assert.deepEqual([record.moving, record.removals.length, record.removals[0].aside], [null, 1, null]);
}));
test("decided, but put back before the stop: it is not called removed", withFixture(async f => {
  const moving = await interrupted(f, "noted");
  renameSync(f.aside(moving), f.at("co/.venv"));
  await f.check(0);
  assert.ok(existsSync(f.at("co/.venv/pyvenv.cfg")));
  assert.deepEqual([(await f.record()).moving, (await f.record()).removals], [null, []]);
  assert.ok(!f.notice()!.includes("co/.venv"));
}));
test("a damaged record stops the cleanup of that team and touches nothing", withFixture(async f => {
  const moving = await interrupted(f, "moved");
  for (const damage of ["{", "{}", JSON.stringify({ ...emptyRecord(), v: 2 })]) {
    writeFileSync(f.paths.reclaimed, damage);
    await f.idle(6);
    assert.ok(existsSync(join(f.aside(moving), "pyvenv.cfg")));
    assert.equal(readFileSync(f.paths.reclaimed, "utf8"), damage);
  }
}));
test("when the record cannot be written, what was moved goes back", withFixture(async f => {
  const environment = await ready(f);
  f.state.steps.checked = () => { chmodSync(f.paths.root, 0o500); };
  try { await f.check(); } finally { chmodSync(f.paths.root, 0o700); }
  assert.ok(existsSync(join(environment, "pyvenv.cfg")));
  delete f.state.steps.checked;
  read(join(environment, "pyvenv.cfg"));
  await f.check(0);
  assert.deepEqual([(await f.record()).moving, (await f.record()).removals], [null, []]);
  f.state.steps.proved = () => { chmodSync(f.paths.root, 0o500); };
  await f.idle(4);
  chmodSync(f.paths.root, 0o700);
  assert.ok(existsSync(join(environment, "pyvenv.cfg")), "no journal, no move");
}));

test("a second copy of the plugin leaves a running one's work alone", withFixture(async f => {
  const environment = await ready(f);
  const other = f.open();
  let inner: Awaited<ReturnType<typeof f.record>> | null = null;
  f.state.steps.moved = async () => { delete f.state.steps.moved; await other.check(f.options); inner = await f.record(); assert.ok(existsSync(f.aside(inner.moving!))); assert.equal(existsSync(environment), false); };
  await f.check();
  assert.ok(inner);
  assert.equal(existsSync(environment), false);
  assert.equal((await f.record()).removals.length, 1);
  // The same process and a nonce in the shared list: a reloaded plugin's old copy.
  f.uvProject(f.at("co2"));
  runs.add("old-copy");
  await f.write({ ...await f.record(), runner: { pid: process.pid, startedAt: "x", nonce: "old-copy" } });
  await f.idle(6);
  assert.ok(existsSync(f.at("co2/.venv")));
  runs.delete("old-copy");
  await f.idle(5);
  assert.equal(existsSync(f.at("co2/.venv")), false);
}));
