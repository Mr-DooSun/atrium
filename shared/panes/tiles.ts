// Tiled pane layout for wide screens: the panes fill the screen, nothing scrolls, and each new
// pane splits one that is already there (like a terminal's split panes). Pure (no React, no
// React Native) so it can be unit tested with node:test.
//
// The layout is a tree. A leaf is one pane (by key); a split lays its children side by side
// ("row") or one above the other ("col"), each taking a share of the split's size. Trees are
// kept normalized: no empty or single-child splits, no split directly inside a split of the
// same direction, and shares that are positive and add up to 1.

import { groupByFamily, type ParentOf } from "./layout";

export type TileDir = "row" | "col";
export type TileSide = "left" | "right" | "top" | "bottom";

export interface TileLeaf {
  readonly kind: "leaf";
  readonly key: string;
}

export interface TileSplit {
  readonly kind: "split";
  readonly dir: TileDir;
  readonly children: readonly Tile[];
  /** Each child's share of the split's size (gaps aside), same order as `children`. */
  readonly sizes: readonly number[];
}

export type Tile = TileLeaf | TileSplit;

export interface TileRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Smallest pane the layout lets a drop or a divider make (a chat is unreadable below this). */
export const TILE_MIN_WIDTH = 220;
export const TILE_MIN_HEIGHT = 140;

const leaf = (key: string): TileLeaf => ({ kind: "leaf", key });

function dirOf(side: TileSide): TileDir {
  return side === "left" || side === "right" ? "row" : "col";
}

function before(side: TileSide): boolean {
  return side === "left" || side === "top";
}

/** Shares made positive and summing to 1; equal shares when they can't be (bad input). */
export function normalizeSizes(sizes: readonly number[], n: number): number[] {
  if (n <= 0) return [];
  const usable = sizes.length === n && sizes.every((s) => Number.isFinite(s) && s > 0);
  if (!usable) return Array.from({ length: n }, () => 1 / n);
  const total = sizes.reduce((a, b) => a + b, 0);
  if (!Number.isFinite(total)) {
    const max = sizes.reduce((largest, size) => Math.max(largest, size), 0);
    return normalizeSizes(sizes.map(s => s / max), n);
  }
  const shares = sizes.map((s) => s / total);
  return shares.some(s => s === 0) ? Array.from({ length: n }, () => 1 / n) : shares;
}

/** The tree normalized (see the file comment); null when nothing is left. */
export function normalizeTile(tile: Tile | null): Tile | null {
  if (!tile) return null;
  if (tile.kind === "leaf") return tile;
  const children: Tile[] = [];
  const sizes: number[] = [];
  const own = normalizeSizes(tile.sizes, tile.children.length);
  tile.children.forEach((child, i) => {
    const c = normalizeTile(child);
    if (!c) return;
    if (c.kind === "split" && c.dir === tile.dir) {
      // Same direction inside: its children join this split, sharing out its size.
      c.children.forEach((grand, j) => {
        children.push(grand);
        sizes.push(own[i] * c.sizes[j]);
      });
    } else {
      children.push(c);
      sizes.push(own[i]);
    }
  });
  if (children.length === 0) return null;
  if (children.length === 1) return children[0];
  return { kind: "split", dir: tile.dir, children, sizes: normalizeSizes(sizes, children.length) };
}

/** Pane keys in reading order (left to right, top to bottom). */
export function tileKeys(tile: Tile | null): string[] {
  if (!tile) return [];
  if (tile.kind === "leaf") return [tile.key];
  return tile.children.flatMap(tileKeys);
}

export function hasTile(tile: Tile | null, key: string): boolean {
  return tileKeys(tile).includes(key);
}

/** Adds `key` at the right end of the screen, all columns sharing the width equally. */
export function appendTile(root: Tile | null, key: string): Tile {
  if (!root) return leaf(key);
  if (root.kind === "split" && root.dir === "row") {
    const n = root.children.length;
    return {
      kind: "split",
      dir: "row",
      children: [...root.children, leaf(key)],
      sizes: [...root.sizes.map((s) => (s * n) / (n + 1)), 1 / (n + 1)],
    };
  }
  return { kind: "split", dir: "row", children: [root, leaf(key)], sizes: [0.5, 0.5] };
}

/**
 * Splits the pane `target` in two, the new pane `key` on `side` of it, each with half of what
 * the target had. Without `target` in the tree, the pane goes to the right end instead.
 */
export function insertTile(root: Tile | null, key: string, target: string, side: TileSide): Tile {
  if (!root || !hasTile(root, target)) return appendTile(root, key);
  const dir = dirOf(side);
  const first = before(side);
  const visit = (tile: Tile): Tile => {
    if (tile.kind === "leaf") {
      if (tile.key !== target) return tile;
      return { kind: "split", dir, children: first ? [leaf(key), tile] : [tile, leaf(key)], sizes: [0.5, 0.5] };
    }
    const at = tile.children.findIndex((c) => c.kind === "leaf" && c.key === target);
    if (at >= 0 && tile.dir === dir) {
      // Already split this way: the new pane becomes a sibling and takes half the target's share.
      const children = [...tile.children];
      const sizes = [...tile.sizes];
      const half = sizes[at] / 2;
      sizes[at] = half;
      children.splice(first ? at : at + 1, 0, leaf(key));
      sizes.splice(first ? at : at + 1, 0, half);
      return { ...tile, children, sizes };
    }
    return { ...tile, children: tile.children.map(visit) };
  };
  return normalizeTile(visit(root))!;
}

/**
 * The split with each child replaced by `next(child)`; a child that comes back null leaves, and
 * its share goes to the neighbor before it (after it, for the first): closing a pane gives its
 * space back to the pane it was split from, as split terminals do.
 */
function mapChildren(tile: TileSplit, next: (child: Tile) => Tile | null): TileSplit {
  const children: Tile[] = [];
  const sizes: number[] = [];
  let carry = 0;
  tile.children.forEach((c, i) => {
    const share = tile.sizes[i] ?? 0;
    const kept = next(c);
    if (!kept) {
      if (sizes.length > 0) sizes[sizes.length - 1] += share;
      else carry += share;
      return;
    }
    children.push(kept);
    sizes.push(share + carry);
    carry = 0;
  });
  return { ...tile, children, sizes };
}

/** The tree without the pane `key`; its space goes to its neighbor (see mapChildren). */
export function removeTile(root: Tile | null, key: string): Tile | null {
  if (!root) return null;
  const visit = (tile: Tile): Tile | null => {
    if (tile.kind === "leaf") return tile.key === key ? null : tile;
    return mapChildren(tile, visit);
  };
  return normalizeTile(visit(root));
}

/** Moves the pane `key` to `side` of the pane `target`. */
export function moveTile(root: Tile | null, key: string, target: string, side: TileSide): Tile | null {
  if (key === target || !hasTile(root, key) || !hasTile(root, target)) return root;
  return insertTile(removeTile(root, key), key, target, side);
}

/**
 * The tree for exactly the open panes `keys`: closed panes leave (and duplicates go), and panes
 * the tree doesn't have yet are placed. A sub-agent goes below the nearest ancestor on screen;
 * any other pane goes to the right end.
 */
export function reconcileTiles(
  root: Tile | null,
  keys: readonly string[],
  parentOf: (key: string) => string | null | undefined = () => null,
): Tile | null {
  const open = new Set(keys);
  const seen = new Set<string>();
  const prune = (tile: Tile): Tile | null => {
    if (tile.kind === "leaf") {
      if (!open.has(tile.key) || seen.has(tile.key)) return null;
      seen.add(tile.key);
      return tile;
    }
    return mapChildren(tile, prune);
  };
  let tree = normalizeTile(root ? prune(root) : null);
  /** The last pane placed under each ancestor this time: the next goes below it, keeping order. */
  const lastUnder = new Map<string, string>();
  for (const key of keys) {
    if (seen.has(key)) continue;
    seen.add(key);
    let ancestor = parentOf(key) ?? null;
    const visited = new Set<string>();
    while (ancestor && !seen.has(ancestor) && !visited.has(ancestor)) {
      visited.add(ancestor);
      ancestor = parentOf(ancestor) ?? null;
    }
    // Only an ancestor already placed counts (seen holds the placed keys).
    if (ancestor && seen.has(ancestor) && hasTile(tree, ancestor)) {
      tree = insertTile(tree, key, lastUnder.get(ancestor) ?? ancestor, "bottom");
      lastUnder.set(ancestor, key);
    } else {
      tree = appendTile(tree, key);
    }
  }
  return tree;
}

// ── Geometry ───────────────────────────────────────────────────────────

/** A draggable line between two neighbors in a split. */
export interface TileDivider {
  /** Child indexes from the root down to the split. */
  path: number[];
  /** Between child `index` and `index + 1`. */
  index: number;
  dir: TileDir;
  /** The gap between the two neighbors (where the handle sits). */
  rect: TileRect;
  /** The split's size along `dir`, gaps excluded: what the shares are shares of. */
  span: number;
}

export interface TileLayout {
  rects: Map<string, TileRect>;
  dividers: TileDivider[];
}

/** Where each pane sits in `area`, `gap` apart, and the dividers between them. */
export function layoutTiles(root: Tile | null, area: TileRect, gap: number): TileLayout {
  const rects = new Map<string, TileRect>();
  const dividers: TileDivider[] = [];
  const place = (tile: Tile, rect: TileRect, path: number[]) => {
    if (tile.kind === "leaf") {
      rects.set(tile.key, rect);
      return;
    }
    const n = tile.children.length;
    const row = tile.dir === "row";
    const main = row ? rect.width : rect.height;
    const span = Math.max(0, main - gap * (n - 1));
    let at = row ? rect.x : rect.y;
    tile.children.forEach((child, i) => {
      const size = span * tile.sizes[i];
      const childRect = row
        ? { x: at, y: rect.y, width: size, height: rect.height }
        : { x: rect.x, y: at, width: rect.width, height: size };
      place(child, childRect, [...path, i]);
      at += size;
      if (i < n - 1) {
        dividers.push({
          path,
          index: i,
          dir: tile.dir,
          rect: row ? { x: at, y: rect.y, width: gap, height: rect.height } : { x: rect.x, y: at, width: rect.width, height: gap },
          span,
        });
        at += gap;
      }
    });
  };
  if (root) place(root, area, []);
  return { rects, dividers };
}

/** The split at `path`, or null. */
export function splitAt(root: Tile | null, path: readonly number[]): TileSplit | null {
  let tile: Tile | null = root;
  for (const i of path) {
    if (!tile || tile.kind !== "split") return null;
    tile = tile.children[i] ?? null;
  }
  return tile && tile.kind === "split" ? tile : null;
}

/** The tree with the shares of the split at `path` replaced (normalized). */
export function setSplitSizes(root: Tile | null, path: readonly number[], sizes: readonly number[]): Tile | null {
  if (!root) return null;
  const visit = (tile: Tile, depth: number): Tile => {
    if (tile.kind !== "split") return tile;
    if (depth === path.length) return { ...tile, sizes: normalizeSizes(sizes, tile.children.length) };
    const i = path[depth];
    return { ...tile, children: tile.children.map((c, j) => (j === i ? visit(c, depth + 1) : c)) };
  };
  return visit(root, 0);
}

/**
 * Shares after dragging the divider after child `index` by `delta` pixels along a split of
 * `span` pixels: only the two neighbors change, and neither gets smaller than its minimum in
 * pixels (`minA` before the divider, `minB` after; unless it already was).
 */
export function dragDivider(sizes: readonly number[], index: number, delta: number, span: number, minA: number, minB = minA): number[] {
  const out = [...sizes];
  if (index < 0 || index + 1 >= sizes.length || span <= 0) return out;
  const a = sizes[index];
  const b = sizes[index + 1];
  const pair = a + b;
  let lo = minA / span;
  let hi = pair - minB / span;
  if (lo > hi) lo = hi = (lo + hi) / 2;
  const next = Math.max(Math.min(lo, a), Math.min(Math.max(hi, a), a + delta / span));
  out[index] = next;
  out[index + 1] = pair - next;
  return out;
}

/**
 * The smallest size along `dir` that `tile` can take with every pane at its minimum: panes laid
 * out along `dir` add up (with gaps), panes across it take the largest.
 */
export function minTileSize(tile: Tile, dir: TileDir, gap: number, minWidth = TILE_MIN_WIDTH, minHeight = TILE_MIN_HEIGHT): number {
  if (tile.kind === "leaf") return dir === "row" ? minWidth : minHeight;
  const each = tile.children.map((c) => minTileSize(c, dir, gap, minWidth, minHeight));
  return tile.dir === dir ? each.reduce((a, b) => a + b, 0) + gap * (each.length - 1) : Math.max(...each);
}

/** Which edge of `rect` the point is nearest to: the side a dropped pane would take. */
export function dropSide(rect: TileRect, x: number, y: number): TileSide {
  const w = Math.max(1, rect.width);
  const h = Math.max(1, rect.height);
  const fx = (x - rect.x) / w;
  const fy = (y - rect.y) / h;
  const options: [TileSide, number][] = [
    ["left", fx],
    ["right", 1 - fx],
    ["top", fy],
    ["bottom", 1 - fy],
  ];
  options.sort((p, q) => p[1] - q[1]);
  return options[0][0];
}

/** The half of `rect` a pane dropped on `side` would get. */
export function sideRect(rect: TileRect, side: TileSide, gap: number): TileRect {
  const halfW = (rect.width - gap) / 2;
  const halfH = (rect.height - gap) / 2;
  switch (side) {
    case "left":
      return { x: rect.x, y: rect.y, width: halfW, height: rect.height };
    case "right":
      return { x: rect.x + halfW + gap, y: rect.y, width: halfW, height: rect.height };
    case "top":
      return { x: rect.x, y: rect.y, width: rect.width, height: halfH };
    case "bottom":
      return { x: rect.x, y: rect.y + halfH + gap, width: rect.width, height: halfH };
  }
}

/** Whether splitting `rect` on `side` leaves both halves at least the minimum size. */
export function canSplit(rect: TileRect, side: TileSide, gap: number, minWidth = TILE_MIN_WIDTH, minHeight = TILE_MIN_HEIGHT): boolean {
  const half = sideRect(rect, side, gap);
  return half.width >= minWidth && half.height >= minHeight;
}

/** The pane under (or, in a gap, nearest to) the point, or null with no panes. */
export function tileAt(rects: ReadonlyMap<string, TileRect>, x: number, y: number): string | null {
  let best: string | null = null;
  let bestDistance = Infinity;
  for (const [key, r] of rects) {
    const dx = Math.max(r.x - x, 0, x - (r.x + r.width));
    const dy = Math.max(r.y - y, 0, y - (r.y + r.height));
    const d = dx * dx + dy * dy;
    if (d < bestDistance) {
      bestDistance = d;
      best = key;
    }
  }
  return best;
}

// ── Persistence ────────────────────────────────────────────────────────

const MAX_DEPTH = 32;

/** Compact JSON: a leaf is its key, a split is `[dir, [children], [sizes]]`. */
export function serializeTiles(root: Tile | null): string {
  const encode = (tile: Tile): unknown =>
    tile.kind === "leaf" ? tile.key : [tile.dir, tile.children.map(encode), tile.sizes.map((s) => (Math.round(s * 10000) / 10000 || s))];
  return JSON.stringify(root ? encode(root) : null);
}

/** The tree `serializeTiles` wrote, normalized. Never throws; bad input gives null. */
export function parseTiles(text: string | null | undefined): Tile | null {
  if (!text) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  const decode = (value: unknown, depth: number): Tile | null => {
    if (depth > MAX_DEPTH) return null;
    if (typeof value === "string") return value ? leaf(value) : null;
    if (!Array.isArray(value) || value.length !== 3) return null;
    const [dir, children, sizes] = value;
    if ((dir !== "row" && dir !== "col") || !Array.isArray(children) || !Array.isArray(sizes)) return null;
    const kept: Tile[] = [];
    const keptSizes: number[] = [];
    children.forEach((c, i) => {
      const t = decode(c, depth + 1);
      if (!t) return;
      kept.push(t);
      keptSizes.push(typeof sizes[i] === "number" ? sizes[i] : NaN);
    });
    return { kind: "split", dir, children: kept, sizes: keptSizes };
  };
  return normalizeTile(decode(raw, 0));
}

// ── Automatic arrangement ──────────────────────────────────────────────

/** Even sibling shares at every split, without changing the arrangement. */
export function balanceTiles(root: Tile | null): Tile | null {
  const tree = normalizeTile(root);
  const visit = (tile: Tile): Tile => tile.kind === "leaf" ? tile : {
    ...tile, children: tile.children.map(visit), sizes: tile.children.map(() => 1 / tile.children.length),
  };
  return tree ? visit(tree) : null;
}

/** Near-square grid in reading order, with equal row heights and equal widths within each row. */
export function gridTiles(root: Tile | null, parentOf?: ParentOf): Tile | null {
  const keys = [...new Set(tileKeys(root))];
  if (!keys.length) return null;
  let blocks: Tile[] = keys.map(leaf);
  if (parentOf) {
    // Reuse the established stable, cycle-safe family ordering. Reference fields other than
    // the key are irrelevant to this geometry; no new agent identity is created.
    const refs = keys.map(key => ({ kind: "agent" as const, key, hostId: "", id: key }));
    blocks = groupByFamily(refs, parentOf).map(group => {
      const children = group.panes.map(p => leaf(p.key));
      return children.length === 1 ? children[0] : {
        kind: "split", dir: "col", children, sizes: children.map(() => 1 / children.length),
      };
    });
  }
  const rows = Math.ceil(blocks.length / Math.ceil(Math.sqrt(blocks.length)));
  const base = Math.floor(blocks.length / rows);
  const extra = blocks.length % rows;
  const lines: Tile[] = [];
  let offset = 0;
  for (let i = 0; i < rows; i++) {
    const n = base + (i < extra ? 1 : 0);
    const children = blocks.slice(offset, offset += n);
    lines.push(n === 1 ? children[0] : { kind: "split", dir: "row", children, sizes: children.map(() => 1 / n) });
  }
  return normalizeTile(rows === 1 ? lines[0] : { kind: "split", dir: "col", children: lines, sizes: lines.map(() => 1 / rows) });
}

/** Shape equality ignores divider positions. Size equality tolerates legacy serialization rounding. */
function sameTiles(a: Tile | null, b: Tile | null, sizes: boolean): boolean {
  if (!a || !b) return a === b;
  if (a.kind === "leaf" || b.kind === "leaf") return a.kind === "leaf" && b.kind === "leaf" && a.key === b.key;
  return a.dir === b.dir && a.children.length === b.children.length &&
    a.children.every((child, i) => sameTiles(child, b.children[i], sizes)) &&
    (!sizes || a.sizes.every((size, i) => Math.abs(size - b.sizes[i]) < 0.0002));
}

/** Automatic membership changes preserve untouched grids, or even shares in a custom placement.
 * Once manually sized, the insertion/removal geometry is left alone. */
export function settleTiles(before: Tile | null, after: Tile | null, parentOf?: ParentOf): Tile | null {
  if (!after || sameTiles(before, after, false)) return after;
  if (sameTiles(before, gridTiles(before, parentOf), true)) return gridTiles(after, parentOf);
  if (sameTiles(before, balanceTiles(before), true)) return balanceTiles(after);
  return after;
}

/** Explicit placement keeps exactly the requested arrangement, balancing only an untouched layout. */
export function placeTiles(before: Tile | null, after: Tile | null): Tile | null {
  return sameTiles(before, balanceTiles(before), true) ? balanceTiles(after) : after;
}

/** Keep the focused pane if open; otherwise select the next pane in the previous reading order,
 * then the previous survivor, or the first pane in the new layout. */
export function resolveFocusedKey(root: Tile | null, focusedKey: string | null, previous?: Tile | null): string | null {
  const keys = tileKeys(root);
  if (focusedKey && keys.includes(focusedKey)) return focusedKey;
  const old = tileKeys(previous ?? null);
  const at = focusedKey === null ? -1 : old.indexOf(focusedKey);
  if (at >= 0) {
    const next = [...old.slice(at + 1), ...old.slice(0, at).reverse()].find(key => keys.includes(key));
    if (next) return next;
  }
  return keys[0] ?? null;
}

/** Directional focus: prefer panes sharing an edge projection, then the closest center. */
export function adjacentTile(root: Tile | null, focusedKey: string | null, side: TileSide): string | null {
  const { rects } = layoutTiles(root, { x: 0, y: 0, width: 1, height: 1 }, 0);
  const current = focusedKey === null ? undefined : rects.get(focusedKey);
  if (!current) return resolveFocusedKey(root, focusedKey);
  const horizontal = side === "left" || side === "right";
  const sign = side === "left" || side === "top" ? -1 : 1;
  const centers = (r: TileRect) => horizontal ? [r.x + r.width / 2, r.y + r.height / 2] : [r.y + r.height / 2, r.x + r.width / 2];
  const [origin, across] = centers(current);
  let best: { key: string; overlap: boolean; distance: number } | undefined;
  for (const [key, rect] of rects) {
    if (key === focusedKey) continue;
    const [along, cross] = centers(rect);
    const forward = (along - origin) * sign;
    if (forward <= 1e-9) continue;
    const perpendicular = Math.abs(cross - across);
    const overlap = perpendicular < ((horizontal ? current.height + rect.height : current.width + rect.width) / 2) - 1e-9;
    const distance = Math.hypot(forward, perpendicular);
    if (!best || (overlap && !best.overlap) || (overlap === best.overlap && distance < best.distance)) best = { key, overlap, distance };
  }
  return best?.key ?? null;
}

// ── Local divider segments ─────────────────────────────────────────────

/** A rectangular run of rows (or columns) can be represented as columns (or rows).
 * Only transpose aligned runs: otherwise changing representation would move unrelated panes
 * even before the drag begins. This also preserves manual divider sizes in the other lines. */
function rectangularGrid(split: TileSplit): TileSplit[] | null {
  const across = split.dir === "row" ? "col" : "row";
  const first = split.children[0];
  if (first?.kind !== "split" || first.dir !== across || first.children.length < 2) return null;
  const lines: TileSplit[] = [];
  for (const line of split.children) {
    if (line.kind !== "split" || line.dir !== across || line.children.length !== first.children.length || line.children.some(c => c.kind !== "leaf") ||
        line.sizes.some((s, i) => Math.abs(s - first.sizes[i]) > 1e-8)) return null;
    lines.push(line);
  }
  return lines.length >= 2 ? lines : null;
}

/** Switch a rectangular split's axes without moving its panes. The selected line supplies
 * the across-axis proportions. A nonrectangular/nonaligned split is unchanged. */
export function transposeGrid(root: Tile | null, path: readonly number[], widthsFrom = 0): Tile | null {
  const split = splitAt(root, path);
  if (!root || !split) return root;
  const lines = rectangularGrid(split);
  if (!lines) return root;
  const source = lines[Math.max(0, Math.min(lines.length - 1, Math.trunc(widthsFrom) || 0))];
  const transposed: TileSplit = {
    kind: "split", dir: source.dir, sizes: [...source.sizes],
    children: source.children.map((_, column) => ({
      kind: "split", dir: split.dir, sizes: [...split.sizes],
      children: lines.map(line => line.children[column]),
    })),
  };
  // Do not collapse the transposition into its parent: the returned divider path must still
  // identify this grid. For nested runs whose parent is on the new axis, a transpose would
  // violate the normalized tree invariant, so leave those alone.
  const parent = path.length ? splitAt(root, path.slice(0, -1)) : null;
  if (parent?.dir === transposed.dir) return root;
  const replace = (tile: Tile, depth: number): Tile => {
    if (depth === path.length) return transposed;
    if (tile.kind !== "split") return tile;
    return { ...tile, children: tile.children.map((child, i) => i === path[depth] ? replace(child, depth + 1) : child) };
  };
  return replace(root, 0);
}

/** Translate one segment of a long divider into a short divider by transposing the grid.
 * segmentIndex counts the cells perpendicular to that divider, in visual order.
 * Call only at drag start, then resize the returned split/path in the original direction. */
export function segmentDivider(
  root: Tile | null, path: readonly number[], index: number, segmentIndex: number,
): { root: Tile | null; path: readonly number[]; index: number } {
  const split = splitAt(root, path);
  const grid = split && rectangularGrid(split);
  if (!grid || !Number.isInteger(index) || index < 0 || index >= grid.length - 1 ||
      !Number.isInteger(segmentIndex) || segmentIndex < 0 || segmentIndex >= grid[0].children.length) return { root, path, index };
  const transposed = transposeGrid(root, path, index);
  return transposed === root ? { root, path, index } : { root: transposed, path: [...path, segmentIndex], index };
}
