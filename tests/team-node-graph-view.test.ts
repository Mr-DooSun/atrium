// The node graph component (client/team/team-map-view.tsx): fallback, zoom and pan, role groups,
// Tab order, and what a node says on the web. Layout itself is in team-node-graph.test.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import * as graphLogic from "../client/team/dashboard-logic.ts";
import * as mapLogic from "../client/team/team-map-logic.ts";
import * as mapPack from "../client/team/map-pack.ts";
import * as mapCamera from "../client/team/map-camera.ts";
import { mapGroupId, MIN_READABLE_SCALE } from "../client/team/team-map-logic.ts";
import type { NodeGraphItem } from "../client/team/team-map-view.tsx";
import type { Palette } from "../client/theme.ts";
import { createReact, findAll, loadClient, plain, typeName } from "./helpers/client-sandbox.ts";

const p: Palette = {
  foreground: "#fff", background: "#111", muted: "#888", idle: "#777", guide: "#555", hover: "#222", panel: "#1a1a1a", pressed: "#333",
  selected: "#444", running: "#0af", warning: "#fa0", danger: "#f00", success: "#0f0", worktrees: [], projects: [],
};
const ROLE = "#83b8a9";
const item = (id: string, parentId: string | null, groupKey: string | null, extra: Partial<NodeGraphItem> = {}): NodeGraphItem =>
  ({ id, parentId, groupKey, status: "running", label: groupKey ?? "Lead", statusLabel: "Running", roleColor: groupKey ? ROLE : null, ...extra });
const team = (n: number, role?: string) => [item("lead", null, null), ...Array.from({ length: n }, (_, i) => item("m" + i, "lead", role ?? "r" + i))];

const native = (height: number) => new Proxy({
  useWindowDimensions: () => ({ width: 1440, height }),
  PanResponder: { create: (config: unknown) => ({ panHandlers: { config } }) },
  Platform: { OS: "web" },
} as Record<string, unknown>, { get: (target, key) => key === "__esModule" ? true : typeof key === "string" ? target[key] ?? key : undefined });

function load(height = 900, expose: string[] = []) {
  const { react, mount } = createReact({ runEffects: true });
  // Who follows the camera: these, and only these, redraw when the map moves.
  const followers = new Set<string>();
  let drawing = "NodeGraph";
  const watched = { ...react, useSyncExternalStore: (subscribe: unknown, read: () => unknown) => { followers.add(drawing); return react.useSyncExternalStore(subscribe, read); } };
  // The real module: without a place below, its state is plain state.
  const screens = loadClient<any>("client/screen-stack.tsx", ["PlaceContext"], { react, modules: { "react-native": { Platform: { OS: "web" }, View: "View" } } });
  const exports = loadClient<any>("client/team/team-map-view.tsx", expose, {
    react,
    modules: {
      "react-native": native(height),
      "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string, params?: { n: number }) => params ? key + ":" + params.n : key }) },
      "@getpaseo/plugin/client/ui": { Icon: "Icon" },
      "./dashboard-logic": graphLogic, "./team-map-logic": mapLogic, "./map-pack": mapPack, "./map-camera": loadClient("client/team/map-camera.ts", [], { react: watched }), "./strings": {}, "../screen-stack": screens,
      "./map-look": { ProviderGlyph: "ProviderGlyph", MONO: "mono", alpha: (color: string) => color },
      "./activity-indicator": { LiveDot: "LiveDot", LiveEdge: "LiveEdge", LivePulse: "LivePulse", Appear: "Appear",
        useReducedMotion: () => false, useMotionAllowed: () => true },
    },
  });
  // The frame and the zoom bar draw themselves (they follow the camera), so they are drawn here too.
  const draw = (node: any) => { drawing = typeName(node); try { return node.type(node.props); } finally { drawing = "NodeGraph"; } };
  const drawn = (node: any): any => Array.isArray(node) ? node.map(drawn) : !node || typeof node !== "object" || !("props" in node) ? node
    : ["MapFrame", "MapZoomBar"].includes(typeName(node)) ? drawn(draw(node))
      : { ...node, props: { ...node.props, children: drawn(node.props.children) } };
  return { ...exports, followers, screens, mount: ((component: any, given: any) => { const map = mount(component, given); return { ...map, tree: () => drawn(map.tree()) }; }) as typeof mount };
}
const layoutTo = (tree: unknown, width: number) =>
  findAll(tree, el => typeName(el) === "View" && !!el.props.onLayout)[0]!.props.onLayout({ nativeEvent: { layout: { width } } });
const props = (items: NodeGraphItem[], extra: Record<string, unknown> = {}) => ({ items, p, isSelected: () => false, onOpen() {}, fallback: "FALLBACK", ...extra });
const pills = (tree: unknown) => findAll(tree, el => typeName(el) === "GraphPill");
const buttons = (tree: unknown) => findAll(tree, el => typeName(el) === "MapButton");
/** The content's transform: the camera as the screen applies it. */
const transform = (tree: unknown) => {
  const view = findAll(tree, el => typeName(el) === "View" && Array.isArray(el.props.style?.transform))[0]!;
  const [x, y, s] = view.props.style.transform as [{ translateX: number }, { translateY: number }, { scale: number }];
  return { tx: x.translateX, ty: y.translateY, scale: s.scale, width: view.props.style.width as number, height: view.props.style.height as number };
};

test("a wide map shows the whole team without zoom controls; Tab goes branch by branch", () => {
  const { mount, NodeGraph } = load();
  const items = [...team(2), item("m0a", "m0", "x"), item("m1a", "m1", "y")];
  const map = mount(NodeGraph, props(items));
  assert.equal(pills(map.tree()).length, 0, "nothing before it is measured");
  layoutTo(map.tree(), 1000);
  assert.deepEqual(pills(map.tree()).map(el => el.props.node.id), ["lead", "m0", "m0a", "m1", "m1a"]);
  assert.equal(buttons(map.tree()).length, 0);
  assert.equal(transform(map.tree()).scale, 1);
});

test("a map too deep for a phone falls back to what the screen gives instead", () => {
  const { mount, NodeGraph } = load();
  const chain = [item("n0", null, null), ...Array.from({ length: 12 }, (_, i) => item("n" + (i + 1), "n" + i, "r" + i))];
  const map = mount(NodeGraph, props(chain));
  layoutTo(map.tree(), 382);
  assert.equal(pills(map.tree()).length, 0);
  assert.ok(findAll(map.tree(), el => el.props.children === "FALLBACK").length === 1);
  // A shallow team on the same phone draws the graph, top to bottom, at full size.
  const small = mount(NodeGraph, props(team(5)));
  layoutTo(small.tree(), 382);
  assert.equal(pills(small.tree()).length, 6);
  assert.equal(transform(small.tree()).scale, 1);
});

test("zoom and drag turn on only when fitting would make nodes unreadable; Show all returns", () => {
  const { mount, NodeGraph } = load(300);
  const map = mount(NodeGraph, props(team(30)));
  layoutTo(map.tree(), 626);
  const start = transform(map.tree());
  assert.ok(start.scale < MIN_READABLE_SCALE, "fitted below readable");
  assert.deepEqual(buttons(map.tree()).map(el => [el.props.label, el.props.disabled]), [["mapZoomOut", true], ["mapZoomIn", false], ["mapShowAll", true]]);
  // The zoom buttons sit above the map's box, never over a node inside it.
  const frameOf = () => findAll(map.tree(), el => el.props.testID === "team-node-graph-frame")[0]!;
  assert.equal(findAll(frameOf(), el => el.props.label === "mapZoomIn").length, 0);
  assert.equal(findAll(map.tree(), el => el.props.testID === "team-node-graph-zoom").length, 1);
  buttons(map.tree())[1]!.props.onPress();
  const zoomed = transform(map.tree());
  assert.ok(zoomed.scale > start.scale);
  assert.deepEqual(buttons(map.tree()).map(el => el.props.disabled), [false, false, false]);
  // Dragging moves the map, never past its edges.
  const frame = findAll(map.tree(), el => el.props.testID === "team-node-graph-frame")[0]!;
  const config = frame.props.config;
  assert.ok(config.onMoveShouldSetPanResponder(null, { dx: 10, dy: 0 }));
  assert.ok(!config.onMoveShouldSetPanResponder(null, { dx: 1, dy: 1 }), "a press is not a drag");
  config.onPanResponderGrant();
  config.onPanResponderMove(null, { dx: -100_000, dy: -100_000 });
  const far = transform(map.tree());
  const left = far.tx + (1 - far.scale) * far.width / 2;
  const top = far.ty + (1 - far.scale) * far.height / 2;
  assert.ok(Math.abs(left + far.width * far.scale - 600) <= 1, "right edge meets the frame's");
  assert.ok(Math.abs(top + far.height * far.scale - frame.props.style.height) <= 1, "bottom edge meets the frame's");
  config.onPanResponderRelease();
  buttons(map.tree())[2]!.props.onPress();
  assert.deepEqual(transform(map.tree()), start);
  // Tab onto a node out of view brings it in.
  buttons(map.tree())[1]!.props.onPress();
  buttons(map.tree())[1]!.props.onPress();
  const before = transform(map.tree());
  pills(map.tree()).at(-1)!.props.onFocus();
  assert.notDeepEqual(transform(map.tree()), before);
});

test("a role group opens and closes in place and asks for its details", () => {
  const { mount, NodeGraph } = load();
  const opened: unknown[] = [];
  const items = [item("lead", null, null), item("a", "lead", "review", { status: "failed", statusLabel: "Failed" }), item("b", "lead", "review", { subagents: 2 }), item("c", "lead", "design")];
  const map = mount(NodeGraph, props(items, { onOpen: (node: { id: string; kind: string }) => opened.push([node.kind, node.id]) }));
  layoutTo(map.tree(), 1000);
  const group = mapGroupId("lead", "review");
  assert.deepEqual(pills(map.tree()).map(el => el.props.node.id), ["lead", group, "c"]);
  pills(map.tree())[1]!.props.onPress();
  assert.deepEqual(pills(map.tree()).map(el => el.props.node.id), ["lead", group, "a", "b", "c"]);
  assert.equal(pills(map.tree())[1]!.props.node.expanded, true);
  pills(map.tree())[1]!.props.onPress();
  assert.deepEqual(pills(map.tree()).map(el => el.props.node.id), ["lead", group, "c"]);
  assert.deepEqual(opened, [["group", group], ["group", group]]);
  pills(map.tree())[2]!.props.onPress();
  assert.deepEqual(opened.at(-1), ["item", "c"]);
  // A closed group carries its members' subagents in one mark.
  assert.equal(findAll(map.tree(), el => typeName(el) === "SubagentMark")[0]!.props.count, 2);
});

test("a node says what it is in words, marks selection and expansion on the web, and keeps its size in every state", () => {
  const { mount, GraphPill } = load(900, ["GraphPill"]);
  const placement = { x: 0, y: 0, width: 176, height: 30, depth: 1, mark: null };
  const pressable = (node: unknown, selected = false) => findAll(mount(GraphPill, { node, placement, p, borderColor: ROLE, selected, spin: false, flash: false,
    transition: false, accessory: null, onFocus() {}, onPress() {} }).tree(), el => el.props.testID === "team-node")[0]!;
  const single = { kind: "item", id: "a", parentId: "lead", item: item("a", "lead", "review", { label: "Review", subagents: 3 }) };
  const plainNode = pressable(single);
  assert.equal(plainNode.props.accessibilityLabel, "Review · Running · mapSubagentsRunning:3");
  assert.equal(plainNode.props["aria-current"], undefined);
  assert.equal(plainNode.props["aria-expanded"], undefined);
  const chosen = pressable(single, true);
  assert.equal(chosen.props["aria-current"], "true");
  assert.deepEqual(plain(chosen.props.accessibilityState), { selected: true });
  const style = (el: typeof chosen) => el.props.style({ pressed: false });
  // The role's color is a bar down the left edge; the border stays quiet until selected.
  assert.equal(findAll(plainNode, el => el.props.testID === "team-node-role")[0]!.props.style.backgroundColor, ROLE);
  assert.equal(style(plainNode).borderColor, p.guide);
  assert.equal(style(chosen).borderColor, p.foreground);
  for (const el of [plainNode, chosen]) assert.deepEqual([style(el).width, style(el).height, style(el).borderWidth], [176, 30, 1]);
  // The lead is drawn inverted.
  const lead = pressable({ kind: "item", id: "lead", parentId: null, item: item("lead", null, null, { label: "Lead" }) });
  assert.equal(style(lead).backgroundColor, p.foreground);
  assert.equal(findAll(lead, el => el.props.testID === "team-node-role").length, 0);

  const members = [item("a", "lead", "review", { label: "Review" }), item("b", "lead", "review", { label: "Review", status: "failed", statusLabel: "Failed" }),
    item("c", "lead", "review", { label: "Review" })];
  const group = (expanded: boolean) => pressable({ kind: "group", id: "g", parentId: "lead", groupKey: "review", members, expanded, subagents: 0 });
  assert.equal(group(false).props.accessibilityLabel, "Review ×3 · roleGroupSessions:3 · Running 2 · Failed 1");
  assert.equal(group(false).props["aria-expanded"], false);
  assert.equal(group(true).props["aria-expanded"], true);
  assert.deepEqual(plain(group(true).props.accessibilityState), { selected: false, expanded: true });

  const waiting = pressable({ kind: "item", id: "w", parentId: "lead", item: item("w", "lead", null, { label: "Design", waiting: true, status: "queued", statusLabel: "Not assigned yet" }) });
  assert.equal(style(waiting).borderStyle, "dashed");
  assert.equal(style(waiting).borderWidth, 1);

  // The AI app's own subagent: a round outline with a bot, no role bar, not dashed like an unheld role.
  const sub = pressable({ kind: "item", id: "s", parentId: "lead", item: item("s", "lead", null, { label: "find it", subagent: true, statusLabel: "Subagent · Running" }) });
  assert.equal(sub.props.accessibilityLabel, "find it · Subagent · Running");
  assert.deepEqual([style(sub).borderRadius, style(sub).borderStyle, style(sub).backgroundColor], [15, "solid", "transparent"]);
  assert.equal(findAll(sub, el => typeName(el) === "Icon")[0]!.props.name, "Bot");
  assert.equal(findAll(sub, el => el.props.testID === "team-node-role").length, 0);

  // The provider's mark sits on the node and is read out; a group shows it when its members share it.
  const onClaude = pressable({ kind: "item", id: "a", parentId: "lead", item: item("a", "lead", "review", { label: "Review", provider: "claude-pb1" }) });
  assert.equal(onClaude.props.accessibilityLabel, "Review · claude-pb1 · Running");
  assert.equal(findAll(onClaude, el => typeName(el) === "ProviderGlyph")[0]!.props.provider, "claude-pb1");
  const mixed = pressable({ kind: "group", id: "g", parentId: "lead", groupKey: "review", expanded: false, subagents: 0,
    members: [item("a", "lead", "review", { provider: "claude" }), item("b", "lead", "review", { provider: "codex" })] });
  assert.equal(findAll(mixed, el => typeName(el) === "ProviderGlyph").length, 0);
});

test("a canvas opens every role group, can always zoom, and a group pressed on it closes", () => {
  const { mount, NodeGraph } = load();
  const items = [item("lead", null, null), item("a", "lead", "review"), item("b", "lead", "review"), item("c", "lead", "design")];
  const map = mount(NodeGraph, props(items, { canvas: true }));
  layoutTo(map.tree(), 1000);
  const group = mapGroupId("lead", "review");
  // Open from the start: the group node and both of its members.
  assert.deepEqual(pills(map.tree()).map(el => el.props.node.id), ["lead", group, "a", "b", "c"]);
  // A small map that fits still gets zoom controls on a canvas.
  assert.ok(findAll(map.tree(), el => el.props.testID === "team-node-graph-zoom").length > 0);
  pills(map.tree())[1]!.props.onPress();
  assert.deepEqual(pills(map.tree()).map(el => el.props.node.id), ["lead", group, "c"]);
  // Without a canvas, groups start closed and the fitted small map has no zoom.
  const plainMap = mount(NodeGraph, props(items));
  layoutTo(plainMap.tree(), 1000);
  assert.deepEqual(pills(plainMap.tree()).map(el => el.props.node.id), ["lead", group, "c"]);
  assert.equal(findAll(plainMap.tree(), el => el.props.testID === "team-node-graph-zoom").length, 0);
});

/** Repeatable random numbers, so a failure names the seed that shows it. */
function random(seed: number) {
  let state = seed * 7919 + 13;
  const next = () => (state = (state * 48271) % 2147483647) / 2147483647;
  next(); next();
  return { next, int: (max: number) => Math.floor(next() * max) };
}

test("moving and zooming the map never draws its nodes or lays them out again, and follows the same camera as before", () => {
  const { mount, NodeGraph, followers } = load();
  for (let seed = 1; seed <= 40; seed++) {
    const r = random(seed), at = `seed ${seed}`, canvas = r.next() < 0.6;
    const items = team(canvas ? 3 + r.int(10) : 30);
    const small = canvas ? null : load(300);
    const map = (small?.mount ?? mount)(small?.NodeGraph ?? NodeGraph, props(items, { canvas }));
    layoutTo(map.tree(), 626);
    const config = () => findAll(map.tree(), el => el.props.testID === "team-node-graph-frame")[0]!.props.config;
    const frame = { width: canvas ? 624 : 600, height: findAll(map.tree(), el => el.props.testID === "team-node-graph-frame")[0]!.props.style.height as number };
    const corner = () => { const { tx, ty, scale, width, height } = transform(map.tree()); return { scale, x: tx + (1 - scale) * width / 2, y: ty + (1 - scale) * height / 2, width, height }; };
    // The camera worked out beside the map, by the same rules, one step at a time.
    const start = corner(), content = { width: start.width, height: start.height };
    const limits = canvas ? { min: start.scale * mapLogic.MAP_CANVAS.minShare, max: mapLogic.MAX_MAP_SCALE } : null;
    const renders = map.renders();
    let expected = { scale: start.scale, x: start.x, y: start.y };
    for (let step = 0; step < 12; step++) {
      if (r.next() < 0.6) {
        config().onPanResponderGrant();
        const from = expected;
        for (let i = 0; i < 3; i++) {
          const dx = r.int(900) - 450, dy = r.int(500) - 250;
          config().onPanResponderMove(null, { dx, dy });
          if (limits) expected = mapLogic.panCamera(from, dx, dy, content, frame, limits.min, limits.max, true);
        }
        config().onPanResponderRelease();
      } else {
        const zoomIn = r.next() < 0.5, button = buttons(map.tree())[zoomIn ? 1 : 0]!;
        if (button.props.disabled) continue;
        button.props.onPress();
        if (limits) expected = mapLogic.zoomCamera(expected, zoomIn ? 1.25 : 1 / 1.25, { x: frame.width / 2, y: frame.height / 2 }, content, frame, limits.min, limits.max, true);
      }
      const now = corner();
      if (limits) for (const key of ["scale", "x", "y"] as const) assert.ok(Math.abs(now[key] - expected[key]) < 1e-6, `${at} step ${step} ${key}: ${now[key]} is not ${expected[key]}`);
      if (canvas) {
        const [x, y] = String(findAll(map.tree(), el => el.props.testID === "team-node-graph-frame")[0]!.props.style.backgroundPosition).split(" ").map(parseFloat);
        assert.ok(Math.abs(x! - now.x) < 1e-6 && Math.abs(y! - now.y) < 1e-6, `${at} step ${step}: the grid moves with the map`);
      }
    }
    assert.equal(map.renders(), renders, at);
    // New data while it is moved: the map draws, and stays where the user left it.
    const before = corner();
    map.update(props(items.map(entry => ({ ...entry, status: "idle", statusLabel: "Idle" })), { canvas }));
    assert.deepEqual(corner(), before, at);
    assert.equal(pills(map.tree())[0]!.props.node.item.statusLabel, "Idle");
    // Another map starts with all of it in view, whatever happened to this one.
    const other = mount(NodeGraph, props(team(4), { canvas: true }));
    layoutTo(other.tree(), 626);
    assert.equal(buttons(other.tree())[2]!.props.disabled, true, at + ": the other map was not moved");
    buttons(map.tree())[2]!.props.onPress();
    assert.deepEqual(corner(), start, at + ": Show all");
  }
  assert.deepEqual([...followers].sort(), ["MapFrame", "MapZoomBar"]);
});

test("a map moved to its edge is held to the limits of a frame that shrinks", () => {
  const { mount, NodeGraph } = load();
  const map = mount(NodeGraph, props(team(8), { canvas: true }));
  layoutTo(map.tree(), 1200);
  const frame = () => findAll(map.tree(), el => el.props.testID === "team-node-graph-frame")[0]!;
  frame().props.config.onPanResponderGrant();
  frame().props.config.onPanResponderMove(null, { dx: 5000, dy: 0 });
  const left = () => { const { tx, scale, width } = transform(map.tree()); return tx + (1 - scale) * width / 2; };
  const wide = left();
  layoutTo(map.tree(), 400);
  assert.ok(wide > 398, "it stood beyond the smaller frame");
  assert.ok(left() < 398, `part of the map stays inside the frame: ${left()}`);
});

test("a map that was covered comes back where the user left it, and one never moved comes back whole", () => {
  for (const moved of [true, false]) {
    const { mount, NodeGraph, screens } = load();
    // The screen the map is on: its content is taken down while it is covered, and drawn anew after.
    const place = { kept: new Map<string, unknown>(), down: false };
    screens.PlaceContext._currentValue = place;
    const open = () => { const map = mount(NodeGraph, props(team(8), { canvas: true })); layoutTo(map.tree(), 1000); return map; };
    const first = open(), whole = transform(first.tree());
    if (moved) {
      const { config } = findAll(first.tree(), el => el.props.testID === "team-node-graph-frame")[0]!.props;
      config.onPanResponderGrant(); config.onPanResponderMove(null, { dx: 60, dy: -30 }); config.onPanResponderRelease();
      buttons(first.tree())[0]!.props.onPress();
    }
    const left = transform(first.tree());
    assert.equal(left.tx !== whole.tx && left.scale !== whole.scale, moved);
    let again = first;
    for (let trip = 0; trip < 2; trip++) {
      place.down = true; again.unmount(); place.down = false;
      again = open();
      assert.deepEqual(transform(again.tree()), left, `trip ${trip}`);
      assert.equal(buttons(again.tree())[2]!.props.disabled, !moved, "Show all is off only while all of it shows");
    }
    // It still follows the user after coming back.
    buttons(again.tree())[0]!.props.onPress();
    assert.notEqual(transform(again.tree()).scale, left.scale);
    // Closed for good, or replaced on a screen that is showing: the next map starts whole.
    again.unmount();
    assert.deepEqual(transform(open().tree()), whole);
  }
});

test("the wheel zooms from where the map stands, at the pointer, without drawing the map", () => {
  const { mount, NodeGraph } = load();
  let wheel: ((event: unknown) => void) | null = null;
  const element = { addEventListener: (_: string, listener: typeof wheel) => { wheel = listener; }, removeEventListener() { wheel = null; }, getBoundingClientRect: () => ({ left: 10, top: 20 }) };
  const map = mount(NodeGraph, props(team(8), { canvas: true }));
  layoutTo(map.tree(), 1000);
  // The sandbox has no page: the frame gets its element, and the effect that listens runs again.
  findAll(map.tree(), el => el.props.testID === "team-node-graph-frame")[0]!.props.ref.current = element;
  map.update(props(team(8)));
  map.update(props(team(8), { canvas: true }));
  const corner = () => { const { tx, ty, scale, width, height } = transform(map.tree()); return { scale, x: tx + (1 - scale) * width / 2, y: ty + (1 - scale) * height / 2 }; };
  const { config } = findAll(map.tree(), el => el.props.testID === "team-node-graph-frame")[0]!.props;
  config.onPanResponderGrant();
  config.onPanResponderMove(null, { dx: 60, dy: -30 });
  const renders = map.renders(), from = corner(), point = { x: 300, y: 200 };
  wheel!({ preventDefault() {}, deltaY: -50, ctrlKey: false, clientX: 310, clientY: 220 });
  const to = corner();
  assert.ok(Math.abs(to.scale / from.scale - Math.exp(0.1)) < 1e-9);
  for (const axis of ["x", "y"] as const) assert.ok(Math.abs(to[axis] - (point[axis] - (point[axis] - from[axis]) * Math.exp(0.1))) <= 0.5 + 1e-6, axis + ": what is under the pointer stays there");
  assert.equal(map.renders(), renders);
});

test("two maps move apart, and a map that is gone is told nothing", () => {
  const one = mapCamera.createMapCamera(), two = mapCamera.createMapCamera();
  let told = 0;
  const stop = one.subscribe(() => told++);
  one.set({ scale: 1, x: 5, y: 5 });
  one.set({ scale: 1, x: 5, y: 5 });
  assert.equal(told, 1, "the same place again is no news");
  assert.equal(two.read(), null);
  one.set(null); one.set(null);
  assert.equal(told, 2);
  stop();
  one.set({ scale: 2, x: 0, y: 0 });
  assert.equal(told, 2);
});
