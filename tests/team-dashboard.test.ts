import assert from "node:assert/strict";
import { test } from "node:test";
import { graphLayout, teamGraph, type GraphLayout } from "../client/team/dashboard-logic.ts";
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
  foreground: "#fff", background: "#111", muted: "#888", idle: "#777", guide: "#555", hover: "#222", pressed: "#333",
  selected: "#444", running: "#0af", warning: "#fa0", danger: "#f00", success: "#0f0", worktrees: [], projects: [],
};

const links = (layout: GraphLayout) => [...new Set(layout.strokes.map(edge => edge.parentId + ">" + edge.childId))].sort();
const ids = (layout: GraphLayout) => layout.placements.map(({ node }) => node.entry.session.id).sort();

test("map draws only recorded logical delegation, retaining ended ancestry as context", () => {
  const team = record();
  const model = teamGraph(team);
  assert.deepEqual(model.nodes.map(({ entry, parentId, historical }) => [entry.session.id, parentId, historical]), [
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
    const parent = layout.placements.find(({ node }) => node.entry.session.id === "review-a")!;
    const child = layout.placements.find(({ node }) => node.entry.session.id === "grandchild")!;
    assert.ok(parent.y + parent.height < child.y);
  }
});

test("sparse wide maps use a compact left-to-right flow with larger readable cards", () => {
  const team = record();
  team.members = [member("review-a"), member("review-b")];
  const flow = graphLayout(teamGraph(team).nodes, 1024);
  assert.equal(flow.mode, "flow");
  assertUnclipped(flow);
  assert.deepEqual(links(flow), ["lead>review-a", "lead>review-b"]);
  const lead = flow.placements.find(({ node }) => node.entry.kind === "leader")!;
  const children = flow.placements.filter(({ node }) => node.entry.kind === "member");
  assert.ok(children.every(child => child.x > lead.x + lead.width && child.width >= 220));
  assert.ok(children[0]!.y < lead.y && children[1]!.y > lead.y);
});

test("very wide rosters gracefully fall back without horizontal clipping; deep chains remain navigable", () => {
  const team = record();
  team.members = Array.from({ length: 20 }, (_, index) => member(String(index)));
  const flat = graphLayout(teamGraph(team).nodes, 720);
  assert.equal(flat.mode, "rail");
  assert.equal(flat.width, 720);
  assert.equal(flat.placements.length, 21);
  assert.equal(links(flat).length, 20);
  assertUnclipped(flat);
  team.members = Array.from({ length: 30 }, (_, index) => member(String(index), index === 0 ? null : String(index - 1)));
  const deep = graphLayout(teamGraph(team).nodes, 240);
  assert.equal(deep.mode, "rail");
  assert.ok(deep.width > 240);
  assert.equal(deep.placements.length, 31);
  assert.equal(links(deep).length, 30);
  assertUnclipped(deep);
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
      "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string) => key }), useAgents: () => [] },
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
      "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string) => key }), useAgents: () => [] },
      "@getpaseo/plugin/client/ui": { Icon: "Icon", ScrollView: "ScrollView" },
      "./dashboard-logic": graphLogic, "./status": status,
      "../provider-icons": { providerMark: () => null }, "./strings": {},
    },
  });
  const team = record();
  const lead = teamGraph(team).nodes.find(node => node.entry.kind === "leader")!;
  const texts = (compact: boolean) => findAll(mount(NodeCard, { team, entry: lead.entry, p, compact, onPress() {} }).tree(),
    el => el.props.numberOfLines === 2).map(el => el.props.children);
  assert.deepEqual(plain(texts(false)), [team.composition.goal]);
  // One-row compact cards keep to title and status.
  assert.deepEqual(plain(texts(true)), []);
});
