import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { describe, test, type TestContext } from "node:test";
import { findProcesses, inspectDependencies, inspectRepositories, noRemoteToken, walkFolder } from "../server/team/temp-inspect.ts";
import { clone, git, ok, put, repository } from "./helpers/team-temp.ts";

const dep = inspectDependencies;
function setup(t: TestContext) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "atrium-team-inspect-")));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const folder = join(base, "t", "folder");
  mkdirSync(folder, { recursive: true });
  const outside = join(base, "outside");
  mkdirSync(outside);
  return { base, folder, outside, remote: join(outside, "origin.git") };
}
async function inspect(folder: string) {
  const walk = await walkFolder(dep, folder, process.getuid!());
  const found = await inspectRepositories(dep, folder, walk);
  return { codes: found.reasons.codes.sort(), noRemote: found.noRemote.map(item => item.repository), directories: found.noRemote.map(item => item.directory) };
}
const codes = async (folder: string) => (await inspect(folder)).codes;

describe("repositories", { concurrency: 6 }, () => {
  test("ordinary shapes of pushed repositories are not in the way", async t => {
    const { folder, remote, outside } = setup(t);
    const path = clone(remote, join(folder, "clone"));
    git(path, "config", "user.name", "Someone");
    git(path, "config", "core.hooksPath", ".husky");
    git(path, "worktree", "add", "-q", join(folder, "tree"), "-b", "side");
    git(folder, "clone", "-q", "--filter=blob:none", "file://" + remote, "partial");
    git(folder, "init", "-q", "empty");
    git(folder, "clone", "-q", outside + "/origin.git", "relative");
    git(join(folder, "relative"), "remote", "set-url", "origin", "../../../outside/origin.git");
    put(join(folder, "loose/notes.txt"));
    assert.deepEqual(await codes(folder), []);
  });

  test("a submodule with everything pushed is fine, and a commit its parent does not record is not", async t => {
    const { folder, remote, outside } = setup(t);
    clone(remote, join(outside, "work"));
    clone(join(outside, "sub.git"), join(outside, "sub"));
    git(join(outside, "work"), "submodule", "--quiet", "add", join(outside, "sub.git"), "sub");
    git(join(outside, "work"), "commit", "-qm", "submodule");
    git(join(outside, "work"), "push", "-q");
    git(folder, "clone", "-q", "--recurse-submodules", remote, "clone");
    assert.deepEqual(await codes(folder), []);
    git(join(folder, "clone/sub"), "commit", "-q", "--allow-empty", "-m", "moved");
    git(join(folder, "clone/sub"), "push", "-q", "origin", "HEAD:main");
    assert.deepEqual(await codes(folder), ["git-uncommitted"]);
  });

  test("changes, new files, hidden index flags and staged work are uncommitted", async t => {
    const { folder, remote } = setup(t);
    const changes: ((path: string) => void)[] = [
      path => appendFileSync(join(path, "file.txt"), "more"),
      path => { put(join(path, "new.txt")); },
      path => { put(join(path, "staged.txt")); git(path, "add", "staged.txt"); },
      path => { git(path, "update-index", "--assume-unchanged", "file.txt"); appendFileSync(join(path, "file.txt"), "more"); },
      path => { git(path, "update-index", "--skip-worktree", "file.txt"); },
    ];
    for (const [index, change] of changes.entries()) {
      const path = clone(remote, join(folder, "clone"));
      change(path);
      assert.deepEqual(await codes(folder), ["git-uncommitted"], String(index));
      rmSync(path, { recursive: true });
    }
    const ignored = clone(remote, join(folder, "ignored"));
    put(join(ignored, ".git/info/exclude"), "build\n");
    put(join(ignored, "build/output"));
    assert.deepEqual(await codes(folder), []);
  });

  test("a rebase stopped with an autostash is uncommitted although status, branches and stash are clean", async t => {
    const { folder, remote } = setup(t);
    const path = clone(remote, join(folder, "clone"));
    git(path, "commit", "-q", "--allow-empty", "-m", "second");
    git(path, "push", "-q");
    appendFileSync(join(path, "file.txt"), "only in the autostash");
    git(path, "-c", "sequence.editor=printf 'break\\n' >", "rebase", "-q", "-i", "--autostash", "HEAD~1");
    assert.equal(git(path, "status", "--porcelain"), "");
    assert.deepEqual(await codes(folder), ["git-uncommitted"]);
  });

  test("commits on no remote branch are unpushed: on a branch, detached, in a worktree or in a bare copy", async t => {
    const { folder, remote } = setup(t);
    const path = clone(remote, join(folder, "clone"));
    git(path, "checkout", "-q", "--detach");
    git(path, "commit", "-q", "--allow-empty", "-m", "detached");
    assert.deepEqual(await codes(folder), ["git-unpushed"]);
    git(path, "checkout", "-q", "main");
    git(path, "worktree", "add", "-q", "--detach", join(folder, "tree"));
    git(join(folder, "tree"), "commit", "-q", "--allow-empty", "-m", "in a worktree");
    assert.deepEqual(await codes(folder), ["git-unpushed"]);
    rmSync(path, { recursive: true }); rmSync(join(folder, "tree"), { recursive: true });
    git(folder, "clone", "-q", "--mirror", remote, "mirror.git");
    assert.deepEqual(await codes(folder), ["git-unpushed"]);
  });

  test("a stash counts wherever Git keeps it, also in a repository without a remote", async t => {
    const { folder, remote } = setup(t);
    const path = clone(remote, join(folder, "clone"));
    appendFileSync(join(path, "file.txt"), "more");
    git(path, "stash", "-q");
    git(path, "pack-refs", "--all");
    assert.equal(existsSync(join(path, ".git/refs/stash")), false);
    assert.ok((await codes(folder)).includes("git-stash"));
    rmSync(path, { recursive: true });
    const local = repository(join(folder, "local"));
    appendFileSync(join(local, "file.txt"), "more");
    git(local, "stash", "-q");
    put(join(local, "new.txt"));
    assert.deepEqual(await codes(folder), ["git-no-remote", "git-stash", "git-uncommitted"]);
  });

  test("repositories without a remote are listed with their commits, bare ones too", async t => {
    const { folder } = setup(t);
    const local = repository(join(folder, "work/local"));
    git(local, "commit", "-q", "--allow-empty", "-m", "second");
    git(folder, "init", "-q", "--bare", "empty.git");
    git(folder, "init", "-q", "--bare", "full.git");
    git(local, "push", "-q", join(folder, "full.git"), "main");
    const found = await inspect(folder);
    assert.deepEqual(found.codes, ["git-no-remote"]);
    assert.deepEqual(found.noRemote.map(({ path, commits }) => ({ path, commits })), [{ path: "full.git", commits: 2 }, { path: "work/local", commits: 2 }]);
    assert.ok(Math.abs(Date.parse(found.noRemote[1].lastCommitAt!) - Date.now()) < 3_600_000);
  });

  test("a remote that goes with the folder, or is gone already, keeps nothing safe", async t => {
    const { base, folder, remote } = setup(t);
    clone(join(folder, "origin.git"), join(folder, "clone"));
    rmSync(join(folder, "origin.git-source"), { recursive: true });
    assert.deepEqual(await inspect(folder), { codes: ["git-unpushed"], noRemote: [], directories: [] });
    rmSync(join(folder, "clone"), { recursive: true }); rmSync(join(folder, "origin.git"), { recursive: true });
    const path = clone(remote, join(folder, "clone"));
    for (const url of ["../../another/origin.git", join(base, "gone.git"), "file://" + join(folder, "x.git"), "ext::sh -c true"]) {
      git(path, "remote", "set-url", "origin", url);
      assert.deepEqual(await codes(folder), ["git-unpushed"], url);
    }
    // Another team's folder is about to go as well.
    cpSync(remote, join(base, "t/another/origin.git"), { recursive: true });
    git(path, "remote", "set-url", "origin", join(base, "t/another/origin.git"));
    assert.deepEqual(await codes(folder), ["git-unpushed"]);
    for (const url of ["https://example.invalid/x.git", "git@example.invalid:x.git", "file://" + remote]) {
      git(path, "remote", "set-url", "origin", url);
      assert.deepEqual(await codes(folder), [], url);
    }
  });

  test("only refs a kept remote fetched count, not those of one with a longer name", async t => {
    const { folder, remote } = setup(t);
    const path = clone(remote, join(folder, "clone"));
    git(folder, "init", "-q", "--bare", "inner.git");
    // Newer Git refuses to add such a name, but still reads one already in the settings.
    git(path, "config", "remote.origin/inner.url", join(folder, "inner.git"));
    git(path, "config", "remote.origin/inner.fetch", "+refs/heads/*:refs/remotes/origin/inner/*");
    git(path, "commit", "-q", "--allow-empty", "-m", "only inside");
    git(path, "push", "-q", "origin/inner", "main");
    assert.ok((await codes(folder)).includes("git-unpushed"));
  });

  test("worktrees that cross the folder's edge are kept, stale entries of a copy are not", async t => {
    const { folder, remote, outside } = setup(t);
    const main = clone(remote, join(outside, "main"));
    git(main, "worktree", "add", "-q", join(folder, "tree"), "-b", "side");
    assert.deepEqual(await codes(folder), ["git-linked-worktree"]);
    rmSync(join(folder, "tree"), { recursive: true });
    git(main, "worktree", "add", "-q", join(outside, "tree"), "-b", "other");
    cpSync(main, join(folder, "copy"), { recursive: true });
    assert.deepEqual((await codes(folder)).filter(code => code === "git-linked-worktree"), []);
    const inner = clone(remote, join(folder, "inner"));
    git(inner, "worktree", "add", "-q", join(outside, "leans-in"), "-b", "leaning");
    assert.ok((await codes(folder)).includes("git-linked-worktree"));
  });

  test("a repository Git would not recognize never gets an answer from one above it", async t => {
    const { base, folder, remote } = setup(t);
    // The directory above is a clean, pushed repository with a filter, as a home directory can be.
    const marker = join(base, "ran");
    git(base, "init", "-q");
    git(base, "config", "filter.x.clean", `touch ${marker}; cat`);
    put(join(base, ".git/info/attributes"), "* filter=x\n");
    const path = clone(remote, join(folder, "clone"));
    writeFileSync(join(path, ".git/HEAD"), "garbage");
    assert.deepEqual(await codes(folder), ["git-unknown"]);
    rmSync(join(path, ".git/HEAD"));
    assert.deepEqual(await codes(folder), ["git-unknown"]);
    assert.equal(existsSync(marker), false);
  });

  test("a program named by a repository or its submodule never runs", async t => {
    const { base, folder, remote, outside } = setup(t);
    const marker = join(base, "ran"), script = join(base, "script");
    writeFileSync(script, `#!/bin/sh\ntouch ${marker}\ncat\n`); chmodSync(script, 0o755);
    const path = clone(remote, join(folder, "clone"));
    clone(join(outside, "sub.git"), join(outside, "sub"));
    git(path, "submodule", "--quiet", "add", join(outside, "sub.git"), "sub");
    const poison = (config: string, checkout: string) => {
      put(join(config, "info/attributes"), "* filter=x\n");
      utimesSync(join(checkout, "file.txt"), new Date(), new Date(Date.now() + 60_000));
      git(folder, "config", "--file", join(config, "config"), "filter.x.clean", script);
    };
    poison(join(path, ".git/modules/sub"), join(path, "sub"));
    assert.deepEqual(await codes(folder), ["git-unknown"]);
    assert.equal(existsSync(marker), false);
    git(join(path, "sub"), "status"); // The trap works.
    assert.equal(existsSync(marker), true);
    rmSync(marker);
    rmSync(path, { recursive: true });
    const allowed = clone(remote, join(folder, "allowed"));
    for (const [key, value] of [["core.fsmonitor", script], ["core.hooksPath", base], ["alias.status", "!" + script], ["submodule.sub.update", "!" + script]]) git(allowed, "config", key, value);
    cpSync(script, join(base, "post-index-change"));
    assert.deepEqual(await codes(folder), []);
    assert.equal(existsSync(marker), false);
    for (const [key, value] of [["include.path", put(join(base, "included"), "")], ["url./x.insteadOf", "y"], ["remote.origin.pushurl", "z"], ["gpg.program", script], ["later.setting", "1"]]) {
      git(allowed, "config", key, value);
      assert.deepEqual(await codes(folder), ["git-unknown"], key);
      git(allowed, "config", "--unset", key);
    }
  });

  test("a linked, renamed or detached repository directory is not overlooked", async t => {
    const { folder, remote, outside } = setup(t);
    const elsewhere = clone(remote, join(outside, "elsewhere"));
    const path = join(folder, "linked");
    mkdirSync(path);
    symlinkSync(join(elsewhere, ".git"), join(path, ".git"));
    put(join(path, "new.txt"));
    assert.deepEqual(await codes(folder), ["git-unknown"]);
    rmSync(path, { recursive: true });
    const objects = clone(remote, join(folder, "objects"));
    renameSync(join(objects, ".git/objects"), join(outside, "objects"));
    symlinkSync(join(outside, "objects"), join(objects, ".git/objects"));
    assert.deepEqual(await codes(folder), ["git-unknown"]);
    rmSync(objects, { recursive: true });
    git(folder, "init", "-q", "--separate-git-dir", join(folder, "kept"), join(outside, "checkout"));
    assert.deepEqual(await codes(folder), ["git-unknown"]);
    rmSync(join(folder, "kept"), { recursive: true });
    const upper = clone(remote, join(folder, "upper"));
    renameSync(join(upper, ".git"), join(upper, "moving")); renameSync(join(upper, "moving"), join(upper, ".GIT"));
    put(join(upper, "new.txt"));
    assert.notDeepEqual(await codes(folder), []);
  });

  test("a checkout marked bare still shows its changes", async t => {
    const { folder, remote } = setup(t);
    const path = clone(remote, join(folder, "clone"));
    git(path, "config", "core.bare", "true");
    put(join(path, "new.txt"));
    assert.deepEqual(await codes(folder), ["git-uncommitted"]);
  });

  test("the token stands for the team, every repository, every ref and every HEAD, and survives a rename", async t => {
    const { folder } = setup(t);
    repository(join(folder, "one"));
    const two = repository(join(folder, "two"));
    git(two, "worktree", "add", "-q", "--detach", join(folder, "tree"));
    const at = ["one/.git", "two/.git"];
    const token = (key = ["host", "team"], list = at, where = folder) => noRemoteToken(dep, where, key, list);
    const first = await token();
    assert.match(first, /^[0-9a-f]{64}$/);
    assert.equal(await token(["host", "team"], [...at].reverse()), first);
    assert.notEqual(await token(["host", "other"]), first);
    assert.notEqual(await token(undefined, at.slice(1)), first);
    renameSync(folder, folder + ".del");
    assert.equal(await token(undefined, at, folder + ".del"), first);
    renameSync(folder + ".del", folder);
    git(join(folder, "tree"), "commit", "-q", "--allow-empty", "-m", "detached");
    const second = await token();
    assert.notEqual(second, first);
    git(two, "tag", "marker");
    assert.notEqual(await token(), second);
  });
});

describe("the walk", () => {
  test("counts what is there without following links, and notices every change but a rename", async t => {
    const { folder, outside } = setup(t);
    put(join(outside, "big"), "x".repeat(1_000_000));
    symlinkSync(outside, join(folder, "link"));
    put(join(folder, "deep/file"), "x".repeat(10_000));
    const walk = () => walkFolder(dep, folder, process.getuid!());
    const first = await walk();
    assert.ok(first.bytes >= 10_000 && first.bytes < 500_000, String(first.bytes));
    assert.deepEqual(first.reasons.codes, []);
    renameSync(folder, folder + ".del"); renameSync(folder + ".del", folder);
    assert.equal((await walk()).digest, first.digest);
    put(join(folder, "deep/file"), "y".repeat(10_000));
    assert.notEqual((await walk()).digest, first.digest);
    assert.deepEqual((await walkFolder(dep, folder, process.getuid!() + 1)).reasons.codes, ["owner"]);
    await assert.rejects(walkFolder({ ...dep, walkTimeoutMs: -1 }, folder, process.getuid!()), /check-timeout/);
  });
});

describe("processes", { skip: process.platform === "win32" }, () => {
  async function started(t: TestContext, cwd: string, script: string) {
    const child = spawn(process.execPath, ["-e", script + ";console.log('ready');setInterval(()=>{},1000)"], { cwd, stdio: ["ignore", "pipe", "inherit"] });
    t.after(() => { child.kill("SIGKILL"); });
    await new Promise<void>(resolve => child.stdout.once("data", () => resolve()));
    return child;
  }
  test("the real process list shows a directory, a file and sockets in use, before and after a rename", async t => {
    // Unix sockets need a short path. Their names are this run's own: a relative one is recognized
    // by its last name, so another run of this test would count as well.
    const base = realpathSync(mkdtempSync("/tmp/atl-"));
    t.after(() => rmSync(base, { recursive: true, force: true }));
    const folder = join(base, "f"), moved = folder + ".del";
    mkdirSync(join(folder, "cwd"), { recursive: true });
    const [cwd, file, socket, relative] = await Promise.all([
      started(t, join(folder, "cwd"), ""),
      started(t, "/", `require("fs").openSync(${JSON.stringify(join(folder, "open.txt"))},"w")`),
      started(t, "/", `require("net").createServer().listen(${JSON.stringify(join(folder, `abs-${process.pid}.sock`))})`),
      started(t, folder, `require("net").createServer().listen("rel-${process.pid}.sock",()=>process.chdir("/"))`),
    ]);
    const check = async (path: string) => {
      const { sockets } = await walkFolder(dep, path, process.getuid!());
      return (await findProcesses(dep, path, [folder, moved], sockets)).list()[0]?.count ?? 0;
    };
    assert.equal(await check(folder), 4);
    renameSync(folder, moved);
    assert.equal(await check(moved), 4);
    for (const child of [cwd, file, socket, relative]) assert.equal(child.exitCode ?? child.signalCode, null);
    await Promise.all([cwd, file, socket, relative].map(child => new Promise(resolve => { child.once("exit", resolve); child.kill("SIGKILL"); })));
    assert.equal(await check(moved), 0);
  });

  test("a socket of the same name elsewhere is not in the way, one bound through a link is", async t => {
    const base = realpathSync(mkdtempSync("/tmp/atl-"));
    t.after(() => rmSync(base, { recursive: true, force: true }));
    const folder = join(base, "f"), moved = folder + ".del", outside = join(base, "outside"), link = join(base, "link");
    // The name every Chromium app uses; Chrome leaves its file behind when it is ended.
    const name = "SingletonSocket", other = `linked-${process.pid}.sock`;
    for (const path of [join(folder, "chrome"), outside]) mkdirSync(path, { recursive: true });
    symlinkSync(folder, link);
    const listen = (path: string) => started(t, "/", `require("net").createServer().listen(${JSON.stringify(path)})`);
    const end = (child: Awaited<ReturnType<typeof listen>>) => new Promise(resolve => { child.once("exit", resolve); child.kill("SIGKILL"); });
    const check = async (path: string) => {
      const { sockets } = await walkFolder(dep, path, process.getuid!());
      return { sockets: [...sockets].sort(), found: (await findProcesses(dep, path, [folder, moved], sockets)).list()[0]?.examples ?? [] };
    };
    await end(await listen(join(folder, "chrome", name)));
    const app = await listen(join(outside, name));
    assert.deepEqual(await check(folder), { sockets: [name], found: [] });
    const linked = await listen(join(link, other));
    const expected = { sockets: [name, other], found: [`${basename(process.execPath)} (${linked.pid})`] };
    assert.deepEqual(await check(folder), expected);
    renameSync(folder, moved); // The link now leads nowhere.
    assert.deepEqual(await check(moved), expected);
    await end(linked);
    assert.deepEqual((await check(moved)).found, []);
    assert.equal(app.exitCode ?? app.signalCode, null);
  });

  test("a socket whose path cannot be followed counts by its name", async t => {
    const { folder, outside } = setup(t);
    symlinkSync(join(outside, "gone"), join(outside, "dangling"));
    put(join(outside, "file.sock"));
    const found = async (path: string) => {
      const list = `p${process.pid}\ncnode\nf99\ntDIR\nn${folder}\np4242\ncapp\nf3\ntunix\nn${path}\n`;
      const fake = { ...dep, probe: async () => ({ fd: 99, close: async () => {} }), runCommand: async (command: string) => ok(command.endsWith("lsof") ? list : "") };
      return (await findProcesses(fake, folder, [folder], new Set(["file.sock"]))).codes;
    };
    for (const path of ["file.sock", "./sub/file.sock type=STREAM", join(outside, "missing/file.sock"), join(outside, "dangling/file.sock"), join(outside, "file.sock")])
      assert.deepEqual(await found(path), ["process"], path);
    assert.deepEqual(await found(join(outside, "another.sock")), []);
  });
});
