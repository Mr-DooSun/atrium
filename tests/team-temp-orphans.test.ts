import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createTempFolders } from "../server/team/temp-folder.ts";
import { inspectDependencies } from "../server/team/temp-inspect.ts";
import { homeGone, reclaimOrphans } from "../server/team/temp-orphans.ts";
import { hostId, ok, put, tempFixture } from "./helpers/team-temp.ts";

const uid = process.getuid!();
async function setup(t: TestContext) {
  const f = await tempFixture();
  t.after(f.dispose);
  const homes = realpathSync(mkdtempSync(join(tmpdir(), "atrium-orphan-homes-")));
  t.after(() => rmSync(homes, { recursive: true, force: true }));
  put(join(homes, "something"));
  /** A team's folder made by a daemon with a home of its own. */
  f.state.clock = 25 * 60 * 60_000; // Nothing here was changed for a day.
  const make = async (name: string, team = "perf-team") => {
    const home = join(homes, name), folders = createTempFolders({ path: f.base, aliases: [], uid }, home);
    const folder = (await folders.ensure("host-" + name, team, true))!;
    return { home, folders, folder, at: folders.paths("host-" + name, team), there: () => existsSync(folder) && existsSync(folder + ".json"), gone: () => !existsSync(folder) && !existsSync(folder + ".json") };
  };
  return { ...f, homes, make };
}

test("an empty folder whose home is gone goes with its files, and this daemon's own stays", async t => {
  const f = await setup(t);
  const gone = await Promise.all(["a", "b", "c"].map(name => f.make(name)));
  put(gone[0]!.at.reclaimed, "{}");
  rmSync(gone[1]!.folder, { recursive: true }); // Only the file is left.
  assert.equal(await f.cleaner.orphans(), 3);
  assert.ok(gone.every(item => item.gone()) && !existsSync(gone[0]!.at.reclaimed));
  assert.deepEqual(readdirSync(f.at.root).sort(), [f.at.folder, f.at.owner].map(path => path.slice(f.at.root.length + 1)));
  const later = await f.make("later");
  assert.equal(await f.cleaner.orphans(), 0, "looked just now");
  f.state.clock += 7 * 60 * 60_000;
  assert.equal(await f.cleaner.orphans(), 1);
  assert.ok(later.gone());
});

test("anything else stays: contents, a home that is there, a file that is not a valid owner, a link, a folder being deleted", async t => {
  const f = await setup(t);
  const full = await f.make("full"); put(join(full.folder, "file"));
  const hidden = await f.make("hidden"); put(join(hidden.folder, ".DS_Store"));
  const alive = await f.make("alive"); mkdirSync(alive.home);
  const linked = await f.make("linked-home"); symlinkSync("/nowhere", linked.home);
  const damaged = await f.make("damaged"); writeFileSync(damaged.at.owner, "{}");
  const moved = await f.make("moved"); mkdirSync(moved.at.trash);
  const link = await f.make("link"); rmSync(link.folder, { recursive: true }); symlinkSync(f.homes, link.folder);
  // A valid file, but beside a folder that its IDs do not lead to.
  const other = await f.make("other"), name = join(f.at.root, "0123456789ab"); renameSync(other.at.owner, name + ".json"); renameSync(other.folder, name);
  const before = readdirSync(f.at.root).sort();
  assert.equal(await f.cleaner.orphans(), 0);
  assert.deepEqual(readdirSync(f.at.root).sort(), before);
  assert.ok(existsSync(join(full.folder, "file")));
});

test("an empty folder a process is in stays, and the others go", async t => {
  const f = await setup(t);
  const all = await Promise.all(["a", "b", "c", "d", "e"].map(name => f.make(name)));
  f.state.open = `p4242\ncsleep\nfcwd\ntDIR\nn${all[3]!.folder}\n`;
  assert.equal(await f.cleaner.orphans(), 4);
  assert.deepEqual(all.map(item => item.gone()), [true, true, true, false, true]);
  assert.ok(all[3]!.there());
});

test("processes that cannot be listed keep all of them", async t => {
  const f = await setup(t);
  const one = await f.make("one");
  f.state.lsof = text => ({ code: 1, stdout: text, stderr: "", timedOut: false, spawnError: null, truncated: false });
  await assert.rejects(f.cleaner.orphans());
  assert.ok(one.there());
});

test("a home is gone only where its disk is certainly there", async t => {
  const { homes, at: { root } } = await setup(t);
  assert.equal(await homeGone(join(homes, "gone"), root), true);
  assert.equal(await homeGone(homes, root), false);
  assert.equal(await homeGone(join(homes, "not-mounted/home"), root), false);
  assert.equal(await homeGone(join(root, "0123456789ab/run/home"), root), true, "it went with a team's folder");
  assert.equal(await homeGone(join(root, "../t-other/run/home"), root), false);
  mkdirSync(join(homes, "mount-point"));
  assert.equal(await homeGone(join(homes, "mount-point/home"), root), false, "an empty directory may be a mount point");
  for (const home of ["/Volumes/Disk", "/mnt/disk", "/gone", "relative"]) assert.equal(await homeGone(home, root), false, home);
  put(join(homes, "closed/file")); chmodSync(join(homes, "closed"), 0);
  if (uid !== 0) assert.equal(await homeGone(join(homes, "closed/home"), root), false, "no permission to look");
  chmodSync(join(homes, "closed"), 0o700);
});

test("reading the list of teams starts it", async t => {
  const f = await setup(t);
  const one = await f.make("one");
  await f.cleaner.kick([], () => f.options);
  for (let i = 0; i < 300 && !one.gone(); i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.ok(one.gone());
  assert.equal((await f.folders.read(hostId, f.options.teamId)).status, "ours");
});

test("nothing goes before a day has passed without a change", async t => {
  const f = await setup(t);
  const one = await f.make("one"), day = 24 * 60 * 60_000;
  f.state.clock = day - 60_000;
  assert.equal(await f.cleaner.orphans(), 0);
  assert.ok(one.there());
  f.state.clock = day + 7 * 60 * 60_000;
  assert.equal(await f.cleaner.orphans(), 1);
});

test("a home that is away for a moment keeps its record, and its team gets the folder back", async t => {
  const f = await setup(t);
  const one = await f.make("one");
  // Back again while the processes were being listed.
  f.state.lsof = text => { mkdirSync(one.home, { recursive: true }); return ok(text); };
  assert.equal(await f.cleaner.orphans(), 0);
  assert.ok(one.there());
});

test("a home that is back right after its folder went keeps the record, and the folder is made again", async t => {
  const f = await setup(t);
  const one = await f.make("one");
  // The age of the folder is the last thing asked before it goes: twice for the first look, twice for the second.
  let asked = 0;
  const dep = { ...inspectDependencies, runCommand: async (command: string) => ok(command.endsWith("lsof") ? `p${process.pid}\ncnode\nf99\ntDIR\nn${one.folder}\n` : ""),
    probe: async () => ({ fd: 99, close: async () => {} }), now: () => { if (++asked === 4) mkdirSync(one.home); return Date.now() + 25 * 60 * 60_000; } };
  assert.equal(await reclaimOrphans({ path: f.base, aliases: [], uid }, "/paseo-home", dep, async () => false), 0);
  assert.deepEqual([asked, existsSync(one.folder), existsSync(one.at.owner)], [4, false, true]);
  assert.equal(await one.folders.ensure("host-one", "perf-team", false), one.folder);
  assert.ok(one.there());
});

test("a home in a team's folder counts as gone only while that folder is neither aside nor being cleaned", async t => {
  const f = await setup(t);
  const run = join(f.folder, "run/home"), folders = createTempFolders({ path: f.base, aliases: [], uid }, run);
  mkdirSync(run, { recursive: true });
  const inner = (await folders.ensure("inner", "team", true))!, there = () => existsSync(inner) && existsSync(inner + ".json");
  const sweep = async () => { f.state.clock += 7 * 60 * 60_000; return f.cleaner.orphans(); };
  renameSync(f.folder, f.at.trash);
  assert.equal(await sweep(), 0, "aside");
  renameSync(f.at.trash, f.folder);
  const owner = await f.owner();
  rmSync(join(f.folder, "run"), { recursive: true });
  for (const state of ["checking", "deleting"] as const) { await f.folders.write({ ...owner, state }); assert.equal(await sweep(), 0, state); }
  writeFileSync(f.at.owner, "{");
  assert.equal(await sweep(), 0, "nobody can tell");
  assert.ok(there());
  await f.folders.write({ ...owner, state: "held" });
  assert.equal(await sweep(), 1);
  assert.equal(there(), false);
});
