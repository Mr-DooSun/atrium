import "./helpers/disposable.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
// @ts-expect-error A plain script without types.
import * as script from "../scripts/dev-backup.mjs";

type Result = { target: string; kept: string[]; removed: string[] };
const backup = script.backup as (folder: string, options?: { before?: string; dryRun?: boolean; now?: Date; copy?: () => Promise<void> }) => Promise<Result>;
const backupStamp = script.backupStamp as (folder: string, name: string) => string | null;

function setup(t: TestContext) {
  const plugins = realpathSync(mkdtempSync(join(tmpdir(), "atrium-dev-backup-")));
  t.after(() => rmSync(plugins, { recursive: true, force: true }));
  const make = (name: string) => { mkdirSync(join(plugins, name)); writeFileSync(join(plugins, name, "file"), name); return join(plugins, name); };
  const live = make("atrium-dev");
  return { plugins, make, live, names: () => readdirSync(plugins).sort() };
}
const at = (minute: number) => new Date(2026, 11, 29, 14, minute, 5);

test("a backup is a full copy, and only the newest three of that folder stay", async t => {
  const f = setup(t);
  symlinkSync("file", join(f.live, "link"));
  const others = ["atrium-dev-2.bak-20200101-000000", "atrium-dev.bak-20200101-000000-after-x", "atrium-dev.bak-20201399-000000", "atrium-dev.bak", "atrium-dev.bak-20200101", "atrium-dev.bak-20200101-000000.partial-1"].map(f.make);
  symlinkSync(others[0]!, join(f.plugins, "atrium-dev.bak-20200102-000000"));
  writeFileSync(join(f.plugins, "atrium-dev.bak-20200103-000000"), "a file");
  const old = ["atrium-dev.bak-20261228-120000", "atrium-dev.bak-20261228-130000-before-pr1", "atrium-dev.bak-20261227-130000-before-v0.5.0"].map(f.make);
  const first = await backup(f.live, { before: "pr281", now: at(1) });
  assert.equal(basename(first.target), "atrium-dev.bak-20261229-140105-before-pr281");
  assert.deepEqual([readFileSync(join(first.target, "file"), "utf8"), readlinkSync(join(first.target, "link"))], ["atrium-dev", "file"]);
  assert.deepEqual(first.removed, [old[2]]);
  const second = await backup(f.live, { now: at(2) });
  assert.deepEqual([second.removed, second.kept.sort()], [[old[0]], [old[1], first.target, second.target].sort()]);
  assert.equal([first.target, second.target, old[1]!, f.live, ...others].every(path => existsSync(path)), true);
  assert.ok(f.names().includes("atrium-dev.bak-20200102-000000") && f.names().includes("atrium-dev.bak-20200103-000000"));
});

test("a dry run names the same and changes nothing", async t => {
  const f = setup(t);
  for (const day of [1, 2, 3, 4]) f.make(`atrium-dev.bak-2026120${day}-000000`);
  const before = f.names();
  const dry = await backup(f.live, { dryRun: true, now: at(1) });
  assert.deepEqual(f.names(), before);
  const real = await backup(f.live, { now: at(1) });
  assert.deepEqual([dry.target, dry.removed, dry.kept.sort()], [real.target, real.removed, real.kept.sort()]);
  assert.equal(real.removed.length, 2);
});

test("a copy that fails leaves the old backups and nothing half done", async t => {
  const f = setup(t);
  for (const day of [1, 2, 3]) f.make(`atrium-dev.bak-2026120${day}-000000`);
  const before = f.names();
  await assert.rejects(backup(f.live, { now: at(1), copy: async () => { throw new Error("disk full"); } }), /disk full/);
  assert.deepEqual(f.names(), before);
});

test("a copy that was killed halfway never counts as a backup, with or without a tag", async t => {
  for (const before of [undefined, "pr281"]) {
    const f = setup(t);
    const old = [1, 2, 3].map(day => f.make(`atrium-dev.bak-2026120${day}-000000`));
    const code = `import { backup } from ${JSON.stringify(new URL("../scripts/dev-backup.mjs", import.meta.url).href)}; import { mkdirSync } from "node:fs";
      await backup(${JSON.stringify(f.live)}, { before: ${JSON.stringify(before)}, copy: async (_, to) => { mkdirSync(to); process.kill(process.pid, "SIGKILL"); await new Promise(() => {}); } });`;
    assert.equal(spawnSync(process.execPath, ["--input-type=module", "-e", code]).signal, "SIGKILL");
    const [half] = f.names().filter(name => name.includes("partial"));
    assert.ok(half && backupStamp("atrium-dev", half) === null, half);
    const { target, removed } = await backup(f.live, { before, now: at(1) });
    assert.deepEqual(removed, [old[0]]);
    assert.deepEqual([target, old[1]!, old[2]!, join(f.plugins, half)].map(path => existsSync(path)), [true, true, true, true]);
  }
});

test("a wrong clock does not delete the backup just made, and one name is never used twice", async t => {
  const f = setup(t);
  for (const day of [1, 2, 3]) f.make(`atrium-dev.bak-2099120${day}-000000`);
  const { target, removed } = await backup(f.live, { now: at(1) });
  assert.ok(existsSync(target));
  assert.deepEqual(removed.map(path => basename(path)), ["atrium-dev.bak-20991201-000000"]);
  await assert.rejects(backup(f.live, { now: at(1) }), /already/);
});

test("a link, a file, a backup and an odd tag are refused", async t => {
  const f = setup(t);
  symlinkSync(f.live, join(f.plugins, "link"));
  for (const path of ["link", "atrium-dev/file", basename(f.make("atrium-dev.bak-20261201-000000"))]) await assert.rejects(backup(join(f.plugins, path)), path);
  for (const before of ["", "../x", "a/b", "-x"]) await assert.rejects(backup(f.live, { before }), /--before/);
  assert.equal(backupStamp("a", "a.bak-20260230-000000"), null);
  assert.equal(backupStamp("a", "a.bak-20261219-191009-before-pr181"), "20261219-191009");
});

test("the command takes one folder and says what it did", t => {
  const f = setup(t);
  const run = (...args: string[]) => spawnSync(process.execPath, [join(import.meta.dirname, "../scripts/dev-backup.mjs"), ...args], { encoding: "utf8", cwd: dirname(f.live) });
  assert.equal(run().status, 2);
  assert.equal(run(f.live, "--force").status, 2);
  const dry = run("atrium-dev", "--dry-run");
  assert.deepEqual([dry.status, f.names()], [0, ["atrium-dev"]]);
  assert.match(dry.stdout, /^Would make .*atrium-dev\.bak-\d{8}-\d{6}\n$/);
  assert.match(run("atrium-dev", "--before", "v1").stdout, /^Made .*-before-v1\n$/);
  assert.equal(f.names().length, 2);
});
