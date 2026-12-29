import assert from "node:assert/strict";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { userInfo } from "node:os";
import { join } from "node:path";
import { describe, test, type TestContext } from "node:test";
import type { TempCleanerDependencies } from "../server/team/temp-cleaner.ts";
import { TempOwnerSchema } from "../server/team/temp-folder.ts";
// @ts-expect-error A plain script without types.
import { markDisposable } from "../scripts/lib/disposable.mjs";
import { clone, endedTeam, git, put, repository, tempFixture, type TempFixture } from "./helpers/team-temp.ts";

const mark = markDisposable as (path: string) => string;
async function setup(t: TestContext, overrides: Partial<TempCleanerDependencies> = {}) {
  const f = await tempFixture(overrides);
  t.after(f.dispose);
  return { ...f, remote: join(f.base, "outside/origin.git"), left: () => readdirSync(f.folder).sort() };
}
const keptPaths = async (f: TempFixture) => (await f.describe()).kept?.items.map(item => `${item.path}: ${item.reasons.join(" ")}`);
/** A clone with a change that is nowhere else. */
function dirty(remote: string, path: string) { put(join(clone(remote, path), "new.txt"), "only here"); return path; }

describe("what stays", { concurrency: 6 }, () => {
  test("a repository with work stays as it is, and everything unrelated goes", async t => {
    const f = await setup(t);
    const work = dirty(f.remote, join(f.folder, "deep/work"));
    put(join(work, "build/ignored")); put(join(f.folder, "deep/notes.txt")); put(join(f.folder, "cache/a/b"));
    clone(f.remote, join(f.folder, "pushed")); symlinkSync("/nowhere", join(f.folder, "dangling"));
    mkdirSync(join(f.folder, "empty"));
    const shown = await f.clean();
    assert.deepEqual([shown.state, shown.lastAttempt?.outcome], ["held", "held"]);
    assert.deepEqual(shown.reasons, [{ code: "git-uncommitted", count: 1, examples: ["deep/work"] }]);
    assert.deepEqual(shown.kept, { total: 1, items: [{ path: "deep/work", reasons: ["git-uncommitted"] }] });
    assert.deepEqual([f.left(), readdirSync(join(f.folder, "deep"))], [["deep"], ["work"]]);
    assert.ok(existsSync(join(work, "new.txt")) && existsSync(join(work, "build/ignored")));
    assert.match(git(work, "status", "--porcelain"), /new\.txt/);
    assert.equal(typeof shown.reclaimableEstimated, "boolean");
    assert.equal((await f.owner()).staging, undefined);
    // Looked at again, nothing more goes; and once the work is pushed or gone, all of it does.
    assert.deepEqual((await f.clean()).kept, shown.kept);
    rmSync(join(work, "new.txt")); rmSync(join(work, "build"), { recursive: true });
    assert.equal((await f.clean()).state, "deleted");
  });

  test("a repository and all its worktrees stay together, whichever of them holds the work", async t => {
    const f = await setup(t);
    const main = clone(f.remote, join(f.folder, "main")), tree = join(f.folder, "trees/one");
    git(main, "worktree", "add", "-q", tree, "-b", "one");
    git(main, "worktree", "add", "-q", join(f.folder, "trees/two"), "-b", "two");
    put(join(tree, "new.txt")); put(join(f.folder, "trees/notes.txt"));
    await f.clean();
    assert.deepEqual(await keptPaths(f), ["trees/one: git-uncommitted", "main: linked", "trees/two: linked"]);
    assert.deepEqual([f.left(), readdirSync(join(f.folder, "trees")).sort()], [["main", "trees"], ["one", "two"]]);
    assert.match(git(tree, "status", "--porcelain"), /new\.txt/);
    git(main, "fsck");
  });

  test("submodules, borrowed objects, a remote and other paths in the settings stay with it", async t => {
    const f = await setup(t);
    const lender = clone(f.remote, join(f.folder, "lender"));
    git(f.folder, "clone", "-q", "--shared", lender, "borrower");
    const borrower = join(f.folder, "borrower");
    git(borrower, "remote", "set-url", "origin", f.remote);
    clone(f.remote, join(f.folder, "more/inner")); clone(f.remote, join(f.folder, "more/unrelated"));
    git(borrower, "remote", "add", "inner", "../more/inner");
    git(borrower, "config", "core.hooksPath", join(f.folder, "tools/hooks")); put(join(f.folder, "tools/hooks/pre-commit"));
    // A setting that cannot be trusted, but whose place is known all the same.
    git(borrower, "config", "include.path", "../../shared.cfg"); put(join(f.folder, "shared.cfg"), "");
    put(join(f.folder, "tools/other"));
    git(borrower, "submodule", "--quiet", "add", clone(f.remote, join(f.folder, "module")), "sub");
    await f.clean();
    assert.deepEqual(await keptPaths(f), ["borrower: git-unknown", "lender: linked", "module: linked", "more/inner: linked", "shared.cfg: linked", "tools/hooks: linked"]);
    assert.deepEqual(f.left(), ["borrower", "lender", "module", "more", "shared.cfg", "tools"]);
    assert.deepEqual([readdirSync(join(f.folder, "tools")), readdirSync(join(f.folder, "more"))], [["hooks"], ["inner"]]);
    git(borrower, "fsck"); git(borrower, "fetch", "-q", "inner");
    assert.match(git(borrower, "status", "--porcelain"), /sub/);
  });

  test("links out of what stays, and into it, still lead where they led", async t => {
    const f = await setup(t);
    const work = dirty(f.remote, join(f.folder, "work"));
    put(join(f.folder, "data/one/file")); put(join(f.folder, "data/two/file")); put(join(f.folder, "store/v1/lib"));
    symlinkSync("v1", join(f.folder, "store/current")); // On the way, not the end.
    symlinkSync("../data/one", join(work, "data"));
    symlinkSync(join(f.folder, "store/current/lib"), join(work, "lib"));
    symlinkSync("../nothing", join(work, "dangling")); symlinkSync("/usr", join(work, "system"));
    symlinkSync(work, join(f.folder, "shortcut")); symlinkSync("data/two", join(f.folder, "unrelated"));
    await f.clean();
    assert.deepEqual(f.left(), ["data", "shortcut", "store", "work"]);
    assert.deepEqual([readdirSync(join(f.folder, "data")), readdirSync(join(f.folder, "store")).sort()], [["one"], ["current", "v1"]]);
    for (const path of ["work/data/file", "work/lib", "shortcut/new.txt"]) assert.ok(existsSync(join(f.folder, path)), path);
    assert.equal(readlinkSync(join(work, "dangling")), "../nothing");
  });

  test("a link into another repository keeps all of it, and what that one is linked to", async t => {
    const f = await setup(t);
    const work = dirty(f.remote, join(f.folder, "work")), second = clone(f.remote, join(f.folder, "second"));
    git(second, "worktree", "add", "-q", join(f.folder, "second-tree"), "-b", "side");
    symlinkSync("../second-tree/file.txt", join(work, "borrowed"));
    clone(f.remote, join(f.folder, "third"));
    await f.clean();
    assert.deepEqual(f.left(), ["second", "second-tree", "work"]);
  });

  test("a test run's repository stays when something kept borrows from it, with what that one borrows", async t => {
    const f = await setup(t);
    const run = join(f.folder, "run");
    mkdirSync(run); mark(run);
    // Local paths make shared copies: `work` has no objects of its own but the last commit's.
    const e = repository(join(run, "e"));
    git(run, "clone", "-q", "--shared", e, "d");
    const work = join(f.folder, "work");
    git(f.folder, "clone", "-q", "--shared", join(run, "d"), "work");
    git(work, "commit", "-q", "--allow-empty", "-m", "only here");
    repository(join(run, "unrelated"));
    await f.clean();
    assert.deepEqual([f.left(), readdirSync(run).sort()], [["run", "work"], [".atrium-disposable", "d", "e"]]);
    assert.equal(git(work, "log", "--format=%s").trim().split("\n").length, 2);
    git(work, "fsck");
    // The marker stayed without being listed as work, so once the real work is gone, all of it goes.
    assert.deepEqual(await keptPaths(f), ["work: git-unpushed", "run/d: linked", "run/e: linked"]);
    assert.deepEqual((await f.clean()).kept?.total, 3);
    rmSync(work, { recursive: true });
    assert.equal((await f.clean()).state, "deleted");
  });

  test("what stays of a pytest run keeps the link that proves it, and goes once nothing leads there", async t => {
    const f = await setup(t);
    const run = join(f.folder, `pytest-of-${userInfo().username}`, "pytest-0");
    for (const name of ["test_a0", "test_a1", "test_b0"]) {
      mkdirSync(join(run, name), { recursive: true, mode: 0o700 }); repository(join(run, name, "main"));
      rmSync(join(run, name.slice(0, -1) + "current"), { force: true }); symlinkSync(join(run, name), join(run, name.slice(0, -1) + "current"));
    }
    const work = dirty(f.remote, join(f.folder, "work"));
    symlinkSync(join(run, "test_a0/main/file.txt"), join(work, "borrowed"));
    await f.clean();
    assert.deepEqual(readdirSync(run).sort(), ["test_a0", "test_acurrent"]);
    assert.deepEqual((await keptPaths(f))!.map(item => item.split(": ")[1]), ["git-uncommitted", "linked"]);
    rmSync(work, { recursive: true });
    assert.equal((await f.clean()).state, "deleted");
  });

  test("a pushed repository around one with work is not taken apart", async t => {
    const f = await setup(t);
    const outer = clone(f.remote, join(f.folder, "outer"));
    put(join(outer, ".git/info/exclude"), "inner\n");
    dirty(f.remote, join(outer, "inner"));
    put(join(f.folder, "file"));
    await f.clean();
    assert.deepEqual([f.left(), existsSync(join(outer, "file.txt")), existsSync(join(outer, "inner/new.txt"))], [["outer"], true, true]);
  });

  test("a worktree of a repository outside the folder stays, and the rest goes", async t => {
    const f = await setup(t);
    git(clone(f.remote, join(f.base, "outside/main")), "worktree", "add", "-q", join(f.folder, "tree"), "-b", "side");
    put(join(f.folder, "file"));
    await f.clean();
    assert.deepEqual([f.left(), await keptPaths(f)], [["tree"], ["tree: git-linked-worktree"]]);
    git(join(f.folder, "tree"), "status");
  });
});

describe("the whole folder stays", { concurrency: 6 }, () => {
  const untouched = async (t: TestContext, name: string, change: (f: Awaited<ReturnType<typeof setup>>, work: string) => void) => {
    const f = await setup(t);
    const work = dirty(f.remote, join(f.folder, "work"));
    put(join(f.folder, "notes.txt"));
    change(f, work);
    const shown = await f.clean();
    assert.equal(shown.state, "held", name);
    assert.equal(shown.kept, undefined, name);
    assert.ok(existsSync(join(f.folder, "notes.txt")) && existsSync(join(work, "new.txt")), name);
    assert.equal(existsSync(f.at.trash), false, name);
  };
  test("when a process, a session or a terminal uses it", async t => {
    await untouched(t, "process", f => { f.state.open = `p4242\ncsleep\nfcwd\ntDIR\nn${f.folder}/x\n`; });
    await untouched(t, "session", f => { f.state.agents[0]!.archivedAt = null; });
    await untouched(t, "terminal", f => { f.state.terminals = [{ id: "t", name: "Shell", cwd: f.folder }]; });
  });
  test("when nobody can tell what a repository is linked to", async t => {
    await untouched(t, "linked file", (f, work) => { renameSync(join(work, ".git/config"), join(f.folder, "config")); symlinkSync("../../config", join(work, ".git/config")); });
    await untouched(t, "commondir", (_, work) => { put(join(work, ".git/commondir"), "../../store\n"); });
    await untouched(t, "quoted alternates", (_, work) => { put(join(work, ".git/objects/info/alternates"), '"/some\\twhere"\n'); });
    await untouched(t, "half a repository", f => { mkdirSync(join(f.folder, "half/.git"), { recursive: true }); });
    await untouched(t, "a link to the folder itself", (_, work) => { symlinkSync("../..", join(work, "up")); symlinkSync("..", join(work, "top")); });
  });
  test("when something changes or starts using it while it is moved", async t => {
    const cases: [string, (f: TempFixture) => void][] = [
      ["changed", f => { f.state.steps.checked = () => { put(join(f.folder, "late.txt")); }; }],
      ["changed", f => { f.state.steps.renamed = () => { put(join(f.at.trash, "late.txt")); }; }],
      ["process", f => { f.state.steps.renamed = () => { f.state.open = `p4242\ncsleep\nfcwd\ntDIR\nn${f.at.trash}\n`; }; }],
      ["session", f => { f.state.steps.renamed = () => { f.state.agents[0]!.archivedAt = null; }; }],
    ];
    for (const [code, change] of cases) {
      const f = await setup(t);
      dirty(f.remote, join(f.folder, "work")); put(join(f.folder, "notes.txt"));
      change(f);
      const shown = await f.clean();
      assert.deepEqual([shown.state, shown.kept, await f.codes()], ["held", undefined, [code, "git-uncommitted"].sort()]);
      assert.ok(existsSync(join(f.folder, "notes.txt")) && existsSync(join(f.folder, "work/new.txt")));
    }
  });
});

describe("repositories without a remote", { concurrency: 6 }, () => {
  test("the rest goes first, and the confirmation then deletes what was shown", async t => {
    const f = await setup(t);
    repository(join(f.folder, "work")); put(join(f.folder, "notes.txt"));
    const shown = await f.clean();
    assert.deepEqual([shown.state, f.left()], ["held", ["work"]]);
    assert.match(shown.noRemoteToken!, /^[0-9a-f]{64}$/);
    // A wrong answer deletes nothing at all, not even what would go otherwise.
    put(join(f.folder, "later.txt"));
    assert.equal((await f.clean({ confirmNoRemote: "0".repeat(64) })).lastAttempt?.outcome, "confirmation-changed");
    assert.deepEqual(f.left(), ["later.txt", "work"]);
    assert.equal((await f.clean({ confirmNoRemote: shown.noRemoteToken! })).state, "deleted");
  });
});

describe("a partial cleanup that stops", { concurrency: 6 }, () => {
  /** As when the daemon is ended at this step. */
  async function stopped(t: TestContext, at: "staged" | "restored") {
    const f = await setup(t);
    const work = dirty(f.remote, join(f.folder, "work"));
    // Moved apart, these two could not be told to belong together any more.
    git(clone(f.remote, join(f.folder, "gone")), "worktree", "add", "-q", join(f.folder, "gone-tree"), "-b", "side");
    put(join(f.folder, "notes.txt"));
    let reached!: () => void;
    const there = new Promise<void>(resolve => { reached = resolve; });
    const dying = f.open({ step: name => { if (name !== at) return Promise.resolve(); reached(); return new Promise(() => {}); } });
    void dying.clean(f.options, {});
    await there;
    const owner = await f.owner();
    assert.notEqual(owner.state, "deleting"); // Which an older version would finish on the whole folder.
    await f.folders.write({ ...owner, runner: { ...owner.runner!, pid: 2 ** 22 + 1 } });
    return { ...f, work, staging: owner.staging! };
  }
  test("goes on after a restart and keeps the work, wherever it stopped", async t => {
    for (const at of ["staged", "restored"] as const) {
      const f = await stopped(t, at);
      assert.equal(existsSync(f.folder), at === "restored");
      const shown = await f.clean();
      assert.deepEqual([shown.state, f.left(), await f.codes()], ["held", ["work"], ["git-uncommitted"]], at);
      assert.ok(existsSync(join(f.work, "new.txt")));
      assert.equal((await f.owner()).staging, undefined);
    }
  });
  test("deletes nothing that was added since, and nothing in use", async t => {
    const f = await stopped(t, "restored");
    f.state.open = `p4242\ncsleep\nfcwd\ntDIR\nn${f.folder}/${f.staging.name}\n`;
    await f.clean();
    assert.deepEqual([await f.codes(), existsSync(join(f.folder, f.staging.name))], [["process"], true]);
    f.state.open = "";
    const late = dirty(f.remote, join(f.folder, f.staging.name, "late"));
    await f.clean();
    assert.ok(existsSync(join(late, "new.txt")) && existsSync(join(f.work, "new.txt")));
  });
  test("another directory under that name is not taken for it", async t => {
    const f = await stopped(t, "restored");
    renameSync(join(f.folder, f.staging.name), join(f.folder, "moved"));
    const late = dirty(f.remote, join(f.folder, f.staging.name, "late"));
    await f.clean();
    assert.ok(existsSync(join(late, "new.txt")) && existsSync(join(f.work, "new.txt")));
  });
  test("a version that does not know about it puts the folder back and keeps the work", async t => {
    const f = await stopped(t, "staged");
    // It drops the fields it does not know when it writes.
    const { staging: _, kept: __, reclaimableBytes: ___, reclaimableEstimated: ____, ...known } = await f.owner();
    await f.folders.write(TempOwnerSchema.parse(known));
    await f.clean();
    assert.ok(existsSync(join(f.work, "new.txt")));
    assert.equal((await f.describe()).state, "held");
  });
  test("an empty folder that took the name makes way, one with something in it does not", async t => {
    for (const saved of [false, true]) {
      const f = await setup(t);
      const work = dirty(f.remote, join(f.folder, "work")); put(join(f.folder, "notes.txt"));
      f.state.steps.staged = () => { if (saved) put(join(f.folder, "work/saved.txt")); else mkdirSync(f.folder); };
      const shown = await f.clean();
      f.state.steps = {};
      if (saved) {
        assert.deepEqual([shown.state, shown.path, shown.kept, await f.codes()], ["held", f.at.trash, undefined, ["git-uncommitted", "occupied"]]);
        assert.deepEqual(shown.reasons.find(reason => reason.code === "occupied")!.examples, [f.folder]);
        assert.deepEqual([existsSync(join(f.at.trash, "work/new.txt")), readdirSync(join(f.folder, "work"))], [true, ["saved.txt"]]);
        await f.clean();
        assert.ok(existsSync(join(f.at.trash, "work/new.txt")) && existsSync(join(f.folder, "work/saved.txt")));
        rmSync(f.folder, { recursive: true });
        await f.clean();
      }
      assert.deepEqual([f.left(), await keptPaths(f), existsSync(join(work, "new.txt")), existsSync(f.at.trash)], [["work"], ["work: git-uncommitted"], true, false], String(saved));
    }
  });
  test("a deletion that fails is said and tried again", async t => {
    let broken = true;
    const f = await setup(t, { remove: async path => { if (broken) throw Object.assign(new Error("busy"), { code: "EBUSY" }); await rm(path, { recursive: true }); } });
    dirty(f.remote, join(f.folder, "work")); put(join(f.folder, "notes.txt"));
    const shown = await f.clean();
    assert.deepEqual([shown.state, shown.lastAttempt?.outcome, shown.kept, await f.codes()], ["held", "failed", undefined, ["delete-failed", "git-uncommitted"]]);
    broken = false;
    await f.clean();
    assert.deepEqual([f.left(), (await f.describe()).kept?.total], [["work"], 1]);
  });
});

test("directories nobody may write to go as well, and those that stay keep their permissions", async t => {
  const f = await setup(t);
  const work = dirty(f.remote, join(f.folder, "work"));
  put(join(work, "locked/file")); chmodSync(join(work, "locked"), 0o500);
  put(join(f.folder, "cache/deep/file")); chmodSync(join(f.folder, "cache/deep"), 0o500); chmodSync(join(f.folder, "cache"), 0o500);
  await f.clean();
  assert.deepEqual([f.left(), lstatSync(join(work, "locked")).mode & 0o777], [["work"], 0o500]);
  chmodSync(join(work, "locked"), 0o700);
});

test("an owner file from before these fields is still read", async t => {
  const f = await setup(t);
  const { v, hostId, teamId, home, state, reasons, bytes, sizeAt, checkedAt, noRemoteToken, noRemoteRepositories, lastAttempt, runner, trash } = await f.owner();
  writeFileSync(f.at.owner, JSON.stringify({ v, hostId, teamId, home, state, reasons, bytes, sizeAt, checkedAt, noRemoteToken, noRemoteRepositories, lastAttempt, runner, trash }));
  f.state.team = endedTeam();
  assert.equal((await f.clean()).state, "deleted");
});
