// The team map's compact view (one row per role) and the live-activity helpers shared with the team
// list and the sidebar's mini map (docs/design/team-live-view.md §3, §5, §6).
import assert from "node:assert/strict";
import { test } from "node:test";
import { groupMapItems, layoutMap } from "../client/team/team-map-logic.ts";
import * as graphLogic from "../client/team/dashboard-logic.ts";
import {
  compactRows, compactRowTarget, edgePath, MOTION_BUDGET, teamMapItems, pathStops, pickAnimated, resolveMapView, statusDots, teamGraph,
} from "../client/team/dashboard-logic.ts";
import * as status from "../client/team/status.ts";
import * as teamView from "../shared/team/view.ts";
import { createTeamDraft } from "../shared/team/lifecycle.ts";
import { DEFAULT_TEAM_LIMITS, type TeamMember, type TeamRecord, type TeamSession } from "../shared/team/model.ts";
import type { Palette } from "../client/theme.ts";
import { createReact, findAll, loadClient, plain, typeName } from "./helpers/client-sandbox.ts";

const ai = { providerId: "codex", modelId: "model", thinkingOptionId: null, modeId: null };
const now = "2026-12-14T00:00:00.000Z";
const permissions = { canDelegate: true, canCreateWorktree: false };
const roles = [
  { id: "review", name: "Review", instructions: "Review", ai, permissions },
  { id: "build", name: "Build", instructions: "Build", ai, permissions },
  { id: "docs", name: "Docs", instructions: "Docs", ai, permissions },
];
const session = (id: string, status: TeamSession["status"] = "running"): TeamSession => ({ id, workspaceId: "workspace", agentId: "agent-" + id, status, ai, createdAt: now });
const member = (id: string, roleId: string, parentMemberId: string | null = null, status: TeamMember["status"] = "running"): TeamMember => ({
  ...session(id), roleId, task: "Task " + id, parentMemberId, status, ...(status === "queued" ? { agentId: null, workspaceId: null } : {}),
});
const record = (members: TeamMember[], leader: TeamSession | null = session("lead")): TeamRecord => ({
  ...createTeamDraft({
    id: "team", hostId: "host", workspaceId: "workspace", projectId: "project", createdAt: now,
    composition: { name: "Team", goal: "Goal", plannerAi: ai, leaderAi: ai, leaderInstructions: "Lead", limits: { ...DEFAULT_TEAM_LIMITS }, roles },
  }), status: "active", planner: session("planner", "archived"), leader, previousLeaders: [session("old-lead", "idle")], members,
});
const p: Palette = {
  foreground: "#fff", background: "#111", muted: "#888", idle: "#777", guide: "#555", hover: "#222", panel: "#1a1a1a", pressed: "#333",
  selected: "#444", running: "#0af", warning: "#fa0", danger: "#f00", success: "#0f0", worktrees: [], projects: [],
};

test("with no saved choice, a team of 8 or more live sessions opens compact; a saved choice always wins", () => {
  assert.equal(resolveMapView("auto", 7), "detailed");
  assert.equal(resolveMapView("auto", 8), "compact");
  assert.equal(resolveMapView(null, 30), "compact");
  assert.equal(resolveMapView("detailed", 30), "detailed");
  assert.equal(resolveMapView("compact", 1), "compact");
});

test("compact rows: the lead first, then one row per role in depth-first order, even across parents", () => {
  const team = record([
    member("b1", "build"),
    member("r1", "review", "b1", "failed"),
    member("d1", "docs", null, "idle"),
    member("r2", "review", null, "blocked"),
    member("r3", "review", "b1", "idle"),
    member("gone", "docs", null, "archived"),
  ]);
  const rows = compactRows(team, teamGraph(team));
  assert.deepEqual(rows.map(row => [row.key, row.sessions.map(({ session }) => session.id)]), [
    ["leader", ["lead"]],
    ["role:build", ["b1"]],
    ["role:review", ["r1", "r3", "r2"]],
    ["role:docs", ["d1"]],
  ]);
  // Planner and old leads are not roles; ended sessions are left out.
  assert.ok(!rows.some(row => row.sessions.some(({ session }) => ["planner", "old-lead", "gone"].includes(session.id))));
  const review = rows.find(row => row.key === "role:review")!;
  // Failure first, then waiting for input, then idle (standards §5.2); no zero counts.
  assert.deepEqual(plain(review.counts), [{ bucket: "failed", count: 1 }, { bucket: "blocked", count: 1 }, { bucket: "idle", count: 1 }]);
  assert.equal(review.top, "failed");
  assert.equal(rows[0]!.top, "running");
});

test("compact rows leave out failed sessions another session took over, and end with roles nobody holds", () => {
  const team = record([member("r-old", "review", null, "failed"), member("r-new", "review"), member("b1", "build", null, "creation-failed")]);
  const rows = compactRows(team, teamGraph(team), new Set(["r-old"]));
  const review = rows.find(row => row.key === "role:review")!;
  assert.deepEqual(review.sessions.map(({ session }) => session.id), ["r-new"]);
  assert.deepEqual(plain(review.counts), [{ bucket: "running", count: 1 }]);
  assert.equal(rows.find(row => row.key === "role:build")!.top, "failed");
  assert.deepEqual(rows.map(row => row.key).slice(-1), ["waiting:docs"]);
  const waiting = rows.at(-1)!;
  assert.equal(waiting.kind, "waiting");
  assert.deepEqual(waiting.sessions, []);
  // A team without a lead session still lists its roles.
  const leaderless = record([member("q", "review", null, "queued")], null);
  assert.deepEqual(compactRows(leaderless, teamGraph(leaderless)).map(row => [row.key, row.top]), [["role:review", "queued"], ["waiting:build", null], ["waiting:docs", null]]);
});

test("the compact map leaves out a failed session another took over, like the team's failure count", () => {
  const { react, mount } = createReact();
  const { CompactMap } = loadClient<any>("client/team/dashboard.tsx", ["CompactMap"], { react, modules: mapModules({ status: "loading" }) });
  const team = record([{ ...member("r-old", "review", null, "failed"), createdAt: now }, { ...member("r-new", "review"), createdAt: "2026-12-14T00:05:00.000Z" }]);
  team.composition = { ...team.composition, roles: team.composition.roles.map(role => ({ ...role, staffing: "single" as const })) };
  const map = mount(CompactMap, { team, model: teamGraph(team), p, wide: true, onSelect() {} });
  const review = findAll(map.tree(), el => typeName(el) === "CompactRoleRow").find(el => el.props.row.key === "role:review")!;
  assert.deepEqual(review.props.row.sessions.map(({ session }: { session: TeamSession }) => session.id), ["r-new"]);
  assert.equal(review.props.row.top, "running");
});

test("pressing a compact row shows its only session, otherwise the role", () => {
  const team = record([member("r1", "review"), member("r2", "review"), member("b1", "build")]);
  const rows = compactRows(team, teamGraph(team));
  assert.deepEqual(rows.map(compactRowTarget), [
    { kind: "session", id: "lead" }, { kind: "role", id: "review" }, { kind: "session", id: "b1" }, { kind: "role", id: "docs" },
  ]);
});

test("status dots stop at five, the last place saying how many more", () => {
  assert.deepEqual(statusDots([1, 2, 3]), { shown: [1, 2, 3], more: 0 });
  assert.deepEqual(statusDots([1, 2, 3, 4, 5]), { shown: [1, 2, 3, 4, 5], more: 0 });
  assert.deepEqual(statusDots([1, 2, 3, 4, 5, 6, 7]), { shown: [1, 2, 3, 4], more: 3 });
  assert.deepEqual(statusDots([1, 2], 0), { shown: [], more: 2 });
});

test("pickAnimated keeps within the budget: kept first, then preferred, newest, shallowest, input order", () => {
  const items = [
    { id: "a", running: true, depth: 2 },
    { id: "b", running: true, depth: 1 },
    { id: "c", running: false },
    { id: "d", running: true, changedAt: 10 },
    { id: "e", running: true, changedAt: 20 },
    { id: "f", running: true },
  ];
  assert.deepEqual([...pickAnimated(items, { budget: 3 })], ["e", "d", "b"]);
  assert.deepEqual([...pickAnimated(items, { budget: 3, keep: new Set(["f", "c"]) })], ["f", "e", "d"]);
  assert.deepEqual([...pickAnimated(items, { budget: 2, prefer: new Set(["a"]) })], ["a", "e"]);
  assert.deepEqual([...pickAnimated(items, { budget: 10 })].sort(), ["a", "b", "d", "e", "f"]);
  assert.equal(pickAnimated(items, { budget: 10, reduced: true }).size, 0);
  assert.equal(pickAnimated(items, { budget: 0 }).size, 0);
  // However many members run, the map never animates more than its budget.
  const many = Array.from({ length: 40 }, (_, index) => ({ id: String(index), running: true }));
  assert.equal(pickAnimated(many, { budget: MOTION_BUDGET.map }).size, 8);
  assert.deepEqual(MOTION_BUDGET, { map: 8, mapFlows: 4, mapAsks: 4, directory: 6, transient: 4 });
});

test("edgePath follows a map edge from the parent end, whichever way its segments were stored", () => {
  // Branch layout: down from the parent, across, down to the child.
  assert.deepEqual(edgePath([{ x: 100, y: 112, width: 1, height: 22 }, { x: 40, y: 134, width: 60, height: 1 }, { x: 40, y: 134, width: 1, height: 22 }]),
    [{ x: 100, y: 112 }, { x: 100, y: 134 }, { x: 40, y: 134 }, { x: 40, y: 156 }]);
  // Flow layout to a child above the parent: right, up, right.
  assert.deepEqual(edgePath([{ x: 300, y: 200, width: 66, height: 1 }, { x: 366, y: 56, width: 1, height: 144 }, { x: 366, y: 56, width: 66, height: 1 }]),
    [{ x: 300, y: 200 }, { x: 366, y: 200 }, { x: 366, y: 56 }, { x: 432, y: 56 }]);
  assert.deepEqual(edgePath([{ x: 0, y: 0, width: 10, height: 1 }]), [{ x: 0, y: 0 }, { x: 10, y: 0 }]);
  assert.deepEqual(edgePath([]), []);
  assert.deepEqual(pathStops([{ x: 0, y: 0 }, { x: 0, y: 30 }, { x: 10, y: 30 }]), [0, 0.75, 1]);
  assert.deepEqual(pathStops([{ x: 0, y: 0 }]), [0]);
  // Every real edge of the map gives a path from the parent's side to the child's node.
  const team = record([member("b1", "build"), member("r1", "review", "b1"), member("r2", "review", "b1")]);
  const nodes = groupMapItems(teamMapItems(team, teamGraph(team)), new Set(["group:" + JSON.stringify(["b1", "review"])]));
  for (const layout of [layoutMap(nodes, "right"), layoutMap(nodes, "right", 1), layoutMap(nodes, "down", 358)]) {
    for (const edge of layout.edges) {
      const path = edgePath(edge.segments);
      const stops = pathStops(path);
      assert.equal(stops.at(-1), 1);
      assert.ok(stops.every((stop, index) => index === 0 || stop > stops[index - 1]!), "strictly increasing stops for interpolation");
      const parent = layout.placements.find(({ node }) => node.id === edge.parentId)!;
      const child = layout.placements.find(({ node }) => node.id === edge.childId)!;
      const start = path[0]!;
      assert.ok(start.x >= parent.x && start.y >= parent.y, `${layout.direction}: starts at the parent`);
      assert.deepEqual(path.at(-1), { x: child.x, y: child.y + child.height / 2 }, `${layout.direction}: ends at the child`);
    }
  }
});

function mapModules(settings: Record<string, unknown>, saved: unknown[] = []) {
  return {
    "@getpaseo/plugin/client": {
      useTranslation: () => ({ t: (key: string, params?: { n: number }) => params ? key + ":" + params.n : key }), useAgents: () => [],
      useSettings: () => ({ ...settings, save: async (values: unknown) => { saved.push(plain(values)); return true; } }),
    },
    "@getpaseo/plugin/client/ui": { Icon: "Icon", ScrollView: "ScrollView" },
    "./dashboard-logic": graphLogic, "./status": status, "../../shared/team/view": teamView, "./activity-indicator": { LiveDot: "LiveDot", LiveEdge: "LiveEdge", LivePulse: "LivePulse", Appear: "Appear", useReducedMotion: () => false, useMotionAllowed: () => true },
    "../provider-icons": { providerMark: () => null }, "./strings": {},
  };
}

function loadMap(settings: Record<string, unknown>) {
  const { react, mount } = createReact();
  const saved: unknown[] = [];
  const { TeamMap } = loadClient<typeof import("../client/team/dashboard.tsx")>("client/team/dashboard.tsx", [], { react, modules: mapModules(settings, saved) });
  return { mount, TeamMap, saved };
}

const layoutTo = (tree: unknown, width: number) =>
  findAll(tree, el => typeName(el) === "View" && !!el.props.onLayout)[0]!.props.onLayout({ nativeEvent: { layout: { width } } });

test("a big team opens compact and the toggle saves the choice on this device, shown at once", () => {
  const { mount, TeamMap, saved } = loadMap({ status: "ready", values: { view: "auto" }, revision: "r1" });
  const team = record([...Array.from({ length: 6 }, (_, index) => member("r" + index, "review")), member("b1", "build", null, "idle")]);
  const map = mount(TeamMap, { team, model: teamGraph(team), p, onSelect() {} });
  layoutTo(map.tree(), 900);
  assert.equal(findAll(map.tree(), el => typeName(el) === "CompactMap").length, 1);
  assert.equal(findAll(map.tree(), el => typeName(el) === "CompactMap")[0]!.props.wide, true);
  assert.equal(findAll(map.tree(), el => typeName(el) === "NodeCard").length, 0);
  // Waiting roles are compact rows, so the detailed view's unassigned-roles block is not repeated.
  assert.equal(findAll(map.tree(), el => typeName(el) === "WaitingRole").length, 0);
  const toggle = findAll(map.tree(), el => typeName(el) === "MapViewToggle")[0]!;
  assert.equal(toggle.props.view, "compact");
  toggle.props.onChange("detailed");
  assert.deepEqual(saved, [{ view: "detailed" }]);
  // Shown at once, before the saved value comes back.
  assert.ok(findAll(map.tree(), el => typeName(el) === "NodeCard").length > 0);
  assert.equal(findAll(map.tree(), el => typeName(el) === "CompactMap").length, 0);
  // Narrow compact maps leave the dots out.
  toggle.props.onChange("compact");
  layoutTo(map.tree(), 400);
  assert.equal(findAll(map.tree(), el => typeName(el) === "CompactMap")[0]!.props.wide, false);
});

test("a small team opens detailed; settings that are not ready yet are not saved over", () => {
  const { mount, TeamMap, saved } = loadMap({ status: "loading" });
  const team = record([member("r1", "review")]);
  const map = mount(TeamMap, { team, model: teamGraph(team), p, onSelect() {} });
  layoutTo(map.tree(), 900);
  assert.equal(findAll(map.tree(), el => typeName(el) === "CompactMap").length, 0);
  findAll(map.tree(), el => typeName(el) === "MapViewToggle")[0]!.props.onChange("compact");
  assert.deepEqual(saved, []);
  assert.equal(findAll(map.tree(), el => typeName(el) === "CompactMap").length, 1);
});

test("the compact map: a row per role that selects its session or role, motion within budget, subagents counted", () => {
  const { react, mount } = createReact();
  const { CompactMap } = loadClient<any>("client/team/dashboard.tsx", ["CompactMap"], { react, modules: mapModules({ status: "loading" }) });
  const team = record([
    ...Array.from({ length: 6 }, (_, index) => member("r" + index, "review", null, index === 0 ? "failed" : "running")),
    member("b1", "build", null, "idle"),
  ]);
  const selected: unknown[] = [];
  const summary = { parentId: "agent-b1", running: [], runningTotal: 2, failed: [], done: null };
  const map = mount(CompactMap, { team, model: teamGraph(team), p, wide: true, onSelect: (value: unknown) => selected.push(plain(value)),
    subagents: (s: TeamSession | TeamMember) => s.agentId === "agent-b1" ? summary : null });
  const rows = findAll(map.tree(), el => typeName(el) === "CompactRoleRow");
  assert.deepEqual(rows.map(el => el.props.row.key), ["leader", "role:review", "role:build", "waiting:docs"]);
  // Only the lead's row runs without a failure on top of it.
  assert.deepEqual(rows.map(el => el.props.animate), [true, false, false, false]);
  assert.deepEqual(rows.map(el => el.props.subagentsRunning), [0, 0, 2, 0]);
  rows[1]!.props.onPress();
  rows[2]!.props.onPress();
  rows[3]!.props.onPress();
  assert.deepEqual(selected, [{ kind: "role", id: "review" }, { kind: "session", id: "b1" }, { kind: "role", id: "docs" }]);
});

test("a compact row reads its counts in words and shows session dots only on wide maps", () => {
  const { react, mount } = createReact();
  const { CompactRoleRow } = loadClient<any>("client/team/dashboard.tsx", ["CompactRoleRow"], {
    react,
    modules: {
      "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string, params?: { n: number }) => params ? key + ":" + params.n : key }) },
      "@getpaseo/plugin/client/ui": { Icon: "Icon", ScrollView: "ScrollView" },
      "./dashboard-logic": graphLogic, "./status": status, "../../shared/team/view": teamView, "./activity-indicator": { LiveDot: "LiveDot" }, "./strings": {},
    },
  });
  const team = record(Array.from({ length: 7 }, (_, index) => member("r" + index, "review", null, index < 2 ? "failed" : "running")));
  const row = compactRows(team, teamGraph(team)).find(row => row.key === "role:review")!;
  const wide = mount(CompactRoleRow, { row, p, wide: true, animate: true, subagentsRunning: 3, first: false, onPress() {} });
  const pressable = findAll(wide.tree(), el => el.props.testID === "team-map-compact-row")[0]!;
  assert.equal(pressable.props.accessibilityLabel, "Review · roleGroupSessions:7 · sessionFailed 2 · sessionRunning 5 · mapSubagentsRunning:3");
  const dot = findAll(wide.tree(), el => typeName(el) === "LiveDot")[0]!;
  assert.deepEqual([dot.props.color, dot.props.running], [p.danger, false]);
  // Four dots and "+3".
  assert.ok(findAll(wide.tree(), el => el.props.children === "+3").length === 1);
  const narrow = mount(CompactRoleRow, { row, p, wide: false, animate: false, subagentsRunning: 0, first: true, onPress() {} });
  assert.equal(findAll(narrow.tree(), el => el.props.children === "+3").length, 0);
  // A single session's row says its state without a count.
  const single = compactRows(team, teamGraph(team)).find(row => row.key === "leader")!;
  const lead = mount(CompactRoleRow, { row: single, p, wide: true, animate: false, subagentsRunning: 0, first: true, onPress() {} });
  assert.equal(findAll(lead.tree(), el => el.props.testID === "team-map-compact-row")[0]!.props.accessibilityLabel, "leader · sessionRunning");
});

/** Enough of react-native's Animated for rendering: values, interpolation and loops that do nothing. */
const animatedStub = new Proxy({
  Animated: {
    Value: class { setValue() {} interpolate() { return 0; } },
    View: "Animated.View", loop: () => ({ start() {}, stop() {} }), sequence: () => ({}), timing: () => ({}), delay: () => ({}),
  },
  Easing: { linear: 0, quad: 0, inOut: () => 0 },
  Platform: { OS: "ios" },
} as Record<string, unknown>, { get: (target, key) => key === "__esModule" ? true : typeof key === "string" ? target[key] ?? key : undefined });

test("LiveDot turns its ring only when running and allowed to move; LiveEdge flows only then", () => {
  const { react, mount } = createReact();
  const { LiveDot, LiveEdge } = loadClient<typeof import("../client/team/activity-indicator.tsx")>("client/team/activity-indicator.tsx", [], {
    react, modules: { "./dashboard-logic": graphLogic, "react-native": animatedStub,
      "../motion": loadClient("client/motion.ts", [], { react, modules: { "react-native": animatedStub } }) },
  });
  const ids = (tree: unknown) => findAll(tree, el => typeof el.props.testID === "string").map(el => el.props.testID);
  assert.deepEqual(ids(mount(LiveDot, { color: "#0af", running: true, animate: true }).tree()), ["live-dot-spinning"]);
  assert.deepEqual(ids(mount(LiveDot, { color: "#0af", running: true, animate: false }).tree()), ["live-dot-still"]);
  assert.deepEqual(ids(mount(LiveDot, { color: "#888", running: false, animate: true }).tree()), ["live-dot"]);
  const segments = [{ x: 10, y: 0, width: 1, height: 20 }, { x: 10, y: 20, width: 30, height: 1 }];
  assert.deepEqual(ids(mount(LiveEdge, { segments, color: "#0af", running: true, animate: true }).tree()), ["live-edge-flow"]);
  assert.deepEqual(ids(mount(LiveEdge, { segments, color: "#0af", running: true, animate: false }).tree()), []);
  assert.deepEqual(ids(mount(LiveEdge, { segments, color: "#888", running: false, animate: true }).tree()), []);
  // A running edge is thicker than an idle one.
  const thickness = (running: boolean) => findAll(mount(LiveEdge, { segments, color: "#0af", running, animate: false }).tree(), el => typeName(el) === "View")
    .map(el => el.props.style.width);
  assert.deepEqual(thickness(true), [3, 30]);
  assert.deepEqual(thickness(false), [2, 30]);
  // A role color on the branch into the child only; the runs siblings share keep the neutral color.
  const colors = findAll(mount(LiveEdge, { segments, color: "#888", endColor: "#83b8a9", running: false, animate: false }).tree(), el => typeName(el) === "View")
    .map(el => [el.props.style.backgroundColor, el.props.style.opacity]);
  assert.deepEqual(colors, [["#888", 0.46], ["#83b8a9", 0.9]]);
});
