import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { codexPlugins } from "../server/adapters/codex/plugins.ts";
import { RecentCache } from "../server/core/recent-cache.ts";
import type { ProfileRuntime } from "../server/core/adapter.ts";

const LIST = "plugin list --json --available";
const MARKETS = "plugin marketplace list --json";

test("a recent cache drops expired entries and keeps only the last used", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000 });
  const cache = new RecentCache<number>({ ttlMs: 100, max: 2 });
  cache.set("a", 1);
  cache.set("b", 2);
  assert.equal(cache.get("a"), 1);
  cache.set("c", 3); // b is now the least recently used
  assert.deepEqual([cache.get("a"), cache.get("b"), cache.get("c"), cache.size], [1, undefined, 3, 2]);
  t.mock.timers.setTime(1_100);
  cache.get("other");
  assert.equal(cache.size, 0, "using any key drops every expired entry");
});

test("a recent cache drops a failed value only while it is still the stored one", () => {
  const cache = new RecentCache<object>({ ttlMs: 1_000, max: 2 });
  const old = {}, newer = {};
  cache.set("a", old);
  cache.set("a", newer);
  cache.deleteIf("a", old);
  assert.equal(cache.get("a"), newer);
  cache.deleteIf("a", newer);
  assert.equal(cache.size, 0);
});

/**
 * A Codex CLI that logs each call. The listing holds one plugin named after `version`, read when
 * the call starts; while `hold` exists the call then waits before answering.
 */
async function fixture(t: TestContext) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "toolbox-codex-catalog-")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = (name: string) => join(dir, name);
  const command = file("codex-fixture");
  await writeFile(command, `#!${process.execPath}
const fs = require("node:fs");
const file = (name) => ${JSON.stringify(dir)} + "/" + name;
const args = process.argv.slice(2).join(" ");
const version = fs.readFileSync(file("version"), "utf8");
const held = args === ${JSON.stringify(LIST)} && fs.existsSync(file("hold"));
fs.appendFileSync(file("log"), args + "\\n");
function answer() {
  if (held && fs.existsSync(file("hold"))) return setTimeout(answer, 10);
  if (args === ${JSON.stringify(LIST)}) {
    if (version === "broken") { console.error("broken"); process.exit(1); }
    console.log(JSON.stringify({ installed: [], available: [{ pluginId: version + "@m", name: version, marketplaceName: "m" }] }));
  } else if (args === ${JSON.stringify(MARKETS)}) console.log(JSON.stringify({ marketplaces: [{ name: "m" }] }));
  else console.log("{}");
}
answer();
`);
  await chmod(command, 0o755);
  await writeFile(file("version"), "one");
  const profile: ProfileRuntime = { id: dir, command, args: [], env: {}, configHome: null };
  const calls = async (args: string) => existsSync(file("log"))
    ? (await readFile(file("log"), "utf8")).split("\n").filter((line) => line === args).length : 0;
  return {
    calls,
    file,
    setVersion: (version: string) => writeFile(file("version"), version),
    folder: async (name: string) => { await mkdir(file(name), { recursive: true }); return file(name); },
    names: async (cwd: string | null = null, query = "") =>
      (await codexPlugins.listCatalog(profile, query, cwd)).plugins.map(({ name }) => name),
    install: () => codexPlugins.runAction(profile, "install", "one@m", "m", null),
    started: async (args: string) => {
      const deadline = Date.now() + 10_000;
      while (!(await calls(args))) {
        assert.ok(Date.now() < deadline, `${args} never started`);
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    },
  };
}

test("catalog requests at the same time share one CLI run, and searches reuse the listing", async (t) => {
  const { names, calls } = await fixture(t);
  assert.deepEqual(await Promise.all([names(), names(), names()]), [["one"], ["one"], ["one"]]);
  assert.deepEqual([await calls(LIST), await calls(MARKETS)], [1, 1]);
  assert.deepEqual(await names(null, "none"), []);
  // The marketplace list is read again: no refresh button would update a cached one.
  assert.deepEqual([await calls(LIST), await calls(MARKETS)], [1, 2]);
});

test("a failed listing is not remembered", async (t) => {
  const { names, setVersion } = await fixture(t);
  await setVersion("broken");
  const failed = await Promise.allSettled([names(), names()]);
  assert.deepEqual(failed.map(({ status }) => status), ["rejected", "rejected"]);
  await setVersion("two");
  assert.deepEqual(await names(), ["two"]);
});

test("a listing that started before an install does not come back after it", async (t) => {
  const { names, setVersion, install, started, file, calls } = await fixture(t);
  await writeFile(file("hold"), "");
  const before = names();
  await started(LIST);
  await setVersion("two");
  assert.equal((await install()).ok, true);
  const after = names(); // must not join the request that is still running
  await rm(file("hold"));
  assert.deepEqual([await before, await after], [["one"], ["two"]]);
  assert.deepEqual(await names(), ["two"]);
  assert.equal(await calls(LIST), 2);
});

test("only the last few folders keep their listing", async (t) => {
  const { names, folder, calls } = await fixture(t);
  const folders = await Promise.all(["a", "b", "c", "d", "e"].map(folder));
  for (const cwd of folders) await names(cwd);
  await names(folders[4]);
  assert.equal(await calls(LIST), 5);
  await names(folders[0]);
  assert.equal(await calls(LIST), 6, "the first folder was dropped");
});
