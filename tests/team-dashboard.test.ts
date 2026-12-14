import assert from "node:assert/strict";
import { test } from "node:test";
import { graphLayout, teamGraph, type GraphLayout, type GraphNode, type SessionGraphNode } from "../client/team/dashboard-logic.ts";
import * as graphLogic from "../client/team/dashboard-logic.ts";
import * as status from "../client/team/status.ts";
import * as sidebarLogic from "../client/team/sidebar-logic.ts";
import * as subagentLogic from "../client/subagent-rows-logic.ts";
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

const links = (layout: GraphLayout) => [...new Set(layout.strokes.map(edge => edge.parentId + ">" + edge.childId))].sort();
const ids = (layout: GraphLayout) => layout.placements.map(({ node }) => node.id).sort();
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

function assertUnclipped(layout: GraphLayout) {
  for (const pos of layout.placements) {
    assert.ok(pos.x >= 0 && pos.y >= 0, "no negative placement");
    assert.ok(pos.x + pos.width <= layout.width && pos.y + pos.height <= layout.height, "card fits");
    for (const other of layout.placements.filter(other => other !== pos)) {
      assert.ok(pos.x + pos.width <= other.x || other.x + other.width <= pos.x || pos.y + pos.height <= other.y || other.y + other.height <= pos.y, "cards cannot overlap");
    }
  }
  for (const stroke of layout.strokes) {
    assert.ok(stroke.x >= 0 && stroke.y >= 0 && stroke.width > 0 && stroke.height > 0);
    assert.ok(stroke.x + stroke.width <= layout.width && stroke.y + stroke.height <= layout.height);
  }
}

test("wide tree and narrow rail preserve every delegation edge with nonintersecting cards", () => {
  const model = teamGraph(record());
  const branch = graphLayout(model.nodes, 700);
  const rail = graphLayout(model.nodes, 250);
  assert.equal(branch.mode, "branch");
  assert.equal(rail.mode, "rail");
  for (const layout of [branch, rail]) {
    assertUnclipped(layout);
    assert.deepEqual(ids(layout), ["grandchild", "lead", "review-a", "review-b"]);
    assert.deepEqual(links(layout), ["lead>review-a", "lead>review-b", "review-a>grandchild"]);
    const parent = layout.placements.find(({ node }) => node.id === "review-a")!;
    const child = layout.placements.find(({ node }) => node.id === "grandchild")!;
    assert.ok(parent.y + parent.height < child.y);
  }
});

test("sparse wide maps use a compact left-to-right flow with larger readable cards", () => {
  const team = record();
  team.members = [member("review-a"), { ...member("review-b"), roleId: "design" }];
  const flow = graphLayout(teamGraph(team).nodes, 1024);
  assert.equal(flow.mode, "flow");
  assertUnclipped(flow);
  assert.deepEqual(links(flow), ["lead>review-a", "lead>review-b"]);
  const lead = flow.placements.find(({ node }) => node.kind === "session" && node.entry.kind === "leader")!;
  const children = flow.placements.filter(({ node }) => node.kind === "session" && node.entry.kind === "member");
  assert.ok(children.every(child => child.x > lead.x + lead.width && child.width >= 220));
  assert.ok(children[0]!.y < lead.y && children[1]!.y > lead.y);
});

test("very wide rosters gracefully fall back without horizontal clipping; deep chains remain navigable", () => {
  const team = record();
  team.members = Array.from({ length: 20 }, (_, index) => member(String(index)));
  const flat = graphLayout(teamGraph(team).nodes, 720);
  assert.equal(flat.mode, "rail");
  assert.equal(flat.width, 720);
  // Twenty members of one role: the lead, their role group card and the twenty sessions.
  assert.equal(flat.placements.length, 22);
  assert.equal(links(flat).length, 21);
  assertUnclipped(flat);
  team.members = Array.from({ length: 30 }, (_, index) => member(String(index), index === 0 ? null : String(index - 1)));
  const deep = graphLayout(teamGraph(team).nodes, 240);
  assert.equal(deep.mode, "rail");
  assert.ok(deep.width > 240);
  assert.equal(deep.placements.length, 31);
  assert.equal(links(deep).length, 30);
  assertUnclipped(deep);
});

test("current sibling members of one role hang under a role group card; ended ancestors and lone members do not", () => {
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
  const parents = Object.fromEntries(model.nodes.map(node => [node.id, node.parentId]));
  assert.equal(parents["review-1"], group.id);
  assert.equal(parents["review-3"], group.id);
  // A member's own sub-member stays under that member; the ended ancestor keeps its own edge.
  assert.equal(parents["sub"], "review-1");
  assert.equal(parents["review-old"], "lead");
  assert.equal(parents["design-1"], "lead");
  // The group only changes the picture: the status counters still count sessions.
  assert.deepEqual(model.statusEntries.map(({ session }) => session.id).sort(), ["design-1", "lead", "review-1", "review-2", "review-3", "review-old-child", "sub"]);
  for (const width of [1200, 300]) {
    const layout = graphLayout(model.nodes, width);
    assertUnclipped(layout);
    assert.ok(links(layout).includes("lead>" + group.id));
    assert.ok(links(layout).includes(group.id + ">review-2"));
    assert.ok(!links(layout).includes("lead>review-2"));
    const card = layout.placements.find(({ node }) => node.id === group.id)!;
    const sessionCard = layout.placements.find(({ node }) => node.id === "review-2")!;
    assert.ok(card.y + card.height < sessionCard.y);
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
  assert.equal(graphLayout(map.nodes, 140).height, 0);
  // A broken hierarchy is rejected by the model, but a defensive renderer doesn't hide it.
  team.status = "active";
  team.members = [member("orphan", "missing"), member("cycle-a", "cycle-b"), member("cycle-b", "cycle-a")];
  const layout = graphLayout(teamGraph(team).nodes, 300);
  assertUnclipped(layout);
  assert.deepEqual(ids(layout), ["cycle-a", "cycle-b", "orphan"]);
  assert.ok(!links(layout).some(link => link.includes("missing")));
});

test("map measures container width, renders live nodes, and opens exact selection; narrow deep graph is scrollable", () => {
  const { react, mount } = createReact();
  const { TeamMap } = loadClient<typeof import("../client/team/dashboard.tsx")>("client/team/dashboard.tsx", [], {
    react,
    modules: {
      "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string) => key }), useAgents: () => [], useSettings: () => ({ status: "ready", values: { view: "detailed" }, revision: "r", save: async () => true }) },
      "@getpaseo/plugin/client/ui": { Icon: "Icon", ScrollView: "ScrollView" },
      "./dashboard-logic": graphLogic, "./status": status,
      "../provider-icons": { providerMark: () => null }, "./strings": {},
    },
  });
  const team = record();
  const selected: unknown[] = [];
  const props = { team, model: teamGraph(team), p, onSelect: (value: unknown) => selected.push(plain(value)) };
  const map = mount(TeamMap, props);
  const resize = (width: number) => findAll(map.tree(), el => typeName(el) === "View" && !!el.props.onLayout)[0]!.props.onLayout({ nativeEvent: { layout: { width } } });
  resize(700);
  let nodes = findAll(map.tree(), el => typeName(el) === "NodeCard");
  assert.equal(nodes.length, 5); // 4 in the graph, 1 nondelegation session
  nodes.find(el => el.props.entry.session.id === "review-b")!.props.onPress();
  findAll(map.tree(), el => typeName(el) === "WaitingRole")[0]!.props.onPress();
  assert.deepEqual(selected, [{ kind: "session", id: "review-b" }, { kind: "role", id: "design" }]);
  const deep = { ...team, members: Array.from({ length: 15 }, (_, index) => member(String(index), index === 0 ? null : String(index - 1))) };
  map.update({ ...props, team: deep, model: teamGraph(deep) });
  resize(230);
  assert.equal(findAll(map.tree(), el => typeName(el) === "ScrollView" && el.props.horizontal).length, 1);
  nodes = findAll(map.tree(), el => typeName(el) === "NodeCard");
  assert.ok(nodes.some(el => el.props.entry.session.id === "14"));
});

test("narrow maps use one-row cards so the hierarchy fits a phone (QA-1-02)", async () => {
  const { COMPACT_NODE_HEIGHT, NODE_HEIGHT, graphLayout: layout, teamGraph: graphOf } = await import("../client/team/dashboard-logic.ts");
  const nodes = graphOf(record()).nodes;
  const full = layout(nodes, 360);
  const compact = layout(nodes, 360, COMPACT_NODE_HEIGHT);
  assert.ok(compact.placements.every(placement => placement.height === COMPACT_NODE_HEIGHT));
  assert.ok(full.placements.every(placement => placement.height === NODE_HEIGHT));
  assert.ok(compact.height < full.height / 2);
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

test("the map draws a role group as a flat role card that opens the role, with its sessions under it", () => {
  const { react, mount } = createReact();
  const modules = {
    "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string, params?: { n: number }) => params ? key + ":" + params.n : key }), useAgents: () => [], useSettings: () => ({ status: "loading" }) },
    "@getpaseo/plugin/client/ui": { Icon: "Icon", ScrollView: "ScrollView" },
    "./dashboard-logic": graphLogic, "./status": status,
    "../provider-icons": { providerMark: () => null }, "./strings": {}, "./sidebar-logic": sidebarLogic,
  };
  const { TeamMap } = loadClient<typeof import("../client/team/dashboard.tsx")>("client/team/dashboard.tsx", [], { react, modules });
  const team = record();
  team.members = [member("review-1"), member("review-2", null, "idle"), member("review-3", null, "idle")];
  const selected: unknown[] = [];
  const map = mount(TeamMap, { team, model: teamGraph(team), p, onSelect: (value: unknown) => selected.push(plain(value)) });
  findAll(map.tree(), el => typeName(el) === "View" && !!el.props.onLayout)[0]!.props.onLayout({ nativeEvent: { layout: { width: 1200 } } });
  const cards = findAll(map.tree(), el => typeName(el) === "RoleGroupCard");
  assert.equal(cards.length, 1);
  assert.equal(findAll(map.tree(), el => typeName(el) === "NodeCard").filter(el => el.props.entry.kind === "member").length, 3);
  cards[0]!.props.onPress();
  assert.deepEqual(selected, [{ kind: "role", id: "review" }]);

  const { RoleGroupCard } = loadClient<any>("client/team/dashboard.tsx", ["RoleGroupCard"], { react, modules });
  const group = teamGraph(team).nodes.find(node => node.kind === "role-group")!;
  const card = mount(RoleGroupCard, { role: group.role, members: group.members, p, onPress() {} });
  const texts = findAll(card.tree(), el => typeName(el) === "Text").map(el => el.props.children);
  assert.deepEqual(plain(texts), ["Review", "×3", "roleGroupSessions:3", "roleGroupRunning:1 · roleGroupIdle:2"]);
  const compact = mount(RoleGroupCard, { role: group.role, members: group.members, p, compact: true, onPress() {} });
  assert.deepEqual(plain(findAll(compact.tree(), el => typeName(el) === "Text").map(el => el.props.children)), ["Review", "×3"]);
});

/** A card's subagent block: the room under it, from the card's left edge (or one rail step in). */
const roomOf = (layout: GraphLayout, pos: GraphLayout["placements"][number]) => {
  const inset = layout.mode === "rail" ? graphLogic.RAIL_INDENT : 0;
  return { x: pos.x + inset, y: pos.y + pos.height, width: pos.width - inset, height: pos.below };
};
const overlaps = (a: { x: number; y: number; width: number; height: number }, b: typeof a) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

test("room for subagent lines under a card pushes later cards down; no card, block or edge crosses a block", () => {
  const team = record();
  team.members = [member("a"), { ...member("b"), roleId: "design" }, member("c", "a"), { ...member("d", "a"), roleId: "design" }];
  const nodes = teamGraph(team).nodes;
  const room = (id: string) => id === "a" ? 82 : id === "lead" ? 30 : 0;
  const sparse = record();
  sparse.members = [member("a"), { ...member("b"), roleId: "design" }];
  const layouts = [
    graphLayout(nodes, 1200, graphLogic.NODE_HEIGHT, room),
    graphLayout(nodes, 300, graphLogic.NODE_HEIGHT, room),
    graphLayout(nodes, 300, graphLogic.COMPACT_NODE_HEIGHT, room),
    graphLayout(teamGraph(sparse).nodes, 1024, graphLogic.NODE_HEIGHT, room),
  ];
  assert.deepEqual(layouts.map(layout => layout.mode), ["branch", "rail", "rail", "flow"]);
  for (const layout of layouts) {
    assertUnclipped(layout);
    const lead = layout.placements.find(({ node }) => node.id === "lead")!;
    assert.equal(lead.below, 30);
    for (const pos of layout.placements.filter(pos => pos.below > 0)) {
      const block = roomOf(layout, pos);
      assert.ok(block.y + block.height <= layout.height, "block fits");
      for (const other of layout.placements.filter(other => other !== pos)) {
        assert.ok(!overlaps(block, other), `${pos.node.id}'s lines clear ${other.node.id}'s card`);
        if (other.below > 0) assert.ok(!overlaps(block, roomOf(layout, other)), "blocks never overlap");
      }
      for (const stroke of layout.strokes) assert.ok(!overlaps(block, stroke), `edge ${stroke.parentId}>${stroke.childId} clears ${pos.node.id}'s lines`);
    }
  }
  // Without room the layout is as before.
  assert.deepEqual(graphLayout(nodes, 300), { ...graphLayout(nodes, 300, graphLogic.NODE_HEIGHT, () => 0) });
  assert.ok(layouts[1]!.height > graphLayout(nodes, 300).height + 100);
});

test("the map hangs a live session's running subagents under its card, opening its conversation; none for others", () => {
  const { react, mount } = createReact();
  const modules = {
    "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string) => key }), useAgents: () => [], useSettings: () => ({ status: "loading" }) },
    "@getpaseo/plugin/client/ui": { Icon: "Icon", ScrollView: "ScrollView" },
    "./dashboard-logic": graphLogic, "./status": status,
    "../provider-icons": { providerMark: () => null }, "./strings": {}, "./sidebar-logic": sidebarLogic,
    "../subagent-rows": { SubagentRows: "SubagentRows" }, "../subagent-rows-logic": subagentLogic,
  };
  const { TeamMap } = loadClient<typeof import("../client/team/dashboard.tsx")>("client/team/dashboard.tsx", [], { react, modules });
  const team = record();
  team.members = [member("a"), { ...member("b"), roleId: "design" }];
  const row = (id: string) => ({ id, label: "general-purpose · " + id, status: "running" as const });
  const summary = { parentId: "agent-a", running: [row("1"), row("2")], runningTotal: 3, failed: [], done: null };
  const opened: string[] = [];
  const map = mount(TeamMap, {
    team, model: teamGraph(team), p, onSelect() {}, onOpenAgent: (id: string) => opened.push(id),
    subagents: (s: TeamSession | TeamMember) => s.agentId === "agent-a" ? summary : s.agentId === "agent-b" ? { ...summary, running: [], runningTotal: 0 } : null,
  });
  findAll(map.tree(), el => typeName(el) === "View" && !!el.props.onLayout)[0]!.props.onLayout({ nativeEvent: { layout: { width: 360 } } });
  const rows = findAll(map.tree(), el => typeName(el) === "SubagentRows");
  // Only "a" runs subagents; "b"'s summary has nothing running and draws nothing.
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.props.summary, summary);
  assert.deepEqual(plain(rows[0]!.props.parent), { kind: "agent", hostId: "host", id: "agent-a", key: JSON.stringify(["host", "agent-a"]) });
  rows[0]!.props.onOpenParent();
  assert.deepEqual(opened, ["agent-a"]);
  // Two running lines and "외 1개": the block is exactly as tall as the room the layout made.
  const block = findAll(map.tree(), el => el.props.testID === "team-map-subagents")[0]!;
  assert.equal(block.props.style.height, 3 * 26);
});
