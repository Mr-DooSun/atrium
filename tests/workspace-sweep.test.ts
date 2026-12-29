import "./helpers/disposable";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type { TeamRecord } from "../shared/team/model";
import { createSweepQueue, sweepEmptyWorkspaces } from "../server/team/workspace-sweep";

const now = "2026-12-20T00:00:00.000Z";

function git(cwd: string, ...args: string[]): string {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
    env: { ...env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0" },
  });
}

type W = Record<string, unknown> & { id: string };
type A = { id: string; workspaceId: string | null; cwd: string; archivedAt: string | null; status: string; activeTurn: null; pendingPermissions: [] };

function setup() {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), "atrium-sweep-")));
  const source = join(temp, "source");
  git(temp, "init", "-b", "main", source);
  git(source, "config", "user.name", "Synthetic Test");
  git(source, "config", "user.email", "test@example.invalid");
  git(source, "config", "commit.gpgsign", "false");
  writeFileSync(join(source, ".gitignore"), "node_modules/\n.env\n");
  writeFileSync(join(source, "base.txt"), "base");
  git(source, "add", ".");
  git(source, "commit", "-m", "base");
  const workspaces: W[] = [];
  const agents: A[] = [];
  const terminals: { id: string; workspaceId: string; cwd: string }[] = [];
  const archived: string[] = [];
  const local = (id: string, extra: Partial<W> = {}) => {
    workspaces.push({ id, projectId: "p", workspaceDirectory: source, projectRootPath: source, workspaceKind: "local_checkout",
      projectKind: "git", status: "done", archivingAt: null, pinnedAt: null, internal: false, background: false, scripts: [], ...extra });
  };
  const worktree = (id: string, branch: string) => {
    const path = join(temp, id);
    git(source, "worktree", "add", "-b", branch, path);
    workspaces.push({ id, projectId: "p", workspaceDirectory: path, projectRootPath: source, workspaceKind: "worktree", projectKind: "git",
      gitRuntime: { isPaseoOwnedWorktree: true, currentBranch: branch }, status: "done", archivingAt: null, pinnedAt: null,
      internal: false, background: false, scripts: [] });
    return path;
  };
  const session = (workspaceId: string, cwd = source, live = false) =>
    agents.push({ id: `agent-${agents.length}`, workspaceId, cwd, archivedAt: live ? null : now, status: "idle", activeTurn: null, pendingPermissions: [] });
  const page = <T>(entries: T[]) => ({ entries, pageInfo: { hasMore: false, nextCursor: null } });
  const paseo = {
    agents: { list: async () => page(agents.map(agent => ({ agent }))) },
    workspaces: {
      list: async () => page(workspaces.filter(w => !archived.includes(w.id))),
      archive: async (id: string) => { archived.push(id); return { workspaceId: id, archivedAt: now, error: null }; },
    },
    terminals: { list: async () => ({ entries: terminals, requestId: "t" }) },
  } as unknown as PluginHandlerContext["paseo"];
  return { temp, source, local, worktree, session, terminals, archived, paseo, dispose: () => rmSync(temp, { recursive: true, force: true }) };
}

const team = (status: TeamRecord["status"], extra: Partial<TeamRecord>) =>
  ({ id: "team", hostId: "host", status, workspaceId: null, workspaceOwnership: "shared", planner: null, leader: null,
    previousLeaders: [], members: [], worktrees: [], ...extra }) as unknown as TeamRecord;

test("a plain workspace whose sessions are all archived is archived; live, unused, pinned and terminal ones stay", async t => {
  const f = setup();
  t.after(f.dispose);
  f.local("done"); f.session("done"); f.session("done");
  f.local("live"); f.session("live"); f.session("live", f.source, true);
  f.local("unused");
  f.local("pinned", { pinnedAt: now }); f.session("pinned");
  f.local("shell"); f.session("shell"); f.terminals.push({ id: "t1", workspaceId: "shell", cwd: f.source });
  f.local("running", { status: "running" }); f.session("running");
  const result = await sweepEmptyWorkspaces(f.paseo, []);
  assert.deepEqual(f.archived, ["done"]);
  assert.deepEqual(result.kept.sort((a, b) => a.id.localeCompare(b.id)),
    [{ id: "pinned", reason: "pinned" }, { id: "running", reason: "busy" }, { id: "shell", reason: "in-use" }]);
});

test("a workspace with no project is never swept: its folder and archived chats must stay restorable", async t => {
  const f = setup(); t.after(f.dispose);
  f.local("none", { projectId: null, projectRootPath: null, workspaceKind: "directory" }); f.session("none");
  f.local("plain"); f.session("plain");
  const none = await sweepEmptyWorkspaces(f.paseo, [], { only: new Set(["none"]) });
  assert.deepEqual([none.archived, none.kept], [[], []]);
  assert.deepEqual((await sweepEmptyWorkspaces(f.paseo, [], { dryRun: true })).archived, ["plain"]);
  assert.deepEqual((await sweepEmptyWorkspaces(f.paseo, [])).archived, ["plain"]);
});

test("a dry run reports without archiving, and an only-set limits the sweep", async t => {
  const f = setup();
  t.after(f.dispose);
  f.local("a"); f.session("a");
  f.local("b"); f.session("b");
  assert.deepEqual((await sweepEmptyWorkspaces(f.paseo, [], { dryRun: true })).archived, ["a", "b"]);
  assert.deepEqual(f.archived, []);
  await sweepEmptyWorkspaces(f.paseo, [], { only: new Set(["b"]) });
  assert.deepEqual(f.archived, ["b"]);
});

test("a worktree is archived only when clean and merged; dependency folders do not count", async t => {
  const f = setup();
  t.after(f.dispose);
  const merged = f.worktree("merged", "merged");
  writeFileSync(join(merged, "work.txt"), "done");
  git(merged, "add", "work.txt");
  git(merged, "commit", "-m", "done");
  git(f.source, "merge", "--squash", "merged");
  git(f.source, "commit", "-m", "squash");
  mkdirSync(join(merged, "node_modules"));
  writeFileSync(join(merged, "node_modules", "x.js"), "x");
  f.session("merged", merged);

  const open = f.worktree("open", "open");
  writeFileSync(join(open, "open.txt"), "open");
  git(open, "add", "open.txt");
  git(open, "commit", "-m", "open");
  f.session("open", open);

  const dirty = f.worktree("dirty", "dirty");
  writeFileSync(join(dirty, ".env"), "SECRET=1");
  f.session("dirty", dirty);

  const result = await sweepEmptyWorkspaces(f.paseo, []);
  assert.deepEqual(f.archived, ["merged"]);
  assert.deepEqual(result.kept.sort((a, b) => a.id.localeCompare(b.id)), [{ id: "dirty", reason: "dirty" }, { id: "open", reason: "unmerged" }]);
});

test("a live session elsewhere working inside a worktree keeps it", async t => {
  const f = setup();
  t.after(f.dispose);
  const path = f.worktree("tree", "tree");
  f.session("tree", path);
  f.local("other"); f.session("other", path, true);
  const result = await sweepEmptyWorkspaces(f.paseo, [], { only: new Set(["tree"]) });
  assert.deepEqual(f.archived, []);
  assert.deepEqual(result.kept, [{ id: "tree", reason: "in-use" }]);
});

test("team workspaces: an active team keeps them, a closed team takes its worktrees, a shared folder is freed", async t => {
  const f = setup();
  t.after(f.dispose);
  f.local("shared"); f.session("shared");
  f.local("active"); f.session("active");
  f.local("tree"); f.session("tree");
  const closed = team("closed", { workspaceId: "shared", worktrees: [{ id: "w", workspaceId: "tree", path: null, branch: "b", baseRef: "main", status: "retained" }] as TeamRecord["worktrees"] });
  const active = { ...team("active", { workspaceId: "active" }), id: "active-team" } as TeamRecord;
  const result = await sweepEmptyWorkspaces(f.paseo, [closed, active]);
  assert.deepEqual(f.archived, ["shared"]);
  assert.deepEqual(result.teams, ["team"]);
  assert.deepEqual(result.kept.sort((a, b) => a.id.localeCompare(b.id)), [{ id: "active", reason: "team-active" }, { id: "tree", reason: "team-retained" }]);
});

test("an unreadable terminal list archives nothing", async t => {
  const f = setup();
  t.after(f.dispose);
  f.local("a"); f.session("a");
  (f.paseo as unknown as { terminals: { list(): Promise<unknown> } }).terminals.list = async () => ({ entries: null });
  await sweepEmptyWorkspaces(f.paseo, []);
  assert.deepEqual(f.archived, []);
});

test("the queue runs one sweep for a burst of archives", async () => {
  const runs: string[][] = [];
  const queue = createSweepQueue<string>(async (_context, only) => { runs.push([...only].sort()); }, 20);
  await Promise.all([queue.add("a", "c"), queue.add("b", "c"), queue.add("a", "c"), queue.add(null, "c")]);
  assert.deepEqual(runs, [["a", "b"]]);
});
