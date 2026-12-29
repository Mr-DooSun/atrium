import "./helpers/isolated-home.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, linkSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { cargoLimit, DEFAULT_LIMIT_BYTES, withCargoTargets } from "../server/team/cargo-cleaner.ts";
import { proveCargoTarget } from "../server/team/cargo-target.ts";
import { build, data, HALF_HOUR, KB, TAG, withFixture, type Fixture } from "./helpers/team-cargo.ts";
import { git, ok, put, repository } from "./helpers/team-temp.ts";

test("a target over the limit goes after two hours in which nothing used it, and only it", withFixture(async f => {
  build(f.target); put(join(f.tree, "server/src/new.rs"), "uncommitted\n"); put(join(f.tree, ".cargo-out/notes.txt"), "mine\n");
  build(join(f.temporary, "copy/target")); put(join(f.temporary, "copy/Cargo.toml"));
  build(join(f.project, "server/target"));
  await f.check(4);
  assert.ok(existsSync(f.target) && existsSync(join(f.temporary, "copy/target")));
  assert.equal(f.kept(), "recent");
  await f.check();
  assert.ok(!existsSync(f.target) && !existsSync(join(f.temporary, "copy/target")));
  assert.equal(readFileSync(join(f.tree, "server/src/new.rs"), "utf8"), "uncommitted\n");
  assert.ok(existsSync(join(f.tree, ".cargo-out/notes.txt")) && existsSync(join(f.temporary, "copy/Cargo.toml")));
  assert.deepEqual(f.aside(), []);
  const { moving, removals, runner } = await f.record();
  assert.deepEqual([moving, runner, removals.map(item => item.path)], [null, null, [f.target, join(f.temporary, "copy/target")]]);
  assert.ok(removals[0].bytes >= 300 * KB && removals[0].freed! >= 300 * KB);
  // The user's own checkout is only told about.
  assert.ok(existsSync(join(f.project, "server/target/debug/deps/my_app-1")));
  assert.equal(f.kept("server/target", f.project), "original");
  // And what was removed, until it is built again.
  assert.deepEqual((await f.cleaner().removed({ teamId: "team" })).map(item => item.path), [f.target, join(f.temporary, "copy/target")]);
  build(f.target);
  f.restart();
  assert.deepEqual(await f.cleaner().removed({ place: f.tree }), []);
}));

test("a target under the limit is not even looked at closely, and the limit can be set or switched off", withFixture(async f => {
  build(f.target, 50 * KB);
  await f.check(8);
  assert.ok(existsSync(f.target));
  assert.deepEqual((await f.record()).targets, {});
  assert.equal(f.cleaner().kept(f.tree, "server/target", 60 * KB), undefined);
  const { warn } = console;
  console.warn = () => {};
  try {
    const limit = (value?: string) => cargoLimit({ ATRIUM_CARGO_TARGET_LIMIT_GB: value });
    assert.deepEqual([limit(), limit(""), limit("25"), limit("0.5"), limit("off"), limit("10GB"), limit("0"), limit("-1")], [DEFAULT_LIMIT_BYTES, DEFAULT_LIMIT_BYTES, 25e9, 0.5e9, null, null, null, null]);
  } finally { console.warn = warn; }
  build(f.target);
  f.restart({ limit: null });
  await f.check(8);
  assert.ok(existsSync(f.target));
}));

const uses: [string, (f: Fixture) => void][] = [
  ["a build that changes a file", f => { data(join(f.target, "debug/deps/my_app-1"), 300 * KB); }],
  ["a build that finds nothing to do", f => { execFileSync("cat", [join(f.target, ".rustc_info.json")]); }],
  ["a program run straight from it", f => { execFileSync(join(f.target, "debug/my-app")); }],
  ["a new folder in its place", f => { rmSync(f.target, { recursive: true }); build(f.target); }],
];
/** On macOS a program's access time moves once more about 0.1 s after it ran, probably because the
 * system looks at it. On a busy machine that comes after the check that set the mark again, and the next
 * check counts it as one more use: the target stays for half an hour longer. */
const goneSoon = async (f: Fixture) => { for (let more = 0; more < 3 && existsSync(f.target); more++) await f.check(1); return !existsSync(f.target); };
for (const [name, use] of uses) test(`${name} starts the two hours again`, withFixture(async f => {
  build(f.target);
  await f.check(4);
  use(f);
  await f.check(4);
  assert.ok(existsSync(f.target));
  assert.equal(f.kept(), "recent");
  assert.ok(await goneSoon(f));
}));

test("a program run after every check keeps it, one with a second name in deps is watched as well", withFixture(async f => {
  build(f.target);
  rmSync(join(f.target, "debug/deps/my_app-1")); data(join(f.target, "debug/deps/big"), 300 * KB);
  linkSync(join(f.target, "debug/my-app"), join(f.target, "debug/deps/my_app-1"));
  for (let round = 0; round < 7; round++) { await f.check(); execFileSync(join(f.target, "debug/my-app")); }
  assert.ok(existsSync(f.target));
  assert.equal(f.kept(), "recent");
  await f.check(4);
  assert.ok(await goneSoon(f));
}));

test("on a disk where reading leaves no trace it stays, and that is asked once for each disk", withFixture(async f => {
  build(f.target); build(join(f.temporary, "target"));
  const asked: string[] = [];
  f.restart({ traces: async folder => { asked.push(folder); return false; } });
  await f.check();
  assert.deepEqual(asked, [f.target]);
  await f.check(6);
  assert.ok(existsSync(f.target));
  assert.deepEqual([f.kept(), f.kept("target", f.temporary)], ["unknown", "unknown"]);
}));

test("time while the plugin was off does not count", withFixture(async f => {
  build(f.target);
  await f.check(4);
  f.restart(); f.state.uptime += 100 * HALF_HOUR;
  await f.check();
  assert.ok(existsSync(f.target));
  await f.check();
  assert.equal(existsSync(f.target), false);
}));

test("an idle session in the worktree does not keep it, one at work does, and neither does cargo elsewhere", withFixture(async f => {
  build(f.target);
  f.state.processes = [{ pid: 7, cwd: join(f.tree, "server"), command: "claude --append-system-prompt Run cargo test before you report" }, { pid: 8, cwd: f.project, command: "cargo build" }];
  f.state.working = [f.tree];
  await f.check(6);
  assert.ok(existsSync(f.target));
  assert.equal(f.kept(), "busy");
  f.state.working = [f.project];
  await f.check();
  assert.equal(existsSync(f.target), false);
}));

test("processes that cannot be listed keep it", withFixture(async f => {
  build(f.target);
  f.state.lsof = () => ({ ...ok(""), code: 1 });
  await f.check(6);
  assert.ok(existsSync(f.target));
  assert.equal(f.kept(), "unknown");
}));

const contents: [string, (target: string) => void][] = [
  ["a file at its top", target => { put(join(target, "results.md")); }],
  ["a folder at its top", target => { put(join(target, "criterion/report.html")); }],
  ["an installer from a bundler", target => { put(join(target, "debug/bundle/app.dmg")); }],
  ["a file in a profile", target => { put(join(target, "debug/notes.txt")); }],
  ["a file in tmp", target => { put(join(target, "tmp/deep/notes.md")); }],
  ["a packaged crate", target => { put(join(target, "package/app-1.crate")); }],
  ["a report in doc", target => { put(join(target, "doc/report.html")); }],
  ["a report beside its documentation", target => { put(join(target, "doc/crates.js"), 'window.ALL_CRATES = ["my_app"];'); put(join(target, "doc/static.files/a.css")); put(join(target, "doc/my_app/index.html")); put(join(target, "doc/report/index.html")); }],
  ["a repository", target => { repository(join(target, "debug/build/x/out/work")); }],
  ["no mark of Cargo", target => { rmSync(join(target, "CACHEDIR.TAG")); }],
  ["another tool's mark", target => { put(join(target, "CACHEDIR.TAG"), TAG.replace("cargo", "pytest")); }],
  ["no compiler record", target => { rmSync(join(target, ".rustc_info.json")); }],
  ["no lock in its profile", target => { rmSync(join(target, "debug/.cargo-lock")); }],
  ["a link out of a profile", target => { symlinkSync("/etc", join(target, "debug/my-app.dSYM")); }],
];
for (const [name, change] of contents) test(`a target with ${name} stays`, withFixture(async f => {
  change(build(f.target));
  await f.check(6);
  assert.ok(existsSync(join(f.target, "debug/deps/my_app-1")));
  assert.deepEqual((await f.record()).removals, []);
}));

test("what Cargo makes for a platform, a profile and its documentation is known", withFixture(async f => {
  build(f.target);
  for (const path of ["aarch64-apple-darwin", "wasm32-unknown-unknown/doc"]) mkdirSync(join(f.target, path), { recursive: true });
  renameSync(join(f.target, "debug"), join(f.target, "aarch64-apple-darwin/release-lto"));
  put(join(f.target, "doc/crates.js"), 'window.ALL_CRATES = ["my_app","other"];\n//{"start":21}');
  mkdirSync(join(f.target, "tmp/empty"), { recursive: true }); mkdirSync(join(f.target, "package"));
  for (const path of ["doc/.lock", "doc/help.html", "doc/my_app/index.html", "doc/other/index.html", "doc/src/my_app/lib.rs.html", "doc/static.files/a.css", ".future-incompat-report.json", ".rustdoc_fingerprint.json"]) put(join(f.target, path));
  const profile = join(f.target, "aarch64-apple-darwin/release-lto");
  for (const name of [".cargo-build-lock", ".cargo-artifact-lock", "my_app.wasm", "examples/demo"]) put(join(profile, name));
  mkdirSync(join(profile, "deps/my_app-1.dSYM")); symlinkSync("deps/my_app-1.dSYM", join(profile, "my-app.dSYM"));
  await proveCargoTarget(f.target);
  put(join(profile, "extra/file"));
  await assert.rejects(proveCargoTarget(f.target), /not made by Cargo/);
}));

test("a target Git tracks a part of, one that is a link and one a link leads to stay", withFixture(async f => {
  build(f.target);
  git(f.tree, "add", "-f", "server/target/debug/my-app");
  const other = build(join(f.temporary, "a/target")); git(join(f.temporary, "a"), "init", "-q"); git(join(f.temporary, "a"), "add", "target/debug/my-app");
  const linked = build(join(f.temporary, "b/target")); mkdirSync(join(f.temporary, "c")); symlinkSync("../b/target", join(f.temporary, "c/target"));
  await f.check(6);
  for (const path of [f.target, other, linked]) assert.ok(existsSync(join(path, "debug/my-app")), path);
  assert.equal(f.kept("a/target", f.temporary), "content");
  assert.equal(f.kept("b/target", f.temporary), "linked");
  // Also when the link is in the user's own checkout.
  rmSync(join(f.temporary, "c"), { recursive: true });
  symlinkSync(linked, join(f.project, "server/target"));
  await f.check(6);
  assert.ok(existsSync(linked));
}));

test("only a linked worktree is a worktree: neither the main checkout, a clone, nor a path through a link", withFixture(async f => {
  const main = build(join(f.project, "server/target")), clone = join(f.base, "clone");
  git(f.base, "clone", "-q", f.project, clone); build(join(clone, "server/target"));
  build(f.target); symlinkSync(f.tree, join(f.base, "alias"));
  f.state.others = [];
  f.state.places = [f.project, clone, join(f.base, "alias")].map(path => ({ path, kind: "worktree", teamId: "team" }));
  await f.check(6);
  for (const path of [main, join(clone, "server/target"), f.target]) assert.ok(existsSync(path), path);
  // A checkout the user works in is never cleaned, whatever the record says.
  f.state.others = [f.tree]; f.state.places = [{ path: f.tree, kind: "worktree", teamId: "team" }];
  await f.check(6);
  assert.ok(existsSync(f.target));
  assert.equal(f.kept(), "original");
}));

test("a target that shares everything with one that stays is kept, and copies that share with each other go together", { skip: process.platform !== "darwin" }, withFixture(async f => {
  build(join(f.project, "server/target"));
  execFileSync("sync");
  execFileSync("cp", ["-cR", join(f.project, "server/target"), f.target]);
  await f.check(6);
  assert.ok(existsSync(f.target));
  assert.equal(f.kept(), "shared");
  rmSync(join(f.project, "server/target"), { recursive: true });
  execFileSync("cp", ["-cR", f.target, join(f.temporary, "target")]);
  await f.check(6);
  assert.deepEqual([existsSync(f.target), existsSync(join(f.temporary, "target"))], [false, false]);
  const [first, second] = (await f.record()).removals;
  assert.ok(first.freed! < 100 * KB && second.freed! >= 300 * KB);
}));

test("a size that cannot be told keeps it", withFixture(async f => {
  build(f.target);
  await f.check(6);
  assert.ok(existsSync(f.target));
  assert.equal(f.kept(), "unknown");
}, { measure: async groups => groups.map(() => ({ bytes: 300 * KB, reclaimableBytes: null, estimated: true })) }));

test("the disk display gets the reason and what was removed", async () => {
  const folder = { path: "/tree", branch: null, teamIds: ["team"], state: "ready", directories: [{ path: "a/target", kind: "output", bytes: 9 }, { path: "dist", kind: "deliverable", bytes: 9 }], measuredAt: null };
  const at = "2026-12-26T00:00:00.000Z";
  const usage = await withCargoTargets({ disk: null, folders: [folder] }, {
    kept: (_place, path) => path === "a/target" ? "busy" : undefined,
    removed: async () => [{ path: "/tree/b/target", place: "/tree", teamId: "team", at, bytes: 5, freed: null }] });
  assert.deepEqual(usage.folders[0].directories, [{ path: "a/target", kind: "output", bytes: 9, kept: "busy" }, { path: "dist", kind: "deliverable", bytes: 9 }]);
  assert.deepEqual(usage.folders[0].removed, [{ path: "b/target", at, bytes: 5 }]);
});
