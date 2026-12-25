// One map per project in the Agent Teams list (client/team/project-map-logic.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { projectMapItems, projectMapTeamOf, providerCounts, providerFamily } from "../client/team/project-map-logic.ts";
import { groupMapItems, layoutMap } from "../client/team/team-map-logic.ts";
import { createTeamDraft } from "../shared/team/lifecycle.ts";
import { DEFAULT_TEAM_LIMITS, type TeamMember, type TeamRecord, type TeamSession } from "../shared/team/model.ts";
import type { SubagentSummary } from "../shared/subagents/rpc.ts";
import type { AutoSession, AutoTeam } from "../client/team/auto-team-logic.ts";

const ai = { providerId: "codex", modelId: "model", thinkingOptionId: null, modeId: null };
const now = "2026-12-15T00:00:00.000Z";
const role = { id: "review", name: "Review", instructions: "Review", ai, permissions: { canDelegate: false, canCreateWorktree: false } };
const session = (id: string, status: TeamSession["status"] = "running"): TeamSession => ({ id, workspaceId: "w", agentId: "agent-" + id, status, ai, createdAt: now });
const member = (id: string): TeamMember => ({ ...session(id), roleId: role.id, task: "task " + id, parentMemberId: null });
const team = (id: string, members: TeamMember[]): TeamRecord => ({
  ...createTeamDraft({ id, hostId: "host", workspaceId: "w", projectId: "project", createdAt: now,
    composition: { name: id, goal: "goal", plannerAi: ai, leaderAi: ai, leaderInstructions: "lead", limits: { ...DEFAULT_TEAM_LIMITS }, roles: [role] } }),
  status: "active", leader: session("lead"), members,
});
const auto = (id: string): AutoTeam => {
  const base = { hostId: "host", workspaceId: "w", title: "", role: "", status: "running", background: false, backgroundCount: 0, updatedAt: now, subagentCount: 0 };
  const leader = { ...base, id: "root", parentId: null, depth: 0, title: "Auto lead" } as unknown as AutoSession;
  const child = { ...base, id: "child", parentId: "root", depth: 1, role: "helper" } as unknown as AutoSession;
  return { id, leader, members: [child] };
};
const words = { teamName: ({ name }: { name: string }) => "team " + name, role: "role", waiting: "waiting", status: (s: string) => s };

test("every team of a project is its own tree on one map, labeled by team name, ids kept apart", () => {
  // Both teams hold sessions with the same ids ("lead", "a"): they must not merge.
  const items = projectMapItems([{ team: team("alpha", [member("a")]), name: "Alpha" }, { team: team("beta", [member("a"), member("b")]), name: "Beta" }],
    [{ auto: auto("auto-1"), name: "Auto" }], ["red", "blue"], words);
  assert.equal(new Set(items.map(item => item.id)).size, items.length, "no id collides");
  const roots = items.filter(item => item.parentId === null);
  assert.deepEqual(roots.map(item => item.label), ["team Alpha", "team Beta", "team Auto"]);
  for (const item of items) {
    if (item.parentId === null) continue;
    const parent = items.find(candidate => candidate.id === item.parentId);
    assert.ok(parent, "every parent is on the map");
    assert.deepEqual(parent!.team, item.team, "a node hangs from its own team");
  }
  // Two Beta reviewers group into one "×2" node; the Alpha reviewer stays alone.
  const nodes = groupMapItems(items);
  const groups = nodes.filter(node => node.kind === "group");
  assert.equal(groups.length, 1);
  assert.deepEqual(projectMapTeamOf(groups[0] as never), { kind: "team", id: "beta" });
  // The layout stacks the trees.
  const layout = layoutMap(nodes, "right");
  assert.equal(layout.placements.length, nodes.length);
});

test("a pressed node opens its own team; roles keep their team's color", () => {
  const items = projectMapItems([{ team: team("alpha", [member("a")]), name: "Alpha" }], [], ["red", "blue"], words);
  const reviewer = items.find(item => item.label === "Review")!;
  assert.equal(reviewer.roleColor, "red");
  assert.deepEqual(projectMapTeamOf({ kind: "item", item: reviewer }), { kind: "team", id: "alpha" });
  assert.equal(items.find(item => item.parentId === null)!.roleColor, null, "a lead draws the neutral color");
  assert.deepEqual(projectMapItems([], [], [], words), []);
});

test("running subagents are nodes of their own under their session, apart from sessions", () => {
  const row = (id: string, label: string) => ({ id, label, type: "general-purpose" });
  const summary = (parentId: string, rows: ReturnType<typeof row>[], runningTotal = rows.length) =>
    ({ parentId, running: rows, runningTotal, failed: [], done: null }) as unknown as SubagentSummary;
  const seen: string[] = [];
  const items = projectMapItems([{ team: team("alpha", [member("a"), member("b")]), name: "Alpha" }], [{ auto: auto("auto-1"), name: "Auto" }], ["red"],
    { ...words, subagent: "subagent", moreSubagents: n => "more " + n }, [], ({ hostId, id }) => {
      seen.push(hostId);
      return id === "agent-lead" ? summary(id, [row("1", "general-purpose · find it")], 3) : id === "child" ? summary(id, [row("1", "look")]) : null;
    });
  const subs = items.filter(item => item.subagent);
  assert.deepEqual(subs.map(item => item.label), ["find it", "more 2", "look"]);
  assert.equal(subs[0]!.statusLabel, "subagent · running");
  const parentOf = (item: (typeof items)[number]) => items.find(candidate => candidate.id === item.parentId)!;
  assert.deepEqual(subs.map(item => parentOf(item).label), ["team Alpha", "team Alpha", "helper"]);
  assert.deepEqual(subs.map(item => item.team), subs.map(item => parentOf(item).team));
  assert.equal(new Set(items.map(item => item.id)).size, items.length);
  assert.ok(items.every(item => !item.subagents), "not counted a second time beside the node");
  assert.ok(seen.every(hostId => hostId === "host"));
  // Not sessions: they add nothing to the provider counts.
  assert.deepEqual(providerCounts(items), [{ provider: "codex", n: 3 }]);
  // Members come first: a lead's subagents stand below them.
  const under = items.filter(item => item.parentId === items[0]!.id).map(item => !!item.subagent);
  assert.deepEqual(under, [false, false, true, true]);
  // A member that starts one keeps its place in the column.
  const ys = (extra: boolean) => {
    const list = projectMapItems([{ team: team("alpha", [{ ...member("a"), roleId: "x" }, member("b")]), name: "Alpha" }], [], ["red"], words, [],
      ({ id }) => extra && id === "agent-b" ? summary(id, [row("1", "look")]) : null);
    return layoutMap(groupMapItems(list), "right").placements.filter(p => p.depth === 1).sort((p, q) => p.y - q.y).map(p => p.node.id);
  };
  assert.deepEqual(ys(true), ys(false));
});

test("nodes carry their provider, and a project counts its live sessions per provider family", () => {
  const withProvider = (id: string) => ({ ...auto(id), leader: { ...auto(id).leader, provider: "claude-pb1" } as AutoSession });
  const items = projectMapItems([{ team: team("alpha", [member("a")]), name: "Alpha" }], [{ auto: withProvider("auto-1"), name: "Auto" }], ["red"], words);
  assert.deepEqual(items.map(item => item.provider ?? null), ["codex", "codex", "claude-pb1", null]);
  assert.equal(providerFamily("claude-pb1"), "claude");
  assert.equal(providerFamily("my-custom"), "my-custom", "an unknown profile keeps its whole name");
  // Roles nobody holds and ended ancestors are not running anywhere.
  assert.deepEqual(providerCounts([...items, { provider: "codex", waiting: true }, { provider: "claude", historical: true }]),
    [{ provider: "codex", n: 2 }, { provider: "claude", n: 1 }]);
});
