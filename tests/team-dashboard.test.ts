import assert from "node:assert/strict";
import { test } from "node:test";
import { teamGraph, teamMapItems, type GraphNode, type SessionGraphNode } from "../client/team/dashboard-logic.ts";
import { groupMapItems, layoutMap, type MapLayout } from "../client/team/team-map-logic.ts";
import * as graphLogic from "../client/team/dashboard-logic.ts";
import * as status from "../client/team/status.ts";
import { createTeamDraft } from "../shared/team/lifecycle.ts";
import { DEFAULT_TEAM_LIMITS, type TeamRecord, type TeamSession, type TeamMember } from "../shared/team/model.ts";
import type { Palette } from "../client/theme.ts";
import { createReact, findAll, loadClient, plain, typeName } from "./helpers/client-sandbox.ts";

const ai = { providerId: "codex", modelId: "model", thinkingOptionId: null, modeId: null };
const now = "2026-12-09T00:00:00.000Z";
const role = { id: "review", name: "Review", instructions: "Review the change", ai, permissions: { canDelegate: true, canCreateWorktree: false } };
const session = (id: string, status: TeamSession["status"] = "running"): TeamSession => ({
  id, workspaceId: "workspace", agentId: "agent-" + id, status, ai, createdAt: now,
});
const member = (id: string, parentMemberId: string | null = null, status: TeamMember["status"] = "running"): TeamMember => ({
  ...session(id), roleId: role.id, task: "Process assignment " + id, parentMemberId, status,
  ...(status === "queued" ? { agentId: null, workspaceId: null } : {}),
});
const record = (): TeamRecord => ({
  ...createTeamDraft({
    id: "team", hostId: "host", workspaceId: "workspace", projectId: "project", createdAt: now,
    composition: { name: "Product team", goal: "Build the application", plannerAi: ai, leaderAi: ai, leaderInstructions: "Coordinate", limits: { ...DEFAULT_TEAM_LIMITS },
      roles: [role, { ...role, id: "design", name: "Designer" }, { ...role, id: "finished", name: "Done" }] },
  }), status: "active", planner: session("planner", "archived"), leader: session("lead"), previousLeaders: [session("old-lead", "running")],
  members: [member("grandchild", "review-a", "blocked"), member("review-b", null, "queued"),
    member("review-a", null, "archived"), { ...member("done", null, "archived"), roleId: "finished" }],
});
const p: Palette = {
  foreground: "#fff", background: "#111", muted: "#888", idle: "#777", guide: "#555", hover: "#222", panel: "#1a1a1a", pressed: "#333",
  selected: "#444", running: "#0af", warning: "#fa0", danger: "#f00", success: "#0f0", worktrees: [], projects: [],
};

const links = (layout: MapLayout) => layout.edges.map(edge => edge.parentId + ">" + edge.childId).sort();
const ids = (layout: MapLayout) => layout.placements.map(({ node }) => node.id).sort();
/** The team's node graph at scale 1 in each direction. */
const graphs = (team: TeamRecord, expanded: ReadonlySet<string> = new Set()) => {
  const nodes = groupMapItems(teamMapItems(team, teamGraph(team)), expanded);
  return [layoutMap(nodes, "right"), layoutMap(nodes, "down", 358)];
};
const sessionNodes = (nodes: readonly GraphNode[]) => nodes.filter((node): node is SessionGraphNode => node.kind === "session");

test("map draws only recorded logical delegation, retaining ended ancestry as context", () => {
  const team = record();
  const model = teamGraph(team);
  assert.deepEqual(sessionNodes(model.nodes).map(({ entry, parentId, historical }) => [entry.session.id, parentId, historical]), [
    ["lead", null, false], ["grandchild", "review-a", false], ["review-b", "lead", false], ["review-a", "lead", true],
  ]);
  assert.deepEqual(model.waiting.map(({ id }) => id), ["design"]);
  assert.deepEqual(model.other.map(({ session }) => session.id), ["old-lead"]);
  assert.deepEqual(model.history.map(({ session }) => session.id).sort(), ["done", "planner", "review-a"]);
  // Old leaders, planner, unassigned roles and historical ancestors do not inflate status counters.
  assert.deepEqual(model.statusEntries.map(({ session }) => [session.id, session.status]), [
    ["lead", "running"], ["grandchild", "blocked"], ["review-b", "queued"],
  ]);
});

function assertUnclipped(layout: MapLayout) {
  for (const pos of layout.placements) {
    assert.ok(pos.x >= 0 && pos.y >= 0, "no negative placement");
    assert.ok(pos.x + pos.width <= layout.width && pos.y + pos.height <= layout.height, "node fits");
    for (const other of layout.placements.filter(other => other !== pos)) {
      assert.ok(pos.x + pos.width <= other.x || other.x + other.width <= pos.x || pos.y + pos.height <= other.y || other.y + other.height <= pos.y, "nodes cannot overlap");
    }
  }
  for (const segment of layout.edges.flatMap(edge => edge.segments)) {
    assert.ok(segment.x >= 0 && segment.y >= 0 && segment.width > 0 && segment.height > 0);
    assert.ok(segment.x + segment.width <= layout.width && segment.y + segment.height <= layout.height);
  }
}

test("the node graph keeps every recorded delegation edge, ended ancestors included, in both directions", () => {
  for (const layout of graphs(record())) {
    assertUnclipped(layout);
    assert.deepEqual(ids(layout), ["grandchild", "lead", "review-a", "review-b", "waiting:design"]);
    assert.deepEqual(links(layout), ["lead>review-a", "lead>review-b", "lead>waiting:design", "review-a>grandchild"]);
    const parent = layout.placements.find(({ node }) => node.id === "review-a")!;
    const child = layout.placements.find(({ node }) => node.id === "grandchild")!;
    assert.ok(layout.direction === "right" ? parent.x + parent.width < child.x : parent.y + parent.height < child.y);
  }
});

test("current sibling members of one role hang under a role group; ended ancestors and lone members do not", () => {
  const team = record();
  team.members = [
    member("review-1"), member("review-2", null, "idle"), member("review-3", null, "idle"),
    member("sub", "review-1"), { ...member("design-1"), roleId: "design" },
    member("review-old", null, "archived"), member("review-old-child", "review-old"),
  ];
  const model = teamGraph(team);
  const group = model.nodes.find(node => node.kind === "role-group")!;
  assert.equal(model.nodes.filter(node => node.kind === "role-group").length, 1);
  assert.equal(group.parentId, "lead");
  assert.equal(group.role.id, "review");
  assert.deepEqual(group.members.map(({ session }) => session.id), ["review-1", "review-2", "review-3"]);
  // The group only changes the picture: the status counters still count sessions.
  assert.deepEqual(model.statusEntries.map(({ session }) => session.id).sort(), ["design-1", "lead", "review-1", "review-2", "review-3", "review-old-child", "sub"]);
  // The node graph groups the same way, from the members' real parents.
  const id = "group:" + JSON.stringify(["lead", "review"]);
  for (const layout of graphs(team)) {
    assertUnclipped(layout);
    assert.ok(links(layout).includes("lead>" + id));
    // Closed: its members are not drawn; what one of them started hangs from the group.
    assert.ok(!ids(layout).includes("review-2"));
    assert.ok(links(layout).includes(id + ">sub"));
    assert.ok(links(layout).includes("lead>review-old") && links(layout).includes("review-old>review-old-child"));
  }
  for (const layout of graphs(team, new Set([id]))) {
    assertUnclipped(layout);
    assert.ok(links(layout).includes(id + ">review-2"));
    assert.ok(links(layout).includes("review-1>sub"));
  }
});

test("closed teams show no active or unassigned nodes; corruption never invents edges", () => {
  const team = record();
  team.status = "closed";
  team.leader = session("lead", "archived");
  team.previousLeaders = [session("old-lead", "archived")];
  team.members = [member("old", null, "archived")];
  const map = teamGraph(team);
  assert.equal(map.nodes.length, 0);
  assert.equal(map.waiting.length, 0);
  assert.equal(map.statusEntries.length, 0);
  assert.equal(teamMapItems(team, map).length, 0);
  // A broken hierarchy is rejected by the model, but a defensive renderer doesn't hide it.
  team.status = "active";
  team.members = [member("orphan", "missing"), member("cycle-a", "cycle-b"), member("cycle-b", "cycle-a")];
  for (const layout of graphs(team)) {
    // Without a lead, the roles nobody holds stand on their own.
    assert.deepEqual(ids(layout), ["cycle-a", "cycle-b", "orphan", "waiting:design", "waiting:finished"]);
    assert.ok(!links(layout).some(link => link.includes("missing")));
  }
});

function loadMap(t: (key: string, params?: { n: number }) => string = key => key) {
  const { react, mount } = createReact();
  const { TeamMap } = loadClient<typeof import("../client/team/dashboard.tsx")>("client/team/dashboard.tsx", [], {
    react,
    modules: {
      "@getpaseo/plugin/client": { useTranslation: () => ({ t }), useAgents: () => [], useSettings: () => ({ status: "ready", values: { view: "detailed" }, revision: "r", save: async () => true }) },
      "@getpaseo/plugin/client/ui": { Icon: "Icon", ScrollView: "ScrollView" },
      "./dashboard-logic": graphLogic, "./status": status,
      "../provider-icons": { providerMark: () => null }, "./strings": {},
    },
  });
  return { mount, TeamMap };
}
const graphOf = (tree: unknown) => findAll(tree, el => typeName(el) === "NodeGraph")[0]!.props;

test("the detailed map hands the node graph the team's items with labels and role colors, and opens what is pressed", () => {
  const { mount, TeamMap } = loadMap();
  const team = record();
  const selected: unknown[] = [];
  const map = mount(TeamMap, { team, model: teamGraph(team), p, onSelect: (value: unknown) => selected.push(plain(value)) });
  const graph = graphOf(map.tree());
  assert.deepEqual(graph.items.map((item: { id: string; label: string; statusLabel: string }) => [item.id, item.label, item.statusLabel]), [
    ["lead", "leader", "sessionRunning"], ["grandchild", "Review", "sessionBlocked"], ["review-b", "Review", "sessionQueued"],
    ["review-a", "Review", "sessionArchived"], ["waiting:design", "Designer", "waitingRole"],
  ]);
  // The lead is neutral; a role keeps its color wherever it is (the composition's order: review, design, …).
  const colors = graph.items.map((item: { roleColor: string | null }) => item.roleColor);
  assert.equal(colors[0], null);
  assert.equal(colors[1], colors[2]);
  assert.notEqual(colors[4], colors[1]);
  // The other sessions stay outside the graph, as compact cards.
  assert.deepEqual(findAll(map.tree(), el => typeName(el) === "NodeCard").map(el => el.props.entry.session.id), ["old-lead"]);
  const node = (id: string) => ({ kind: "item", id, parentId: null, item: graph.items.find((item: { id: string }) => item.id === id) });
  graph.onOpen(node("review-b"));
  graph.onOpen(node("waiting:design"));
  graph.onOpen({ kind: "group", id: "g", parentId: "lead", groupKey: "review", members: [], expanded: false, subagents: 0 });
  assert.deepEqual(selected, [{ kind: "session", id: "review-b" }, { kind: "role", id: "design" }, { kind: "role", id: "review" }]);
});

test("the node graph marks what the details show: a session, a role's group, a closed group holding the session, an unheld role", () => {
  const { mount, TeamMap } = loadMap();
  const team = record();
  team.members = [member("r1"), member("r2"), { ...member("d1"), roleId: "design" }];
  const model = teamGraph(team);
  const props = { team, model, p, onSelect() {} };
  const items = graphOf(mount(TeamMap, props).tree()).items;
  const groupNode = (expanded: boolean) => ({ kind: "group", id: "g", parentId: "lead", groupKey: "review", expanded, subagents: 0,
    members: items.filter((item: { id: string }) => item.id.startsWith("r")) });
  const itemNode = (id: string) => ({ kind: "item", id, parentId: null, item: items.find((item: { id: string }) => item.id === id) });
  const marked = (selection: unknown) => {
    const isSelected = graphOf(mount(TeamMap, { ...props, selected: selection } as never).tree()).isSelected;
    return [itemNode("r1"), itemNode("d1"), groupNode(false), groupNode(true)].map(isSelected);
  };
  assert.deepEqual(marked({ kind: "session", id: "r1" }), [true, false, true, false]);
  assert.deepEqual(marked({ kind: "role", id: "review" }), [false, false, true, true]);
  assert.deepEqual(marked({ kind: "session", id: "d1" }), [false, true, false, false]);
  assert.deepEqual(marked(null), [false, false, false, false]);
  team.members = [member("r1")];
  const waiting = graphOf(mount(TeamMap, { team, model: teamGraph(team), p, onSelect() {}, selected: { kind: "role", id: "design" } } as never).tree());
  const unheld = waiting.items.find((item: { id: string }) => item.id === "waiting:design");
  assert.equal(waiting.isSelected({ kind: "item", id: unheld.id, parentId: "lead", item: unheld }), true);
});

test("a live session's running subagents become a count on its node, never for an ended ancestor", () => {
  const { mount, TeamMap } = loadMap();
  const team = record();
  const summary = (n: number) => ({ parentId: "x", running: [], runningTotal: n, failed: [], done: null });
  const map = mount(TeamMap, { team, model: teamGraph(team), p, onSelect() {},
    subagents: (s: TeamSession | TeamMember) => s.id === "lead" ? summary(3) : s.id === "review-a" ? summary(2) : null });
  const counts = Object.fromEntries(graphOf(map.tree()).items.map((item: { id: string; subagents?: number }) => [item.id, item.subagents ?? 0]));
  assert.deepEqual(counts, { lead: 3, grandchild: 0, "review-b": 0, "review-a": 0, "waiting:design": 0 });
});

test("the lead's map card uses its height like a member's: the team goal under its status (QA-2-02)", () => {
  const { react, mount } = createReact();
  const { NodeCard } = loadClient<any>("client/team/dashboard.tsx", ["NodeCard"], {
    react,
    modules: {
      "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string) => key }), useAgents: () => [], useSettings: () => ({ status: "loading" }) },
      "@getpaseo/plugin/client/ui": { Icon: "Icon", ScrollView: "ScrollView" },
      "./dashboard-logic": graphLogic, "./status": status,
      "../provider-icons": { providerMark: () => null }, "./strings": {},
    },
  });
  const team = record();
  const lead = sessionNodes(teamGraph(team).nodes).find(node => node.entry.kind === "leader")!;
  const texts = (compact: boolean) => findAll(mount(NodeCard, { team, entry: lead.entry, p, compact, onPress() {} }).tree(),
    el => el.props.numberOfLines === 2).map(el => el.props.children);
  assert.deepEqual(plain(texts(false)), [team.composition.goal]);
  // One-row compact cards keep to title and status.
  assert.deepEqual(plain(texts(true)), []);
});
