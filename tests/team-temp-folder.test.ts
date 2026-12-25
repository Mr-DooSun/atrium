import "./helpers/isolated-home.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createTempFolders, setTeamTempBase, teamTempBase, teamTempEnv, teamTempPaths } from "../server/team/temp-folder.ts";

const uid = process.getuid!();
function setup(t: TestContext, home = "/paseo-home") {
  const path = realpathSync(mkdtempSync(join(tmpdir(), "atrium-team-temp-")));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return { path, folders: createTempFolders({ path, aliases: [], uid }, home) };
}

test("the first session makes a private folder at a path worked out from the IDs", async t => {
  const { path, folders } = setup(t);
  const previous = process.umask(0o002);
  t.after(() => process.umask(previous));
  const folder = (await folders.ensure("host", "team", true))!;
  assert.match(folder.slice(path.length), /^\/\.atrium\/t\/[0-9a-f]{12}$/);
  for (const directory of [join(path, ".atrium"), join(path, ".atrium/t"), folder]) assert.equal(statSync(directory).mode & 0o777, 0o700);
  assert.equal(statSync(folder + ".json").mode & 0o777, 0o600);
  writeFileSync(join(folder, "kept"), "");
  assert.equal(await folders.ensure("host", "team", false), folder);
  assert.equal(await folders.live("host", "team"), folder);
  assert.ok(existsSync(join(folder, "kept")));
  assert.notEqual(teamTempPaths(path, "host", "other").folder, folder);
  assert.notEqual(teamTempPaths(path, "hostt", "eam").folder, teamTempPaths(path, "host", "team").folder);
  assert.match(teamTempPaths(path, "../../host", "../team").folder.slice(path.length), /^\/\.atrium\/t\/[0-9a-f]{12}$/);
});

test("a team that ran before this feature gets no folder and no owner file", async t => {
  const { path, folders } = setup(t);
  assert.equal(await folders.ensure("host", "team", false), null);
  assert.equal(existsSync(join(path, ".atrium")), false);
});

test("a folder that vanished while the team runs is made again", async t => {
  const { folders } = setup(t);
  const folder = (await folders.ensure("host", "team", true))!;
  rmSync(folder, { recursive: true });
  assert.equal(await folders.live("host", "team"), null);
  assert.equal(await folders.ensure("host", "team", false), folder);
});

test("links, loose permissions and another user's root are refused", async t => {
  for (const level of [".atrium", ".atrium/t"]) {
    const { path, folders } = setup(t);
    const elsewhere = join(path, "elsewhere");
    mkdirSync(elsewhere, { mode: 0o700 });
    if (level !== ".atrium") mkdirSync(join(path, ".atrium"), { mode: 0o700 });
    symlinkSync(elsewhere, join(path, level));
    assert.equal(await folders.ensure("host", "team", true), null, level);
    assert.equal((await folders.read("host", "team")).status, "link");
  }
  const loose = setup(t);
  mkdirSync(join(loose.path, ".atrium/t"), { recursive: true });
  chmodSync(join(loose.path, ".atrium/t"), 0o777);
  assert.equal(await loose.folders.ensure("host", "team", true), null);
  const foreign = setup(t);
  await foreign.folders.ensure("host", "team", true);
  const other = createTempFolders({ path: foreign.path, aliases: [], uid: uid + 1 }, "/paseo-home");
  assert.equal((await other.read("host", "team")).status, "owner");
  assert.equal(await other.live("host", "team"), null);
});

test("a folder or owner file that is not ours is never adopted", async t => {
  const { path, folders } = setup(t);
  const at = folders.paths("host", "team");
  mkdirSync(at.folder, { recursive: true, mode: 0o700 });
  chmodSync(join(path, ".atrium"), 0o700); chmodSync(at.root, 0o700);
  assert.equal(await folders.ensure("host", "team", true), null);
  assert.equal(existsSync(at.owner), false);
  rmSync(at.folder, { recursive: true });
  await folders.ensure("host", "team", true);
  // A copied daemon home has the same IDs but is another daemon.
  const copy = createTempFolders({ path, aliases: [], uid }, "/copied-home");
  assert.equal((await copy.read("host", "team")).status, "not-ours");
  assert.equal(await copy.ensure("host", "team", true), null);
  const owner = JSON.parse(readFileSync(at.owner, "utf8"));
  for (const text of ["{", JSON.stringify({ ...owner, v: 2 }), JSON.stringify({ ...owner, teamId: "other" })]) {
    writeFileSync(at.owner, text);
    assert.equal((await folders.read("host", "team")).status, "not-ours");
  }
  rmSync(at.owner);
  execFileSync("mkfifo", [at.owner]); // Opening it to read would wait for a writer.
  assert.equal((await folders.read("host", "team")).status, "not-ours");
  rmSync(at.owner);
  symlinkSync(join(path, "outside.json"), at.owner);
  writeFileSync(join(path, "outside.json"), JSON.stringify(owner));
  assert.equal((await folders.read("host", "team")).status, "not-ours");
});

test("a creation that stopped halfway continues only with an empty folder", async t => {
  const { folders } = setup(t);
  const folder = (await folders.ensure("host", "team", true))!;
  const found = await folders.read("host", "team");
  assert.ok(found.status === "ours");
  await folders.write({ ...found.owner, state: "creating" });
  writeFileSync(join(folder, "stranger"), "");
  assert.equal(await folders.ensure("host", "team", true), null);
  rmSync(join(folder, "stranger"));
  assert.equal(await folders.ensure("host", "team", true), folder);
});

test("Chrome's own variable is set on macOS only, and only when its socket path still fits", () => {
  const short = "/Users/someone/.atrium/t/0123456789ab";
  assert.deepEqual(teamTempEnv(short, "darwin"), { TMPDIR: short, TMP: short, TEMP: short, MAC_CHROMIUM_TMPDIR: short });
  assert.deepEqual(teamTempEnv(short, "linux"), { TMPDIR: short, TMP: short, TEMP: short });
  const edge = "/" + "a".repeat(61);
  assert.equal(teamTempEnv(edge, "darwin").MAC_CHROMIUM_TMPDIR, edge);
  assert.deepEqual(teamTempEnv(edge + "a", "darwin"), { TMPDIR: edge + "a", TMP: edge + "a", TEMP: edge + "a" });
});

test("tests never reach the real home", async t => {
  assert.equal(await teamTempBase(), null);
  // Node sets this only in its test runner, not for a test file run directly.
  const runner = process.env.NODE_TEST_CONTEXT;
  delete process.env.NODE_TEST_CONTEXT;
  try { assert.equal(await teamTempBase(), null); }
  finally { if (runner !== undefined) process.env.NODE_TEST_CONTEXT = runner; }
  const { path } = setup(t);
  setTeamTempBase(path);
  t.after(() => setTeamTempBase(null));
  assert.equal((await teamTempBase())?.path, path);
  assert.equal(lstatSync(path).isDirectory(), true);
});
