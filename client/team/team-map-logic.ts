// The detailed team map as a node graph: small pill nodes laid out left to right (lead → members →
// members they started), sized to fit the map, with zoom and pan only when fitting would make the
// nodes too small to read. Pure and independent of team records, so any screen that can describe its
// sessions as `MapItem`s (an Atrium team, or a team detected from a session's children) draws the
// same map.

/** One session, or one role nobody holds yet, before grouping. */
export type MapItem = {
  id: string;
  parentId: string | null;
  /** Siblings under one parent with the same key (two or more) become one "role ×N" node. null:
   * never grouped (the lead, roles nobody holds, ended ancestors). */
  groupKey: string | null;
  status: string;
  /** A role nobody holds yet: drawn dashed. */
  waiting?: boolean;
  /** An ended ancestor, shown only to explain a live descendant's lineage. */
  historical?: boolean;
  /** The AI app's own subagents running under it: a small mark and count beside the node, not nodes. */
  subagents?: number;
  /** One of the AI app's own subagents as a node under its session (the project map): not a session. */
  subagent?: boolean;
  /** A chat outside any team. */
  standalone?: boolean;
};

export type MapItemNode<T extends MapItem = MapItem> = { kind: "item"; id: string; parentId: string | null; item: T };
export type MapGroupNode<T extends MapItem = MapItem> = {
  kind: "group"; id: string; parentId: string | null; groupKey: string;
  members: readonly T[];
  /** Expanded: its members are drawn as nodes after it. Collapsed: they are not, and anything they
   * started hangs from the group node. */
  expanded: boolean;
  /** The members' subagents together while closed; 0 while open (each member shows its own). */
  subagents: number;
};
export type MapNode<T extends MapItem = MapItem> = MapItemNode<T> | MapGroupNode<T>;

export const mapGroupId = (parentId: string | null, groupKey: string) => "group:" + JSON.stringify([parentId, groupKey]);

export const mapNodeSubagents = (node: MapNode) => Math.max(0, node.kind === "item" ? node.item.subagents ?? 0 : node.subagents);

/** Groups sibling items of one role (two or more under the same parent). Each group takes the place
 * of its first member. `expanded` holds the group IDs to draw open. */
export function groupMapItems<T extends MapItem>(items: readonly T[], expanded: ReadonlySet<string> = new Set()): MapNode<T>[] {
  const groupable = (item: T) => item.groupKey !== null && !item.waiting && !item.historical;
  const sizes = new Map<string, number>();
  for (const item of items) if (groupable(item)) {
    const key = mapGroupId(item.parentId, item.groupKey!);
    sizes.set(key, (sizes.get(key) ?? 0) + 1);
  }
  const groups = new Map<string, MapGroupNode<T> & { members: T[] }>();
  /** A collapsed group's member → the group, for whatever that member started. */
  const into = new Map<string, string>();
  const nodes: MapNode<T>[] = [];
  for (const item of items) {
    const key = groupable(item) ? mapGroupId(item.parentId, item.groupKey!) : "";
    if (!key || (sizes.get(key) ?? 0) < 2) {
      nodes.push({ kind: "item", id: item.id, parentId: item.parentId, item });
      continue;
    }
    let group = groups.get(key);
    if (!group) {
      group = { kind: "group", id: key, parentId: item.parentId, groupKey: item.groupKey!, members: [], expanded: expanded.has(key), subagents: 0 };
      groups.set(key, group);
      nodes.push(group);
    }
    group.members.push(item);
    // Open, each member shows its own.
    if (!group.expanded) group.subagents += Math.max(0, item.subagents ?? 0);
    if (group.expanded) nodes.push({ kind: "item", id: item.id, parentId: key, item });
    else into.set(item.id, key);
  }
  return nodes.map(node => node.parentId && into.has(node.parentId) ? { ...node, parentId: into.get(node.parentId)! } : node);
}

// ── Layout ───────────────────────────────────────────────────────────

/** Node sizes at scale 1. A pill is `height` tall and `width` wide; `mark` is the room right of it
 * for the subagent mark; `columnGap` holds the edges between columns. */
export const MAP_NODE = { height: 30, width: 176, minWidth: 120, mark: 28, columnGap: 40, rowGap: 10, indent: 24, bus: 12 } as const;
/** Fitting below this scale makes labels too small to read: zoom and pan turn on instead. */
export const MIN_READABLE_SCALE = 0.8;
/** How far the map may be zoomed in. */
export const MAX_MAP_SCALE = 1.5;
/** Below this map width the graph runs top to bottom. */
export const MAP_DOWN_WIDTH = 520;

export type MapRect = { x: number; y: number; width: number; height: number };
/** A thin box along one run of an edge, as `GraphStroke` (1 wide or 1 tall). */
export type MapSegment = MapRect;
/** `depth` counts from the root; `mark` is where the subagent mark sits, or null without one. */
export type MapPlacement<N extends MapNode = MapNode> = MapRect & { node: N; depth: number; mark: MapRect | null };
/** An edge's runs in order from the parent to the child. */
export type MapEdge = { parentId: string; childId: string; segments: MapSegment[] };
export type MapDirection = "right" | "down";
export type MapLayout<N extends MapNode = MapNode> = {
  direction: MapDirection; width: number; height: number;
  placements: MapPlacement<N>[]; edges: MapEdge[];
  /** At most this many childless siblings stand in one column before the next column starts. */
  rows: number;
};

type Tree<N extends MapNode> = { roots: N[]; children: Map<string, N[]> };

function buildTree<N extends MapNode>(nodes: readonly N[]): Tree<N> {
  const byId = new Map(nodes.map(node => [node.id, node]));
  const children = new Map<string, N[]>();
  const roots: N[] = [];
  for (const node of nodes) {
    if (node.parentId && node.parentId !== node.id && byId.has(node.parentId)) children.set(node.parentId, [...children.get(node.parentId) ?? [], node]);
    else roots.push(node);
  }
  // A cycle in corrupt input must not hide its nodes: start a root at the first node not reached.
  const reached = new Set<string>();
  const reach = (node: N) => {
    if (reached.has(node.id)) return;
    reached.add(node.id);
    for (const child of children.get(node.id) ?? []) reach(child);
  };
  roots.forEach(reach);
  for (const node of nodes) if (!reached.has(node.id)) {
    // Cut it from its parent so the cycle becomes a branch.
    const siblings = children.get(node.parentId!);
    if (siblings) children.set(node.parentId!, siblings.filter(sibling => sibling.id !== node.id));
    roots.push(node);
    reach(node);
  }
  return { roots, children };
}

const segment = (x1: number, y1: number, x2: number, y2: number): MapSegment =>
  ({ x: Math.min(x1, x2), y: Math.min(y1, y2), width: Math.max(1, Math.abs(x2 - x1)), height: Math.max(1, Math.abs(y2 - y1)) });

/** Runs through `points` (each turn a corner), skipping runs of no length. */
function route(points: readonly [number, number][]): MapSegment[] {
  const runs: MapSegment[] = [];
  for (let i = 1; i < points.length; i++) {
    const [x1, y1] = points[i - 1]!;
    const [x2, y2] = points[i]!;
    if (x1 !== x2 || y1 !== y2) runs.push(segment(x1, y1, x2, y2));
  }
  return runs;
}

/** Left to right. Children with children of their own stand one under another, each with its whole
 * branch; childless children follow in columns of at most `rows`, reached by a bus above them (with
 * no limit, all children stand in one column in their own order). A
 * parent sits level with the middle of its first column of children. */
function layoutRight<N extends MapNode>(nodes: readonly N[], rows: number): MapLayout<N> {
  const { height: H, width: W, mark: M, columnGap: GAP, rowGap: ROW, bus: BUS } = MAP_NODE;
  const pitch = W + M + GAP;
  const { roots, children } = buildTree(nodes);
  const kids = (node: N) => children.get(node.id) ?? [];
  type Shape = { branches: N[]; leaves: N[]; perColumn: number; columns: number; height: number; center: number };
  const shapes = new Map<string, Shape>();
  /** A node's block: its height, and where its own pill's middle sits from the block's top. */
  const shape = (node: N): Shape => {
    const known = shapes.get(node.id);
    if (known) return known;
    const all = kids(node);
    // In a single column every child keeps its place, so one that starts something does not jump.
    const branches = all.filter(child => rows === Infinity || kids(child).length > 0);
    const leaves = all.filter(child => !branches.includes(child));
    const perColumn = Math.max(1, Math.min(rows, leaves.length));
    const columns = leaves.length ? Math.ceil(leaves.length / perColumn) : 0;
    const centers: number[] = [];
    let y = 0;
    for (const branch of branches) {
      const child = shape(branch);
      centers.push(y + child.center);
      y += child.height + ROW;
    }
    if (leaves.length) {
      const gridTop = y + (columns > 1 ? BUS : 0);
      for (let i = 0; i < perColumn; i++) centers.push(gridTop + i * (H + ROW) + H / 2);
      y = gridTop + perColumn * H + (perColumn - 1) * ROW;
    } else if (branches.length) y -= ROW;
    const middle = centers.length ? (centers[0]! + centers.at(-1)!) / 2 : H / 2;
    const center = Math.round(Math.max(0, middle - H / 2)) + H / 2;
    const result = { branches, leaves, perColumn, columns, height: Math.max(H, y, center + H / 2), center };
    shapes.set(node.id, result);
    return result;
  };
  const placements: MapPlacement<N>[] = [];
  const edges: MapEdge[] = [];
  const pill = (node: N, x: number, y: number, depth: number): MapPlacement<N> => {
    const mark = mapNodeSubagents(node) > 0 ? { x: x + W, y, width: M, height: H } : null;
    const p = { node, x, y, width: W, height: H, depth, mark };
    placements.push(p);
    return p;
  };
  const place = (node: N, x: number, top: number, depth: number) => {
    const { branches, leaves, perColumn, columns, center } = shape(node);
    const self = pill(node, x, top + center - H / 2, depth);
    const start: [number, number] = [x + W + (self.mark ? M : 0), top + center];
    const cx = x + pitch;
    const lane = cx - GAP / 2;
    let y = top;
    for (const child of branches) {
      const cy = y + shape(child).center;
      edges.push({ parentId: node.id, childId: child.id, segments: route([start, [lane, start[1]], [lane, cy], [cx, cy]]) });
      place(child, cx, y, depth + 1);
      y += shape(child).height + ROW;
    }
    if (!leaves.length) return;
    const gridTop = y + (columns > 1 ? BUS : 0);
    // The bus runs through the free band above the columns: under the last branch, or at the top.
    const busY = gridTop - (BUS + (branches.length ? ROW : 0)) / 2;
    leaves.forEach((leaf, index) => {
      const column = Math.floor(index / perColumn);
      const lx = cx + column * pitch;
      const ly = gridTop + (index % perColumn) * (H + ROW);
      const cy = ly + H / 2;
      const leafLane = lx - GAP / 2;
      edges.push({ parentId: node.id, childId: leaf.id, segments: route(column === 0
        ? [start, [lane, start[1]], [lane, cy], [lx, cy]]
        : [start, [lane, start[1]], [lane, busY], [leafLane, busY], [leafLane, cy], [lx, cy]]) });
      pill(leaf, lx, ly, depth + 1);
    });
  };
  let top = 0;
  for (const root of roots) {
    place(root, 0, top, 0);
    top += shape(root).height + ROW;
  }
  return bounds({ direction: "right", placements, edges, rows });
}

/** Top to bottom for narrow maps: one node per line in branch order, each indented under its parent.
 * Pills stretch to `fill` (keeping room for the subagent mark), but never below `MAP_NODE.minWidth`. */
function layoutDown<N extends MapNode>(nodes: readonly N[], fill: number): MapLayout<N> {
  const { height: H, mark: M, rowGap: ROW, indent: INDENT } = MAP_NODE;
  const { roots, children } = buildTree(nodes);
  const placements: MapPlacement<N>[] = [];
  const edges: MapEdge[] = [];
  const placed = new Set<string>();
  const visit = (node: N, depth: number, parent?: MapPlacement<N>) => {
    if (placed.has(node.id)) return;
    placed.add(node.id);
    const x = depth * INDENT;
    const y = placements.length * (H + ROW);
    const width = Math.max(MAP_NODE.minWidth, Math.floor(fill) - x - M);
    const mark = mapNodeSubagents(node) > 0 ? { x: x + width, y, width: M, height: H } : null;
    const p = { node, x, y, width, height: H, depth, mark };
    placements.push(p);
    if (parent) {
      const rail = parent.x + INDENT / 2;
      edges.push({ parentId: parent.node.id, childId: node.id, segments: route([[rail, parent.y + H], [rail, y + H / 2], [x, y + H / 2]]) });
    }
    for (const child of children.get(node.id) ?? []) visit(child, depth + 1, p);
  };
  for (const root of roots) visit(root, 0);
  return bounds({ direction: "down", placements, edges, rows: Infinity });
}

function bounds<N extends MapNode>(layout: Omit<MapLayout<N>, "width" | "height">): MapLayout<N> {
  return {
    ...layout,
    width: layout.placements.reduce((max, p) => Math.max(max, p.x + p.width + (p.mark ? p.mark.width : 0)), 0),
    height: layout.placements.reduce((max, p) => Math.max(max, p.y + p.height), 0),
  };
}

/** The graph at scale 1. Right: `size` limits childless siblings per column. Down: pills stretch to
 * the width `size`. */
export function layoutMap<N extends MapNode>(nodes: readonly N[], direction: MapDirection, size: number = Infinity): MapLayout<N> {
  return direction === "down" ? layoutDown(nodes, Number.isFinite(size) ? size : 0) : layoutRight(nodes, Math.max(1, Math.floor(size)));
}

// ── Fitting the map into its box ─────────────────────────────────────

export type MapBox = { width: number; height: number };
/** The map's scale and where its top-left corner sits in the box. */
export type MapCamera = { scale: number; x: number; y: number };

export type MapFit<N extends MapNode = MapNode> = {
  layout: MapLayout<N>;
  /** The scale that shows the whole map (at most 1). */
  fitScale: number;
  /** Fitting needs a scale below `MIN_READABLE_SCALE`: zoom and pan are on, and "Show all" returns to `camera`. */
  zoomable: boolean;
  /** Even top to bottom the map does not fit this width at full size: show the compact rows instead. */
  fallback: boolean;
  /** How tall the map's box should be: the map's own fitted height, or when zoomable at most the
   * map's height at full size (never an empty band under a wide, short map). */
  boxHeight: number;
  /** The most the map may be zoomed in. When the box hugs a wide, short map's height, no more than
   * that height allows, so zooming never cuts the nodes off at the top and bottom. */
  maxScale: number;
  /** "Show all": the whole map, centred (top to bottom: from the left edge). */
  camera: MapCamera;
};

/** Scale that fits `layout` in `box`, at most 1. A height that is not positive counts as no limit. */
const scaleFor = (layout: MapLayout, box: MapBox) => Math.min(1,
  box.width > 0 ? box.width / Math.max(1, layout.width) : 0,
  box.height > 0 ? box.height / Math.max(1, layout.height) : Infinity);

/** Lays the map out for its box and sizes it to show everything at once.
 * - `box.height` is the room the map may take on screen; Infinity lets it grow.
 * - The arrangement (direction, columns) is chosen for `modeWidth` when given, the width the map has
 *   beside an open details panel, so opening the panel never rearranges nodes; only the scale follows
 *   the real width.
 * - Below `MAP_DOWN_WIDTH` the map runs top to bottom at full size (never scaled), its pills as wide
 *   as the box, and grows downward (the page scrolls); if a pill cannot keep `MAP_NODE.minWidth` in
 *   the box (a deep tree in a very narrow box), `fallback` asks for the compact rows.
 * - `stacked` keeps every node's children in one column however many there are: the map only grows
 *   downward, never into more columns. */
export function fitMap<N extends MapNode>(nodes: readonly N[], box: MapBox, modeWidth: number = box.width, stacked = false): MapFit<N> {
  const width = Math.max(0, box.width);
  const arrangeWidth = Math.max(0, Math.min(width, modeWidth));
  if (arrangeWidth < MAP_DOWN_WIDTH) {
    // Never scaled: on a phone the labels stay full size. Pills that cannot keep their least width
    // in the box mean the compact rows instead.
    const layout = layoutMap(nodes, "down", width);
    const fallback = width <= 0 || layout.placements.some(p => p.x + MAP_NODE.minWidth + MAP_NODE.mark > width);
    return { layout, fitScale: 1, zoomable: false, fallback, boxHeight: layout.height, maxScale: 1, camera: { scale: 1, x: 0, y: 0 } };
  }
  let best: { layout: MapLayout<N>; scale: number } | null = null;
  for (const rows of stacked ? [Infinity] : rowCandidates(longestLeafRun(nodes))) {
    const layout = layoutMap(nodes, "right", rows);
    const scale = scaleFor(layout, { width: arrangeWidth, height: box.height });
    // Fewer columns win ties (candidates go from one column to many).
    if (!best || scale > best.scale + 1e-9) best = { layout, scale };
  }
  const layout = best!.layout;
  const fitScale = scaleFor(layout, { width, height: box.height });
  const zoomable = fitScale < MIN_READABLE_SCALE;
  // Zoomable: tall enough to see the map's whole height at full size (to pan along its width), never
  // the whole box when the map is wide and short. Otherwise exactly the fitted map: no empty band.
  const boxHeight = zoomable && Number.isFinite(box.height)
    ? Math.min(Math.floor(box.height), Math.ceil(layout.height)) : Math.ceil(layout.height * fitScale);
  const hugs = zoomable && boxHeight >= layout.height && boxHeight < layout.height * MAX_MAP_SCALE;
  const maxScale = !zoomable ? fitScale : hugs ? Math.max(fitScale, boxHeight / Math.max(1, layout.height)) : MAX_MAP_SCALE;
  return { layout, fitScale, zoomable, fallback: false, boxHeight, maxScale, camera: center(layout, fitScale, { width, height: boxHeight }) };
}

/** The most childless siblings under any one node. */
function longestLeafRun(nodes: readonly MapNode[]): number {
  const { children } = buildTree(nodes);
  let longest = 1;
  for (const siblings of children.values()) longest = Math.max(longest, siblings.filter(child => !(children.get(child.id)?.length)).length);
  return longest;
}

/** Rows per column worth trying: one column, two, three … as many as there are leaves. */
function rowCandidates(leafRun: number): number[] {
  const rows = new Set<number>();
  for (let columns = 1; columns <= leafRun; columns++) rows.add(Math.ceil(leafRun / columns));
  return [...rows].sort((a, b) => b - a);
}

const center = (layout: MapLayout, scale: number, box: MapBox): MapCamera => clampCamera({ scale, x: 0, y: 0 }, layout, box, scale, scale);

/** On a free canvas, at least this much of the map stays in the box. */
export const MAP_KEEP_IN_VIEW = 48;

/** Keeps the camera within bounds: the scale within [minScale, maxScale]; along each axis the map is
 * centred while it is smaller than the box, and otherwise can move only until its edge meets the box's.
 * `free` (a canvas): the map moves anywhere as long as `MAP_KEEP_IN_VIEW` of it stays in the box. */
export function clampCamera(camera: MapCamera, content: MapBox, box: MapBox, minScale: number, maxScale: number = MAX_MAP_SCALE, free = false): MapCamera {
  const low = Math.min(minScale, maxScale);
  const scale = Math.min(Math.max(low, maxScale), Math.max(low, Number.isFinite(camera.scale) ? camera.scale : low));
  const axis = (offset: number, size: number, room: number) => {
    const extent = size * scale;
    if (free && Number.isFinite(room)) {
      const keep = Math.min(MAP_KEEP_IN_VIEW, extent, room);
      return Math.round(Math.min(room - keep, Math.max(keep - extent, Number.isFinite(offset) ? offset : 0)));
    }
    if (!Number.isFinite(room) || extent <= room) return Number.isFinite(room) ? Math.round((room - extent) / 2) : 0;
    return Math.round(Math.min(0, Math.max(room - extent, Number.isFinite(offset) ? offset : 0)));
  };
  return { scale, x: axis(camera.x, content.width, box.width), y: axis(camera.y, content.height, box.height) };
}

/** Zooms by `factor` keeping the box point `anchor` over the same spot of the map. */
export function zoomCamera(camera: MapCamera, factor: number, anchor: { x: number; y: number }, content: MapBox, box: MapBox,
  minScale: number, maxScale: number = MAX_MAP_SCALE, free = false): MapCamera {
  const next = clampCamera({ ...camera, scale: camera.scale * (factor > 0 ? factor : 1) }, content, box, minScale, maxScale, free).scale;
  const ratio = camera.scale > 0 ? next / camera.scale : 1;
  return clampCamera({ scale: next, x: anchor.x - (anchor.x - camera.x) * ratio, y: anchor.y - (anchor.y - camera.y) * ratio }, content, box, minScale, maxScale, free);
}

/** Moves the map by a drag of (dx, dy) box pixels. */
export function panCamera(camera: MapCamera, dx: number, dy: number, content: MapBox, box: MapBox, minScale: number, maxScale: number = MAX_MAP_SCALE, free = false): MapCamera {
  return clampCamera({ ...camera, x: camera.x + dx, y: camera.y + dy }, content, box, minScale, maxScale, free);
}

/** The least movement that brings `rect` (map coordinates) fully into the box, with `margin` around
 * it, as keyboard focus moves to a node off screen. */
export function revealInCamera(camera: MapCamera, rect: MapRect, content: MapBox, box: MapBox, minScale: number,
  maxScale: number = MAX_MAP_SCALE, margin = 8, free = false): MapCamera {
  const axis = (offset: number, start: number, size: number, room: number) => {
    const a = offset + start * camera.scale - margin;
    const b = offset + (start + size) * camera.scale + margin;
    if (a < 0) return offset - a;
    if (b > room) return offset - Math.min(b - room, a);
    return offset;
  };
  return clampCamera({ scale: camera.scale, x: axis(camera.x, rect.x, rect.width, box.width), y: axis(camera.y, rect.y, rect.height, box.height) },
    content, box, minScale, maxScale, free);
}

// ── Keyboard order ───────────────────────────────────────────────────

/** Tab order through the map: branch by branch, parents before their children (the drawing order). */
export function mapFocusOrder<N extends MapNode>(layout: MapLayout<N>): N[] {
  const { roots, children } = buildTree(layout.placements.map(p => p.node));
  const order: N[] = [];
  const seen = new Set<string>();
  const visit = (node: N) => {
    if (seen.has(node.id)) return;
    seen.add(node.id);
    order.push(node);
    for (const child of children.get(node.id) ?? []) visit(child);
  };
  roots.forEach(visit);
  return order;
}

// ── Role colors ──────────────────────────────────────────────────────

/** How many role colors there are before they repeat (see `roleColors` in theme.ts). */
export const ROLE_COLOR_COUNT = 6;

/** Each role's color slot, in the order roles first appear, starting over after `ROLE_COLOR_COUNT`.
 * null and empty keys (the lead) get no slot: they are drawn in a neutral color. */
export function roleColorSlots(roleKeys: Iterable<string | null | undefined>, count: number = ROLE_COLOR_COUNT): Map<string, number> {
  const slots = new Map<string, number>();
  const size = Math.max(1, Math.floor(count));
  for (const key of roleKeys) if (key && !slots.has(key)) slots.set(key, slots.size % size);
  return slots;
}

// ── The canvas: a map that can always be zoomed ──────────────────────

/** A canvas leaves `pad` around the whole map and `controls` more below it for its zoom buttons, is at
 * least `minHeight` tall, and zooms out to `minShare` of the scale that shows everything. */
export const MAP_CANVAS = { pad: 24, minHeight: 160, minShare: 0.5, controls: 40 } as const;

export type CanvasFit<N extends MapNode = MapNode> = MapFit<N> & {
  /** The least scale zoom may reach (below `fitScale` on a canvas, `fitScale` otherwise). */
  minScale: number;
  /** A canvas: the map may be dragged anywhere that keeps some of it in view (see `clampCamera`). */
  free: boolean;
};

/** The fit as it is, with its least scale: zoom never goes below showing everything. */
export const plainFit = <N extends MapNode>(fit: MapFit<N>): CanvasFit<N> => ({ ...fit, minScale: fit.fitScale, free: false });

/** A canvas over a fitted map: zoom and drag are always on, the whole map shows centred with room
 * around it, the box is as tall as that needs (between `MAP_CANVAS.minHeight` and `maxHeight`), and
 * zoom reaches from half that scale to `MAX_MAP_SCALE`. A top-to-bottom map (narrow screens) keeps
 * its plain fit: it is never scaled. */
export function canvasFit<N extends MapNode>(fit: MapFit<N>, width: number, maxHeight: number): CanvasFit<N> {
  if (fit.fallback || fit.layout.direction === "down" || width <= 0) return plainFit(fit);
  const { layout } = fit;
  const { pad, minHeight, minShare, controls } = MAP_CANVAS;
  const roomHeight = Math.max(minHeight, maxHeight);
  const fitScale = Math.max(0.05, Math.min(1, (width - 2 * pad) / Math.max(1, layout.width), (roomHeight - 2 * pad - controls) / Math.max(1, layout.height)));
  const boxHeight = Math.min(roomHeight, Math.max(minHeight, Math.ceil(layout.height * fitScale) + 2 * pad + controls));
  // "Show all" centres the map in the box above the controls' band.
  const box = { width, height: boxHeight - controls };
  return { ...fit, zoomable: true, free: true, fitScale, minScale: fitScale * minShare, maxScale: MAX_MAP_SCALE, boxHeight,
    camera: clampCamera({ scale: fitScale, x: 0, y: 0 }, layout, box, fitScale, fitScale) };
}

// ── Regions: one canvas, an area per project ─────────────────────────

/** A region's name band on top, room inside its border, and the space between regions. */
export const MAP_REGION = { header: 36, pad: 16, gap: 16 } as const;

/** `outer`: a box around the areas that belong together (a host around its projects). */
export type MapRegion = { key: string; rect: MapRect; outer?: boolean };

/** Sets the map's trees apart into regions stacked top to bottom: each region (in the order its first
 * node appears) gets a band for its name and room around its trees, and all regions share the map's
 * full width. `regionOf` names a node's region; the trees of one region are expected to sit together,
 * as `layoutMap` stacks roots in order. Nodes and edges keep their shape, only moved. Areas are at
 * least `minWidth` wide, so they can fill the room they are shown in. `outerOf` names the box around a
 * region (a host around its projects, as a VPC around its instances): regions of one box come together,
 * and each box has a name band and room of its own. Boxes come before the regions inside them. */
export function regionLayout<N extends MapNode>(layout: MapLayout<N>, regionOf: (node: N) => string, minWidth = 0, outerOf?: (key: string) => string): { layout: MapLayout<N>; regions: MapRegion[] } {
  if (!layout.placements.length) return { layout, regions: [] };
  const { header, pad, gap } = MAP_REGION;
  const order: string[] = [];
  const band = new Map<string, { top: number; bottom: number }>();
  const regionById = new Map<string, string>();
  // Inside a box, areas sit one more `pad` in from each side.
  const inset = outerOf ? pad : 0;
  const width = Math.max(layout.width + 2 * (pad + inset), Math.floor(minWidth));
  for (const placement of layout.placements) {
    const key = regionOf(placement.node);
    regionById.set(placement.node.id, key);
    const known = band.get(key);
    if (!known) { order.push(key); band.set(key, { top: placement.y, bottom: placement.y + placement.height }); }
    else { known.top = Math.min(known.top, placement.y); known.bottom = Math.max(known.bottom, placement.y + placement.height); }
  }
  const shift = new Map<string, number>();
  const regions: MapRegion[] = [];
  let cursor = 0;
  let box = null as MapRegion | null;
  const closeBox = () => {
    if (!box) return;
    // The last area's gap becomes the box's own room at the bottom.
    cursor += pad - gap;
    box.rect.height = cursor - box.rect.y;
    cursor += gap;
  };
  for (const key of order) {
    const outer = outerOf?.(key);
    if (outer !== undefined && box?.key !== outer) {
      closeBox();
      box = { key: outer, outer: true, rect: { x: 0, y: cursor, width, height: 0 } };
      regions.push(box);
      cursor += header;
    }
    const { top, bottom } = band.get(key)!;
    shift.set(key, cursor + header + pad - top);
    const height = header + pad + (bottom - top) + pad;
    regions.push({ key, rect: { x: inset, y: cursor, width: width - 2 * inset, height } });
    cursor += height + gap;
  }
  closeBox();
  const move = <R extends MapRect>(rect: R, key: string): R => ({ ...rect, x: rect.x + pad + inset, y: rect.y + shift.get(key)! });
  const placements = layout.placements.map(placement => {
    const key = regionById.get(placement.node.id)!;
    return { ...move(placement, key), mark: placement.mark ? move(placement.mark, key) : null };
  });
  const edges = layout.edges.map(edge => {
    const key = regionById.get(edge.childId) ?? order[0]!;
    return { ...edge, segments: edge.segments.map(run => move(run, key)) };
  });
  return { layout: { ...layout, placements, edges, width, height: Math.max(0, cursor - gap) }, regions };
}
