import assert from "node:assert/strict";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { describe, test, type TestContext } from "node:test";
import type { TempCleanerDependencies } from "../server/team/temp-cleaner.ts";
import type { ExecResult } from "../server/core/exec.ts";
import { endedTeam, git, hostId, ok, put, repository, tempFixture, type TempFixture } from "./helpers/team-temp.ts";

async function setup(t: TestContext, overrides: Partial<TempCleanerDependencies> = {}): Promise<TempFixture> {
  const fixture = await tempFixture(overrides);
  t.after(fixture.dispose);
  return fixture;
}
const until = async (done: () => boolean | Promise<boolean>) => {
  for (let i = 0; i < 500; i++) { if (await done()) return; await new Promise(resolve => setTimeout(resolve, 10)); }
  assert.fail("timed out");
};
const kept = (f: TempFixture) => existsSync(f.folder) && !existsSync(f.at.trash);

describe("cleanup", { concurrency: 6 }, () => {
  test("an unused folder of an ended team is deleted, for closed and cancelled teams alike", async t => {
    for (const status of ["closed", "cancelled"] as const) {
      const f = await setup(t);
      f.state.team = status === "closed" ? endedTeam() : endedTeam({ status, leader: null, previousLeaders: [], members: [] });
      put(join(f.folder, "deep/file"));
      const shown = await f.clean();
      assert.equal(shown.state, "deleted");
      assert.equal(shown.lastAttempt?.outcome, "deleted");
      assert.equal(existsSync(f.folder) || existsSync(f.at.trash), false);
      assert.equal(existsSync(f.at.owner), true);
    }
  });

  test("a team that is not ended, or whose record is gone, keeps its folder", async t => {
    const f = await setup(t);
    for (const team of [endedTeam({ status: "active" }), endedTeam({ status: "paused" }), endedTeam({ hostId: "host-b" }), null]) {
      f.state.team = team;
      await f.cleaner.clean(f.options, {});
      assert.ok(kept(f));
    }
    assert.equal((await f.owner()).state, "active");
    assert.equal(f.state.ran.length, 0);
  });

  test("sessions that are not archived, sub-agents and visitors keep it", async t => {
    const f = await setup(t);
    const cases: (() => void)[] = [
      () => { f.state.agents[2]!.archivedAt = null; },                                  // the replaced leader
      () => { f.state.agents[3]!.status = "running"; },
      () => { f.state.agents.push({ ...f.state.agents[0]!, id: "child", title: "Helper", archivedAt: null, labels: { "paseo.parent-agent-id": f.state.agents[1]!.id } }); },
      () => { f.state.agents.push({ ...f.state.agents[0]!, id: "visitor", title: "Visitor", archivedAt: null, cwd: join(f.folder, "work") }); },
    ];
    const agents = structuredClone(f.state.agents);
    for (const [index, change] of cases.entries()) {
      f.state.agents = structuredClone(agents); f.state.team = endedTeam();
      change();
      assert.equal((await f.clean()).state, "held", String(index));
      assert.deepEqual(await f.codes(), ["session"], String(index));
      assert.ok(kept(f));
    }
    f.state.agents = agents; f.state.team = endedTeam();
    assert.equal((await f.clean()).state, "deleted");
  });

  test("a process in the folder and an open Paseo terminal keep it, and nothing is ended", async t => {
    const f = await setup(t);
    f.state.open = `p4242\ncsleep\nfcwd\ntDIR\nn${f.folder}/work\n`;
    assert.equal((await f.clean()).state, "held");
    assert.deepEqual((await f.describe()).reasons, [{ code: "process", count: 1, examples: ["sleep (4242)"] }]);
    f.state.open = "";
    f.state.terminals = [{ id: "t", name: "Shell", cwd: f.folder }];
    await f.clean();
    assert.deepEqual((await f.describe()).reasons, [{ code: "terminal", count: 1, examples: ["Shell"] }]);
    assert.ok(kept(f));
    assert.equal(f.state.ran.some(([command]) => /kill/.test(command!)), false);
    f.state.terminals = [];
    assert.equal((await f.clean()).state, "deleted");
  });

  test("a check that did not finish is never taken as an unused folder", async t => {
    const f = await setup(t);
    const failed = (change: Partial<ExecResult>) => (complete: string) => ({ ...ok(complete), ...change });
    const cases: [string, (complete: string) => ExecResult][] = [
      ["check-failed", failed({ code: 1 })],
      ["check-failed", failed({ code: null, spawnError: "ENOENT" })],
      ["check-failed", failed({ truncated: true })],
      ["check-timeout", failed({ code: null, timedOut: true })],
      ["check-failed", () => ok("")],
      ["check-failed", () => ok("p1\ncinit\nfcwd\ntDIR\nn/\n")], // Complete-looking, but without our own handle.
    ];
    for (const [code, lsof] of cases) {
      f.state.lsof = lsof;
      assert.equal((await f.clean()).state, "held");
      assert.deepEqual(await f.codes(), [code]);
      assert.ok(kept(f));
    }
    f.state.lsof = null;
    f.state.failAgents = true;
    await f.clean();
    assert.ok((await f.codes()).includes("check-failed"));
    assert.ok(kept(f));
  });

  test("every reason is collected, not only the first", async t => {
    const f = await setup(t);
    put(join(repository(join(f.folder, "work")), "new.txt"));
    f.state.open = `p4242\ncsleep\nfcwd\ntDIR\nn${f.folder}\n`;
    f.state.agents[0]!.archivedAt = null;
    await f.clean();
    assert.deepEqual(await f.codes(), ["git-no-remote", "git-uncommitted", "process", "session"]);
    assert.equal((await f.describe()).noRemoteToken, null);
  });

  test("a link in its place, or something already under the trash name, is left alone", async t => {
    const f = await setup(t);
    const outside = join(f.base, "outside");
    put(join(outside, "kept"));
    renameSync(f.folder, f.folder + "-mine");
    symlinkSync(outside, f.folder);
    await f.clean();
    assert.deepEqual(await f.codes(), ["link"]);
    rmSync(f.folder);
    renameSync(f.folder + "-mine", f.folder);
    put(join(f.at.trash, "someone's"));
    await f.clean();
    assert.deepEqual(await f.codes(), ["changed"]);
    assert.ok(existsSync(join(outside, "kept")) && existsSync(f.folder) && existsSync(join(f.at.trash, "someone's")));
  });

  test("links inside are deleted themselves, never what they point to, also when permissions are repaired", async t => {
    const f = await setup(t);
    const outside = join(f.base, "outside");
    put(join(outside, "kept")); chmodSync(outside, 0o500);
    put(join(f.folder, "locked/deep/file"));
    symlinkSync(outside, join(f.folder, "locked/link"));
    chmodSync(join(f.folder, "locked/deep"), 0o500); chmodSync(join(f.folder, "locked"), 0o500);
    assert.equal((await f.clean()).state, "deleted");
    assert.ok(existsSync(join(outside, "kept")));
    assert.equal(statSync(outside).mode & 0o777, 0o500);
    chmodSync(outside, 0o700);
  });
});

describe("changes between the two checks", { concurrency: 6 }, () => {
  test("a new file, a new user of the folder or a swapped folder puts it back", async t => {
    const cases: [string, (f: TempFixture) => void][] = [
      ["changed", f => { f.state.steps.checked = () => { put(join(f.folder, "late.txt")); }; }],
      ["changed", f => { f.state.steps.renamed = () => { put(join(f.at.trash, "late.txt")); }; }],
      ["process", f => { f.state.steps.renamed = () => { f.state.open = `p4242\ncsleep\nfcwd\ntDIR\nn${f.at.trash}\n`; }; }],
      ["process", f => { f.state.steps.renamed = () => { f.state.open = `p4242\ncsleep\nf3\ntunix\nn${f.folder}/old.sock\n`; }; }],
      ["session", f => { f.state.steps.renamed = () => { f.state.agents[0]!.archivedAt = null; }; }],
      ["session", f => { f.state.steps.renamed = () => { f.state.team = null; }; }],
    ];
    for (const [index, [code, change]] of cases.entries()) {
      const f = await setup(t);
      put(join(f.folder, "file"));
      change(f);
      await f.cleaner.clean(f.options, {});
      f.state.team = endedTeam();
      assert.deepEqual(await f.codes(), [code], String(index));
      assert.ok(kept(f), String(index));
      assert.ok(existsSync(join(f.folder, "file")));
    }
  });

  test("an unrelated directory under the other name is never called the original, also after a move", async t => {
    const f = await setup(t);
    put(join(repository(join(f.folder, "work")), "new.txt"));
    put(join(f.folder, "notes.txt"));
    await f.clean(); // Moved aside and back once, so the folder's identity is on record.
    assert.ok((await f.owner()).aside);
    mkdirSync(f.at.trash);
    const shown = await f.clean();
    assert.deepEqual(shown.reasons, [{ code: "changed", count: 1, examples: [] }]);
    assert.ok(existsSync(join(f.folder, "work/new.txt")) && existsSync(f.at.trash));
    rmSync(f.at.trash, { recursive: true });
    await f.clean();
    assert.deepEqual(await f.codes(), ["git-no-remote", "git-uncommitted"]);
  });

  test("a folder that took the old name is never overwritten", async t => {
    const f = await setup(t);
    put(join(f.folder, "first"));
    f.state.steps.renamed = () => { put(join(f.folder, "second")); f.state.agents[0]!.archivedAt = null; };
    await f.clean();
    assert.ok(existsSync(join(f.folder, "second")) && existsSync(join(f.at.trash, "first")));
    f.state.steps = {}; f.state.agents[0]!.archivedAt = "2026-12-26T00:00:00.000Z";
    const shown = await f.clean();
    // Shown with both places, and never merged.
    assert.deepEqual([shown.path, shown.reasons], [f.at.trash, [{ code: "occupied", count: 1, examples: [f.folder] }]]);
    assert.ok(existsSync(join(f.folder, "second")) && existsSync(join(f.at.trash, "first")));
    rmSync(f.folder, { recursive: true }); // Once the new one is gone, it goes on by itself.
    assert.equal((await f.clean()).state, "deleted");
  });

  test("a folder that appears while the old one is deleted is not reported as deleted", async t => {
    const f = await setup(t);
    f.state.steps.committed = () => { put(join(f.folder, "second")); };
    assert.equal((await f.clean()).state, "pending");
    assert.ok(existsSync(join(f.folder, "second")));
    f.state.steps = {};
    assert.equal((await f.clean()).state, "deleted");
  });
});

describe("repositories without a remote", { concurrency: 6 }, () => {
  test("wait for a confirmation of exactly this list, and are deleted with it", async t => {
    const f = await setup(t);
    repository(join(f.folder, "work"));
    for (let i = 0; i < 2; i++) assert.equal((await f.clean()).state, "held");
    const shown = await f.describe();
    assert.deepEqual(shown.reasons, [{ code: "git-no-remote", count: 1, examples: ["work"] }]);
    assert.equal(shown.noRemoteRepositories.total, 1);
    assert.equal(shown.noRemoteRepositories.items[0]!.commits, 1);
    assert.match(shown.noRemoteToken!, /^[0-9a-f]{64}$/);
    const wrong = await f.clean({ confirmNoRemote: "0".repeat(64) });
    assert.equal(wrong.lastAttempt?.outcome, "confirmation-changed");
    assert.equal((await f.clean({ confirmNoRemote: shown.noRemoteToken! })).state, "deleted");
  });

  test("a list that changed since the user saw it asks again with a new token", async t => {
    const f = await setup(t);
    const work = repository(join(f.folder, "work"));
    const old = (await f.clean()).noRemoteToken!;
    git(work, "commit", "-q", "--allow-empty", "-m", "second");
    const shown = await f.clean({ confirmNoRemote: old });
    assert.equal(shown.state, "held");
    assert.equal(shown.lastAttempt?.outcome, "confirmation-changed");
    assert.ok(shown.noRemoteToken && shown.noRemoteToken !== old);
    assert.equal(shown.noRemoteRepositories.items[0]!.commits, 2);
    // The same when it changes during the run itself.
    f.state.steps.checked = () => { git(work, "commit", "-q", "--allow-empty", "-m", "third"); f.state.steps = {}; };
    const during = await f.clean({ confirmNoRemote: shown.noRemoteToken });
    assert.equal(during.state, "held");
    assert.equal(during.lastAttempt?.outcome, "confirmation-changed");
    assert.ok(during.noRemoteToken && during.noRemoteToken !== shown.noRemoteToken);
    assert.equal(during.noRemoteRepositories.items[0]!.commits, 3);
    assert.ok(kept(f));
  });

  test("any other reason beside it cannot be confirmed away", async t => {
    const f = await setup(t);
    const work = repository(join(f.folder, "work"));
    const token = (await f.clean()).noRemoteToken!;
    put(join(work, "new.txt"));
    const shown = await f.clean({ confirmNoRemote: token });
    assert.equal(shown.state, "held");
    assert.equal(shown.noRemoteToken, null);
    assert.ok(kept(f));
    rmSync(join(work, "new.txt"));
    f.state.steps.renamed = () => { f.state.open = `p4242\ncsleep\nfcwd\ntDIR\nn${f.at.trash}\n`; };
    assert.equal((await f.clean({ confirmNoRemote: token })).state, "held");
    assert.ok(kept(f));
  });

  test("the confirmation is never written down", async t => {
    const f = await setup(t, { remove: async () => { throw Object.assign(new Error("busy"), { code: "EBUSY" }); } });
    repository(join(f.folder, "work"));
    const token = (await f.clean()).noRemoteToken!;
    await f.clean({ confirmNoRemote: token });
    assert.equal(readFileSync(f.at.owner, "utf8").includes(token), false);
  });
});

describe("the time limit", { concurrency: 6 }, () => {
  test("a check that never answers ends the cleanup, lets the next one run and deletes nothing later", async t => {
    for (const phase of ["before", "after"] as const) {
      let release!: () => void;
      const stuck = new Promise<void>(resolve => { release = resolve; });
      const f = await setup(t, { checkTimeoutMs: 1_500 });
      put(join(f.folder, "file"));
      const { list } = f.options.paseo.agents;
      const hang = () => { f.options.paseo.agents.list = (async (...args: Parameters<typeof list>) => { await stuck; return list(...args); }) as typeof list; };
      if (phase === "before") hang(); else f.state.steps.renamed = hang;
      const next = "team-b";
      const folder = (await f.folders.ensure(hostId, next, true))!;
      const team = endedTeam({ id: next, planner: null, leader: null, previousLeaders: [], members: [], status: "cancelled" });
      const first = f.cleaner.clean(f.options, {});
      const second = f.cleaner.clean({ ...f.options, teamId: next, paseo: { ...f.options.paseo, agents: { list } } as never, store: { ...f.options.store, get: async () => team } }, {});
      await first;
      const shown = await f.describe();
      assert.deepEqual([shown.state, shown.reasons.map(reason => reason.code).includes("check-timeout")], ["held", true], phase);
      assert.ok(kept(f), phase);
      f.state.steps = {};
      await second;
      assert.equal(existsSync(folder), false, phase);
      release(); // The abandoned check finishes now, and finds nothing in the way.
      await new Promise(resolve => setTimeout(resolve, 200));
      assert.ok(kept(f) && existsSync(join(f.folder, "file")), phase);
      f.options.paseo.agents.list = list;
      assert.equal((await f.clean()).state, "deleted", phase);
    }
  });

  test("no command starts after the time is up", async t => {
    const f = await setup(t, { checkTimeoutMs: 5_000 });
    f.state.lsof = complete => { f.state.clock += 6_000; return ok(complete); };
    await f.clean();
    assert.equal(f.state.ran.filter(([command]) => command!.endsWith("lsof")).length, 1);
    assert.deepEqual(await f.codes(), ["check-timeout"]);
    assert.ok(kept(f));
  });
});

describe("interrupted deletions", { concurrency: 6 }, () => {
  /** A deletion that stopped after it was committed, as when the daemon was ended. */
  async function interrupted(t: TestContext, confirmed: boolean) {
    const f = await setup(t);
    if (confirmed) repository(join(f.folder, "work")); else put(join(f.folder, "file"));
    const confirmation = confirmed ? { confirmNoRemote: (await f.clean()).noRemoteToken! } : {};
    const dying = f.open({ remove: () => new Promise(() => {}) });
    void dying.clean(f.options, confirmation);
    await until(async () => (await f.owner()).state === "deleting");
    await new Promise(resolve => setTimeout(resolve, 20));
    const owner = await f.owner();
    // The process is gone: its number belongs to nobody.
    await f.folders.write({ ...owner, runner: { ...owner.runner!, pid: 2 ** 22 + 1 } });
    return f;
  }

  test("an unconfirmed one continues by itself", async t => {
    const f = await interrupted(t, false);
    assert.equal(existsSync(f.at.trash), true);
    assert.equal((await f.describe()).state, "pending");
    assert.equal((await f.clean()).state, "deleted");
  });

  test("what appears while the last look is still going counts as new", async t => {
    const f = await setup(t);
    put(join(f.folder, "file"));
    // Right after the walk that follows the move: that walk has not seen it.
    let lists = 0;
    f.state.lsof = complete => { if (existsSync(f.at.trash) && !lists++) put(join(f.at.trash, "late.txt")); return ok(complete); };
    const dying = f.open({ remove: () => new Promise(() => {}) });
    void dying.clean(f.options, {});
    await until(async () => (await f.owner()).state === "deleting");
    const owner = await f.owner();
    await f.folders.write({ ...owner, runner: { ...owner.runner!, pid: 2 ** 22 + 1 } });
    assert.equal((await f.clean()).state, "held");
    assert.deepEqual(await f.codes(), ["changed"]);
    assert.ok(existsSync(join(f.at.trash, "late.txt")));
  });

  test("a confirmed one waits for the user, however often it is tried", async t => {
    const f = await interrupted(t, true);
    for (let i = 0; i < 2; i++) {
      const shown = await f.clean();
      assert.equal(shown.state, "held");
      assert.equal(shown.lastAttempt?.outcome, "interrupted");
      assert.equal(shown.path, f.at.trash);
    }
    assert.ok(existsSync(f.at.trash));
    const shown = await f.describe();
    assert.match(shown.interruptedToken!, /^[0-9a-f]{64}$/);
    assert.equal((await f.clean({ resumeInterrupted: "0".repeat(64) })).state, "held");
    assert.equal((await f.clean({ confirmNoRemote: shown.interruptedToken! })).state, "held");
    assert.equal((await f.clean({ resumeInterrupted: shown.interruptedToken! })).state, "deleted");
  });

  test("a different directory, new content or a new user stops it", async t => {
    const cases: [string, (f: TempFixture) => void][] = [
      ["changed", f => { renameSync(f.at.trash, f.at.trash + "-old"); mkdirSync(f.at.trash); }],
      ["changed", f => { put(join(f.at.trash, "late.txt")); }],
      ["process", f => { f.state.open = `p4242\ncsleep\nfcwd\ntDIR\nn${f.at.trash}\n`; }],
      ["link", f => { renameSync(f.at.trash, f.at.trash + "-old"); symlinkSync(f.at.trash + "-old", f.at.trash); }],
    ];
    for (const [code, change] of cases) {
      const f = await interrupted(t, false);
      change(f);
      const shown = await f.clean();
      assert.equal(shown.state, "held", code);
      assert.deepEqual(await f.codes(), [code]);
      assert.equal(shown.interruptedToken, null);
      assert.ok(lstatSync(f.at.trash));
    }
  });

  test("a deletion that fails stays visible and is tried again", async t => {
    let broken = true;
    const f = await setup(t, { remove: async path => { if (broken) throw Object.assign(new Error("busy"), { code: "EBUSY" }); await rm(path, { recursive: true }); } });
    const shown = await f.clean();
    assert.equal(shown.state, "held");
    assert.equal(shown.lastAttempt?.outcome, "failed");
    assert.deepEqual(await f.codes(), ["delete-failed"]);
    broken = false;
    assert.equal((await f.clean()).state, "deleted");
  });

  test("one that stopped between the move and the commit is put back and checked again", async t => {
    const f = await setup(t);
    put(join(repository(join(f.folder, "work")), "new.txt"));
    const owner = await f.owner();
    renameSync(f.folder, f.at.trash);
    await f.folders.write({ ...owner, state: "checking", runner: { pid: 2 ** 22 + 1, startedAt: "gone", nonce: "gone" } });
    assert.equal((await f.describe()).state, "pending");
    await f.clean();
    assert.ok(kept(f));
    assert.deepEqual(await f.codes(), ["git-no-remote", "git-uncommitted"]);
  });
});

describe("what the directory shows", { concurrency: 6 }, () => {
  test("a queued cleanup reads as cleaning until its own run ends, also behind another one", async t => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const f = await setup(t, { remove: async path => { await gate; await rm(path, { recursive: true }); } });
    const other = "team-b";
    const folder = (await f.folders.ensure(hostId, other, true))!;
    const team = endedTeam({ id: other, planner: null, leader: null, previousLeaders: [], members: [], status: "cancelled" });
    const first = f.cleaner.clean({ ...f.options, teamId: other, store: { ...f.options.store, get: async () => team } }, {});
    const second = f.cleaner.clean(f.options, {});
    assert.equal(f.cleaner.clean(f.options, {}), second); // The same request joins it.
    assert.equal((await f.describe()).state, "cleaning");
    await until(() => !existsSync(folder));
    assert.equal((await f.describe()).state, "cleaning");
    assert.ok(existsSync(f.folder));
    release();
    await Promise.all([first, second]);
    assert.equal((await f.describe()).state, "deleted");
  });

  test("cleaning ends with the process that ran it", async t => {
    const f = await setup(t);
    const owner = await f.owner();
    const { stdout } = await import("node:child_process").then(({ spawnSync }) => spawnSync("ps", ["-o", "lstart=", "-p", String(process.ppid)], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" } }));
    const show = async (runner: { pid: number; startedAt: string; nonce: string }) => {
      await f.folders.write({ ...owner, state: "checking", runner });
      return (await f.describe()).state;
    };
    assert.equal(await show({ pid: process.ppid, startedAt: stdout.trim(), nonce: "x" }), "cleaning"); // Another live plugin process.
    assert.equal(await show({ pid: process.ppid, startedAt: "earlier", nonce: "x" }), "pending");      // Its number was reused.
    assert.equal(await show({ pid: 2 ** 22 + 1, startedAt: "x", nonce: "x" }), "pending");             // It is gone.
    assert.equal(await show({ pid: process.pid, startedAt: "x", nonce: "x" }), "pending");             // This process, but no such run.
    assert.equal((await f.clean()).state, "deleted");
  });

  test("an unexpected error ends the run instead of leaving it open", async t => {
    const f = await setup(t);
    t.mock.method(console, "warn", () => {});
    f.state.steps.checked = () => { throw new Error("unexpected"); };
    const shown = await f.clean();
    assert.equal(shown.state, "pending");
    assert.equal(shown.lastAttempt?.outcome, "failed");
    assert.equal((await f.owner()).runner, null);
  });

  test("a running team is active, a team without a folder is absent, a foreign folder is held", async t => {
    const f = await setup(t);
    f.state.team = endedTeam({ status: "active" });
    assert.deepEqual([(await f.describe()).state, (await f.describe()).path], ["active", f.folder]);
    assert.equal(await f.cleaner.describe(endedTeam({ id: "legacy" })), null);
    const at = f.folders.paths(hostId, "foreign");
    mkdirSync(at.folder);
    writeFileSync(at.owner, "{}");
    const foreign = (await f.cleaner.describe(endedTeam({ id: "foreign" })))!;
    assert.deepEqual([foreign.state, foreign.reasons[0]!.code], ["held", "not-ours"]);
    await f.cleaner.clean({ ...f.options, teamId: "foreign" }, {});
    assert.ok(existsSync(at.folder));
  });
});

describe("automatic attempts", { concurrency: 6 }, () => {
  test("run after a team ends and stop at a reason that waits for the user", async t => {
    const f = await setup(t, { retryDelaysMs: [1, 1, 1] });
    f.state.steps.checked = () => { f.state.steps = {}; put(join(f.folder, "late.txt")); };
    f.cleaner.schedule(f.options);
    f.cleaner.schedule(f.options); // Twice for the same end is one attempt.
    await until(async () => (await f.describe()).state === "deleted");
    const held = await setup(t, { retryDelaysMs: [1, 1, 1] });
    repository(join(held.folder, "work"));
    held.cleaner.schedule(held.options);
    await until(async () => (await held.describe()).state === "held");
    const { checkedAt } = await held.describe();
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal((await held.describe()).checkedAt, checkedAt);
    assert.ok(kept(held));
  });

  test("a quiet moment finds what is left, but looks at each folder only now and then", async t => {
    const f = await setup(t);
    f.state.open = `p4242\ncsleep\nfcwd\ntDIR\nn${f.folder}\n`;
    const kick = async () => { await f.cleaner.kick([f.state.team!], () => f.options); await until(async () => (await f.describe()).state !== "cleaning"); return (await f.describe()).state; };
    assert.equal(await kick(), "held");
    f.state.open = "";
    assert.equal(await kick(), "held");
    f.state.clock = 11 * 60_000;
    assert.equal(await kick(), "deleted");
    const ran = f.state.ran.length;
    f.state.clock = 24 * 60 * 60_000;
    await kick();
    assert.equal(f.state.ran.length, ran);
    const running = await setup(t);
    running.state.team = endedTeam({ status: "active" });
    await running.cleaner.kick([running.state.team], () => running.options);
    assert.ok(kept(running));
  });

  test("a stopped cleaner starts nothing", async t => {
    const f = await setup(t, { retryDelaysMs: [1] });
    f.cleaner.schedule(f.options);
    f.cleaner.stop();
    await f.cleaner.clean(f.options, {});
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.ok(kept(f));
    assert.equal((await f.owner()).state, "active");
  });
});
