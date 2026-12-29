import "./helpers/isolated-home.ts";
import "./helpers/disposable.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, linkSync, mkdirSync, mkdtempSync, openSync, closeSync, realpathSync, rmSync, symlinkSync, writeFileSync, writeSync, fsyncSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { run } from "../server/core/exec.ts";
import { measureGroups, measureReclaimable } from "../server/team/reclaimable.ts";

const MB = 1024 * 1024;
function place(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "atrium-size-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const at = (path: string) => { mkdirSync(dirname(join(root, path)), { recursive: true }); return join(root, path); };
  /** Written through to the disk: until then a file has no blocks of its own to report. */
  const file = (path: string, size = MB) => { const fd = openSync(at(path), "w"); writeSync(fd, randomBytes(size)); fsyncSync(fd); closeSync(fd); return at(path); };
  const change = (path: string, size: number) => { const fd = openSync(at(path), "r+"); writeSync(fd, randomBytes(size), 0, size, 0); fsyncSync(fd); closeSync(fd); };
  const clone = (from: string, to: string) => { execFileSync("/bin/cp", ["-c", at(from), at(to)]); return at(to); };
  return { root, at, file, change, clone };
}
const answer = (bytes: number, reclaimableBytes: number | null, estimated: boolean) => ({ bytes, reclaimableBytes, estimated });
const apfs = { skip: process.platform !== "darwin" && "APFS clones exist on macOS only" };

test("files that share nothing free what they take, a hard link elsewhere keeps its file", async t => {
  const f = place(t);
  f.file("x/a"); f.file("x/한글 b\n c", 2 * MB);
  linkSync(f.at("x/a"), f.at("x/a2"));
  symlinkSync(f.file("y/away"), f.at("x/link"));
  const inside = await measureReclaimable([f.at("x")]);
  assert.equal(inside.reclaimableBytes, inside.bytes);
  assert.ok(inside.bytes >= 3 * MB && inside.bytes < 3 * MB + 100_000);
  linkSync(f.at("x/a"), f.at("y/a3"));
  assert.equal((await measureReclaimable([f.at("x")])).reclaimableBytes, inside.bytes - MB);
  // With the other name in the set, the file goes too. A path in another one counts once.
  assert.equal((await measureReclaimable([f.at("x"), f.at("x/a"), f.at("y/a3"), f.at("x")])).reclaimableBytes, inside.bytes);
});

test("a clone outside frees nothing, clones that go together free their blocks once", apfs, async t => {
  const f = place(t);
  f.file("x/a"); f.clone("x/a", "x/b");
  assert.deepEqual(await measureReclaimable([f.at("x")]), answer(2 * MB, MB, true));
  f.clone("x/a", "y/c");
  assert.deepEqual(await measureReclaimable([f.at("x")]), answer(2 * MB, 0, false));
  assert.deepEqual(await measureReclaimable([f.at("x"), f.at("y")]), answer(3 * MB, MB, true));
  // Each group supposes that only it is deleted.
  assert.deepEqual(await measureGroups([[f.at("x")], [f.at("y")], [f.at("x"), f.at("y")]]), [answer(2 * MB, 0, false), answer(MB, 0, false), answer(3 * MB, MB, true)]);
  rmSync(f.at("y")  , { recursive: true });
  // A clone that lives on under another name keeps the group.
  linkSync(f.at("x/b"), f.at("z"));
  assert.deepEqual(await measureReclaimable([f.at("x")]), answer(2 * MB, 0, false));
});

test("a clone changed in part frees its own part, and never passes for exact", apfs, async t => {
  const f = place(t);
  f.file("x/a", 4 * MB); f.clone("x/a", "y/b");
  f.change("x/a", MB);
  assert.deepEqual(await measureReclaimable([f.at("x")]), answer(4 * MB, MB, true));
  // Changed throughout, nothing is shared any more.
  f.change("x/a", 4 * MB);
  assert.deepEqual(await measureReclaimable([f.at("x")]), answer(4 * MB, 4 * MB, false));
});

test("what cannot be read is an estimate, and what cannot be measured has no number", async t => {
  const f = place(t);
  f.file("x/a"); f.file("x/closed/b");
  chmodSync(f.at("x/closed"), 0);
  assert.deepEqual(await measureReclaimable([f.at("x")]), answer(MB, MB, true));
  chmodSync(f.at("x/closed"), 0o700);
  assert.equal((await measureReclaimable([f.at("gone")])).estimated, true);
  assert.deepEqual(await measureReclaimable([]), answer(0, 0, false));
  // Without Perl, or on a system that does not know the call: the size as du tells it, and no more.
  const commands: string[] = [];
  const without: typeof run = async (command, args, options) => {
    commands.push(args[2]);
    return args[2].endsWith("perl") ? { code: 2, stdout: "", stderr: "getattrlistbulk", timedOut: false, spawnError: null, truncated: false } : run(command, args, options);
  };
  assert.deepEqual(await measureReclaimable([f.at("x")], { runCommand: without }), answer(2 * MB, null, true));
  assert.deepEqual(commands.map(command => command.split("/").at(-1)), ["perl", "du"]);
  const slow: typeof run = async () => ({ code: null, stdout: "", stderr: "", timedOut: true, spawnError: null, truncated: false });
  assert.deepEqual(await measureReclaimable([f.at("x")], { runCommand: slow }), answer(0, null, true));
  assert.deepEqual(await measureGroups([[f.at("x")]], { runCommand: slow }), [null]);
  const broken: typeof run = async () => { throw new Error("no"); };
  assert.deepEqual(await measureReclaimable([f.at("x")], { runCommand: broken }), answer(0, null, true));
});

test("one measurement runs at a time", async t => {
  const f = place(t);
  writeFileSync(f.at("x/a"), "a");
  let active = 0, most = 0;
  const counted: typeof run = async (...input) => { most = Math.max(most, ++active); try { return await run(...input); } finally { active--; } };
  await Promise.all([1, 2, 3].map(() => measureReclaimable([f.at("x")], { runCommand: counted })));
  assert.equal(most, 1);
});
