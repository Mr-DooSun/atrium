import "./helpers/isolated-home.ts";
import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createTempFolders } from "../server/team/temp-folder.ts";
import { put } from "./helpers/team-temp.ts";
// @ts-expect-error A plain script without types.
import { removeTeamTempLeftovers } from "../scripts/lib/team-temp-leftovers.mjs";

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
