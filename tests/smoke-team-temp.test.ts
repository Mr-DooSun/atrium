import "./helpers/isolated-home.ts";
import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createTempFolders } from "../server/team/temp-folder.ts";
import { git, put, repository } from "./helpers/team-temp.ts";
// @ts-expect-error A plain script without types.
import { removeTeamTempLeftovers } from "../scripts/lib/team-temp-leftovers.mjs";
// @ts-expect-error A plain script without types.
import { requireTeamTempBase, teamFolderInside } from "../scripts/lib/team-temp-base.mjs";
// @ts-expect-error A plain script without types.
import { endHome } from "../scripts/perf/lib/daemon.mjs";

const end = endHome as (home: string, options: { stop: () => void; keep?: boolean; leftovers?: (home: string) => Promise<unknown> }) => Promise<void>;
const remove = removeTeamTempLeftovers as (home: string, userHome: string) => Promise<number>;
function setup(t: TestContext) {
  // As the scripts and the system spell it, not resolved.
  const directory = (name: string) => { const path = mkdtempSync(join(tmpdir(), name)); t.after(() => rmSync(path, { recursive: true, force: true })); return path; };
  const user = directory("atrium-smoke-user-"), home = directory("atrium-smoke-home-"), other = directory("atrium-smoke-home-");
  const folders = (daemon: string) => createTempFolders({ path: realpathSync(user), aliases: [], uid: process.getuid!() }, realpathSync(daemon));
  return { user, home, other, folders };
}

test("a smoke run removes what its own daemon left and only reads the rest", async t => {
  const { user, home, other, folders } = setup(t);
  assert.equal(await remove(home, user), 0); // No root yet, and none is made.
  assert.equal(existsSync(join(user, ".atrium")), false);
  const mine = folders(home), theirs = folders(other), outside = join(user, "outside");
  put(join(outside, "kept"));
  const [active, moved, deleted] = await Promise.all(["active", "moved", "deleted"].map(id => mine.ensure("host", id, true)));
  put(join(active!, "deep/file"));
  put(mine.paths("host", "active").reclaimed, "{}");
  put(theirs.paths("host", "theirs").reclaimed, "{}");
  symlinkSync(outside, join(active!, "link"));
  renameSync(moved!, moved + ".del");
  rmSync(deleted!, { recursive: true });
  const kept = (await theirs.ensure("host", "theirs", true))!;
  put(join(kept, "file"));
  put(join(mine.paths("host", "broken").owner), "{");
  const before = readdirSync(mine.paths("host", "x").root).filter(name => !["active", "moved", "deleted"].some(id => name.startsWith(mine.paths("host", id).folder.slice(-12)))).sort();
  assert.equal(await remove(home, user), 3);
  assert.deepEqual(readdirSync(mine.paths("host", "x").root).sort(), before);
  assert.ok(existsSync(join(kept, "file")) && existsSync(join(outside, "kept")));
  assert.equal(await remove(home, user), 0);
});

test("a link in an entry's place, a linked root and a real home are refused", async t => {
  const { user, home, folders } = setup(t);
  const mine = folders(home), outside = join(user, "outside");
  put(join(outside, "kept"));
  const folder = (await mine.ensure("host", "team", true))!;
  rmSync(folder, { recursive: true });
  symlinkSync(outside, folder);
  await assert.rejects(remove(home, user), /Unexpected/);
  assert.ok(lstatSync(folder).isSymbolicLink() && existsSync(folder + ".json"));
  rmSync(folder);
  const { root } = mine.paths("host", "team");
  renameSync(root, join(outside, "t")); symlinkSync(join(outside, "t"), root);
  await assert.rejects(remove(home, user), /Unexpected/);
  assert.ok(existsSync(join(outside, "kept")));
  // Anything outside the system's temporary directory could be a daemon in use.
  await assert.rejects(remove("/", user), /Not a disposable home/);
  mkdirSync(join(user, "x"));
  await assert.rejects(remove(tmpdir(), user), /Not a disposable home/);
});

test("a home whose daemon runs, or may run, is refused", async t => {
  const { user, home, folders } = setup(t);
  const folder = (await folders(home).ensure("host", "team", true))!;
  for (const text of [JSON.stringify({ pid: process.pid }), JSON.stringify({ pid: 1 }), "{", "{}"]) {
    put(join(home, "paseo.pid"), text);
    await assert.rejects(remove(home, user), text.includes("pid") ? /still runs/ : /./);
    assert.ok(existsSync(folder));
  }
  put(join(home, "paseo.pid"), JSON.stringify({ pid: 2 ** 22 + 1 }));
  assert.equal(await remove(home, user), 1);
  assert.equal(existsSync(folder), false);
});

test("a perf home is accepted by its exact form only", { skip: process.platform !== "darwin" }, async t => {
  const { user, folders } = setup(t);
  const make = (prefix: string) => { const path = mkdtempSync(prefix); t.after(() => rmSync(path, { recursive: true, force: true })); return path; };
  const home = make("/private/tmp/atrium-perf-home-");
  const folder = (await folders(home).ensure("host", "team", true))!;
  for (const path of [make("/private/tmp/atrium-perf-home-x"), make("/private/tmp/x-atrium-perf-home-")]) await assert.rejects(remove(path, user), /Not a disposable home/);
  mkdirSync(join(home, "atrium-perf-home-abcdef"));
  await assert.rejects(remove(join(home, "atrium-perf-home-abcdef"), user), /Not a disposable home/);
  assert.ok(existsSync(folder));
  assert.equal(await remove(home, user), 1);
});

test("a perf home goes only after its daemon stopped and its team folders are gone", async t => {
  const { home, other } = setup(t);
  const order: string[] = [];
  const quiet = t.mock.method(console, "error", () => {});
  await assert.rejects(end(home, { stop: () => { throw new Error("still running"); }, leftovers: async () => { order.push("never"); } }), /still running/);
  assert.ok(existsSync(home));
  await assert.rejects(end(home, { stop: () => {}, leftovers: async () => { throw new Error("no access"); } }), /no access/);
  assert.ok(existsSync(home));
  assert.ok(quiet.mock.calls.every(call => String(call.arguments[0]).includes(home)) && quiet.mock.callCount() === 2);
  await end(home, { stop: () => { order.push("stop"); }, keep: true, leftovers: async () => { order.push("never"); } });
  assert.ok(existsSync(home));
  await end(home, { stop: () => { order.push("stop"); }, leftovers: async path => { order.push("leftovers"); assert.ok(existsSync(path)); } });
  assert.deepEqual(order, ["stop", "stop", "leftovers"]);
  assert.deepEqual([existsSync(home), existsSync(other)], [false, true]);
});

test("a smoke run starts only with a version that keeps its teams in the disposable home", async t => {
  const { home, user } = setup(t);
  const source = join(user, "source");
  repository(source);
  const commit = (text: string) => { put(join(source, "server/team/temp-folder.ts"), text); git(source, "add", "."); git(source, "commit", "-qm", "x"); return git(source, "rev-parse", "HEAD").trim(); };
  const old = commit("userInfo().homedir\n"), current = commit('const NAME = "ATRIUM_TEAM_TEMP_BASE";\n');
  requireTeamTempBase(source, current);
  for (const ref of [old, "not-there"]) assert.throws(() => requireTeamTempBase(source, ref), /~\/\.atrium\/t/);
  assert.equal(await teamFolderInside(home), false, "no team folder at all");
  const folder = (await createTempFolders({ path: realpathSync(home), aliases: [], uid: process.getuid!() }, realpathSync(home)).ensure("host", "team", true))!;
  assert.equal(await teamFolderInside(home), true);
  rmSync(folder, { recursive: true });
  assert.equal(await teamFolderInside(home), false, "only the file beside it");
  mkdirSync(folder);
  renameSync(join(home, ".atrium"), join(user, ".atrium")); symlinkSync(join(user, ".atrium"), join(home, ".atrium"));
  assert.equal(await teamFolderInside(home), false, "a link that leads out of it");
});
