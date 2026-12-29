import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { dirname, join, relative } from "node:path";
import { describe, test, type TestContext } from "node:test";
import { inspectDependencies, inspectRepositories, walkFolder } from "../server/team/temp-inspect.ts";
import { DISPOSABLE_MARKER } from "../server/team/temp-disposable.ts";
import { clone, git, put, repository, tempFixture } from "./helpers/team-temp.ts";
// @ts-expect-error A plain script without types.
import { markDisposable } from "../scripts/lib/disposable.mjs";

const mark = markDisposable as (path: string) => string;
function setup(t: TestContext) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "atrium-disposable-")));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const folder = join(base, "t", "folder"), outside = join(base, "outside");
  mkdirSync(folder, { recursive: true }); mkdirSync(outside);
  const run = (name = "run") => { mkdirSync(join(folder, name)); return mark(join(folder, name)); };
  return { base, folder, outside, remote: join(outside, "origin.git"), run };
}
/** The reasons, each with the paths it is about. */
async function found(folder: string) {
  const { groups, reasons } = await inspectRepositories(inspectDependencies, folder, await walkFolder(inspectDependencies, folder, process.getuid!()));
  const items = groups.flatMap(group => group.found.map(item => `${item.code} ${relative(folder, item.path) || "."}`));
  assert.deepEqual(reasons.codes.sort(), [...new Set(items.map(item => item.split(" ")[0]))].sort());
  return [...new Set(items)].sort();
}
/** As pytest leaves it: private directories and a link to the newest of each test. */
function pytest(folder: string, test: string, { user = userInfo().username, run = 3, number = 0, worker = "" } = {}) {
  const parent = join(folder, `pytest-of-${user}`, `pytest-${run}`, worker), directory = join(parent, test + number);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  rmSync(join(parent, test + "current"), { force: true });
  symlinkSync(directory, join(parent, test + "current"));
  return directory;
}

describe("a marked directory of a test run", { concurrency: 6 }, () => {
  test("its repositories do not count, whatever work is in them, and one beside it still does", async t => {
    const { folder, run } = setup(t);
    const home = run();
    const work = repository(join(home, "deep/work"));
    put(join(work, "new.txt"));
    git(work, "worktree", "add", "-q", join(home, "tree"), "-b", "side");
    clone(join(home, "origin.git"), join(home, "clone"));
    git(join(home, "clone"), "commit", "-q", "--allow-empty", "-m", "unpushed");
    git(home, "clone", "-q", "--shared", "file://" + work, "shared");
    put(join(home, "shared/new.txt"));
    assert.deepEqual(await found(folder), []);
    put(join(repository(join(folder, "real")), "new.txt"));
    assert.deepEqual(await found(folder), ["git-no-remote real", "git-uncommitted real"]);
  });

  test("the marker does not go along with a copy, a clone or real work under the same name", async t => {
    const { folder, run } = setup(t);
    const home = run();
    repository(join(home, "work"));
    writeFileSync(join(home, "work", DISPOSABLE_MARKER), readFileSync(join(home, DISPOSABLE_MARKER)));
    git(join(home, "work"), "add", "."); git(join(home, "work"), "commit", "-qm", "with the marker");
    cpSync(home, join(folder, "copy"), { recursive: true });
    git(folder, "clone", "-q", join(home, "work"), "clone");
    git(join(folder, "clone"), "remote", "remove", "origin");
    assert.deepEqual(await found(folder), ["git-no-remote clone", "git-no-remote copy/work"]);
    renameSync(home, home + "-old");
    renameSync(join(folder, "copy"), home); // The name is not what counts.
    assert.deepEqual(await found(folder), ["git-no-remote clone", "git-no-remote run/work"]);
  });

  test("a damaged, linked or foreign marker, or one at the top of the team's folder, means nothing", async t => {
    const { folder, outside, run } = setup(t);
    const home = run(), file = join(home, DISPOSABLE_MARKER), good = readFileSync(file, "utf8");
    repository(join(home, "work"));
    const expected = ["git-no-remote run/work"];
    for (const text of ["", "{", "{}", JSON.stringify({ ...JSON.parse(good), ino: "1" }), JSON.stringify({ ...JSON.parse(good), born: "1" }), JSON.stringify({ ...JSON.parse(good), v: 2 })]) {
      writeFileSync(file, text);
      assert.deepEqual(await found(folder), expected, text);
    }
    rmSync(file); symlinkSync(put(join(outside, "marker"), good), file);
    assert.deepEqual(await found(folder), expected);
    rmSync(file); mark(folder);
    assert.deepEqual(await found(folder), expected);
    writeFileSync(file, good);
    assert.deepEqual(await found(folder), []);
  });

  test("what leads to a repository elsewhere is judged like any other", async t => {
    const { folder, outside, remote, run } = setup(t);
    const home = run(), real = repository(join(folder, "real"));
    put(join(clone(remote, join(home, "clone")), "new.txt"));                          // A clone of something that is there.
    put(join(repository(join(home, "network")), "new.txt"));
    git(join(home, "network"), "remote", "add", "origin", "https://example.invalid/x.git");
    git(real, "worktree", "add", "-q", join(home, "tree"), "-b", "side");               // A worktree of real work.
    put(join(home, "tree/new.txt"));
    git(clone(remote, join(outside, "main")), "worktree", "add", "-q", join(home, "far-tree"), "-b", "far");
    git(repository(join(home, "leans-out")), "worktree", "add", "-q", join(outside, "far"), "-b", "far");
    const away = repository(join(home, "away")), entry = join(away, ".git/worktrees/tree"); // Its worktree is on a disk that is not there.
    git(away, "worktree", "add", "-q", join(home, "tmp-tree"), "-b", "side");
    rmSync(join(home, "tmp-tree"), { recursive: true });
    renameSync(join(away, ".git/worktrees/tmp-tree"), entry); writeFileSync(join(entry, "gitdir"), "/Volumes/NotMounted/tree/.git\n");
    assert.deepEqual(await found(folder), ["git-linked-worktree run/far-tree", "git-linked-worktree run/leans-out/.git", "git-no-remote real", "git-no-remote run/away",
      "git-uncommitted run/clone", "git-uncommitted run/network", "git-uncommitted run/tree", "git-unpushed run/network"]);
  });

  test("anything in doubt is judged like any other: nobody can tell what it is linked to", async t => {
    const cases: [string, (home: string, remote: string) => string][] = [
      ["git-new-workdir", (home, remote) => {
        const real = join(clone(remote, join(dirname(remote), "main")), ".git"), git = join(home, "work/.git");
        mkdirSync(git, { recursive: true });
        for (const name of ["objects", "refs", "config"]) symlinkSync(join(real, name), join(git, name));
        cpSync(join(real, "HEAD"), join(git, "HEAD")); cpSync(join(real, "index"), join(git, "index"));
        return "git-unknown run/work/.git";
      }],
      ["a worktree on a disk that is not there", home => { put(join(home, "work/.git"), "gitdir: /Volumes/NotMounted/repo/.git/worktrees/work\n"); return "git-unknown run/work"; }],
      ["a linked .git", home => { mkdirSync(join(home, "work")); symlinkSync("/Volumes/NotMounted/repo/.git", join(home, "work/.git")); return "git-unknown run/work"; }],
      ["commondir", home => { put(join(repository(join(home, "work")), ".git/commondir"), "/Volumes/NotMounted/repo/.git\n"); return "git-unknown run/work/.git"; }],
      ["settings that are no file", home => { const path = join(repository(join(home, "work")), ".git/config"); rmSync(path); mkdirSync(path); return "git-unknown run/work/.git"; }],
      ["a checkout elsewhere", home => { git(repository(join(home, "work")), "config", "core.worktree", "/Volumes/NotMounted/work"); return "git-unknown run/work/.git"; }],
      ["an unknown setting", home => { git(repository(join(home, "work")), "config", "later.setting", "1"); return "git-unknown run/work/.git"; }],
    ];
    for (const [name, make] of cases) {
      const { folder, remote, run } = setup(t);
      const expected = make(run(), remote);
      put(join(folder, "run/work/new.txt"));
      assert.deepEqual(await found(folder), [expected], name);
    }
  });

  test("a remote that is not a plain path in the run is one elsewhere, also when nobody knows its kind or it is not there", async t => {
    const { folder, outside, run } = setup(t);
    const work = repository(join(run(), "work"));
    git(work, "remote", "add", "origin", "x");
    const judged = async (url: string) => { git(work, "config", "remote.origin.url", url); return found(folder); };
    symlinkSync(outside, join(folder, "run/out"));
    for (const url of ["ftp://host/x", "codecommit::region://x", "keybase://private/x", "sso://x/y", "https://example.invalid/x.git", "host:x.git",
      "/Volumes/NotMounted/x.git", "../../x.git", "file:///Volumes/NotMounted/x.git", join(folder, "run/out/x.git")]) assert.deepEqual(await judged(url), ["git-unpushed run/work"], url);
    for (const url of ["../origin.git", join(folder, "run/origin.git"), "file://" + join(folder, "run/origin.git")]) assert.deepEqual(await judged(url), [], url);
    git(work, "config", "branch.main.remote", "keybase://private/x");
    assert.deepEqual(await found(folder), ["git-unpushed run/work"]);
    git(work, "config", "branch.main.remote", "origin");
    assert.deepEqual(await found(folder), []);
    put(join(work, ".git/objects/info/alternates"), "/Volumes/NotMounted/repo/.git/objects\n");
    assert.notDeepEqual(await found(folder), []);
  });

  test("inside a real checkout it changes nothing about that checkout", async t => {
    const { folder, remote } = setup(t);
    const path = clone(remote, join(folder, "clone"));
    put(join(path, ".git/info/exclude"), "run\n");
    mkdirSync(join(path, "run")); mark(join(path, "run"));
    repository(join(path, "run/work"));
    assert.deepEqual(await found(folder), ["git-no-remote clone/run/work"]);
  });
});

describe("what pytest made", { concurrency: 6 }, () => {
  test("its repositories do not count, also of an earlier number, a worker or two tests together", async t => {
    const { folder } = setup(t);
    put(join(repository(pytest(folder, "test_a")), "new.txt"));
    repository(join(pytest(folder, "test_a", { number: 1 }), "main"));
    repository(join(pytest(folder, "test_ends_in_12"), "main"));
    repository(join(pytest(folder, "test_b", { worker: "popen-gw0" }), "main"));
    const shared = repository(join(pytest(folder, "shared"), "main"));
    git(shared, "worktree", "add", "-q", join(pytest(folder, "test_c"), "tree"), "-b", "side");
    assert.deepEqual(await found(folder), []);
  });

  test("a name like pytest's is not enough", async t => {
    const cases: [string, (folder: string) => string][] = [
      ["no link", folder => { const path = pytest(folder, "test_a"); rmSync(join(dirname(path), "test_acurrent")); return path; }],
      ["a link to another place", folder => { const path = pytest(folder, "test_a"), link = join(dirname(path), "test_acurrent"); rmSync(link); symlinkSync("/elsewhere/test_a0", link); return path; }],
      ["a later number than pytest gave", folder => { const path = pytest(folder, "test_a"), next = path.replace(/0$/, "7"); mkdirSync(next, { mode: 0o700 }); return next; }],
      ["a directory everyone can read, as mkdir makes it", folder => { const path = pytest(folder, "test_a"); rmSync(path, { recursive: true }); mkdirSync(path, { mode: 0o755 }); return path; }],
      ["another user's name", folder => pytest(folder, "test_a", { user: "somebody-else" })],
      ["beside the tests' own directories", folder => { const path = join(dirname(pytest(folder, "test_a")), "work"); mkdirSync(path, { mode: 0o700 }); return path; }],
      ["a copy of the whole tree", folder => { pytest(folder, "test_a"); mkdirSync(join(folder, "copy")); renameSync(join(folder, `pytest-of-${userInfo().username}`), join(folder, "copy", `pytest-of-${userInfo().username}`)); return join(folder, "copy", `pytest-of-${userInfo().username}`, "pytest-3/test_a0"); }],
    ];
    for (const [name, make] of cases) {
      const { folder } = setup(t);
      const path = make(folder);
      repository(path);
      assert.deepEqual(await found(folder), ["git-no-remote " + relative(folder, path)], name);
    }
  });

  test("real work in there is still kept: a clone, or a worktree of a real repository", async t => {
    const { folder, remote } = setup(t);
    put(join(clone(remote, join(pytest(folder, "test_a"), "clone")), "new.txt"));
    const real = repository(join(folder, "real"));
    git(real, "worktree", "add", "-q", join(pytest(folder, "test_b"), "tree"), "-b", "side");
    const at = `pytest-of-${userInfo().username}/pytest-3`;
    assert.deepEqual(await found(folder), ["git-no-remote real", `git-uncommitted ${at}/test_a0/clone`]);
  });
});

test("a folder with nothing but test repositories is deleted, without a confirmation", async t => {
  const f = await tempFixture();
  t.after(f.dispose);
  mkdirSync(join(f.folder, "run"));
  put(join(repository(join(mark(join(f.folder, "run")), "work")), "new.txt"));
  repository(pytest(f.folder, "test_a"));
  assert.equal((await f.clean()).state, "deleted");
  assert.equal(existsSync(f.folder), false);
});

test("this process keeps its temporary files in a marked directory, and so does every test that makes a repository", async () => {
  assert.ok(existsSync(join(tmpdir(), DISPOSABLE_MARKER)));
  const helpers = ["disposable", "isolated-home", "team-temp", "team-reclaim"];
  const tests = import.meta.dirname, scripts = join(tests, "../scripts");
  for (const name of helpers.slice(1)) assert.match(readFileSync(join(tests, "helpers", name + ".ts"), "utf8"), /^import "\.\/disposable\.ts";$/m, name);
  const files = (directory: string) => readdirSync(directory, { recursive: true, encoding: "utf8" }).map(name => join(directory, name));
  for (const file of [...files(tests), ...files(join(tests, "../plugins/atrium-toolbox/tests"))]) if (file.endsWith(".test.ts") && /"init"/.test(readFileSync(file, "utf8")))
    assert.ok(helpers.some(name => new RegExp(`from "[./]*helpers/${name}(\\.ts)?"|^import "[./]*helpers/${name}(\\.ts)?"`, "m").test(readFileSync(file, "utf8"))), file);
  for (const file of files(scripts)) if (file.endsWith(".mjs") && /mkdtemp(Sync)?\((join\(tmpdir|"\/private\/tmp\/atrium-perf-home)/.test(readFileSync(file, "utf8")))
    assert.match(readFileSync(file, "utf8"), /markDisposable\(/, file);
});
