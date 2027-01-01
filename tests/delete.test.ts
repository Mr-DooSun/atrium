import "./helpers/isolated-home.ts";
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync as mk, statSync,  mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { agentDeleteInputSchema, projectDeleteInputSchema, deleteOutputSchema } from "../shared/delete-rpc.ts";
import { collectDescendants, handleAgentDelete, handleProjectDelete, isDeleteIdle } from "../server/delete.ts";
import { pruneDeletedProject } from "../server/project-order.ts";
import { projectOrderKey } from "../shared/project-order.ts";
import { checkWorktreeDirty } from "../server/core/worktree.ts";
import { clearOwnHostId } from "../server/core/host-id.ts";

const isolatedHome = process.env.PASEO_HOME!; // the isolation helper has already pointed it at a temp dir
const saved = { bin: process.env.PASEO_BIN, home: process.env.PASEO_HOME };
let root: string;
let stateFile: string;
let logFile: string;
let cleanDir: string;

type Agent = { id: string; status: string; activeTurn?: unknown; labels?: Record<string, string>; metadata?: Record<string, unknown>; parentAgentId?: string | null; workspaceId?: string | null; archivedAt?: string | null;
  /** In a workspace with no project: Paseo leaves it out of the plugin SDK's list. */
  hidden?: boolean; waitingOn?: number | null; backgroundWork?: { count: number; runningCount?: number }; attentionReason?: string; pendingPermissions?: unknown[] };
type State = {
  agents: Agent[];
  projects: string[];
  workspaces: { id: string; projectId: string | null; status?: string; workspaceDirectory?: string; workspaceKind?: string; projectRootPath?: string }[];
  archived?: string[];
  failArchive?: string;
  projectPath?: Record<string, string>;
  failDelete?: string;
  failLs?: boolean;
  /** Sessions whose full snapshot cannot be read. */
  unreadable?: string[];
  inspectStatus?: Record<string, string>;
  delayMs?: number;
};
const state = (): State => JSON.parse(readFileSync(stateFile, "utf8"));
const setState = (s: State) => writeFileSync(stateFile, JSON.stringify(s));
const calls = (): string[][] => (existsSync(logFile) ? readFileSync(logFile, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const destructive = () => calls().filter((a) => a.includes("delete"));

// Fake paseo CLI: logs argv, serves/mutates state.json. Never touches a real daemon.
const FAKE = `#!${process.execPath}
const fs = require("node:fs");
const [stateFile, logFile] = [process.env.FAKE_STATE, process.env.FAKE_LOG];
const args = process.argv.slice(2);
fs.appendFileSync(logFile, JSON.stringify(args) + "\\n");
const s = JSON.parse(fs.readFileSync(stateFile, "utf8"));
const rest = args.slice(2).filter((a) => a !== "--json");
const out = (v) => { console.log(JSON.stringify(v)); };
const save = () => fs.writeFileSync(stateFile, JSON.stringify(s));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  if (rest[0] === "inspect") {
    const a = s.agents.find((x) => x.id === rest[1]);
    if (!a) { process.exit(1); }
    return out({ Id: a.id, Status: (s.inspectStatus || {})[a.id] || a.status });
  }
  if (rest[0] === "ls") {
    if (s.failLs) process.exit(1);
    return out(s.agents.map((a) => ({ id: a.id, status: a.status, workspaceId: a.workspaceId || "none", archivedAt: a.archivedAt || null,
      labels: a.parentAgentId ? { "paseo.parent-agent-id": a.parentAgentId, ...a.labels } : a.labels || {} })));
  }
  if (rest[0] === "workspace" && rest[1] === "ls") return out(s.workspaces.map((w) => ({ workspaceId: w.id, project: w.projectId || "No project",
    isolation: w.projectId === null ? "managed" : "local", status: w.status || "done", cwd: w.workspaceDirectory || "/fixture/gone" })));
  if (rest[0] === "workspace" && rest[1] === "archive") {
    if (s.failArchive === rest[2]) process.exit(1);
    s.workspaces = s.workspaces.filter((w) => w.id !== rest[2]); s.archived = [...(s.archived || []), rest[2]]; save();
    return out({ workspaceId: rest[2], status: "archived" });
  }
  if (rest[0] === "delete") {
    if (s.delayMs) await sleep(s.delayMs);
    if (s.failDelete === rest[1]) process.exit(1);
    s.agents = s.agents.filter((x) => x.id !== rest[1]); save();
    return out({ deletedCount: 1, agentIds: [rest[1]] });
  }
  if (rest[0] === "project" && rest[1] === "ls") return out(s.projects.map((projectId) => ({ projectId, path: (s.projectPath || {})[projectId] })));
  if (rest[0] === "project" && rest[1] === "delete") {
    const removed = s.workspaces.filter((w) => w.projectId === rest[2]).map((w) => w.id);
    s.projects = s.projects.filter((p) => p !== rest[2]);
    s.workspaces = s.workspaces.filter((w) => w.projectId !== rest[2]); save();
    return out({ projectId: rest[2], removedWorkspaceIds: removed });
  }
  process.exit(2);
})();
`;

const page = (entries: unknown[]) => ({ entries, pageInfo: { hasMore: false, nextCursor: null } });
function ctx(hostId = "host-1", hooks: { onAgentList?(): void; onWorkspaceList?(): void; onRead?(id: string): void } = {}) {
  return {
    paseo: {
      hosts: { list: async () => ({ self: { serverId: hostId } }) },
      agents: { list: async () => { hooks.onAgentList?.(); return page(state().agents.filter((agent) => !agent.hidden).map((agent) => ({ agent }))); },
        ref: (id: string) => ({ timeline: { refetch: async () => {
          hooks.onRead?.(id);
          const agent = state().agents.find((a) => a.id === id);
          if (!agent || state().unreadable?.includes(id)) throw new Error("Agent not found");
          return { agent: { waitingOn: 0, backgroundWork: { count: 0 }, ...agent, labels: agent.parentAgentId ? { "paseo.parent-agent-id": agent.parentAgentId, ...agent.labels } : agent.labels ?? {} } };
        } } }) },
      workspaces: {
        list: async (o: { filter: { projectId?: string } }) => {
          hooks.onWorkspaceList?.();
          return page(state().workspaces.filter((w) => w.projectId !== null && (!o.filter.projectId || w.projectId === o.filter.projectId)));
        },
        archive: async (id: string) => {
          const s = state();
          if (s.failArchive === id) return { error: "nope" };
          s.workspaces = s.workspaces.filter((w) => w.id !== id);
          s.archived = [...(s.archived ?? []), id];
          setState(s);
          return { error: null };
        },
      },
    },
  } as never;
}

before(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "atrium-delete-")));
  stateFile = join(root, "state.json");
  logFile = join(root, "calls.log");
  cleanDir = join(root, "clean");
  mkdirSync(cleanDir);
  const bin = join(root, "paseo-fake");
  writeFileSync(bin, FAKE);
  chmodSync(bin, 0o755);
  process.env.PASEO_BIN = bin;
  process.env.FAKE_STATE = stateFile;
  process.env.FAKE_LOG = logFile;
});
after(() => {
  for (const [k, v] of [["PASEO_BIN", saved.bin], ["PASEO_HOME", saved.home]] as const) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
  delete process.env.FAKE_STATE;
  delete process.env.FAKE_LOG;
  rmSync(root, { recursive: true, force: true });
});
beforeEach(() => {
  clearOwnHostId();
  process.env.PASEO_HOME = join(root, "home");
  rmSync(logFile, { force: true });
  setState({ agents: [], projects: [], workspaces: [] });
});

describe("schema", () => {
  for (const bad of ["", " ", "a b", "a\nb", "a\x00b", "-rf", "--all", "a\tb", "a\x7fb"]) {
    test(`rejects ${JSON.stringify(bad)}`, () => {
      assert.equal(agentDeleteInputSchema.safeParse({ agentId: bad, hostId: "h" }).success, false);
      assert.equal(projectDeleteInputSchema.safeParse({ projectId: "p", hostId: bad }).success, false);
    });
  }
  test("accepts ordinary ids and validates output shape", () => {
    assert.equal(agentDeleteInputSchema.safeParse({ agentId: "abc-1", hostId: "h" }).success, true);
    assert.equal(deleteOutputSchema.safeParse({ ok: false, code: "nope", detail: "" }).success, false);
  });
  test("handlers throw on invalid input and run no CLI", async () => {
    await assert.rejects(handleAgentDelete({ agentId: "-x", hostId: "host-1" }, ctx()));
    assert.deepEqual(calls(), []);
  });
});

describe("helpers", () => {
  test("isDeleteIdle: only idle/closed/error", () => {
    assert.equal(isDeleteIdle("idle"), true);
    assert.equal(isDeleteIdle("closed"), true);
    assert.equal(isDeleteIdle("error"), true);
    for (const s of ["running", "initializing", "", "weird"]) assert.equal(isDeleteIdle(s), false);
  });
  test("collectDescendants is leaf-first, handles cycles and missing root", () => {
    const a = (id: string, parentAgentId?: string) => ({ id, status: "idle", parentAgentId });
    const agents = [a("root"), a("c1", "root"), a("g1", "c1"), a("c2", "root"), a("other")];
    const ids = collectDescendants("root", agents).map((x) => x.id);
    assert.equal(ids.at(-1), "root");
    assert.equal(new Set(ids).size, 4);
    assert.ok(ids.indexOf("g1") < ids.indexOf("c1"));
    assert.ok(!ids.includes("other"));
    assert.deepEqual(collectDescendants("nope", agents), []);
    const cyc = [a("x", "y"), a("y", "x")];
    assert.equal(collectDescendants("x", cyc).length, 2);
  });
  test("collectDescendants reads the parent label", () => {
    const agents = [{ id: "p", status: "idle" }, { id: "k", status: "idle", labels: { "paseo.parent-agent-id": "p" } }];
    assert.deepEqual(collectDescendants("p", agents).map((x) => x.id), ["k", "p"]);
  });
});

describe("checkWorktreeDirty (real git)", () => {
  const git = (cwd: string, ...a: string[]) => {
    const r = spawnSync("git", ["-C", cwd, "-c", "user.email=t@t", "-c", "user.name=t", ...a], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
  };
  let repo: string;
  beforeEach(() => {
    repo = join(root, "repo");
    rmSync(repo, { recursive: true, force: true });
    mkdirSync(repo);
    git(repo, "init", "-q");
    writeFileSync(join(repo, "a.txt"), "1");
    git(repo, "add", ".");
    git(repo, "commit", "-qm", "init");
  });
  test("clean", async () => assert.equal(await checkWorktreeDirty(repo), "clean"));
  test("modified tracked file", async () => {
    writeFileSync(join(repo, "a.txt"), "2");
    assert.equal(await checkWorktreeDirty(repo), "dirty");
  });
  test("untracked file", async () => {
    writeFileSync(join(repo, "new.txt"), "x");
    assert.equal(await checkWorktreeDirty(repo), "dirty");
  });
  test("not a repo is clean", async () => assert.equal(await checkWorktreeDirty(cleanDir), "clean"));
  test("missing directory and relative path are unknown", async () => {
    assert.equal(await checkWorktreeDirty(join(root, "does-not-exist")), "unknown");
    assert.equal(await checkWorktreeDirty("relative/path"), "unknown");
  });
});

describe("agent.delete in a workspace with no project", () => {
  // Paseo keeps these from the plugin SDK, so only the CLI and a direct read know them.
  const none = (id: string, workspaceDirectory?: string) => ({ id, projectId: null, workspaceDirectory });
  const chat = (id: string, workspaceId: string, extra: Partial<Agent> = {}): Agent => ({ id, status: "idle", workspaceId, hidden: true, ...extra });
  const seed = (agents: Agent[], extra: Partial<State> = {}) => setState({ agents, projects: [], workspaces: [], ...extra });
  const remove = (agentId: string, context = ctx()) => handleAgentDelete({ agentId, hostId: "host-1" }, context);
  const ids = () => state().agents.map((a) => a.id);
  const refused = async (code: string, result: ReturnType<typeof remove>) => {
    const r = await result;
    assert.equal(r.ok === false && r.code, code);
    assert.deepEqual(destructive(), []);
  };

  test("deletes the last session, then archives its empty workspace, by exact ID on the plugin's own daemon and never forced", async () => {
    seed([chat("a", "w1"), chat("b", "w2")], { workspaces: [none("w1", cleanDir), none("w2", cleanDir)] });
    assert.deepEqual(await remove("a"), { ok: true, deleted: ["a"], keptWorkspaces: 0 });
    assert.deepEqual(ids(), ["b"]);
    assert.deepEqual(state().archived, ["w1"]);
    assert.ok(calls().every((a) => a[0] === "--home" && !a.includes("--host") && !a.includes("--force")));
  });
  for (const archivedAt of [null, "2026-12-11T00:00:00Z"]) {
    test(`another ${archivedAt ? "archived" : "open"} chat keeps the workspace and is not touched`, async () => {
      seed([chat("a", "w1"), chat("b", "w1", { archivedAt, status: archivedAt ? "closed" : "idle" })], { workspaces: [none("w1", cleanDir)] });
      assert.deepEqual(await remove("a"), { ok: true, deleted: ["a"], keptWorkspaces: 0 });
      assert.deepEqual(ids(), ["b"]);
      assert.equal(state().archived, undefined);
    });
  }
  test("an archived or failed chat can be deleted", async () => {
    seed([chat("a", "w1", { status: "closed", archivedAt: "2026-12-11T00:00:00Z", waitingOn: null }), chat("b", "w2", { status: "error" })],
      { workspaces: [none("w1", cleanDir), none("w2", cleanDir)] });
    assert.equal((await remove("a")).ok, true);
    assert.equal((await remove("b")).ok, true);
    assert.deepEqual(ids(), []);
  });
  test("a workspace with files, a busy one, or one Paseo will not archive is kept and counted", async () => {
    const full = join(root, "chat-files");
    mkdirSync(full, { recursive: true });
    writeFileSync(join(full, "notes.md"), "keep");
    for (const extra of [{ workspaces: [none("w1", full)] }, { workspaces: [{ ...none("w1", cleanDir), status: "waiting" }] },
      { workspaces: [none("w1", cleanDir)], failArchive: "w1" }]) {
      seed([chat("a", "w1")], extra);
      assert.deepEqual(await remove("a"), { ok: true, deleted: ["a"], keptWorkspaces: 1 });
      assert.equal(state().archived, undefined);
    }
    assert.ok(existsSync(join(full, "notes.md")));
  });
  test("a chat that arrives in the workspace after the delete keeps it", async () => {
    seed([chat("a", "w1")], { workspaces: [none("w1", cleanDir)] });
    const context = ctx("host-1", { onWorkspaceList() { const s = state(); s.agents.push(chat("late", "w1")); setState(s); } });
    assert.deepEqual(await remove("a", context), { ok: true, deleted: ["a"], keptWorkspaces: 1 });
    assert.deepEqual(ids(), ["late"]);
    assert.equal(state().archived, undefined);
  });
  test("sub-sessions go with their parent across workspaces, in both directions", async () => {
    seed([chat("p", "w1"), { id: "kid", status: "idle", workspaceId: "wp", parentAgentId: "p" }, { id: "other", status: "idle", workspaceId: "wp" }],
      { workspaces: [none("w1", cleanDir), { id: "wp", projectId: "proj", workspaceKind: "local_checkout" }] });
    assert.deepEqual(await remove("p"), { ok: true, deleted: ["kid", "p"], keptWorkspaces: 0 });
    assert.deepEqual(ids(), ["other"]);
    seed([{ id: "p", status: "idle", workspaceId: "wp" }, chat("kid", "w1", { parentAgentId: "p" }), chat("other", "w2")],
      { workspaces: [none("w1", cleanDir), none("w2", cleanDir), { id: "wp", projectId: "proj", workspaceKind: "local_checkout" }] });
    assert.deepEqual(await remove("p"), { ok: true, deleted: ["kid", "p"], keptWorkspaces: 0 });
    assert.deepEqual(ids(), ["other"]);
    assert.deepEqual(state().archived?.sort(), ["w1", "wp"]);
  });
  for (const [name, extra] of Object.entries({
    running: { status: "running" }, "a status nobody knows": { status: "weird" }, "a turn behind an idle status": { activeTurn: { turnId: "t" } },
    "a pending permission": { pendingPermissions: [{ id: "x" }] }, "a permission request": { attentionReason: "permission" }, "background work": { waitingOn: 1 }, "running background work": { backgroundWork: { count: 1 } },
    "no waiting count": { waitingOn: null },
  } satisfies Record<string, Partial<Agent>>)) {
    test(`refuses with ${name}, on the chat or a sub-session of it`, async () => {
      seed([chat("a", "w1", extra)]);
      await refused("agent-running", remove("a"));
      seed([chat("p", "w1"), chat("kid", "w2", { parentAgentId: "p", ...extra })]);
      await refused("agent-running", remove("p"));
      seed([{ id: "p", status: "idle", workspaceId: "wp" }, chat("kid", "w2", { parentAgentId: "p", ...extra })]);
      await refused("agent-running", remove("p"));
    });
  }
  test("the snapshot is read again right before the delete", async () => {
    seed([chat("a", "w1")]);
    let reads = 0;
    const context = ctx("host-1", { onRead() { if (++reads === 2) { const s = state(); s.agents[0].activeTurn = { turnId: "late" }; setState(s); } } });
    await refused("agent-running", remove("a", context));
    assert.equal(reads, 2);
  });
  test("only the family is read in full, again before each delete; other sessions never", async () => {
    seed([chat("p", "w1"), chat("kid", "w2", { parentAgentId: "p" }), chat("x", "w3"), chat("x-kid", "w3", { parentAgentId: "x", activeTurn: { turnId: "t" } })]);
    const reads: string[] = [];
    assert.equal((await remove("p", ctx("host-1", { onRead: (id) => { reads.push(id); } }))).ok, true);
    assert.deepEqual(reads.sort(), ["kid", "kid", "p", "p", "p"]);
    assert.deepEqual(ids(), ["x", "x-kid"]);
  });
  test("a sub-session that joins after the family was read blocks the delete", async () => {
    seed([chat("p", "w1")]);
    let reads = 0;
    const context = ctx("host-1", { onRead() { if (++reads === 2) { const s = state(); s.agents.push(chat("late", "w2", { parentAgentId: "p" })); setState(s); } } });
    // The list before the delete had no such session; the next step must see it before acting on it.
    const r = await remove("p", context);
    assert.equal(ids().includes("late"), true);
    assert.equal(r.ok && r.deleted.includes("late"), false);
  });
  test("refuses another host, a team session, an unreadable session and a failed list", async () => {
    seed([chat("a", "w1")]);
    await refused("other-host", handleAgentDelete({ agentId: "a", hostId: "host-2" }, ctx()));
    seed([chat("a", "w1", { labels: { "atrium.team-id": "t" } })]);
    await refused("cli-failed", remove("a"));
    seed([chat("p", "w1"), chat("kid", "w2", { parentAgentId: "p", labels: { "atrium.team-id": "t" } })]);
    await refused("cli-failed", remove("p"));
    seed([chat("p", "w1"), chat("kid", "w2", { parentAgentId: "p", labels: { "paseo.parent-server-id": "host-2" } })]);
    await refused("cli-failed", remove("p"));
    seed([chat("a", "w1")], { unreadable: ["a"] });
    await refused("agent-running", remove("a"));
    seed([{ id: "a", status: "idle", workspaceId: "wp" }], { failLs: true });
    await refused("cli-failed", remove("a"));
  });
});

describe("agent.delete", () => {
  const seed = (agents: Agent[], extra: Partial<State> = {}) => setState({ agents, projects: [], workspaces: [], ...extra });

  test("other host: refused, no CLI", async () => {
    seed([{ id: "a", status: "idle" }]);
    const r = await handleAgentDelete({ agentId: "a", hostId: "host-2" }, ctx("host-1"));
    assert.deepEqual(r, { ok: false, code: "other-host", detail: (r as { detail: string }).detail });
    assert.deepEqual(calls(), []);
  });
  test("a foreign parent matching a local descendant blocks the entire delete before CLI", async () => {
    const tree = [
      { id: "root", status: "idle" },
      { id: "kid", status: "idle", labels: { "paseo.parent-agent-id": "root", "paseo.parent-server-id": "host-1" } },
      { id: "foreign", status: "idle", labels: { "paseo.parent-agent-id": "kid", "paseo.parent-server-id": "host-2" } },
    ];
    seed(tree);
    const result = await handleAgentDelete({ agentId: "root", hostId: "host-1" }, ctx());
    assert.equal(result.ok, false);
    assert.deepEqual(destructive(), []);
    assert.deepEqual(collectDescendants("root", tree, "host-1").map(a => a.id), ["kid", "root"]);
    assert.deepEqual(state().agents, tree);
  });
  test("no context: fails closed as other-host", async () => {
    const r = await handleAgentDelete({ agentId: "a", hostId: "host-1" });
    assert.equal(r.ok === false && r.code, "other-host");
    assert.deepEqual(calls(), []);
  });
  test("missing PASEO_HOME fails closed with no CLI", async () => {
    delete process.env.PASEO_HOME;
    seed([{ id: "a", status: "idle" }]);
    const r = await handleAgentDelete({ agentId: "a", hostId: "host-1" }, ctx());
    assert.equal(r.ok === false && r.code, "cli-failed");
    assert.deepEqual(calls(), []);
    assert.equal(state().agents.length, 1);
  });
  test("not-found", async () => {
    const r = await handleAgentDelete({ agentId: "ghost", hostId: "host-1" }, ctx());
    assert.equal(r.ok === false && r.code, "not-found");
    assert.deepEqual(destructive(), []);
  });
  test("running agent refused", async () => {
    seed([{ id: "a", status: "running" }]);
    const r = await handleAgentDelete({ agentId: "a", hostId: "host-1" }, ctx());
    assert.equal(r.ok === false && r.code, "agent-running");
    assert.deepEqual(destructive(), []);
  });
  test("background work on the session or a descendant is refused; finished work is not", async () => {
    for (const backgroundWork of [{ count: 1 }, { count: 2, runningCount: 1 }]) {
      for (const agents of [[{ id: "p", status: "idle", backgroundWork }], [{ id: "p", status: "idle" }, { id: "c", status: "idle", parentAgentId: "p", backgroundWork }]]) {
        seed(agents);
        const r = await handleAgentDelete({ agentId: "p", hostId: "host-1" }, ctx());
        assert.equal(r.ok === false && r.code, "agent-running");
        assert.deepEqual(destructive(), []);
      }
    }
    seed([{ id: "p", status: "idle", backgroundWork: { count: 0 } }, { id: "c", status: "idle", parentAgentId: "p", backgroundWork: { count: 1, runningCount: 0 } }]);
    assert.deepEqual(await handleAgentDelete({ agentId: "p", hostId: "host-1" }, ctx()), { ok: true, deleted: ["c", "p"], keptWorkspaces: 0 });
  });
  test("running descendant refused; nothing deleted", async () => {
    seed([{ id: "p", status: "idle" }, { id: "c", status: "running", parentAgentId: "p" }]);
    const r = await handleAgentDelete({ agentId: "p", hostId: "host-1" }, ctx());
    assert.equal(r.ok === false && r.code, "agent-running");
    assert.deepEqual(destructive(), []);
  });
  test("CLI inspect reporting running (daemon list says idle) is refused", async () => {
    seed([{ id: "a", status: "idle" }], { inspectStatus: { a: "running" } });
    const r = await handleAgentDelete({ agentId: "a", hostId: "host-1" }, ctx());
    assert.equal(r.ok === false && r.code, "agent-running");
    assert.deepEqual(destructive(), []);
  });
  test("a session whose last turn failed (error) is deleted with its failed child", async () => {
    seed([{ id: "p", status: "error" }, { id: "c", status: "error", parentAgentId: "p" }]);
    const r = await handleAgentDelete({ agentId: "p", hostId: "host-1" }, ctx());
    assert.deepEqual(r, { ok: true, deleted: ["c", "p"], keptWorkspaces: 0 });
  });
  test("error status with a live turn is still refused", async () => {
    seed([{ id: "a", status: "error", activeTurn: { id: "t" } }]);
    const r = await handleAgentDelete({ agentId: "a", hostId: "host-1" }, ctx());
    assert.equal(r.ok === false && r.code, "agent-running");
    assert.deepEqual(destructive(), []);
  });
  test("success deletes descendants leaf-first and returns ids", async () => {
    seed([
      { id: "root", status: "idle" },
      { id: "kid", status: "closed", parentAgentId: "root" },
      { id: "grand", status: "idle", parentAgentId: "kid" },
      { id: "unrelated", status: "running" },
    ]);
    const r = await handleAgentDelete({ agentId: "root", hostId: "host-1" }, ctx());
    assert.deepEqual(r, { ok: true, deleted: ["grand", "kid", "root"], keptWorkspaces: 0 });
    assert.deepEqual(destructive().map((a) => a.find((x) => ["grand", "kid", "root", "unrelated"].includes(x))), ["grand", "kid", "root"]);
    assert.deepEqual(state().agents.map((a) => a.id), ["unrelated"]);
    assert.ok(calls().every((a) => a[0] === "--home" && a.at(-1) === "--json"));
    assert.equal(deleteOutputSchema.safeParse(r).success, true);
  });
  test("archives the workspaces the delete leaves empty, and only those", async () => {
    seed([
      { id: "root", status: "idle", workspaceId: "w-root" },
      { id: "kid", status: "idle", parentAgentId: "root", workspaceId: "w-kid" },
      { id: "shared", status: "idle", parentAgentId: "root", workspaceId: "w-shared" },
      { id: "neighbour", status: "idle", workspaceId: "w-shared" },
      { id: "old", status: "closed", workspaceId: "w-root", archivedAt: "2026-01-01T00:00:00Z" },
    ], {
      workspaces: [
        { id: "w-root", projectId: "p", workspaceKind: "local_checkout" },
        { id: "w-kid", projectId: "p", workspaceKind: "local_checkout" },
        { id: "w-shared", projectId: "p", workspaceKind: "local_checkout" },
        { id: "w-other", projectId: "p", workspaceKind: "local_checkout" },
      ],
    });
    const r = await handleAgentDelete({ agentId: "root", hostId: "host-1" }, ctx());
    assert.deepEqual(r.ok && { kept: r.keptWorkspaces, archived: state().archived?.sort() }, { kept: 0, archived: ["w-kid", "w-root"] });
    assert.equal(deleteOutputSchema.safeParse(r).success, true);
  });
  test("General delete preserves a workspace containing a different archived conversation, then cleans it when that conversation is deleted", async () => {
    seed([
      { id: "active", status: "idle", workspaceId: "general" },
      { id: "archived", status: "closed", workspaceId: "general", archivedAt: "2026-12-11T00:00:00Z" },
    ], { workspaces: [{ id: "general", projectId: "chats", projectRootPath: "/fixture/.paseo-chat", workspaceKind: "directory" }] });
    const first = await handleAgentDelete({ agentId: "active", hostId: "host-1" }, ctx());
    assert.ok(first.ok);
    assert.equal(state().workspaces.length, 1);
    const last = await handleAgentDelete({ agentId: "archived", hostId: "host-1" }, ctx());
    assert.ok(last.ok);
    assert.deepEqual(state().archived, ["general"]);
    assert.deepEqual(state().agents, []);
  });
  test("General worktree keeps a different archived conversation until its own permanent delete", async () => {
    const projectRootPath = join(root, ".paseo-chat");
    const workspaceDirectory = join(root, "general-linked-worktree");
    mkdirSync(projectRootPath);
    const git = (...args: string[]) => {
      const result = spawnSync("git", ["-C", projectRootPath, "-c", "user.name=Fixture", "-c", "user.email=fixture@invalid", "-c", "commit.gpgsign=false", ...args], {
        encoding: "utf8", env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
      });
      assert.equal(result.status, 0, result.stderr);
    };
    git("init", "-q", "-b", "main");
    git("commit", "--allow-empty", "-qm", "Fixture base");
    git("worktree", "add", "-qb", "fixture/general", workspaceDirectory);
    assert.equal(await checkWorktreeDirty(workspaceDirectory), "clean");
    const archived = { id: "archived", status: "closed", workspaceId: "general", archivedAt: "2026-12-11T00:00:00Z" };
    seed([{ id: "active", status: "idle", workspaceId: "general" }, archived], {
      workspaces: [{ id: "general", projectId: "chats", projectRootPath, workspaceDirectory, workspaceKind: "worktree" }],
    });
    assert.deepEqual(await handleAgentDelete({ agentId: "active", hostId: "host-1" }, ctx()), { ok: true, deleted: ["active"], keptWorkspaces: 0 });
    assert.deepEqual(state().agents, [archived]);
    assert.equal(state().workspaces.length, 1);
    assert.equal(state().archived, undefined);
    assert.deepEqual(await handleAgentDelete({ agentId: "archived", hostId: "host-1" }, ctx()), { ok: true, deleted: ["archived"], keptWorkspaces: 0 });
    assert.deepEqual(state().archived, ["general"]);
  });
  for (const archivedAt of [null, "2026-12-11T00:00:00Z"]) {
    test(`General delete cleans its last ${archivedAt ? "archived" : "active"} conversation and workspace`, async () => {
      seed([{ id: "chat", status: archivedAt ? "closed" : "idle", workspaceId: "general", archivedAt }], {
        workspaces: [{ id: "general", projectId: "chats", projectRootPath: "/fixture/.paseo-chat", workspaceKind: "directory" }],
      });
      assert.deepEqual(await handleAgentDelete({ agentId: "chat", hostId: "host-1" }, ctx()), { ok: true, deleted: ["chat"], keptWorkspaces: 0 });
      assert.deepEqual(state().archived, ["general"]);
      assert.deepEqual(state().agents, []);
    });
  }
  for (const archivedAt of [null, "2026-12-11T00:00:00Z"]) {
    test(`delete keeps General workspace when a new ${archivedAt ? "archived" : "idle"} conversation appears during workspace lookup`, async () => {
      seed([{ id: "chat", status: "idle", workspaceId: "general" }], {
        workspaces: [{ id: "general", projectId: "chats", projectRootPath: "/fixture/.paseo-chat", workspaceKind: "directory" }],
      });
      const late: Agent = { id: "new-chat", status: archivedAt ? "closed" : "idle", workspaceId: "general", archivedAt };
      const context = ctx("host-1", { onWorkspaceList() {
        const s = state();
        assert.equal(s.agents.length, 0, "original session must already be permanently deleted");
        s.agents.push(late);
        setState(s);
      } });
      assert.deepEqual(await handleAgentDelete({ agentId: "chat", hostId: "host-1" }, context), { ok: true, deleted: ["chat"], keptWorkspaces: 1 });
      assert.deepEqual(state().agents, [late]);
      assert.equal(state().workspaces.length, 1);
      assert.equal(state().archived, undefined);
    });
  }
  test("delete keeps the workspace when the final occupancy lookup fails", async () => {
    seed([{ id: "chat", status: "idle", workspaceId: "general" }], {
      workspaces: [{ id: "general", projectId: "chats", projectRootPath: "/fixture/.paseo-chat", workspaceKind: "directory" }],
    });
    let workspacesListed = false;
    const context = ctx("host-1", {
      onWorkspaceList() { workspacesListed = true; },
      onAgentList() { if (workspacesListed) throw new Error("Synthetic late read failure"); },
    });
    assert.deepEqual(await handleAgentDelete({ agentId: "chat", hostId: "host-1" }, context), { ok: true, deleted: ["chat"], keptWorkspaces: 1 });
    assert.equal(state().workspaces.length, 1);
    assert.equal(state().archived, undefined);
  });
  test("keeps an emptied worktree with uncommitted changes; archives a clean one", async () => {
    const repo = (name: string, dirty: boolean) => {
      const dir = join(root, name);
      mkdirSync(dir);
      spawnSync("git", ["-C", dir, "init", "-q"]);
      if (dirty) writeFileSync(join(dir, "f"), "x");
      return dir;
    };
    seed([
      { id: "a", status: "idle", workspaceId: "w-dirty" },
      { id: "b", status: "idle", parentAgentId: "a", workspaceId: "w-clean" },
    ], {
      workspaces: [
        { id: "w-dirty", projectId: "p", workspaceKind: "worktree", workspaceDirectory: repo("wt-dirty", true) },
        { id: "w-clean", projectId: "p", workspaceKind: "worktree", workspaceDirectory: repo("wt-clean", false) },
      ],
    });
    const r = await handleAgentDelete({ agentId: "a", hostId: "host-1" }, ctx());
    assert.deepEqual(r.ok && { kept: r.keptWorkspaces, archived: state().archived }, { kept: 1, archived: ["w-clean"] });
  });
  test("an archive failure after the delete is reported as kept, not as a failed delete", async () => {
    seed([{ id: "a", status: "idle", workspaceId: "w1" }], {
      workspaces: [{ id: "w1", projectId: "p", workspaceKind: "local_checkout" }],
      failArchive: "w1",
    });
    const r = await handleAgentDelete({ agentId: "a", hostId: "host-1" }, ctx());
    assert.deepEqual(r, { ok: true, deleted: ["a"], keptWorkspaces: 1 });
    assert.equal(state().agents.length, 0);
  });
  test("CLI delete failure → cli-failed", async () => {
    seed([{ id: "a", status: "idle" }], { failDelete: "a" });
    const r = await handleAgentDelete({ agentId: "a", hostId: "host-1" }, ctx());
    assert.equal(r.ok === false && r.code, "cli-failed");
    assert.equal(state().agents.length, 1);
  });
  test("partial failure stops at the failing agent", async () => {
    seed([{ id: "p", status: "idle" }, { id: "c", status: "idle", parentAgentId: "p" }], { failDelete: "p" });
    const r = await handleAgentDelete({ agentId: "p", hostId: "host-1" }, ctx());
    assert.equal(r.ok === false && r.code, "cli-failed");
    assert.deepEqual(state().agents.map((a) => a.id), ["p"]);
  });
  test("overlapping delete → in-flight, and lock is released afterwards", async () => {
    seed([{ id: "a", status: "idle" }, { id: "b", status: "idle" }], { delayMs: 300 });
    const first = handleAgentDelete({ agentId: "a", hostId: "host-1" }, ctx());
    await new Promise((r) => setTimeout(r, 100));
    const second = await handleAgentDelete({ agentId: "b", hostId: "host-1" }, ctx());
    assert.equal(second.ok === false && second.code, "in-flight");
    assert.deepEqual(await first, { ok: true, deleted: ["a"], keptWorkspaces: 0 });
    const third = await handleAgentDelete({ agentId: "b", hostId: "host-1" }, ctx());
    assert.deepEqual(third, { ok: true, deleted: ["b"], keptWorkspaces: 0 });
  });
});

describe("project.delete", () => {
  const ws = (id: string, dir: string, extra = {}) => ({ id, projectId: "proj", workspaceDirectory: dir, ...extra });
  const seed = (s: Partial<State>) => setState({ agents: [], projects: ["proj"], workspaces: [ws("w1", cleanDir)], ...s });

  test("other host: refused, no CLI", async () => {
    seed({});
    const r = await handleProjectDelete({ projectId: "proj", hostId: "host-2" }, ctx());
    assert.equal(r.ok === false && r.code, "other-host");
    assert.deepEqual(calls(), []);
  });
  test("project deletion cannot cascade onto an agent linked to another host", async () => {
    seed({ agents: [
      { id: "root", workspaceId: "w1", status: "idle" },
      { id: "remote-child", workspaceId: "outside", status: "idle", labels: { "paseo.parent-agent-id": "root", "paseo.parent-server-id": "host-2" } },
    ] });
    const result = await handleProjectDelete({ projectId: "proj", hostId: "host-1" }, ctx());
    assert.equal(result.ok, false);
    assert.deepEqual(destructive(), []);
  });
  test("missing PASEO_HOME fails closed", async () => {
    delete process.env.PASEO_HOME;
    seed({});
    const r = await handleProjectDelete({ projectId: "proj", hostId: "host-1" }, ctx());
    assert.equal(r.ok === false && r.code, "cli-failed");
    assert.deepEqual(calls(), []);
  });
  test("unknown project → not-found", async () => {
    seed({ projects: [] });
    const r = await handleProjectDelete({ projectId: "proj", hostId: "host-1" }, ctx());
    assert.equal(r.ok === false && r.code, "not-found");
    assert.deepEqual(destructive(), []);
  });
  test("running agent in project workspace refused", async () => {
    seed({ agents: [{ id: "a", status: "running", workspaceId: "w1" }] });
    const r = await handleProjectDelete({ projectId: "proj", hostId: "host-1" }, ctx());
    assert.equal(r.ok === false && r.code, "agent-running");
    assert.deepEqual(destructive(), []);
  });
  test("background work in a project workspace refused", async () => {
    seed({ agents: [{ id: "a", status: "idle", workspaceId: "w1", backgroundWork: { count: 1 } }] });
    const r = await handleProjectDelete({ projectId: "proj", hostId: "host-1" }, ctx());
    assert.equal(r.ok === false && r.code, "agent-running");
    assert.deepEqual(destructive(), []);
  });
  test("busy workspace refused", async () => {
    seed({ workspaces: [ws("w1", cleanDir, { status: "running" })] });
    const r = await handleProjectDelete({ projectId: "proj", hostId: "host-1" }, ctx());
    assert.equal(r.ok === false && r.code, "agent-running");
    assert.deepEqual(destructive(), []);
  });
  test("dirty worktree refused (real git repo)", async () => {
    const repo = join(root, "dirty-repo");
    mkdirSync(repo);
    const g = (...a: string[]) => spawnSync("git", ["-C", repo, "-c", "user.email=t@t", "-c", "user.name=t", ...a]);
    g("init", "-q");
    writeFileSync(join(repo, "f"), "x");
    seed({ workspaces: [ws("w1", repo)] });
    const r = await handleProjectDelete({ projectId: "proj", hostId: "host-1" }, ctx());
    assert.equal(r.ok === false && r.code, "dirty-worktree");
    assert.deepEqual(destructive(), []);
  });
  test("unverifiable workspace folder → cli-failed, nothing deleted", async () => {
    seed({ workspaces: [ws("w1", join(root, "missing-dir"))] });
    const r = await handleProjectDelete({ projectId: "proj", hostId: "host-1" }, ctx());
    assert.equal(r.ok === false && r.code, "cli-failed");
    assert.deepEqual(destructive(), []);
  });
  test("success returns project + workspace ids", async () => {
    seed({ workspaces: [ws("w1", cleanDir), ws("w2", cleanDir)] });
    const r = await handleProjectDelete({ projectId: "proj", hostId: "host-1" }, ctx());
    assert.deepEqual(r, { ok: true, deleted: ["proj", "w1", "w2"] });
    assert.deepEqual(state().projects, []);
    assert.equal(deleteOutputSchema.safeParse(r).success, true);
  });
  test("overlapping project deletes → in-flight", async () => {
    seed({});
    // slow CLI: delayMs only applies to agent delete, so hold the lock via a concurrent agent delete
    setState({ ...state(), agents: [{ id: "a", status: "idle" }], delayMs: 300 });
    const first = handleAgentDelete({ agentId: "a", hostId: "host-1" }, ctx());
    await new Promise((r) => setTimeout(r, 100));
    const second = await handleProjectDelete({ projectId: "proj", hostId: "host-1" }, ctx());
    assert.equal(second.ok === false && second.code, "in-flight");
    await first;
  });
});

describe("pruneDeletedProject and project.delete", () => {
  const file = join(isolatedHome, "atrium", "project-order.json");
  const legacyKey = "/repo/root";
  const stored = () => JSON.parse(readFileSync(file, "utf8"));
  const save = (v: unknown) => { mk(join(isolatedHome, "atrium"), { recursive: true }); writeFileSync(file, JSON.stringify(v)); };
  // Only its own file: with PASEO_HOME set, other test files run in the same home at the same time.
  beforeEach(() => { rmSync(file, { recursive: true, force: true }); });
  after(() => { rmSync(file, { recursive: true, force: true }); });

  test("removes only this host's hidden + order entry; keeps other hosts and legacy root-only keys", async () => {
    save({
      order: [projectOrderKey("h1", "/repo/root"), projectOrderKey("h2", "/repo/root"), legacyKey, projectOrderKey("h1", "/other")],
      nodes: { g: ["k"] },
      hiddenProjects: [{ hostId: "h1", projectId: "p1" }, { hostId: "h2", projectId: "p1" }, { hostId: "h1", projectId: "p2" }],
    });
    await pruneDeletedProject("h1", "p1", "/repo/root");
    const s = stored();
    assert.deepEqual(s.order, [projectOrderKey("h2", "/repo/root"), legacyKey, projectOrderKey("h1", "/other")]);
    assert.deepEqual(s.hiddenProjects, [{ hostId: "h2", projectId: "p1" }, { hostId: "h1", projectId: "p2" }]);
    assert.deepEqual(s.nodes, { g: ["k"] });
  });
  test("without a root path only the hidden entry goes", async () => {
    save({ order: [projectOrderKey("h1", "/r")], nodes: {}, hiddenProjects: [{ hostId: "h1", projectId: "p1" }] });
    await pruneDeletedProject("h1", "p1");
    assert.deepEqual(stored().order, [projectOrderKey("h1", "/r")]);
    assert.deepEqual(stored().hiddenProjects, []);
  });
  test("no-op writes nothing (no file created, existing file untouched)", async () => {
    await pruneDeletedProject("h1", "p1", "/r");
    assert.equal(existsSync(file), false);
    save({ order: ["x"], nodes: {}, hiddenProjects: [] });
    const before = statSync(file).mtimeMs;
    await new Promise((r) => setTimeout(r, 20));
    await pruneDeletedProject("h1", "p1", "/r");
    assert.equal(statSync(file).mtimeMs, before);
  });
  test("an unreadable preference file is not overwritten (rejects)", async () => {
    mk(file, { recursive: true }); // a directory where the file should be
    await assert.rejects(pruneDeletedProject("h1", "p1", "/r"));
  });

  const ws = (id: string) => ({ id, projectId: "proj", workspaceDirectory: cleanDir });
  test("project.delete success prunes that host's entries (path from project ls)", async () => {
    save({ order: [projectOrderKey("host-1", "/the/root"), projectOrderKey("host-2", "/the/root")], nodes: {}, hiddenProjects: [{ hostId: "host-1", projectId: "proj" }, { hostId: "host-2", projectId: "proj" }] });
    setState({ agents: [], projects: ["proj"], projectPath: { proj: "/the/root" }, workspaces: [ws("w1")] });
    const r = await handleProjectDelete({ projectId: "proj", hostId: "host-1" }, ctx());
    assert.deepEqual(r, { ok: true, deleted: ["proj", "w1"] });
    assert.deepEqual(stored().order, [projectOrderKey("host-2", "/the/root")]);
    assert.deepEqual(stored().hiddenProjects, [{ hostId: "host-2", projectId: "proj" }]);
  });
  test("a prune failure does not fail the RPC (CLI delete still happened once)", async () => {
    mk(file, { recursive: true });
    setState({ agents: [], projects: ["proj"], projectPath: { proj: "/the/root" }, workspaces: [ws("w1")] });
    const warn = console.warn; console.warn = () => {};
    try {
      const r = await handleProjectDelete({ projectId: "proj", hostId: "host-1" }, ctx());
      assert.deepEqual(r, { ok: true, deleted: ["proj", "w1"] });
    } finally { console.warn = warn; }
    assert.equal(calls().filter((a) => a.includes("delete")).length, 1);
  });
});


test("hard-delete refuses team ownership hints on the target or real descendants", async () => {
  setState({agents:[{id:"ordinary",status:"idle"},{id:"team-child",status:"idle",parentAgentId:"ordinary",labels:{"atrium.team-id":"team"}}], projects:[], workspaces:[]});
  const result = await handleAgentDelete({hostId:"host-1",agentId:"ordinary"},ctx());
  assert.equal(result.ok,false);
  assert.deepEqual(destructive(),[]);
});
