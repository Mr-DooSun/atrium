import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  JUST_NOW_MS,
  PARENT_LABEL,
  RECENT_WINDOW_MS,
  archivedAge,
  isJustArchived,
  recentArchived,
  type ArchivedCandidate,
} from "../client/recent-archive-logic.ts";

const NOW = Date.parse("2026-12-06T12:00:00.000Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const agent = (id: string, archivedAt: string | null, extra: Partial<ArchivedCandidate> = {}): ArchivedCandidate => ({
  hostId: "h1",
  id,
  title: id,
  archivedAt,
  ...extra,
});

describe("recentArchived", () => {
  test("newest first, at most three, archived ones only", () => {
    const list = recentArchived(
      [agent("a", ago(5 * 60_000)), agent("b", ago(1_000)), agent("live", null), agent("c", ago(60 * 60_000)), agent("d", ago(2 * 60_000))],
      NOW,
    );
    assert.deepEqual(list.map((x) => x.id), ["b", "d", "a"]);
  });

  test("drops sessions archived more than a day ago, and bad dates", () => {
    const list = recentArchived([agent("old", ago(RECENT_WINDOW_MS + 1)), agent("edge", ago(RECENT_WINDOW_MS)), agent("bad", "nope")], NOW);
    assert.deepEqual(list.map((x) => x.id), ["edge"]);
  });

  test("leaves out background and internal helpers", () => {
    const list = recentArchived([agent("bg", ago(1_000), { background: true }), agent("in", ago(1_000), { internal: true }), agent("team", ago(1_000), { labels: { "atrium.team-id": "t1" } }), agent("ok", ago(1_000))], NOW);
    assert.deepEqual(list.map((x) => x.id), ["ok"]);
  });

  test("a sub-agent archived with its parent is folded into the parent's row", () => {
    const list = recentArchived(
      [
        agent("parent", ago(1_000)),
        agent("child", ago(900), { labels: { [PARENT_LABEL]: "parent" } }),
        agent("orphan", ago(2_000), { labels: { [PARENT_LABEL]: "still-open" } }),
        agent("other-host-child", ago(3_000), { hostId: "h2", labels: { [PARENT_LABEL]: "parent" } }),
      ],
      NOW,
    );
    assert.deepEqual(list.map((x) => x.id), ["parent", "orphan", "other-host-child"]);
  });

  test("tells the same id on two hosts apart", () => {
    const list = recentArchived([agent("x", ago(1_000)), agent("x", ago(2_000), { hostId: "h2" })], NOW);
    assert.deepEqual(list.map((x) => x.hostId), ["h1", "h2"]);
  });
});

describe("archivedAge", () => {
  test("just now, minutes, hours", () => {
    assert.deepEqual(archivedAge(ago(10_000), NOW), { key: "archivedJustNow" });
    assert.deepEqual(archivedAge(ago(-5_000), NOW), { key: "archivedJustNow" });
    assert.deepEqual(archivedAge(ago(JUST_NOW_MS), NOW), { key: "archivedMinutesAgo", n: 1 });
    assert.deepEqual(archivedAge(ago(59 * 60_000 + 59_000), NOW), { key: "archivedMinutesAgo", n: 59 });
    assert.deepEqual(archivedAge(ago(3 * 60 * 60_000 + 1), NOW), { key: "archivedHoursAgo", n: 3 });
  });

  test("isJustArchived marks the first minute", () => {
    assert.equal(isJustArchived(ago(JUST_NOW_MS - 1), NOW), true);
    assert.equal(isJustArchived(ago(JUST_NOW_MS), NOW), false);
    assert.equal(isJustArchived("nope", NOW), false);
  });
});

test("repeated restore reloads the same agent and workspace without opening another workspace", async () => {
  const { restoreArchivedSession, WorkspaceRestoreRequired } = await import("../client/restore-archive.ts");
  const calls: string[] = [];
  let matching = true;
  let archivedAt: string | null = ago(1000);
  const agent = {
    workspaceId: "workspace", cwd: "/fixture",
    get archivedAt() { return archivedAt; },
    async refresh() { calls.push("agent refresh"); return { agent: { id: "agent", labels: {}, metadata: {} } }; },
    async reload() { calls.push("agent reload"); archivedAt = null; return { agent: { id: "agent" } }; },
  };
  const client = {
    agents: { ref: () => agent },
    workspaces: {
      ref: () => ({ async refresh() { calls.push("workspace refresh"); return { id: matching ? "workspace" : "different" }; } }),
      async open() { calls.push("open"); },
      async create() { calls.push("create"); },
    },
  } as unknown as Parameters<typeof restoreArchivedSession>[0];
  for (let cycle = 0; cycle < 3; cycle++) {
    archivedAt = ago(1000);
    await restoreArchivedSession(client, "agent");
    assert.equal(archivedAt, null);
    assert.deepEqual(calls, ["agent refresh", "workspace refresh", "agent reload"]);
    calls.length = 0;
  }
  matching = false;
  archivedAt = ago(1000);
  await assert.rejects(restoreArchivedSession(client, "agent"), WorkspaceRestoreRequired);
  assert.deepEqual(calls, ["agent refresh", "workspace refresh"]);
  assert.ok(archivedAt);
});

test("restore refuses raw team agent/workspace metadata and unverifiable workspaces without reloading", async () => {
  const { restoreArchivedSession, TeamRestoreUnavailable, WorkspaceRestoreRequired } = await import("../client/restore-archive.ts");
  let agentMetadata: Record<string, unknown> = {};
  let workspace: Record<string, unknown> | null = { id: "workspace", metadata: {} };
  let mutations = 0;
  const client = {
    agents: {
      ref: () => ({
        workspaceId: "workspace", cwd: "/fixture",
        async refresh() { return { agent: { id: "agent", metadata: agentMetadata, labels: {} } }; },
        async reload() { mutations++; },
      }),
      // Another session shares the archived workspace, so reopening it by cwd is refused.
      async list() { return { entries: [{ agent: { id: "other", workspaceId: "workspace" } }], pageInfo: { hasMore: false } }; },
    },
    workspaces: {
      ref: () => ({ async refresh() { return workspace; } }),
      async open() { mutations++; },
    },
  } as unknown as Parameters<typeof restoreArchivedSession>[0];
  agentMetadata = { "atrium.team.session": {} };
  await assert.rejects(restoreArchivedSession(client, "agent"), TeamRestoreUnavailable);
  agentMetadata = {};
  workspace = { id: "workspace", metadata: { "atrium.team.workspace": {} } };
  await assert.rejects(restoreArchivedSession(client, "agent"), TeamRestoreUnavailable);
  workspace = null;
  await assert.rejects(restoreArchivedSession(client, "agent"), WorkspaceRestoreRequired);
  assert.equal(mutations, 0);
});

test("a missing archived workspace requires exact native recovery, never opening another workspace at the same cwd", async () => {
  const { restoreArchivedSession, WorkspaceRestoreRequired } = await import("../client/restore-archive.ts");
  const mutations: string[] = [];
  const client = {
    agents: {
      ref: () => ({ workspaceId: "archived-workspace", cwd: "/fixture/.paseo-chat",
        async refresh() { return { agent: { id: "agent", labels: {}, metadata: {} } }; },
        async reload() { mutations.push("reload"); } }),
      async list() { return { entries: [], pageInfo: { hasMore: false } }; },
    },
    workspaces: {
      ref: () => ({ async refresh() { return null; } }),
      async open() { mutations.push("open"); return { id: "different-workspace" }; },
      async create() { mutations.push("create"); },
    },
  } as unknown as Parameters<typeof restoreArchivedSession>[0];
  await assert.rejects(restoreArchivedSession(client, "agent"), WorkspaceRestoreRequired);
  assert.deepEqual(mutations, []);
});
