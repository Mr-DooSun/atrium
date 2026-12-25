import assert from "node:assert/strict";
import { test } from "node:test";
import * as mapLogic from "../client/team/team-map-logic.ts";
import { packRegions, type MapPlan } from "../client/team/map-pack.ts";
import {
  MAP_DOWN_WIDTH, MAP_NODE, MAX_MAP_SCALE, MIN_READABLE_SCALE, ROLE_COLOR_COUNT, clampCamera, fitMap, groupMapItems, layoutMap,
  mapFocusOrder, mapGroupId, panCamera, revealInCamera, roleColorSlots, zoomCamera,
  type MapItem, type MapLayout, type MapNode, type MapRect,
} from "../client/team/team-map-logic.ts";
import { teamGraph, teamMapItems, teamRoleColorSlots } from "../client/team/dashboard-logic.ts";
import { edgePath } from "../client/team/dashboard-logic.ts";
import { palette, roleColors } from "../client/theme.ts";
import { createTeamDraft } from "../shared/team/lifecycle.ts";
import { DEFAULT_TEAM_LIMITS, type TeamMember, type TeamRecord, type TeamSession } from "../shared/team/model.ts";

// ── Fixtures ─────────────────────────────────────────────────────────

const item = (id: string, parentId: string | null, groupKey: string | null, extra: Partial<MapItem> = {}): MapItem =>
  ({ id, parentId, groupKey, status: "running", ...extra });
/** A lead and `n` members under it, each in its own role unless `role` is given. */
const flatTeam = (n: number, role?: string): MapItem[] =>
  [item("lead", null, null), ...Array.from({ length: n }, (_, i) => item("m" + i, "lead", role ?? "role-" + i))];

/** Wide team screen: map beside the details panel at 1440px. */
const DESKTOP = { width: 1000, height: 600 };

const inside = (a: MapRect, b: MapRect) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const box = (p: MapLayout["placements"][number]): MapRect => ({ x: p.x, y: p.y, width: p.width + (p.mark?.width ?? 0), height: p.height });

/** What every layout keeps: each node once, pills 28–32 tall and apart, edges that run straight
 * from the parent's right (or bottom) to the child's left at its middle without crossing another pill. */
function assertSound(layout: MapLayout, nodes: readonly MapNode[]) {
  assert.deepEqual(layout.placements.map(p => p.node.id).sort(), nodes.map(node => node.id).sort());
  const byId = new Map(layout.placements.map(p => [p.node.id, p]));
  for (const p of layout.placements) {
    assert.ok(p.height >= 28 && p.height <= 32, "pill height");
    assert.ok(p.x >= 0 && p.y >= 0 && p.x + box(p).width <= layout.width && p.y + p.height <= layout.height, "within the layout");
  }
  for (let i = 0; i < layout.placements.length; i++) for (let j = i + 1; j < layout.placements.length; j++) {
    assert.ok(!inside(box(layout.placements[i]!), box(layout.placements[j]!)), `${layout.placements[i]!.node.id} overlaps ${layout.placements[j]!.node.id}`);
  }
  const linked = nodes.filter(node => node.parentId && byId.has(node.parentId) && node.parentId !== node.id);
  assert.deepEqual(layout.edges.map(edge => edge.childId).sort(), linked.map(node => node.id).sort());
  for (const edge of layout.edges) {
    const parent = byId.get(edge.parentId)!;
    const child = byId.get(edge.childId)!;
    assert.equal(child.node.parentId, edge.parentId);
    for (const s of edge.segments) assert.ok(s.width === 1 || s.height === 1, "straight runs");
    const points = edgePath(edge.segments);
    const end = points.at(-1)!;
    assert.deepEqual(end, { x: child.x, y: child.y + child.height / 2 }, "ends at the child's left middle");
    const start = points[0]!;
    if (layout.direction === "right") assert.deepEqual(start, { x: parent.x + box(parent).width, y: parent.y + parent.height / 2 });
    else assert.equal(start.y, parent.y + parent.height);
    for (const other of layout.placements) {
      if (other === parent || other === child) continue;
      for (const s of edge.segments) assert.ok(!inside(s, box(other)), `edge ${edge.parentId}>${edge.childId} crosses ${other.node.id}`);
    }
  }
}

// ── Grouping ─────────────────────────────────────────────────────────

test("same-role siblings become one role ×N node; open, it keeps its members after it", () => {
  const items = [...flatTeam(0), item("a", "lead", "review"), item("b", "lead", "review", { subagents: 2 }), item("c", "lead", "review", { status: "failed" }),
    item("d", "lead", "design"), item("a1", "a", "test")];
  const closed = groupMapItems(items);
  const group = mapGroupId("lead", "review");
  assert.deepEqual(closed.map(node => node.id), ["lead", group, "d", "a1"]);
  const node = closed[1]!;
  assert.ok(node.kind === "group");
  assert.deepEqual(node.members.map(member => member.id), ["a", "b", "c"]);
  assert.equal(node.subagents, 2);
  assert.equal(node.expanded, false);
  // What a member of a closed group started hangs from the group.
  assert.equal(closed.find(n => n.id === "a1")!.parentId, group);

  const open = groupMapItems(items, new Set([group]));
  assert.deepEqual(open.map(n => [n.id, n.parentId]), [["lead", null], [group, "lead"], ["a", group], ["b", group], ["c", group], ["d", "lead"], ["a1", "a"]]);
  assertSound(layoutMap(open, "right"), open);
});

test("one role under several parents groups per parent, never across parents", () => {
  const items = [item("lead", null, null), item("x", "lead", "lead-role"), item("y", "lead", "other"),
    item("x1", "x", "review"), item("x2", "x", "review"), item("y1", "y", "review"), item("y2", "y", "review"), item("y3", "y", "review")];
  const nodes = groupMapItems(items);
  const groups = nodes.filter(node => node.kind === "group");
  assert.deepEqual(groups.map(g => [g.parentId, g.kind === "group" ? g.members.length : 0]), [["x", 2], ["y", 3]]);
  assertSound(layoutMap(nodes, "right"), nodes);
});

test("the lead, unheld roles, ended ancestors and lone members are never grouped", () => {
  const items = [item("lead", null, null), item("w1", "lead", "review", { waiting: true }), item("w2", "lead", "review", { waiting: true }),
    item("old", "lead", "review", { historical: true }), item("live", "lead", "review")];
  assert.ok(groupMapItems(items).every(node => node.kind === "item"));
});

// ── Layout and fitting ───────────────────────────────────────────────

for (const n of [1, 5, 12, 30]) test(`a team of ${n} fits the wide map readably, left to right`, () => {
  for (const nodes of [groupMapItems(flatTeam(n)), groupMapItems(flatTeam(n, "same"))]) {
    const fit = fitMap(nodes, DESKTOP);
    assert.equal(fit.layout.direction, "right");
    assert.equal(fit.fallback, false);
    assert.equal(fit.zoomable, false, "no zoom needed");
    assert.ok(fit.fitScale >= MIN_READABLE_SCALE && fit.fitScale <= 1);
    assert.ok(fit.layout.width * fit.fitScale <= DESKTOP.width + 0.5 && fit.layout.height * fit.fitScale <= DESKTOP.height + 0.5, "whole team in the box");
    assert.ok(fit.boxHeight <= DESKTOP.height);
    assertSound(fit.layout, nodes);
    const lead = fit.layout.placements.find(p => p.node.id === "lead")!;
    for (const p of fit.layout.placements) if (p !== lead) assert.ok(p.x > lead.x, "members right of the lead");
  }
});

test("a small team stays one column at full size, centred", () => {
  const fit = fitMap(groupMapItems(flatTeam(5)), DESKTOP);
  assert.equal(fit.fitScale, 1);
  assert.equal(fit.layout.rows, 5);
  assert.equal(new Set(fit.layout.placements.filter(p => p.depth === 1).map(p => p.x)).size, 1);
  assert.equal(fit.camera.x, Math.round((DESKTOP.width - fit.layout.width) / 2));
  assert.equal(fit.boxHeight, fit.layout.height, "the box is as tall as the map, not the screen");
  // The lead sits level with the middle of its members.
  const lead = fit.layout.placements.find(p => p.node.id === "lead")!;
  const members = fit.layout.placements.filter(p => p.depth === 1);
  assert.equal(lead.y + lead.height / 2, (members[0]!.y + members.at(-1)!.y) / 2 + MAP_NODE.height / 2);
});

test("thirty members wrap into columns reached by a bus, keeping edges clear of pills", () => {
  const nodes = groupMapItems(flatTeam(30));
  const fit = fitMap(nodes, DESKTOP);
  assert.ok(fit.layout.rows < 30);
  assert.ok(new Set(fit.layout.placements.filter(p => p.depth === 1).map(p => p.x)).size > 1);
  assertSound(fit.layout, nodes);
});

test("depth 3: lead → member → member's member → its member, one column per depth", () => {
  const items = [item("lead", null, null), item("a", "lead", "plan"), item("b", "lead", "docs"),
    item("a1", "a", "build"), item("a2", "a", "build"), item("a1x", "a1", "test", { subagents: 3 }), item("b1", "b", "test")];
  for (const expanded of [new Set<string>(), new Set([mapGroupId("a", "build")])]) {
    const nodes = groupMapItems(items, expanded);
    const layout = fitMap(nodes, DESKTOP).layout;
    assertSound(layout, nodes);
    const at = (id: string) => layout.placements.find(p => p.node.id === id)!;
    assert.equal(at("lead").depth, 0);
    assert.equal(at("a").depth, 1);
    assert.equal(at("a1x").depth, expanded.size ? 4 : 3, "under the group, or under its member when open");
    assert.ok(at("lead").x < at("a").x);
    // The subagent mark sits right of its pill, and the edge out of a parent starts after it.
    assert.deepEqual(at("a1x").mark, { x: at("a1x").x + at("a1x").width, y: at("a1x").y, width: MAP_NODE.mark, height: MAP_NODE.height });
    const columnXs = new Map<number, Set<number>>();
    for (const p of layout.placements) columnXs.set(p.depth, (columnXs.get(p.depth) ?? new Set()).add(p.x));
    for (const xs of columnXs.values()) assert.equal(xs.size, 1, "one column per depth");
  }
});

test("a parent with both branches and many leaves stacks branches, then leaf columns, without crossings", () => {
  const items = [item("lead", null, null), item("a", "lead", "plan"), item("a1", "a", "x"), item("a2", "a1", "y"),
    ...Array.from({ length: 14 }, (_, i) => item("l" + i, "lead", "leaf" + i))];
  const nodes = groupMapItems(items);
  for (const rows of [Infinity, 7, 5, 3, 1]) assertSound(layoutMap(nodes, "right", rows), nodes);
});

test("corrupt parent links (a cycle, a missing parent) still draw every node", () => {
  const nodes = groupMapItems([item("a", "b", null), item("b", "a", null), item("c", "missing", null), item("d", "d", null)]);
  for (const direction of ["right", "down"] as const) {
    const layout = layoutMap(nodes, direction, direction === "down" ? 400 : Infinity);
    assert.deepEqual(layout.placements.map(p => p.node.id).sort(), ["a", "b", "c", "d"]);
  }
});

test(`below ${MAP_DOWN_WIDTH}px the map runs top to bottom, pills as wide as the box`, () => {
  const items = [item("lead", null, null), item("a", "lead", "plan"), item("a1", "a", "build", { subagents: 1 }), item("a1x", "a1", "test"), item("b", "lead", "docs")];
  const nodes = groupMapItems(items);
  const fit = fitMap(nodes, { width: 358, height: 600 });
  assert.equal(fit.layout.direction, "down");
  assert.equal(fit.fallback, false);
  assert.equal(fit.fitScale, 1);
  assert.deepEqual(fit.layout.placements.map(p => p.node.id), ["lead", "a", "a1", "a1x", "b"], "branch order");
  for (const p of fit.layout.placements) {
    assert.equal(p.x, p.depth * MAP_NODE.indent);
    assert.equal(p.x + p.width + MAP_NODE.mark, 358, "pill and mark room fill the width");
  }
  assert.deepEqual(fit.camera, { scale: 1, x: 0, y: 0 });
  assertSound(fit.layout, nodes);
  // Thirty members grow downward; the page scrolls rather than the map shrinking.
  const tall = fitMap(groupMapItems(flatTeam(30)), { width: 390, height: 600 });
  assert.equal(tall.fitScale, 1);
  assert.equal(tall.boxHeight, tall.layout.height);
});

test("top to bottom never shrinks labels: a tree too deep for the width falls back to the compact rows", () => {
  // A phone (390px screen, 358px map): depth 3 at full size, pills no narrower than their least width.
  const items = [item("lead", null, null), item("a", "lead", "a"), item("b", "a", "b"), item("c", "b", "c")];
  const phone = fitMap(groupMapItems(items), { width: 358, height: 600 });
  assert.equal(phone.fallback, false);
  assert.equal(phone.fitScale, 1);
  assert.equal(phone.camera.scale, 1);
  assert.ok(phone.layout.placements.every(p => p.width >= MAP_NODE.minWidth));
  // Each level takes 24px; at 358px the eighth level still fits, the ninth does not.
  const chain = (depth: number) => groupMapItems([item("n0", null, null), ...Array.from({ length: depth }, (_, i) => item("n" + (i + 1), "n" + i, "r" + i))]);
  assert.equal(fitMap(chain(8), { width: 358, height: 600 }).fallback, false);
  const deep = fitMap(chain(9), { width: 358, height: 600 });
  assert.equal(deep.fallback, true);
  assert.equal(deep.fitScale, 1, "never scaled below full size");
  assert.equal(fitMap(chain(4), { width: 150, height: 600 }).fallback, true);
  assert.equal(fitMap(chain(1), { width: 0, height: 600 }).fallback, true, "unmeasured");
});

test("the arrangement follows modeWidth, so opening the details panel only rescales", () => {
  const nodes = groupMapItems(flatTeam(30));
  const closed = fitMap(nodes, { width: 1380, height: 600 }, 996);
  const open = fitMap(nodes, { width: 996, height: 600 }, 996);
  assert.equal(closed.layout.rows, open.layout.rows);
  assert.deepEqual(closed.layout.placements.map(p => [p.x, p.y]), open.layout.placements.map(p => [p.x, p.y]));
  // A modeWidth under the down width picks top to bottom for both.
  assert.equal(fitMap(nodes, { width: 900, height: 600 }, 500).layout.direction, "down");
});

// ── Zoom and pan ─────────────────────────────────────────────────────

test("zoom and pan turn on only when fitting would make nodes unreadable", () => {
  const nodes = groupMapItems(flatTeam(30));
  const small = { width: 600, height: 300 };
  const fit = fitMap(nodes, small);
  assert.equal(fit.zoomable, true);
  assert.ok(fit.fitScale < MIN_READABLE_SCALE);
  assert.equal(fit.boxHeight, Math.min(small.height, Math.ceil(fit.layout.height)), "the box keeps room to pan in, no more");
  // "Show all" is the starting camera: the whole map, centred.
  assert.ok(fit.layout.width * fit.camera.scale <= small.width + 0.5 && fit.layout.height * fit.camera.scale <= small.height + 0.5);
  assert.ok(fit.camera.x >= 0 && fit.camera.y >= 0);
  assert.equal(fitMap(nodes, DESKTOP).zoomable, false);
});

test("a wide, short map that must zoom does not keep an empty band under it", () => {
  // The details panel is open: a deep but small team is width-bound in a 600px-high box.
  const items = [item("lead", null, "Lead"), item("a", "lead", "Review"), item("b", "a", "Mobile"), item("c", "b", "Layout"), item("d", "lead", "Quality")];
  const fit = fitMap(groupMapItems(items), { width: 640, height: 600 });
  assert.equal(fit.zoomable, true);
  assert.ok(fit.boxHeight <= Math.ceil(fit.layout.height), `${fit.boxHeight} > ${fit.layout.height}`);
  assert.ok(fit.boxHeight >= Math.ceil(fit.layout.height * fit.fitScale));
  // Every node can still be shown at full size by panning sideways only, and zooming stops there:
  // further in would cut the nodes off at the top and bottom of the short box.
  assert.ok(fit.layout.height <= fit.boxHeight);
  assert.ok(fit.maxScale >= 1 && fit.layout.height * fit.maxScale <= fit.boxHeight + 1e-6, String(fit.maxScale));
  const box = { width: 640, height: fit.boxHeight };
  const zoomed = zoomCamera(fit.camera, 10, { x: 320, y: fit.boxHeight / 2 }, fit.layout, box, fit.fitScale, fit.maxScale);
  assert.ok(zoomed.scale <= fit.maxScale + 1e-9);
  assert.equal(zoomed.y, clampCamera(zoomed, fit.layout, box, fit.fitScale, fit.maxScale).y);
  // A map taller than the box keeps the full zoom range (it pans up and down anyway).
  const tall = fitMap(groupMapItems(flatTeam(30)), { width: 600, height: 300 });
  assert.equal(tall.boxHeight, 300);
  assert.equal(tall.maxScale, MAX_MAP_SCALE);
});

test("the camera stays in bounds: scale between fit and max, edges never pulled inside the box", () => {
  const content = { width: 908, height: 402 };
  const view = { width: 600, height: 300 };
  const min = 0.66;
  // Out-of-range scales are clamped.
  assert.equal(clampCamera({ scale: 9, x: 0, y: 0 }, content, view, min).scale, MAX_MAP_SCALE);
  assert.equal(clampCamera({ scale: 0.1, x: 0, y: 0 }, content, view, min).scale, min);
  // At scale 1 the map is larger than the box: it may move only until its far edge meets the box's.
  const far = clampCamera({ scale: 1, x: -5000, y: -5000 }, content, view, min);
  assert.deepEqual(far, { scale: 1, x: view.width - content.width, y: view.height - content.height });
  const near = clampCamera({ scale: 1, x: 300, y: 300 }, content, view, min);
  assert.deepEqual(near, { scale: 1, x: 0, y: 0 });
  // Smaller than the box along an axis: centred there, whatever the drag.
  const wide = clampCamera({ scale: 1, x: -100, y: 50 }, { width: 908, height: 100 }, view, min);
  assert.deepEqual(wide, { scale: 1, x: -100, y: 100 });
  // Garbage in still gives a usable camera.
  const nan = clampCamera({ scale: Number.NaN, x: Number.NaN, y: Number.POSITIVE_INFINITY }, content, view, min);
  assert.ok(Number.isFinite(nan.scale) && Number.isFinite(nan.x) && Number.isFinite(nan.y));
});

test("zooming keeps the point under the pointer still; panning stops at the bounds", () => {
  const content = { width: 908, height: 402 };
  const view = { width: 600, height: 300 };
  const start = clampCamera({ scale: 0.66, x: 0, y: 0 }, content, view, 0.66);
  const anchor = { x: 300, y: 150 };
  const mapPoint = { x: (anchor.x - start.x) / start.scale, y: (anchor.y - start.y) / start.scale };
  const zoomed = zoomCamera(start, 1.25, anchor, content, view, 0.66);
  assert.ok(Math.abs(zoomed.scale - 0.825) < 1e-9);
  assert.ok(Math.abs(mapPoint.x * zoomed.scale + zoomed.x - anchor.x) <= 1, "x stays under the pointer");
  assert.ok(Math.abs(mapPoint.y * zoomed.scale + zoomed.y - anchor.y) <= 1, "y stays under the pointer");
  // Zooming out past "Show all" stops there.
  assert.equal(zoomCamera(zoomed, 0.1, anchor, content, view, 0.66).scale, 0.66);
  assert.equal(zoomCamera(zoomed, 100, anchor, content, view, 0.66).scale, MAX_MAP_SCALE);
  const panned = panCamera({ scale: 1, x: 0, y: 0 }, -50, -20, content, view, 0.66);
  assert.deepEqual(panned, { scale: 1, x: -50, y: -20 });
  assert.deepEqual(panCamera(panned, 10_000, 10_000, content, view, 0.66), { scale: 1, x: 0, y: 0 });
});

test("keyboard focus on a node off screen moves the camera just enough to show it", () => {
  const content = { width: 908, height: 402 };
  const view = { width: 600, height: 300 };
  const camera = { scale: 1, x: 0, y: 0 };
  const rect = { x: 700, y: 350, width: 176, height: 30 };
  const shown = revealInCamera(camera, rect, content, view, 0.66);
  assert.ok(rect.x + shown.x >= 0 && rect.x + rect.width + shown.x <= view.width);
  assert.ok(rect.y + shown.y >= 0 && rect.y + rect.height + shown.y <= view.height);
  assert.deepEqual(revealInCamera(camera, { x: 10, y: 10, width: 176, height: 30 }, content, view, 0.66), camera, "already visible");
});

test("Tab goes through the map branch by branch, parents first", () => {
  const items = [item("lead", null, null), item("a", "lead", "x"), item("b", "lead", "y"), item("a1", "a", "z"), item("b1", "b", "z")];
  const layout = fitMap(groupMapItems(items), DESKTOP).layout;
  assert.deepEqual(mapFocusOrder(layout).map(node => node.id), ["lead", "a", "a1", "b", "b1"]);
});

// ── Role colors ──────────────────────────────────────────────────────

test("role colors go by first appearance, start over after six, and skip the lead", () => {
  const slots = roleColorSlots([null, "a", "b", "a", "", undefined, "c", "d", "e", "f", "g", "h"]);
  assert.deepEqual([...slots], [["a", 0], ["b", 1], ["c", 2], ["d", 3], ["e", 4], ["f", 5], ["g", 0], ["h", 1]]);
  assert.equal(ROLE_COLOR_COUNT, 6);
});

const toLinear = (v: number) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map(at => toLinear(parseInt(hex.slice(at, at + 2), 16)));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const contrast = (a: string, b: string) => { const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m); return (x! + 0.05) / (y! + 0.05); };
const theme = (surface0: string) => ({ surface0, surface1: surface0, surface2: surface0, foreground: "#888888", foregroundMuted: "#888888", border: "#888888" }) as Parameters<typeof palette>[0];

// OKLab distance (Björn Ottosson's matrices); about 0.02 is a just-noticeable difference.
const oklab = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map(at => toLinear(parseInt(hex.slice(at, at + 2), 16))) as [number, number, number];
  const [l, m, s] = [0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b, 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b,
    0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b].map(Math.cbrt) as [number, number, number];
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
};
const distance = (a: string, b: string) => Math.hypot(...oklab(a).map((v, i) => v - oklab(b)[i]!));

test("role colors: every pair and every status color stay far apart in both themes", () => {
  for (const background of ["#1a1a1a", "#ffffff"]) {
    const p = palette(theme(background));
    const colors = roleColors(p);
    for (const [i, a] of colors.entries()) {
      assert.ok(contrast(a, background) >= 5.5, `${a} on ${background}`);
      for (const status of [p.running, p.danger, p.warning, p.success]) assert.ok(distance(a, status) >= 0.11, `${a} vs status ${status}`);
      for (const b of colors.slice(i + 1)) assert.ok(distance(a, b) >= 0.1, `${a} vs ${b} on ${background}`);
    }
  }
});

test("role colors: six distinct hues per theme, readable as lines on both backgrounds, none a status color", () => {
  for (const background of ["#101010", "#ffffff"]) {
    const p = palette(theme(background));
    const colors = roleColors(p);
    assert.equal(colors.length, ROLE_COLOR_COUNT);
    assert.equal(new Set(colors).size, ROLE_COLOR_COUNT);
    for (const color of colors) {
      assert.match(color, /^#[0-9a-f]{6}$/);
      assert.ok(contrast(color, background) >= 3, `${color} on ${background}`);
      assert.ok(![p.running, p.danger, p.warning, p.success, p.muted].includes(color));
    }
  }
  assert.notDeepEqual(roleColors(palette(theme("#101010"))), roleColors(palette(theme("#ffffff"))));
});

// ── A team record as map items ───────────────────────────────────────

const ai = { providerId: "codex", modelId: "model", thinkingOptionId: null, modeId: null };
const now = "2026-12-14T00:00:00.000Z";
const permissions = { canDelegate: true, canCreateWorktree: false };
const session = (id: string, status: TeamSession["status"] = "running"): TeamSession => ({ id, workspaceId: "workspace", agentId: "agent-" + id, status, ai, createdAt: now });
const member = (id: string, roleId: string, parentMemberId: string | null = null, status: TeamSession["status"] = "running"): TeamMember =>
  ({ ...session(id, status), roleId, task: "Task " + id, parentMemberId });
const record = (): TeamRecord => ({
  ...createTeamDraft({
    id: "team", hostId: "host", workspaceId: "workspace", projectId: "project", createdAt: now,
    composition: { name: "Team", goal: "Goal", plannerAi: ai, leaderAi: ai, leaderInstructions: "Lead", limits: { ...DEFAULT_TEAM_LIMITS },
      roles: ["plan", "review", "docs", "design"].map(id => ({ id, name: id, instructions: id, ai, permissions })) },
  }),
  status: "active", leader: session("lead"),
  members: [member("p", "plan"), member("r1", "review", "p"), member("r2", "review", "p", "failed"), member("old", "docs", null, "archived"),
    member("o1", "docs", "old"), member("r3", "review")],
});

test("a team record becomes map items: role groups undone, unheld roles under the lead", () => {
  const team = record();
  const model = teamGraph(team);
  const items = teamMapItems(team, model, id => id === "p" ? 2 : 0);
  const byId = new Map(items.map(entry => [entry.id, entry]));
  assert.equal(byId.get("lead")!.kind, "leader");
  assert.equal(byId.get("lead")!.groupKey, null);
  assert.equal(byId.get("r1")!.parentId, "p", "real parent, not teamGraph's role group");
  assert.equal(byId.get("r1")!.groupKey, "review");
  assert.equal(byId.get("old")!.historical, true);
  assert.equal(byId.get("old")!.groupKey, null);
  assert.equal(byId.get("p")!.subagents, 2);
  assert.deepEqual(items.filter(entry => entry.waiting).map(entry => [entry.id, entry.parentId, entry.kind]), [["waiting:design", "lead", "waiting"]]);
  // r1 and r2 share parent and role; r3 is the same role under the lead and stays apart.
  const nodes = groupMapItems(items);
  const groups = nodes.filter(node => node.kind === "group");
  assert.deepEqual(groups.map(group => group.kind === "group" ? group.members.map(entry => entry.id) : []), [["r1", "r2"]]);
  assertSound(fitMap(nodes, DESKTOP).layout, nodes);
});

test("team role colors follow the composition, so they hold as sessions come and go", () => {
  const team = record();
  assert.deepEqual([...teamRoleColorSlots(team)], [["plan", 0], ["review", 1], ["docs", 2], ["design", 3]]);
  const fewer = { ...team, members: team.members.filter(entry => entry.roleId !== "plan") };
  assert.equal(teamRoleColorSlots(fewer).get("review"), 1);
  const stray = { ...team, members: [...team.members, member("s", "gone")] };
  assert.equal(teamRoleColorSlots(stray).get("gone"), 4);
});

test("status changes never move or resize nodes", () => {
  const items = [item("lead", null, null), item("a", "lead", "x"), item("b", "lead", "x"), item("c", "lead", "y", { subagents: 1 }), item("c1", "c", "z")];
  const shape = (status: string) => {
    const fit = fitMap(groupMapItems(items.map(entry => ({ ...entry, status }))), DESKTOP);
    return fit.layout.placements.map(p => [p.node.id, p.x, p.y, p.width, p.height]);
  };
  const running = shape("running");
  for (const status of ["failed", "blocked", "idle", "queued", "creating"]) assert.deepEqual(shape(status), running);
});

test("a canvas shows the whole map centred with room around it, and zooms from half that scale to the most", () => {
  const nodes = mapLogic.groupMapItems([{ id: "lead", parentId: null, groupKey: null, status: "running" },
    ...Array.from({ length: 4 }, (_, i) => ({ id: "m" + i, parentId: "lead", groupKey: "r" + i, status: "running" }))]);
  const base = mapLogic.fitMap(nodes, { width: 800, height: 600 });
  assert.equal(base.zoomable, false, "it fits without zoom");
  const canvas = mapLogic.canvasFit(base, 800, 600);
  const { pad, minHeight, minShare, controls } = mapLogic.MAP_CANVAS;
  assert.equal(canvas.zoomable, true);
  assert.equal(canvas.maxScale, mapLogic.MAX_MAP_SCALE);
  assert.ok(canvas.fitScale <= 1 && canvas.layout.width * canvas.fitScale <= 800 - 2 * pad);
  assert.equal(canvas.minScale, canvas.fitScale * minShare);
  assert.ok(canvas.boxHeight >= minHeight && canvas.boxHeight >= canvas.layout.height * canvas.fitScale + 2 * pad + controls - 1);
  // Centred both ways.
  assert.ok(Math.abs(canvas.camera.x * 2 + canvas.layout.width * canvas.fitScale - 800) <= 1);
  // Centred above the band the zoom controls take.
  assert.ok(Math.abs(canvas.camera.y * 2 + canvas.layout.height * canvas.fitScale - (canvas.boxHeight - controls)) <= 1);
  // A top-to-bottom map on a narrow screen is never scaled.
  const narrow = mapLogic.fitMap(nodes, { width: 400, height: 600 });
  assert.deepEqual(mapLogic.canvasFit(narrow, 400, 600), mapLogic.plainFit(narrow));
});

test("regions stack each project's trees in an area of its own, with a name band and room around them", () => {
  const items = [
    { id: "a", parentId: null, groupKey: null, status: "running", region: "one" },
    { id: "a1", parentId: "a", groupKey: "x", status: "running", region: "one" },
    { id: "b", parentId: null, groupKey: null, status: "idle", region: "two" },
    { id: "b1", parentId: "b", groupKey: "y", status: "idle", region: "two" },
    { id: "b2", parentId: "b", groupKey: "z", status: "idle", region: "two" },
  ];
  const nodes = mapLogic.groupMapItems(items);
  const plain = mapLogic.layoutMap(nodes, "right");
  const regionOf = (node: (typeof nodes)[number]) => (node.kind === "item" ? node.item : node.members[0]!).region;
  const { layout, regions } = mapLogic.regionLayout(plain, regionOf);
  const { header, pad, gap } = mapLogic.MAP_REGION;
  assert.deepEqual(regions.map(region => region.key), ["one", "two"]);
  // Areas run the full width, one under the other with a gap.
  for (const { rect } of regions) assert.deepEqual([rect.x, rect.width], [0, plain.width + 2 * pad]);
  assert.equal(regions[1]!.rect.y, regions[0]!.rect.y + regions[0]!.rect.height + gap);
  assert.equal(layout.height, regions[1]!.rect.y + regions[1]!.rect.height);
  // Every node sits inside its own area, below the name band.
  for (const placement of layout.placements) {
    const { rect } = regions.find(region => region.key === regionOf(placement.node))!;
    assert.ok(placement.x >= rect.x + pad && placement.x + placement.width <= rect.x + rect.width - pad);
    assert.ok(placement.y >= rect.y + header && placement.y + placement.height <= rect.y + rect.height - pad + 1);
  }
  // Edges move with their child's area, so each still ends at its child.
  for (const edge of layout.edges) {
    const child = layout.placements.find(placement => placement.node.id === edge.childId)!;
    const end = edge.segments.at(-1)!;
    assert.ok(Math.abs(end.x + end.width - child.x) <= 1);
  }
  assert.deepEqual(mapLogic.regionLayout(mapLogic.layoutMap([], "right"), () => "x").regions, []);
});

test("areas widen to the room they are shown in", () => {
  const nodes = mapLogic.groupMapItems([{ id: "a", parentId: null, groupKey: null, status: "idle", region: "one" }]);
  const plain = mapLogic.layoutMap(nodes, "right");
  const { regions, layout } = mapLogic.regionLayout(plain, () => "one", 900);
  assert.equal(regions[0]!.rect.width, 900);
  assert.equal(layout.width, 900);
  assert.equal(mapLogic.regionLayout(plain, () => "one", 10).regions[0]!.rect.width, plain.width + 2 * mapLogic.MAP_REGION.pad);
});

test("on a free canvas the map can be dragged off centre, but some of it always stays in view", () => {
  const content = { width: 400, height: 100 };
  const box = { width: 800, height: 300 };
  // Not free: a map smaller than the box stays centred whatever the drag.
  assert.deepEqual(mapLogic.panCamera({ scale: 1, x: 200, y: 100 }, 150, 50, content, box, 0.5, 1.5), { scale: 1, x: 200, y: 100 });
  // Free: it follows the drag.
  assert.deepEqual(mapLogic.panCamera({ scale: 1, x: 200, y: 100 }, 150, 50, content, box, 0.5, 1.5, true), { scale: 1, x: 350, y: 150 });
  // Pushed far out, the last `MAP_KEEP_IN_VIEW` pixels stay inside, on every side.
  const keep = mapLogic.MAP_KEEP_IN_VIEW;
  assert.deepEqual(mapLogic.panCamera({ scale: 1, x: 0, y: 0 }, 5000, 5000, content, box, 0.5, 1.5, true), { scale: 1, x: 800 - keep, y: 300 - keep });
  assert.deepEqual(mapLogic.panCamera({ scale: 1, x: 0, y: 0 }, -5000, -5000, content, box, 0.5, 1.5, true), { scale: 1, x: keep - 400, y: keep - 100 });
  // A canvas fit is free; a plain fit is not.
  const nodes = mapLogic.groupMapItems([{ id: "a", parentId: null, groupKey: null, status: "idle" }]);
  const base = mapLogic.fitMap(nodes, { width: 800, height: 600 });
  assert.equal(mapLogic.canvasFit(base, 800, 600).free, true);
  assert.equal(mapLogic.plainFit(base).free, false);
});

test("on a canvas teams and areas use the room beside them, never overlapping, and small changes keep the arrangement", () => {
  type Entry = MapItem & { area: string };
  const tree = (area: string, name: string, members: number): Entry[] => [{ ...item(area + name, null, null), area },
    ...Array.from({ length: members }, (_, i) => ({ ...item(area + name + i, area + name, "r" + i), area }))];
  const items = [...["a", "b", "c", "d", "e"].flatMap(name => tree("h1/one", name, 3)), ...tree("h1/two", "a", 4), ...tree("h2/one", "a", 9),
    ...["x", "y", "z"].flatMap(name => tree("h2/one", name, 0))];
  const areaOf = (node: MapNode<Entry>) => (node.kind === "item" ? node.item : node.members[0]!).area;
  const room = { width: 1200, height: 700 };
  const pack = (list: Entry[], plan?: MapPlan | null) =>
    packRegions(mapLogic.layoutMap(mapLogic.groupMapItems(list), "right"), areaOf, room, key => key.split("/")[0]!, plan);
  const packed = pack(items);
  const { layout, regions } = packed;
  const scale = (size: { width: number; height: number }) => Math.min(1, room.width / size.width, room.height / size.height);
  const stacked = mapLogic.regionLayout(mapLogic.layoutMap(mapLogic.groupMapItems(items), "right"), areaOf, 0, key => key.split("/")[0]!).layout;
  assert.ok(scale(layout) > 1.5 * scale(stacked), "shown much larger than in one line");
  type Rect = { x: number; y: number; width: number; height: number };
  const inside = (r: Rect, o: Rect) => r.x >= o.x && r.y >= o.y && r.x + r.width <= o.x + o.width && r.y + r.height <= o.y + o.height;
  const apart = (list: Rect[]) => list.forEach((r, i) => list.slice(i + 1).forEach(o =>
    assert.ok(r.x + r.width <= o.x || o.x + o.width <= r.x || r.y + r.height <= o.y || o.y + o.height <= r.y)));
  const rect = (key: string) => regions.find(region => region.key === key)!.rect;
  apart(regions.filter(region => region.outer).map(region => region.rect));
  apart(regions.filter(region => !region.outer).map(region => region.rect));
  apart(layout.placements);
  for (const region of regions) assert.ok(inside(region.rect, region.outer ? { x: 0, y: 0, ...layout } : rect(region.key.split("/")[0]!)));
  assert.equal(layout.placements.length, items.length);
  for (const p of layout.placements) assert.ok(inside(p, rect(areaOf(p.node))));
  // A lead's members still stand in one column, and edges end at their child.
  assert.equal(new Set(layout.placements.filter(p => p.node.parentId === "h2/onea").map(p => p.x)).size, 1);
  for (const edge of layout.edges) {
    const child = layout.placements.find(p => p.node.id === edge.childId)!;
    const end = edge.segments.at(-1)!;
    assert.ok(Math.abs(end.x + end.width - child.x) <= 1 && Math.abs(end.y - (child.y + child.height / 2)) <= 1);
  }
  // A subagent that starts under a member keeps every team in its column; a new team plans again.
  const more = pack([...items, { ...item("sub", "h1/onea0", null), area: "h1/one" }], packed.plan);
  assert.equal(more.plan, packed.plan);
  assert.notEqual(pack([...items, ...tree("h2/one", "new", 2)], packed.plan).plan, packed.plan);
  assert.deepEqual(pack([]).regions, []);
});

test("a stacked map keeps a lead's members in one column however many there are", () => {
  const nodes = mapLogic.groupMapItems([item("lead", null, null), ...Array.from({ length: 30 }, (_, i) => item("m" + i, "lead", "r" + i))]);
  const columns = (stacked: boolean) => new Set(mapLogic.fitMap(nodes, { width: 1000, height: 600 }, 1000, stacked).layout.placements
    .filter(p => p.depth === 1).map(p => p.x)).size;
  assert.ok(columns(false) > 1);
  assert.equal(columns(true), 1);
});

test("a host's box holds its projects' areas, with a name band and room of its own", () => {
  const entry = (id: string, region: string) => ({ id, parentId: null, groupKey: null, status: "idle", region });
  const nodes = mapLogic.groupMapItems([entry("a", "h1/one"), entry("b", "h1/two"), entry("c", "h2/one")]);
  const regionOf = (node: (typeof nodes)[number]) => (node.kind === "item" ? node.item : node.members[0]!).region;
  const { layout, regions } = mapLogic.regionLayout(mapLogic.layoutMap(nodes, "right"), regionOf, 900, key => key.split("/")[0]!);
  const { header, pad, gap } = mapLogic.MAP_REGION;
  assert.deepEqual(regions.map(region => [region.key, !!region.outer]), [["h1", true], ["h1/one", false], ["h1/two", false], ["h2", true], ["h2/one", false]]);
  const rect = (key: string) => regions.find(region => region.key === key)!.rect;
  for (const key of ["h1/one", "h1/two", "h2/one"]) {
    const box = rect(key.split("/")[0]!), area = rect(key);
    assert.deepEqual([area.x, area.width], [box.x + pad, box.width - 2 * pad]);
    assert.ok(area.y >= box.y + header && area.y + area.height <= box.y + box.height - pad);
  }
  assert.equal(rect("h1/two").y + rect("h1/two").height + pad, rect("h1").y + rect("h1").height);
  assert.equal(rect("h2").y, rect("h1").y + rect("h1").height + gap);
  assert.deepEqual([layout.width, layout.height], [900, rect("h2").y + rect("h2").height]);
  for (const placement of layout.placements) {
    const area = rect(regionOf(placement.node));
    assert.ok(placement.x === area.x + pad && placement.y === area.y + header + pad);
  }
});
