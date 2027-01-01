import "./helpers/isolated-home.ts";
import "./helpers/disposable.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { run } from "../server/core/exec.ts";
import { createDiskUsage, MEASURE_INTERVAL_MS, outputDirectories, teamPlaces } from "../server/team/disk-usage.ts";
import { workspaceBranch } from "../server/team/workspace-branch.ts";
import { lowFreeLimit, readTeamDiskUsage, TeamDiskUsageSchema, type TeamDiskFolder, type TeamDiskUsage } from "../shared/team/disk-rpc.ts";
import type { TeamRecord } from "../shared/team/model.ts";
import { freesText, isDiskUnsupported, isLarge, keptReason, outputBytes, summarizeDisk } from "../client/team/disk-usage-logic.ts";

const GB = 1e9;
const place = (path: string) => ({ path, branch: "work", teamIds: ["team"] });

function repository(t: TestContext): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "atrium-disk-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q", root]);
  return root;
}
function put(path: string, bytes = 10): void { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, Buffer.alloc(bytes, 1)); }

test("only folders Git ignores as a whole and whose name is known are looked at", () => {
  const status = ["!! target/", "!! apps/web/dist/", "!! node_modules/", "!! .env", "!! secrets/", "!! target", "?? build/", " M src/a.ts", "!! constructor/"].join("\0") + "\0";
  assert.deepEqual(outputDirectories(status), [
    { path: "target", kind: "output" }, { path: "apps/web/dist", kind: "deliverable" }, { path: "node_modules", kind: "dependencies" }]);
});

test("a real folder is measured without counting tracked files, links or user data, and nothing is changed", async t => {
  const root = repository(t);
  put(join(root, ".gitignore"), 0);
  writeFileSync(join(root, ".gitignore"), "target\nnode_modules\nbuild\n.env\n");
  put(join(root, "target/한글 폴더/lib.bin"), 300_000);
  put(join(root, "node_modules/pkg/index.js"), 100_000);
  put(join(root, ".env"));
  // A tracked folder with a build name is the project's own.
  put(join(root, "app/build/keep.txt"), 200_000);
  execFileSync("git", ["-C", root, "add", "-f", "app/build/keep.txt"]);
  symlinkSync(join(root, "target"), join(root, "build"));
  const before = execFileSync("git", ["-C", root, "status", "--porcelain", "--ignored"], { encoding: "utf8" });
  // A tracked file with a new time makes a plain `git status` rewrite the index.
  utimesSync(join(root, "app/build/keep.txt"), new Date(), new Date(Date.now() - 60_000));
  const index = readFileSync(join(root, ".git/index"));
  const usage = createDiskUsage({ notify: async () => true });
  const first = await usage.read([place(root)]);
  assert.equal(first.folders[0].state, "measuring");
  assert.equal(first.folders[0].directories, null);
  assert.ok(first.disk && first.disk.total >= first.disk.free);
  await usage.settled();
  const [folder] = (await usage.read([place(root)])).folders;
  assert.equal(folder.state, "ready");
  assert.deepEqual(folder.directories!.map(item => [item.path, item.kind]), [["target", "output"], ["node_modules", "dependencies"]]);
  assert.ok(folder.directories![0].bytes >= 300_000 && folder.directories![0].bytes < 400_000);
  assert.equal(outputBytes(folder), folder.directories![0].bytes);
  assert.deepEqual(readFileSync(join(root, ".git/index")), index);
  assert.equal(execFileSync("git", ["-C", root, "status", "--porcelain", "--ignored"], { encoding: "utf8" }), before);
});

test("a folder is measured one at a time, not again within ten minutes, and keeps its last size when that fails", async t => {
  const a = repository(t), b = repository(t);
  for (const root of [a, b]) { writeFileSync(join(root, ".gitignore"), "target\n"); put(join(root, "target/x"), 50_000); }
  let now = 1_000_000, active = 0, most = 0, broken = false;
  const calls: string[] = [];
  const usage = createDiskUsage({ notify: async () => true, overrides: { now: () => now, runCommand: async (command, args, options) => {
    calls.push(command);
    most = Math.max(most, ++active);
    try { return broken ? { code: null, stdout: "", stderr: "", timedOut: true, spawnError: null, truncated: false } : await run(command, args, options); }
    finally { active--; }
  } } });
  const read = () => usage.read([place(a), place(b)]);
  await read(); await read(); await usage.settled();
  // The last one is for what all of them free together.
  assert.deepEqual(calls, ["git", "git", "nice", "git", "git", "nice", "nice"]);
  assert.equal(most, 1);
  now += MEASURE_INTERVAL_MS - 1;
  await read(); await usage.settled();
  assert.equal(calls.length, 7);
  now += 1; broken = true;
  await read(); await usage.settled();
  assert.equal(calls.length, 10);
  const { folders } = await read();
  assert.equal(folders[0].state, "failed");
  assert.ok(outputBytes(folders[0])! >= 50_000);
  // Stopped with the plugin: nothing is started any more.
  usage.stop(); now += MEASURE_INTERVAL_MS; const count = calls.length;
  await read(); await usage.settled();
  assert.equal(calls.length, count);
});

test("a build that removes files while they are added up does not lose the size, and a folder without Git has none", async () => {
  const answers: Record<string, { code: number; stdout?: string; stderr?: string }> = {
    git: { code: 0, stdout: "!! target/\0" }, prefix: { code: 0, stdout: "\n" }, nice: { code: 1, stdout: "2048\t/work/target\n", stderr: "du: /work/target/x: No such file or directory" } };
  const usage = createDiskUsage({ notify: async () => true, overrides: { space: async () => ({ free: 1, total: 100 }),
    runCommand: async (command, args) => ({ stdout: "", stderr: "", timedOut: false, spawnError: null, truncated: false, ...answers[args.includes("--show-prefix") && answers.git.code === 0 ? "prefix" : command] }) } });
  await usage.read([place("/work")]); await usage.settled();
  assert.deepEqual((await usage.read([place("/work")])).folders[0].directories, [{ path: "target", kind: "output", bytes: 2048 * 1024, reclaimableBytes: null, reclaimableEstimated: true }]);
  answers.git = { code: 128, stderr: "fatal: not a git repository" };
  await usage.read([place("/plain")]); await usage.settled();
  const [plain] = (await usage.read([place("/plain")])).folders;
  assert.deepEqual([plain.state, plain.directories, plain.measuredAt], ["failed", null, null]);
});

test("copies in two folders free nothing one by one and their blocks once together", { skip: process.platform !== "darwin" }, async t => {
  const a = repository(t), b = repository(t);
  for (const root of [a, b]) writeFileSync(join(root, ".gitignore"), "target\nnode_modules\n");
  put(join(a, "target/x"), 3_000_000);
  execFileSync("sync", [join(a, "target/x")]);
  mkdirSync(join(b, "target")); execFileSync("cp", ["-c", join(a, "target/x"), join(b, "target/x")]);
  const usage = createDiskUsage({ notify: async () => true });
  await usage.read([place(a), place(b)]); await usage.settled();
  const read = await usage.read([place(a), place(b)]);
  const [one, other] = read.folders.map(folder => folder.directories![0]);
  assert.deepEqual([one.reclaimableBytes, one.reclaimableEstimated, other.reclaimableBytes], [0, false, 0]);
  assert.deepEqual([read.reclaimableBytes, read.reclaimableEstimated], [one.bytes, true]);
  // Without the other folder the number for both says nothing any more.
  assert.equal((await usage.read([place(a)])).reclaimableBytes, undefined);
  usage.stop();
});

test("a client reads an answer without the newer fields, and an older one drops them", () => {
  const usage: TeamDiskUsage = { disk: null, folders: [{ path: "/a", branch: null, teamIds: ["t"], state: "ready", directories: [{ path: "target", kind: "output", bytes: 1 }], measuredAt: null }] };
  assert.deepEqual(TeamDiskUsageSchema.parse(usage), usage);
  const size = (bytes: number) => bytes + " B";
  assert.equal(freesText(usage.folders[0].directories![0], "1 B", size), null);
  assert.equal(freesText({ reclaimableBytes: 1, reclaimableEstimated: true }, "1 B", size), null);
  assert.deepEqual(freesText({ reclaimableBytes: 0, reclaimableEstimated: false }, "1 B", size), { key: "diskFrees", size: "0 B" });
  assert.deepEqual(freesText({ reclaimableBytes: 2, reclaimableEstimated: true }, "5 B", size), { key: "diskFreesAbout", size: "2 B" });
  assert.deepEqual(freesText({ reclaimableBytes: null }, "5 B", size), { key: "diskFreesUnknown", size: "" });
  assert.deepEqual([keptReason("busy"), keptReason("of a later version")], ["busy", "unknown"]);
});

test("a folder inside a larger repository has no size, not that of another folder", async t => {
  const root = repository(t);
  writeFileSync(join(root, ".gitignore"), "target\n");
  put(join(root, "target/x"), 50_000); put(join(root, "sub/target/x"), 50_000);
  const usage = createDiskUsage({ notify: async () => true });
  await usage.read([place(join(root, "sub"))]); await usage.settled();
  const [folder] = (await usage.read([place(join(root, "sub"))])).folders;
  assert.deepEqual([folder.state, folder.directories], ["failed", null]);
});

test("a low disk is not hidden by a smaller one that has room by its own limit", async () => {
  const sent: number[] = [];
  let main = 9;
  const usage = createDiskUsage({ notify: async disk => { sent.push(disk.free / GB); return true; },
    overrides: { space: async path => path === "/small" ? { free: 5 * GB, total: 16 * GB } : { free: main * GB, total: 228 * GB } } });
  await usage.check(["/small", "/main"]);
  assert.deepEqual(sent, [9]);
  assert.deepEqual((await usage.read([place("/small"), place("/main")])).disk, { free: 9 * GB, total: 228 * GB, low: true });
  // Nor does the small one end the notice while the main disk has not recovered.
  for (main of [21, 19, 26, 18]) await usage.check(["/small", "/main"]);
  assert.deepEqual(sent, [9, 18]);
  usage.stop();
});

test("low means under 20 GB or a tenth of a smaller disk; the notice comes once until there is room again", async () => {
  assert.equal(lowFreeLimit(245 * GB), 20 * GB);
  assert.equal(lowFreeLimit(100 * GB), 10 * GB);
  let free = 21 * GB, fail = false, shown = true;
  const sent: number[] = [];
  const usage = createDiskUsage({ notify: async disk => { if (fail) throw new Error("offline"); if (shown) sent.push(disk.free / GB); return shown; },
    overrides: { space: async path => { if (path === "/gone") throw new Error("ENOENT"); return path === "/big" ? { free: 900 * GB, total: 1000 * GB } : { free, total: 245 * GB }; } } });
  const check = async (value: number) => { free = value * GB; await usage.check(["/gone", "/big", "/work"]); };
  await check(21);
  assert.deepEqual(sent, []);
  // A notice that could not be sent is tried again.
  fail = true; await check(19); fail = false;
  // So is one Paseo did not show because the user was in the app.
  shown = false; await check(19); shown = true;
  await check(18.9); await check(15); await check(24); await check(19);
  assert.deepEqual(sent, [18.9]);
  await check(25); await check(19.5);
  assert.deepEqual(sent, [18.9, 19.5]);
  // Without a current team nobody is told.
  free = 1; await usage.check([]);
  assert.equal(sent.length, 2);
  assert.equal((await usage.read([place("/work"), place("/big")])).disk!.low, true);
});

test("each folder of the current teams counts once, and ended teams do not", async () => {
  const tree = (id: string, path: string | null, status = "created") => ({ id, path, branch: "b-" + id, status });
  const team = (id: string, status: string, worktrees: object[], workspaceId: string | null = "w-" + id) => ({ id, status, worktrees, workspaceId }) as unknown as TeamRecord;
  const places = await teamPlaces([
    team("one", "active", [tree("a", "/a"), tree("gone", "/gone", "deleted"), tree("queued", null, "queued")]),
    team("two", "paused", []), team("three", "active", [], null), team("old", "closed", [tree("c", "/c")]),
    team("lost", "active", [tree("d", "/d")]),
  ], async item => { if (item.id === "lost") throw new Error("unavailable"); return { path: "/project", branch: "main" }; });
  assert.deepEqual(places, [
    { path: "/project", branch: "main", teamIds: ["one", "two"] }, { path: "/a", branch: "b-a", teamIds: ["one"] }, { path: "/d", branch: "b-d", teamIds: ["lost"] }]);
});

test("the list puts the largest output first and leaves installed packages out", () => {
  const folder = (path: string, directories: TeamDiskFolder["directories"]): TeamDiskFolder => ({ path, branch: null, teamIds: ["t"], state: "ready", directories, measuredAt: null });
  const small = folder("/small", [{ path: "dist", kind: "deliverable", bytes: 1 * GB }, { path: "node_modules", kind: "dependencies", bytes: 9 * GB }]);
  const large = folder("/large", [{ path: "target", kind: "output", bytes: 5 * GB }]);
  const unknown = folder("/unknown", null);
  assert.deepEqual([small, large, unknown].map(isLarge), [false, true, false]);
  const summary = summarizeDisk({ disk: null, folders: [unknown, small, large] });
  assert.deepEqual([summary.total, summary.large, summary.folders.map(item => item.path)], [6 * GB, 1, ["/large", "/small", "/unknown"]]);
  assert.equal(summarizeDisk({ disk: null, folders: [unknown] }).total, null);
  assert.equal(isDiskUnsupported(new Error("Unknown RPC method: " + readTeamDiskUsage.name)), true);
  assert.equal(isDiskUnsupported(new Error("connection lost")), false);
});

test("a folder's label uses the branch Paseo tells and asks Git only where it tells none", async t => {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), "atrium-disk-branch-")));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  execFileSync("git", ["init", "-b", "in-the-folder", repo], { stdio: "ignore" });
  const label = (gitRuntime?: { currentBranch?: string | null }) => workspaceBranch({ workspaceDirectory: repo, gitRuntime });
  assert.deepEqual([await label({ currentBranch: "from-paseo" }), await label({ currentBranch: null })], ["from-paseo", null]);
  assert.deepEqual([await label(), await label({})], ["in-the-folder", "in-the-folder"]);
});
