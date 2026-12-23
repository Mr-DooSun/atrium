import { applySubagentEvent, type SubagentEvent } from "../client/subagent-rows-logic";
import assert from "node:assert/strict";
import { test } from "node:test";
import { autoAgentSnapshot, autoWorkCandidates, autoWorkKey, detectAutoTeams } from "../client/team/auto-team-logic";
import { summarizeAutoCard } from "../client/team/directory-logic";
import type { SubagentSummary } from "../shared/subagents/rpc";
import * as autoLogic from "../client/team/auto-team-logic";
import { createReact, loadClient, plain } from "./helpers/client-sandbox";

type Snapshot = Parameters<typeof autoAgentSnapshot>[0];
const agent = (id: string, parent: string | null = null, fields: Partial<Snapshot> = {}) => autoAgentSnapshot({
  hostId: "host", id, workspaceId: "workspace", title: "Title " + id, status: "idle", updatedAt: "2026-12-13T00:00:00Z",
  labels: {}, metadata: {}, background: false, backgroundWork: { count: 0 }, attentionReason: null,
  parentAgent: parent ? { hostId: "host", id: parent } : null, parentAgentId: parent, ...fields,
});
const root = agent("root");
const child = agent("one", "root");
const detect = (...agents: ReturnType<typeof agent>[]) => detectAutoTeams(agents, new Map(), "host");

test("a visible child creates a team even at rest, but unlabelled peers and ordinary running turns do not", () => {
  assert.deepEqual(detect(root, agent("peer", null, { labels: { role: "reviewer" }, status: "running" })), []);
  const teams = detect(child, root);
  assert.equal(teams.length, 1);
  assert.equal(teams[0]!.leader.id, "root");
  assert.equal(teams[0]!.members[0]!.role, "Title one");
  assert.equal(summarizeAutoCard(teams[0]!).activity, "idle");
});

test("an idle child keeps the team visible until the session closes, even before archival", () => {
  assert.equal(detect(root, child).length, 1);
  const closed = agent("one", "root", { status: "closed" });
  assert.deepEqual(detect(root, closed), []);
  assert.deepEqual(detect(root, closed, agent("two", "root"))[0]!.members.map(m => m.id), ["two"]);
});

test("a closed root cannot lead even with a live child and background work", () => {
  const closed = agent("root", null, { status: "closed", backgroundWork: { count: 1 } });
  assert.deepEqual(detect(closed, child), []);
});

test("a closed intermediate session cuts off its entire branch without promoting descendants", () => {
  const branch = [agent("middle", "root", { status: "closed" }),
    agent("deep", "middle", { status: "running" }), agent("leaf", "deep")];
  assert.deepEqual(detect(root, ...branch), []);
  assert.deepEqual(detect(root, child, ...branch)[0]!.members.map(m => m.id), ["one"]);
});

test("three direct children and nested sessions keep their parent, depth and role across workspaces", () => {
  const teams = detect(root, agent("deep", "grandchild"), agent("grandchild", "two"), child,
    agent("two", "root", { labels: { role: " Review " }, workspaceId: "elsewhere", status: "running" }),
    agent("three", "root", { status: "error" }));
  assert.equal(teams.length, 1);
  const team = teams[0]!;
  assert.deepEqual(team.members.map(m => [m.id, m.depth, m.parentId]), [
    ["one", 1, "root"], ["two", 1, "root"], ["three", 1, "root"], ["grandchild", 2, "two"], ["deep", 3, "grandchild"],
  ]);
  assert.equal(team.members[1]!.role, "Review");
  const { card, activity, failures } = summarizeAutoCard(team);
  assert.deepEqual(card.dots, ["error", "running", "idle", "idle", "idle", "idle"]);
  assert.equal(activity, "working");
  assert.equal(failures, 1);
  assert.equal(card.progress, null);
  assert.equal(card.recent, null);
});

test("hidden, archived, and Atrium-owned sessions cannot lead, join or bridge a team", () => {
  const excluded: Partial<Snapshot>[] = [{ archivedAt: "2026-12-14" }, { background: true }, { labels: { "atrium.team.session": "" } },
    { labels: { "atrium.team-session-id": "s" } }, { metadata: { "atrium.team.session": {} } }];
  for (const fields of excluded) {
    assert.deepEqual(detect(root, agent("one", "root", fields), agent("two", "one")), []);
    assert.deepEqual(detect(agent("root", null, fields), child), []);
  }
  assert.deepEqual(detect(agent("one", null, { parentAgentId: "absent" }), agent("two", "one")), []);
  assert.deepEqual(detect(agent("one", "two"), agent("two", "one")), []);
});

test("identical ids on different hosts cannot connect, even with a foreign parent ref", () => {
  const remote = agent("root", null, { hostId: "remote" });
  assert.deepEqual(detect(remote, child), []);
  assert.deepEqual(detect(root, remote, agent("two", "root", { hostId: "remote" })), []);
  const teams = detect(root, remote, child, agent("one", "root", { hostId: "remote", parentAgent: { hostId: "remote", id: "root" } }));
  assert.equal(new Set(teams.map(team => team.id)).size, 2);
  for (const team of teams) assert.deepEqual(team.members.map(member => member.hostId), [team.leader.hostId]);
});

test("directory queries only selected hosts and never assigns local subagent work to a remote namesake", () => {
  const sessions = ["host", "remote"].flatMap(hostId => ["root", "child"].map(id => ({
    hostId, id, workspaceId: "shared", title: id, status: "idle", updatedAt: "2026-12-13T00:00:00Z",
    labels: {}, metadata: {}, background: false, backgroundWork: { count: 0 }, attentionReason: null,
    parentAgent: id === "child" ? { hostId, id: "root" } : null, parentAgentId: id === "child" ? "root" : null,
  })));
  const live = new Set(["root", "child"]);
  const { useDirectoryAutoTeams } = loadClient<typeof import("../client/team/use-auto-teams")>("client/team/use-auto-teams.ts", [], {
    modules: {
      "@getpaseo/plugin/client": { useAgents: ({ hosts, groupBy }: { hosts: string[]; groupBy: (a: typeof sessions[number]) => string }) =>
        sessions.filter(a => hosts.includes(a.hostId)).map(a => ({ key: groupBy(a) })) },
      "../host-attention-feed": { useHostAttentionStates: () => new Map([["remote", { status: "ready", ids: live,
        agents: new Map([["child", { requests: ["pending"], reply: false, finished: false }]]) }]]) },
      "./directory-subagents": { useRemoteSubagents: () => () => new Map() },
      "../subagent-feed": { useExistingSubagents: () => new Map([["root", { runningTotal: 2 }]]) },
      "./auto-team-logic": autoLogic,
      "./background-work": { useShownBackgroundCounts: () => new Map() },
    },
  });
  const teams = (...hosts: string[]) => plain(useDirectoryAutoTeams(hosts, "host").teams.map(team =>
    [team.leader.hostId, team.leader.subagentCount, team.members[0]?.hostId]));
  assert.deepEqual(plain(useDirectoryAutoTeams(["host", "remote"], "host").teams.map(team =>
    [team.leader.hostId, team.members[0].status])), [["host", "idle"], ["remote", "blocked"]]);
  const own = ["host", 2, "host"];
  const remote = ["remote", 0, "remote"];
  assert.deepEqual(teams("host", "remote"), [own, remote]);
  assert.deepEqual(teams("host"), [own]);
  assert.deepEqual(teams("remote"), [remote]);
  assert.deepEqual(teams(), []);
  live.delete("child");
  assert.deepEqual(teams("host", "remote"), [own], "a stale child must not keep the remote auto-team visible");
  live.add("child");
  assert.deepEqual(teams("host", "remote"), [own, remote]);
});

test("solo provider work uses only live own-host summaries and disappears on completion", () => {
  const summary: SubagentSummary = { parentId: "root", runningTotal: 8, running: [], failed: [], done: null };
  const summaries = new Map([["root", summary]]);
  const team = detectAutoTeams([root], summaries, "host")[0]!;
  assert.equal(team.leader.subagentCount, 8);
  assert.equal(summarizeAutoCard(team).activity, "working");
  assert.equal(summarizeAutoCard(team).card.memberCount, 1);
  assert.deepEqual(detectAutoTeams([root], summaries, "other"), []);
  assert.deepEqual(detectAutoTeams([root], summaries, null), []);
  summaries.set("root", { ...summary, runningTotal: 0, done: { completed: 8, failed: 0, lastAt: "now" } });
  assert.deepEqual(detectAutoTeams([root], summaries, "host"), []);
});

test("background work alone qualifies an idle root only while the count is positive", () => {
  const solo = (count: number) => detect(agent("root", null, { backgroundWork: { count } }));
  assert.equal(solo(2)[0]!.leader.backgroundCount, 2);
  assert.equal(summarizeAutoCard(solo(1)[0]!).activity, "working");
  for (const count of [0, -1, 1.5]) assert.deepEqual(solo(count), []);
});

test("a lone session counts only the shells and monitors its background list confirmed (not heartbeats)", () => {
  const solo = agent("root", null, { backgroundWork: { count: 1 } })!;
  const work = (count?: number) => new Map(count === undefined ? [] : [[autoWorkKey(solo), count]]);
  assert.deepEqual(autoWorkCandidates([solo, root, null]).map(a => a.id), ["root"]);
  // Only a heartbeat: the snapshot counts it, the list shows no shell or monitor.
  assert.deepEqual(detectAutoTeams([solo], new Map(), "host", work(0)), []);
  // Not answered yet: not shown rather than shown and taken back.
  assert.deepEqual(detectAutoTeams([solo], new Map(), "host", work()), []);
  const team = detectAutoTeams([solo], new Map(), "host", work(1))[0]!;
  assert.equal(team.leader.backgroundCount, 1);
  assert.equal(summarizeAutoCard(team).activity, "working");
  // Never more than the snapshot says, while one of them lags behind the other.
  assert.equal(detectAutoTeams([solo], new Map(), "host", work(3))[0]!.leader.backgroundCount, 1);
});

test("a team with children shows only confirmed shells and monitors, and stays a team without them", () => {
  const leader = agent("root", null, { backgroundWork: { count: 2 } })!;
  const team = detectAutoTeams([leader, child], new Map(), "host", new Map([[autoWorkKey(leader), 0]]))[0]!;
  assert.equal(team.leader.backgroundCount, 0);
  assert.equal(team.members.length, 1);
});

test("remote provider work follows the live installation even when its host ID stays the same", () => {
  const { react, mount } = createReact({ runEffects: true });
  const callbacks: Array<(event: SubagentEvent) => void> = [];
  let released = 0;
  const installation = () => ({
    observeSubagents(receive: (event: SubagentEvent) => void) {
      callbacks.push(receive);
      return { ready: Promise.resolve(), async release() { released++; } };
    },
  });
  let remote = installation();
  const { useRemoteSubagents } = loadClient<typeof import("../client/team/directory-subagents")>("client/team/directory-subagents.ts", [], {
    react, modules: {
      "@getpaseo/plugin/client": { useSettings: () => ({ status: "ready" }) },
      "../../shared/sidebar/settings-logic": { sidebarFeatures: () => ({ showSubagents: true }) },
      "../subagent-rows-logic": { applySubagentEvent },
      "./host-routes": { getTeamRoute: (id: string) => id === "B" ? remote : null, useTeamHosts: () => [] },
      "./direct-subagents": { observeDirectSubagents: () => assert.fail("a host with Atrium uses its own stream") },
    },
  });
  const read = mount((ids: string[]) => useRemoteSubagents(ids, "A")("B").get("root")?.runningTotal, ["A", "B"]);
  const event: SubagentEvent = { type: "snapshot", summaries: [{ parentId: "root", running: [], runningTotal: 1, failed: [], done: null }] };
  callbacks[0](event);
  assert.equal(read.tree(), 1);
  remote = installation();
  read.update(["A", "B"]);
  callbacks[0](event);
  assert.equal(read.tree(), undefined);
  callbacks[1](event);
  assert.equal(read.tree(), 1);
  read.update(["A"]);
  assert.equal(read.tree(), undefined);
  assert.equal(released, 2);
});
