// The canvas's arrangement: whole trees (a lead with its members) flow into columns inside their
// project's area, and areas (and the host boxes around them) stand side by side in rows, so the map
// uses the room beside it instead of running down in one line. Pure, like team-map-logic.ts.
import { MAP_NODE, MAP_REGION, type MapBox, type MapLayout, type MapNode, type MapPlacement, type MapRect, type MapRegion } from "./team-map-logic";

/** Which trees stand in which column of an area, and which areas and boxes share a row. It outlives
 * small changes: a subagent that comes and goes must not move every team. */
export type MapPlan = {
  /** What the plan was made for: the trees, their areas and the room. */
  key: string;
  /** Per area: its columns of root ids. */
  columns: Map<string, string[][]>;
  /** Per box: its rows of area keys. */
  rows: Map<string, string[][]>;
  /** Rows of box keys. */
  boxes: string[][];
};

/** An area is never narrower than its name band needs. */
const MIN_AREA = 300;
/** A plan is kept while it shows the map at least this share as large as the best one would. */
const KEEP_PLAN = 0.85;
/** How many column heights and row widths are tried. */
const STEPS = 10;

type Block<N extends MapNode> = { id: string; area: string; x: number; y: number; width: number; height: number; placements: MapPlacement<N>[] };
type Size = { width: number; height: number };

const sum = (values: readonly number[], gap: number) => values.reduce((total, value) => total + value, 0) + gap * Math.max(0, values.length - 1);
const most = (values: readonly number[]) => values.reduce((max, value) => Math.max(max, value), 0);

/** Fills lines in order, starting the next one when an item would pass `limit`. */
function fill<T>(items: readonly T[], sizeOf: (item: T) => number, gap: number, limit: number): T[][] {
  const lines: T[][] = [];
  let used = 0;
  for (const item of items) {
    const size = sizeOf(item);
    if (!lines.length || used + gap + size > limit) { lines.push([item]); used = size; }
    else { lines.at(-1)!.push(item); used += gap + size; }
  }
  return lines;
}

const steps = (low: number, high: number) => high <= low ? [low]
  : Array.from({ length: STEPS }, (_, i) => low + (high - low) * i / (STEPS - 1));

/** Arranges `layout` (left to right, one tree under another) for `room`. Order is kept: trees run down
 * a column, then on to the next; areas run along a row, then on to the next. `previous` is reused
 * while it still fits well. `outerOf` names the box around an area, as in `regionLayout`. */
export function packRegions<N extends MapNode>(layout: MapLayout<N>, regionOf: (node: N) => string, room: MapBox,
  outerOf?: (key: string) => string, previous?: MapPlan | null): { layout: MapLayout<N>; regions: MapRegion[]; plan: MapPlan | null } {
  if (!layout.placements.length) return { layout, regions: [], plan: null };
  const { header, pad, gap } = MAP_REGION;
  const { rowGap, columnGap } = MAP_NODE;

  // Whole trees, each with its own box.
  const rootOf = new Map(layout.placements.map(p => [p.node.id, p.node.id]));
  for (const edge of layout.edges) rootOf.set(edge.childId, edge.parentId);
  const root = (id: string) => { let at = id; while (rootOf.get(at) !== at) at = rootOf.get(at)!; return at; };
  const blocks = new Map<string, Block<N>>();
  for (const p of layout.placements) {
    const id = root(p.node.id);
    const right = p.x + p.width + (p.mark?.width ?? 0);
    const block = blocks.get(id);
    if (!block) { blocks.set(id, { id, area: regionOf(p.node), x: p.x, y: p.y, width: right - p.x, height: p.height, placements: [p] }); continue; }
    const x = Math.min(block.x, p.x), y = Math.min(block.y, p.y);
    block.width = Math.max(block.x + block.width, right) - x;
    block.height = Math.max(block.y + block.height, p.y + p.height) - y;
    block.x = x; block.y = y;
    block.placements.push(p);
  }
  const areas = new Map<string, string[]>();
  for (const block of blocks.values()) areas.set(block.area, [...areas.get(block.area) ?? [], block.id]);
  const boxes = new Map<string, string[]>();
  for (const area of areas.keys()) {
    const box = outerOf?.(area) ?? "";
    boxes.set(box, [...boxes.get(box) ?? [], area]);
  }
  const inset = outerOf ? pad : 0;
  const top = outerOf ? header : 0;

  // Sizes a plan gives, from the trees outward.
  const columnSize = (ids: readonly string[]): Size => ({ width: most(ids.map(id => blocks.get(id)!.width)), height: sum(ids.map(id => blocks.get(id)!.height), rowGap) });
  const areaSize = (columns: readonly string[][]): Size => {
    const sizes = columns.map(columnSize);
    return { width: Math.max(MIN_AREA, sum(sizes.map(size => size.width), columnGap) + 2 * pad), height: header + 2 * pad + most(sizes.map(size => size.height)) };
  };
  const rowsSize = (rows: readonly string[][], sizeOf: (key: string) => Size): Size => ({
    width: most(rows.map(row => sum(row.map(key => sizeOf(key).width), gap))),
    height: sum(rows.map(row => most(row.map(key => sizeOf(key).height))), gap),
  });
  const measure = (plan: MapPlan) => {
    const areaSizes = new Map([...plan.columns].map(([key, columns]) => [key, areaSize(columns)]));
    const boxSizes = new Map([...plan.rows].map(([key, rows]) => {
      const size = rowsSize(rows, area => areaSizes.get(area)!);
      return [key, { width: size.width + 2 * inset, height: size.height + top + inset }];
    }));
    const size = rowsSize(plan.boxes, box => boxSizes.get(box)!);
    return { areaSizes, boxSizes, size, scale: Math.min(1, room.width / size.width, room.height / size.height) };
  };

  const key = JSON.stringify([room.width, room.height, [...boxes], [...areas]]);
  /** Areas `width` wide at most per row, and boxes in rows of the same width. */
  const planFor = (columns: MapPlan["columns"], widths: ReadonlyMap<string, number>, width: number): MapPlan => {
    const rows = new Map([...boxes].map(([box, keys]) => [box, fill(keys, area => widths.get(area)!, gap, width)]));
    const boxWidth = (box: string) => most(rows.get(box)!.map(row => sum(row.map(area => widths.get(area)!), gap))) + 2 * inset;
    return { key, columns, rows, boxes: fill([...boxes.keys()], boxWidth, gap, width + 2 * inset) };
  };
  let best: MapPlan | null = null;
  let bestAt: ReturnType<typeof measure> | null = null;
  const tallest = most([...blocks.values()].map(block => block.height));
  const longest = most([...areas.values()].map(ids => columnSize(ids).height));
  for (const height of steps(tallest, longest)) {
    const columns = new Map([...areas].map(([area, ids]) => [area, fill(ids, id => blocks.get(id)!.height, rowGap, height)]));
    const widths = new Map([...columns].map(([area, lines]) => [area, areaSize(lines).width]));
    for (const width of steps(most([...widths.values()]), sum([...widths.values()], gap))) {
      const plan = planFor(columns, widths, width);
      const at = measure(plan);
      // The largest scale; between equals the shorter map, then the narrower.
      const better = !bestAt || at.scale > bestAt.scale + 1e-6 || (at.scale > bestAt.scale - 1e-6
        && (at.size.height < bestAt.size.height || (at.size.height === bestAt.size.height && at.size.width < bestAt.size.width)));
      if (better) { best = plan; bestAt = at; }
    }
  }
  if (previous?.key === key) {
    const kept = measure(previous);
    if (kept.scale >= bestAt!.scale * KEEP_PLAN) { best = previous; bestAt = kept; }
  }
  const plan = best!;
  const { areaSizes, boxSizes, size } = bestAt!;

  const regions: MapRegion[] = [];
  const shift = new Map<string, { dx: number; dy: number }>();
  /** Lays rows out in `width` × `height`: a row's items share its height, the last one takes the rest of
   * the row and the last row the rest of the height, so edges line up. */
  const layRows = (rows: readonly string[][], sizes: ReadonlyMap<string, Size>, rect: MapRect, each: (key: string, rect: MapRect) => void) => {
    let y = rect.y;
    rows.forEach((row, r) => {
      const height = r === rows.length - 1 ? rect.y + rect.height - y : most(row.map(item => sizes.get(item)!.height));
      let x = rect.x;
      row.forEach((item, i) => {
        const width = i === row.length - 1 ? rect.x + rect.width - x : sizes.get(item)!.width;
        each(item, { x, y, width, height });
        x += width + gap;
      });
      y += height + gap;
    });
  };
  const layArea = (area: string, rect: MapRect) => {
    regions.push({ key: area, rect });
    let x = rect.x + pad;
    for (const column of plan.columns.get(area)!) {
      let y = rect.y + header + pad;
      for (const id of column) {
        const block = blocks.get(id)!;
        shift.set(id, { dx: x - block.x, dy: y - block.y });
        y += block.height + rowGap;
      }
      x += columnSize(column).width + columnGap;
    }
  };
  layRows(plan.boxes, boxSizes, { x: 0, y: 0, ...size }, (box, rect) => {
    if (outerOf) regions.push({ key: box, rect, outer: true });
    layRows(plan.rows.get(box)!, areaSizes, { x: rect.x + inset, y: rect.y + top, width: rect.width - 2 * inset, height: rect.height - top - inset }, layArea);
  });
  const move = <R extends MapRect>(rect: R, id: string): R => {
    const { dx, dy } = shift.get(root(id))!;
    return { ...rect, x: rect.x + dx, y: rect.y + dy };
  };
  return {
    plan, regions,
    layout: {
      ...layout, width: size.width, height: size.height,
      placements: layout.placements.map(p => ({ ...move(p, p.node.id), mark: p.mark ? move(p.mark, p.node.id) : null })),
      edges: layout.edges.map(edge => ({ ...edge, segments: edge.segments.map(run => move(run, edge.childId)) })),
    },
  };
}
