// The team map's motion (docs/design/team-live-view.md §5): what moves stays within the budget,
// nothing moves with reduce motion or while the screen is hidden, and only real changes appear or flash.
import assert from "node:assert/strict";
import { test } from "node:test";
import * as graphLogic from "../client/team/dashboard-logic.ts";
import { MOTION_BUDGET, mapMotion, motionChanges, teamGraph, teamMapItems } from "../client/team/dashboard-logic.ts";
import * as mapLogic from "../client/team/team-map-logic.ts";
import * as mapPack from "../client/team/map-pack.ts";
import { createTeamDraft } from "../shared/team/lifecycle.ts";
import { DEFAULT_TEAM_LIMITS, type TeamMember, type TeamRecord, type TeamSession } from "../shared/team/model.ts";
import type { Palette } from "../client/theme.ts";
import { createReact, findAll, loadClient, typeName } from "./helpers/client-sandbox.ts";

const ai = { providerId: "codex", modelId: "model", thinkingOptionId: null, modeId: null };
const now = "2026-12-14T00:00:00.000Z";
const permissions = { canDelegate: true, canCreateWorktree: false };
const roles = Array.from({ length: 14 }, (_, index) => ({ id: "r" + index, name: "Role " + index, instructions: "Work", ai, permissions }));
const session = (id: string, status: TeamSession["status"] = "running"): TeamSession => ({ id, workspaceId: "w", agentId: "agent-" + id, status, ai, createdAt: now });
const member = (id: string, roleId: string, status: TeamMember["status"] = "running", parentMemberId: string | null = null): TeamMember => ({
  ...session(id), roleId, task: "Task " + id, parentMemberId, status,
});
const record = (members: TeamMember[]): TeamRecord => ({
  ...createTeamDraft({
    id: "team", hostId: "host", workspaceId: "w", projectId: "project", createdAt: now,
    composition: { name: "Team", goal: "Goal", plannerAi: ai, leaderAi: ai, leaderInstructions: "Lead", limits: { ...DEFAULT_TEAM_LIMITS }, roles },
  }), status: "active", leader: session("lead"), members,
});
const p: Palette = {
  foreground: "#fff", background: "#111", muted: "#888", idle: "#777", guide: "#555", hover: "#222", panel: "#1a1a1a", pressed: "#333",
  selected: "#444", running: "#0af", warning: "#fa0", danger: "#f00", success: "#0f0", worktrees: [], projects: [],
};

test("motionChanges: nothing on the first drawing; then new cards appear and trouble flashes, four at most, appearances first", () => {
  const before = new Map([["a", "running"], ["b", "running"], ["c", "blocked"], ["d", "idle"]]);
  assert.deepEqual(motionChanges(null, before), { appear: new Set(), flash: new Set() });
  const after = new Map([["a", "failed"], ["b", "running"], ["c", "failed"], ["d", "missing"], ["e", "running"]]);
  // c was already waiting for input: moving from one attention state to another is not news.
  assert.deepEqual(motionChanges(before, after), { appear: new Set(["e"]), flash: new Set(["a", "d"]) });
  const many = new Map([...before, ...Array.from({ length: 6 }, (_, index) => ["n" + index, "running"] as const)]);
  const capped = motionChanges(before, many);
  assert.equal(capped.appear.size, MOTION_BUDGET.transient);
  assert.equal(capped.flash.size, 0);
  assert.equal(motionChanges(before, after, 1).flash.size, 0);
  assert.equal(motionChanges(before, before).appear.size + motionChanges(before, before).flash.size, 0);
});

test("mapMotion: at most four flows and eight loops in all; the selected session first; nothing with reduce motion", () => {
  const nodes = [
    { id: "lead", running: true, depth: 0, card: true },
    ...Array.from({ length: 20 }, (_, index) => ({ id: "m" + index, running: index % 5 !== 4, depth: 1, card: true, changedAt: index })),
    { id: "group", running: true, depth: 1, card: false },
  ];
  const motion = mapMotion(nodes, { reduced: false });
  assert.equal(motion.flows.size, MOTION_BUDGET.mapFlows);
  assert.equal(motion.flows.size + motion.pulses.size, MOTION_BUDGET.map);
  // The lead has no edge into it; a role group has no card of its own to breathe.
  assert.ok(!motion.flows.has("lead") && !motion.pulses.has("group"));
  // Newest running first.
  assert.deepEqual([...motion.flows], ["m18", "m17", "m16", "m15"]);
  const selected = mapMotion(nodes, { reduced: false, selected: "m0" });
  assert.ok(selected.flows.has("m0") && selected.pulses.has("m0"));
  // Kept ones stay while they still run.
  const kept = mapMotion(nodes, { reduced: false, keep: { flows: new Set(["m1"]), pulses: new Set(["m2"]) } });
  assert.ok(kept.flows.has("m1") && kept.pulses.has("m2"));
  assert.deepEqual(mapMotion(nodes, { reduced: true }), { asks: new Set(), flows: new Set(), pulses: new Set() });
  // Nodes waiting for an answer come first, and the total stays the same.
  const asking = nodes.map(node => ({ ...node, asking: ["m4", "m9"].includes(node.id) }));
  const asked = mapMotion(asking, { reduced: false });
  assert.deepEqual(asked.asks, new Set(["m4", "m9"]));
  assert.equal(asked.asks.size + asked.flows.size + asked.pulses.size, MOTION_BUDGET.map);
  assert.equal(mapMotion(nodes.map(node => ({ ...node, asking: true })), { reduced: false }).asks.size, MOTION_BUDGET.mapAsks);
  assert.equal(mapMotion(asking, { reduced: true }).asks.size, 0);
});

test("a node waiting for an answer has an amber ring that breathes; with reduce motion it stands still", () => {
  const team = record([member("a", "r0", "blocked"), member("b", "r1")]);
  for (const allowed of [true, false]) {
    const { mount, NodeGraph } = loadGraph(allowed);
    const map = mount(NodeGraph, graphProps(team));
    layoutTo(map.tree(), 1200);
    const rings = findAll(map.tree(), el => el.props.testID === "team-node-asking");
    assert.deepEqual(rings.map(el => el.props.style.borderColor), [p.warning]);
    assert.deepEqual(findAll(map.tree(), el => typeName(el) === "LivePulse").map(el => el.props.animate), [allowed]);
  }
});

/** react-native for the node graph: a window, a pan responder that keeps its config, no web. */
export const graphNative = (height = 900) => new Proxy({
  useWindowDimensions: () => ({ width: 1440, height }),
  PanResponder: { create: (config: unknown) => ({ panHandlers: { config } }) },
  Platform: { OS: "ios" },
} as Record<string, unknown>, { get: (target, key) => key === "__esModule" ? true : typeof key === "string" ? target[key] ?? key : undefined });

function loadGraph(allowed: boolean, reduced = !allowed) {
  const { react, mount } = createReact({ runEffects: true });
  const { NodeGraph } = loadClient<typeof import("../client/team/team-map-view.tsx")>("client/team/team-map-view.tsx", [], {
    react,
    modules: {
      "react-native": graphNative(),
      "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string) => key }) },
      "@getpaseo/plugin/client/ui": { Icon: "Icon" },
      "./dashboard-logic": graphLogic, "./team-map-logic": mapLogic, "./map-pack": mapPack, "./strings": {},
      "./activity-indicator": { LiveDot: "LiveDot", LiveEdge: "LiveEdge", LivePulse: "LivePulse", Appear: "Appear",
        useReducedMotion: () => reduced, useMotionAllowed: () => allowed },
    },
  });
  return { mount, NodeGraph };
}

/** The team's node graph items, labelled as the team screen labels them. */
const items = (team: TeamRecord) => teamMapItems(team, teamGraph(team)).map(item => ({ ...item, label: item.role?.name ?? "Lead", statusLabel: item.status, roleColor: null }));
const graphProps = (team: TeamRecord) => ({ items: items(team), p, isSelected: () => false, onOpen() {}, fallback: "FALLBACK" });

const layoutTo = (tree: unknown, width: number) =>
  findAll(tree, el => typeName(el) === "View" && !!el.props.onLayout)[0]!.props.onLayout({ nativeEvent: { layout: { width } } });

test("a map of twelve running members animates within its budget, and nothing with reduce motion", () => {
  const team = record(Array.from({ length: 12 }, (_, index) => member("m" + index, "r" + index)));
  for (const allowed of [true, false]) {
    const { mount, NodeGraph } = loadGraph(allowed);
    const map = mount(NodeGraph, graphProps(team));
    layoutTo(map.tree(), 1200);
    const flows = findAll(map.tree(), el => typeName(el) === "LiveEdge" && el.props.animate).length;
    const spins = findAll(map.tree(), el => typeName(el) === "GraphPill" && el.props.spin).length;
    // Twelve members and the two roles nobody holds.
    assert.equal(findAll(map.tree(), el => typeName(el) === "LiveEdge").length, 14);
    if (allowed) {
      assert.equal(flows, MOTION_BUDGET.mapFlows);
      assert.equal(flows + spins, MOTION_BUDGET.map);
    } else assert.equal(flows + spins, 0);
    // Running edges stay lit either way.
    assert.equal(findAll(map.tree(), el => typeName(el) === "LiveEdge" && el.props.running).length, 12);
    assert.ok(findAll(map.tree(), el => typeName(el) === "GraphPill").every(el => el.props.transition === allowed));
  }
});

test("a member that joins appears with its edge, a member that fails flashes once; nothing on first drawing or with reduce motion", () => {
  for (const reduced of [false, true]) {
    const { mount, NodeGraph } = loadGraph(!reduced, reduced);
    const team = record([member("a", "r0"), member("b", "r1")]);
    const map = mount(NodeGraph, graphProps(team));
    layoutTo(map.tree(), 1200);
    const fresh = () => findAll(map.tree(), el => typeName(el) === "Appear" && el.props.fresh).length;
    const flashing = () => findAll(map.tree(), el => typeName(el) === "GraphPill" && el.props.flash).map(el => el.props.node.id);
    assert.equal(fresh(), 0);
    const joined = record([member("a", "r0"), member("b", "r1"), member("c", "r2")]);
    map.update(graphProps(joined));
    // The node and its edge.
    assert.equal(fresh(), reduced ? 0 : 2);
    const failed = record([member("a", "r0", "failed"), member("b", "r1"), member("c", "r2")]);
    map.update(graphProps(failed));
    assert.deepEqual(flashing(), reduced ? [] : ["a"]);
    assert.equal(fresh(), 0);
    // Drawn again with nothing new: no flash.
    map.update(graphProps(failed));
    assert.deepEqual(flashing(), []);
  }
});

/** react-native's Animated, recording which loops start. */
function animatedNative(log: string[]) {
  const value = class { setValue(v: number) { log.push("set:" + v); } interpolate() { return 0; } };
  return new Proxy({
    Animated: {
      Value: value, View: "Animated.View",
      loop: () => ({ start() { log.push("loop"); }, stop() { log.push("stop"); } }),
      sequence: () => ({ start() { log.push("sequence"); }, stop() {} }), timing: () => ({ start() { log.push("timing"); } }), delay: () => ({}),
    },
    Easing: { linear: 0, quad: 0, sin: 0, inOut: () => 0, out: () => 0 },
    Platform: { OS: "ios" },
  } as Record<string, unknown>, { get: (target, key) => key === "__esModule" ? true : typeof key === "string" ? target[key] ?? key : undefined });
}

test("the sidebar's running ring stands still with reduce motion or a hidden screen", () => {
  for (const allowed of [true, false]) {
    const log: string[] = [];
    const { react, mount } = createReact({ runEffects: true });
    const { StatusRing } = loadClient<any>("client/marks.tsx", [], { react, modules: {
      "react-native": animatedNative(log), "./reduced-motion": { useMotionAllowed: () => allowed },
      "./motion": loadClient("client/motion.ts", [], { react, modules: { "react-native": animatedNative(log) } }),
    } });
    mount(StatusRing, { color: "#0af" });
    assert.deepEqual(log.includes("loop"), allowed);
  }
});

test("LivePulse breathes only while animated and flashes only when trouble arrives with leave to flash", () => {
  const log: string[] = [];
  const { react, mount } = createReact({ runEffects: true });
  const { LivePulse, Appear } = loadClient<typeof import("../client/team/activity-indicator.tsx")>("client/team/activity-indicator.tsx", [], {
    react, modules: { "react-native": animatedNative(log), "./dashboard-logic": graphLogic, "../reduced-motion": {},
      "../motion": loadClient("client/motion.ts", [], { react, modules: { "react-native": animatedNative(log) } }) },
  });
  const pulse = mount(LivePulse, { animate: true, flash: false, flashKey: "running" } as Parameters<typeof LivePulse>[0]);
  assert.ok(log.includes("loop"));
  assert.equal(findAll(pulse.tree(), el => el.props.testID === "live-pulse").length, 1);
  log.length = 0;
  pulse.update({ animate: false, flash: false, flashKey: "running" });
  assert.ok(log.includes("stop") && !log.includes("loop"));
  log.length = 0;
  pulse.update({ animate: false, flash: false, flashKey: "blocked" });
  assert.ok(!log.includes("sequence"), "no flash without leave");
  pulse.update({ animate: false, flash: true, flashKey: "failed" });
  assert.ok(log.includes("sequence"));
  const appear = mount(Appear, { fresh: true });
  assert.equal(findAll(appear.tree(), el => el.props.testID === "appear-fresh").length, 1);
});
