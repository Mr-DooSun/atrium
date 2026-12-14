import type { TeamRecord, TeamRole } from "../../shared/team/model";
import { teamSessions, type TeamSessionEntry } from "./management-logic";
import type { Palette } from "../theme";
import { roleColorSlots, type MapItem } from "./team-map-logic";

/** The graph is not an inferred workflow: only the recorded logical delegation edges are drawn. */
export const historicalSession = (entry: TeamSessionEntry) =>
  ["archived", "removed", "cancelled"].includes(entry.session.status);

/** A real team session on the map. */
export type SessionGraphNode = {
  kind: "session";
  /** The session ID. */
  id: string;
  entry: TeamSessionEntry;
  /** An ended ancestor is visible only to explain a live descendant's true lineage. */
  historical: boolean;
  parentId: string | null;
};

/** Several current members of one role requested by the same parent, drawn as one heading card with
 * the members under it. Display only: it is not a session, and its members keep their real parent
 * (shown by the edge from that parent to this card). Matches the sidebar's role group. */
export type RoleGroupGraphNode = {
  kind: "role-group";
  id: string;
  role: TeamRole;
  members: readonly TeamSessionEntry[];
  historical: false;
  parentId: string | null;
};

export type GraphNode = SessionGraphNode | RoleGroupGraphNode;

const roleGroupId = (parentId: string | null, roleId: string) => "role-group:" + JSON.stringify([parentId, roleId]);

/** Puts sibling members of one role (two or more, ended ancestors excluded) under a role-group node
 * that takes the place of the first of them. */
function groupRoleSiblings(team: TeamRecord, nodes: readonly SessionGraphNode[]): GraphNode[] {
  const roles = new Map(team.composition.roles.map(role => [role.id, role]));
  const roleOf = (node: SessionGraphNode) => node.entry.kind === "member" && !node.historical ? roles.get(node.entry.session.roleId) : undefined;
  const sizes = new Map<string, number>();
  for (const node of nodes) {
    const role = roleOf(node);
    if (role) sizes.set(roleGroupId(node.parentId, role.id), (sizes.get(roleGroupId(node.parentId, role.id)) ?? 0) + 1);
  }
  const groups = new Map<string, RoleGroupGraphNode & { members: TeamSessionEntry[] }>();
  const result: GraphNode[] = [];
  for (const node of nodes) {
    const role = roleOf(node);
    const key = role ? roleGroupId(node.parentId, role.id) : "";
    if (!role || (sizes.get(key) ?? 0) < 2) { result.push(node); continue; }
    let group = groups.get(key);
    if (!group) {
      group = { kind: "role-group", id: key, role, members: [], historical: false, parentId: node.parentId };
      groups.set(key, group);
      result.push(group);
    }
    group.members.push(node.entry);
    result.push({ ...node, parentId: key });
  }
  return result;
}

export function teamGraph(team: TeamRecord) {
  const sessions = teamSessions(team);
  const current = sessions.filter(entry => !historicalSession(entry));
  const history = sessions.filter(historicalSession);
  const delegated = sessions.filter(entry => entry.kind === "leader" || entry.kind === "member");
  const byId = new Map(delegated.map(entry => [entry.session.id, entry]));
  const parent = (entry: TeamSessionEntry): string | null => entry.kind === "member"
    ? entry.session.parentMemberId ?? team.leader?.id ?? null : null;
  const visible = new Set(current.filter(entry => entry.kind === "leader" || entry.kind === "member").map(entry => entry.session.id));
  // Include ancestors, even when archived, instead of silently reparenting descendants.
  for (const id of [...visible]) {
    let cursor = byId.get(id);
    const seen = new Set([id]);
    while (cursor) {
      const parentId = parent(cursor);
      if (!parentId || seen.has(parentId) || !byId.has(parentId)) break;
      seen.add(parentId);
      visible.add(parentId);
      cursor = byId.get(parentId);
    }
  }
  const sessionNodes = delegated.filter(entry => visible.has(entry.session.id)).map((entry): SessionGraphNode => ({
    kind: "session", id: entry.session.id, entry, historical: historicalSession(entry), parentId: parent(entry),
  }));
  const nodes = groupRoleSiblings(team, sessionNodes);
  const waiting = ["starting", "active", "paused"].includes(team.status)
    ? team.composition.roles.filter(role => !team.members.some(member => member.roleId === role.id && member.status !== "cancelled"))
    : [];
  return {
    nodes, history, waiting,
    other: current.filter(entry => entry.kind === "planner" || entry.kind === "previous-leader"),
    // Operational counters exclude planning and old leaders, and never include unassigned roles.
    statusEntries: current.filter(entry => entry.kind === "leader" || entry.kind === "member"),
  };
}

/** `height` is the card's; `below` is the room under it for the session's subagent lines (0 when none). */
export type GraphPlacement = { node: GraphNode; x: number; y: number; width: number; height: number; below: number };
export type GraphStroke = { x: number; y: number; width: number; height: number; parentId: string; childId: string };
export type GraphLayout = { width: number; height: number; mode: "flow" | "branch" | "rail"; placements: GraphPlacement[]; strokes: GraphStroke[] };

/** The details panel beside the map on wide team screens, and the gap before it. */
export const DETAILS_PANEL_WIDTH = 360;
export const DETAILS_PANEL_GAP = 24;
/** At this team screen width and wider, details open in a panel beside the map; narrower, in a sheet. */
export const DETAILS_PANEL_MIN_SCREEN = 960;

/** A full map card: title, status and two lines of task. */
export const NODE_HEIGHT = 112;
/** A compact map card at narrow widths: one row, title and status mark (QA-1-02). */
export const COMPACT_NODE_HEIGHT = 44;
/** Below this measured map width the cards turn compact. */
export const COMPACT_MAP_WIDTH = 520;
const WIDE_GAP = 24;
const RANK_GAP = 44;
/** How far a rail-mode child card sits right of its parent; subagent lines sit as far in, right of the rail. */
export const RAIL_INDENT = 24;
const RAIL_GAP = 12;
const MIN_CARD = 158;

export const sessionTone = (status: string, p: Palette) =>
  ["failed", "creation-failed", "missing"].includes(status) ? p.danger :
    status === "blocked" || status === "queued" ? p.warning :
      status === "running" || status === "creating" ? p.running : p.muted;

/** Branch diagram when the whole tree fits; an indented rail diagram otherwise. No card collisions,
 * artificial edges or truncated descendants. Extremely deep trees may scroll horizontally.
 * `below` reserves room under a card (its subagent lines); edges leave a parent under that room. */
export function graphLayout(nodes: readonly GraphNode[], availableWidth: number, nodeHeight: number = NODE_HEIGHT,
  below: (id: string) => number = () => 0, modeWidth: number = availableWidth): GraphLayout {
  const NODE_H = nodeHeight;
  const room = new Map(nodes.map(node => [node.id, Math.max(0, Math.round(below(node.id)))]));
  const roomOf = (id: string) => room.get(id) ?? 0;
  const width = Math.max(1, Math.floor(availableWidth));
  // The arrangement (flow, branch or rail) is chosen for `modeWidth`, which can be narrower than the
  // map: the width it would have beside an open details panel, so opening the panel never moves cards
  // to another arrangement. Cards are then laid out in the real width.
  const fit = Math.max(1, Math.min(width, Math.floor(modeWidth)));
  const byId = new Map(nodes.map(node => [node.id, node]));
  const children = new Map<string, GraphNode[]>();
  const roots: GraphNode[] = [];
  for (const node of nodes) {
    if (node.parentId && node.parentId !== node.id && byId.has(node.parentId)) {
      const siblings = children.get(node.parentId) ?? [];
      siblings.push(node);
      children.set(node.parentId, siblings);
    } else roots.push(node);
  }
  const leafCounts = new Map<string, number>();
  const seen = new Set<string>();
  let maxDepth = 0;
  // Post-order without relying on the member array's storage order.
  const count = (node: GraphNode, depth = 0): number => {
    const id = node.id;
    if (seen.has(id)) return 0;
    seen.add(id);
    maxDepth = Math.max(maxDepth, depth);
    const leaves = Math.max(1, (children.get(id) ?? []).reduce((sum, child) => sum + count(child, depth + 1), 0));
    leafCounts.set(id, leaves);
    return leaves;
  };
  let leaves = roots.reduce((sum, root) => sum + count(root), 0);
  // The model rejects cycles, but corrupt input must not hide all nodes or hang rendering.
  for (const node of nodes) if (!seen.has(node.id)) {
    roots.push(node);
    leaves += count(node);
  }
  const useBranch = fit >= 500 && leaves * MIN_CARD + Math.max(0, leaves - 1) * WIDE_GAP <= fit;
  const placements: GraphPlacement[] = [];
  const strokes: GraphStroke[] = [];
  const placed = new Set<string>();
  const segment = (x1: number, y1: number, x2: number, y2: number, parentId: string, childId: string) =>
    strokes.push({ x: Math.min(x1, x2), y: Math.min(y1, y2), width: Math.max(1, Math.abs(x2 - x1)), height: Math.max(1, Math.abs(y2 - y1)), parentId, childId });

  // Shallow/sparse trees benefit from a left-to-right flow, using width instead of a tall,
  // mostly empty vertical canvas. Deeper or fan-out trees retain the ranked branch layout.
  const ranks = maxDepth + 1;
  if (fit >= 620 && leaves <= 2 && ranks >= 2 && ranks * 220 + (ranks - 1) * 64 + 32 <= fit) {
    const cardWidth = Math.min(300, Math.floor((width - (ranks - 1) * 64 - 32) / ranks));
    const rankGap = Math.min(132, Math.floor((width - ranks * cardWidth - 32) / (ranks - 1)));
    // Every leaf slot is as tall as the tallest card plus its lines, so lines never meet the next card.
    const pitch = NODE_H + Math.max(0, ...room.values()) + WIDE_GAP;
    const start = Math.round((width - (ranks * cardWidth + (ranks - 1) * rankGap)) / 2);
    function place(node: GraphNode, leaf: number, depth: number, parentPlacement?: GraphPlacement) {
      const id = node.id;
      if (placed.has(id)) return;
      placed.add(id);
      const n = leafCounts.get(id) ?? 1;
      const x = start + depth * (cardWidth + rankGap);
      const y = Math.round(leaf * pitch + (n - 1) * pitch / 2);
      const p = { node, x, y, width: cardWidth, height: NODE_H, below: roomOf(id) };
      placements.push(p);
      if (parentPlacement) {
        const parentId = parentPlacement.node.id;
        const px = parentPlacement.x + cardWidth;
        const py = Math.round(parentPlacement.y + NODE_H / 2);
        const cy = Math.round(y + NODE_H / 2);
        const mid = Math.round(px + rankGap / 2);
        segment(px, py, mid, py, parentId, id);
        segment(mid, py, mid, cy, parentId, id);
        segment(mid, cy, x, cy, parentId, id);
      }
      let next = leaf;
      for (const child of children.get(id) ?? []) {
        if (placed.has(child.id)) continue;
        place(child, next, depth + 1, p);
        next += leafCounts.get(child.id) ?? 1;
      }
    }
    let leaf = 0;
    for (const root of roots) {
      place(root, leaf, 0);
      leaf += leafCounts.get(root.id) ?? 1;
    }
    return { width, mode: "flow", height: placements.reduce((max, p) => Math.max(max, p.y + p.height + p.below), 0), placements, strokes };
  }

  if (useBranch) {
    // A rank is as tall as its tallest card plus that card's lines.
    const depthOf = new Map<string, number>();
    const walk = (node: GraphNode, depth: number) => {
      if (depthOf.has(node.id)) return;
      depthOf.set(node.id, depth);
      for (const child of children.get(node.id) ?? []) walk(child, depth + 1);
    };
    for (const root of roots) walk(root, 0);
    const rankRoom: number[] = [];
    for (const [id, depth] of depthOf) rankRoom[depth] = Math.max(rankRoom[depth] ?? 0, roomOf(id));
    const rankTop: number[] = [0];
    for (let depth = 1; depth <= maxDepth + 1; depth++) rankTop[depth] = rankTop[depth - 1]! + NODE_H + (rankRoom[depth - 1] ?? 0) + RANK_GAP;
    const cardWidth = Math.min(282, Math.floor((width - (leaves - 1) * WIDE_GAP) / Math.max(1, leaves)));
    const slot = cardWidth + WIDE_GAP;
    const start = (width - (leaves * slot - WIDE_GAP)) / 2;
    function place(node: GraphNode, leaf: number, depth: number, parentPlacement?: GraphPlacement) {
      const id = node.id;
      if (placed.has(id)) return;
      placed.add(id);
      const n = leafCounts.get(id) ?? 1;
      const x = Math.round(start + leaf * slot + (n - 1) * slot / 2);
      const p = { node, x, y: rankTop[depth] ?? depth * (NODE_H + RANK_GAP), width: cardWidth, height: NODE_H, below: roomOf(id) };
      placements.push(p);
      if (parentPlacement) {
        const parentId = parentPlacement.node.id;
        const px = Math.round(parentPlacement.x + cardWidth / 2);
        const cx = Math.round(x + cardWidth / 2);
        // Leave the parent under its own lines, and turn halfway through the gap above this rank.
        const py = parentPlacement.y + NODE_H + parentPlacement.below;
        const mid = p.y - RANK_GAP / 2;
        segment(px, py, px, mid, parentId, id);
        segment(px, mid, cx, mid, parentId, id);
        segment(cx, mid, cx, p.y, parentId, id);
      }
      let next = leaf;
      for (const child of children.get(id) ?? []) {
        if (placed.has(child.id)) continue;
        place(child, next, depth + 1, p);
        next += leafCounts.get(child.id) ?? 1;
      }
    }
    let leaf = 0;
    for (const root of roots) {
      place(root, leaf, 0);
      leaf += leafCounts.get(root.id) ?? 1;
    }
    return { width, mode: "branch", height: placements.reduce((max, p) => Math.max(max, p.y + p.height + p.below), 0), placements, strokes };
  }

  // Depth-first visual order retains the actual hierarchy even at narrow panel widths.
  const ordered: { node: GraphNode; depth: number; parentIndex?: number }[] = [];
  function order(node: GraphNode, depth: number, parentIndex?: number) {
    const id = node.id;
    if (placed.has(id)) return;
    placed.add(id);
    const index = ordered.length;
    ordered.push({ node, depth, parentIndex });
    for (const child of children.get(id) ?? []) order(child, depth + 1, index);
  }
  for (const root of roots) order(root, 0);
  const contentWidth = Math.max(width, ...ordered.map(({ depth }) => depth * RAIL_INDENT + MIN_CARD));
  let top = 0;
  ordered.forEach(({ node, depth, parentIndex }) => {
    const x = depth * RAIL_INDENT;
    const p = { node, x, y: top, width: contentWidth - x, height: NODE_H, below: roomOf(node.id) };
    top += NODE_H + p.below + RAIL_GAP;
    placements.push(p);
    if (parentIndex !== undefined) {
      const parentPlacement = placements[parentIndex]!;
      const parentId = parentPlacement.node.id;
      const id = node.id;
      const rail = parentPlacement.x + 10;
      const y = p.y + NODE_H / 2;
      segment(rail, parentPlacement.y + NODE_H, rail, y, parentId, id);
      segment(rail, y, p.x, y, parentId, id);
    }
  });
  return { width: contentWidth, mode: "rail", height: placements.length ? placements.at(-1)!.y + NODE_H + placements.at(-1)!.below : 0, placements, strokes };
}

// ── Compact map: one row per role ────────────────────────────────────

/** The map's view setting; "auto" until the user picks one on this device. */
export type MapViewSetting = "auto" | "compact" | "detailed";
export type MapView = "compact" | "detailed";
/** With no choice saved, a team with this many live lead and member sessions opens compact. */
export const COMPACT_VIEW_THRESHOLD = 8;

export function resolveMapView(setting: MapViewSetting | null | undefined, liveSessions: number): MapView {
  if (setting === "compact" || setting === "detailed") return setting;
  return liveSessions >= COMPACT_VIEW_THRESHOLD ? "compact" : "detailed";
}

/** Session states reduced for one compact row, in the standards' order (§5.2): failure first. */
export const COMPACT_BUCKETS = ["failed", "blocked", "running", "queued", "idle"] as const;
export type CompactBucket = (typeof COMPACT_BUCKETS)[number];

export function compactBucket(status: string): CompactBucket {
  if (status === "failed" || status === "creation-failed" || status === "missing") return "failed";
  if (status === "blocked") return "blocked";
  if (status === "running" || status === "creating") return "running";
  if (status === "queued") return "queued";
  return "idle";
}

export type CompactRow = {
  /** "leader", "role:<id>" or "waiting:<id>". */
  key: string;
  kind: "leader" | "role" | "waiting";
  roleId: string | null;
  role: TeamRole | null;
  sessions: readonly TeamSessionEntry[];
  /** Only states that have sessions, failure first. */
  counts: readonly { bucket: CompactBucket; count: number }[];
  top: CompactBucket | null;
};

function countBuckets(entries: readonly TeamSessionEntry[]) {
  const counts = COMPACT_BUCKETS.map(bucket => ({ bucket, count: entries.filter(({ session }) => compactBucket(session.status) === bucket).length }))
    .filter(({ count }) => count > 0);
  return { counts, top: counts[0]?.bucket ?? null };
}

/** The compact map: the lead, then one row per role in the map's depth-first order (a role under
 * several parents is still one row), then roles nobody holds yet. Ended sessions are left out, and
 * so are failed sessions in `superseded` (a later session took over the role), as the team's
 * partial failure count leaves them out. */
export function compactRows(team: TeamRecord, model: Pick<ReturnType<typeof teamGraph>, "nodes" | "waiting">,
  superseded: ReadonlySet<string> = new Set()): CompactRow[] {
  const byId = new Map(model.nodes.map(node => [node.id, node]));
  const children = new Map<string | null, GraphNode[]>();
  for (const node of model.nodes) {
    const parent = node.parentId && node.parentId !== node.id && byId.has(node.parentId) ? node.parentId : null;
    children.set(parent, [...children.get(parent) ?? [], node]);
  }
  const ordered: SessionGraphNode[] = [];
  const seen = new Set<string>();
  const visit = (node: GraphNode) => {
    if (seen.has(node.id)) return;
    seen.add(node.id);
    if (node.kind === "session") ordered.push(node);
    for (const child of children.get(node.id) ?? []) visit(child);
  };
  for (const root of children.get(null) ?? []) visit(root);
  for (const node of model.nodes) visit(node);
  const roles = new Map(team.composition.roles.map(role => [role.id, role]));
  const rows = new Map<string, { kind: "leader" | "role"; roleId: string | null; sessions: TeamSessionEntry[] }>();
  for (const { entry, historical } of ordered) {
    if (historical || superseded.has(entry.session.id)) continue;
    const key = entry.kind === "leader" ? "leader" : entry.kind === "member" ? "role:" + entry.session.roleId : null;
    if (!key) continue;
    const row = rows.get(key) ?? { kind: entry.kind === "leader" ? "leader" as const : "role" as const, roleId: entry.kind === "member" ? entry.session.roleId : null, sessions: [] };
    row.sessions.push(entry);
    rows.set(key, row);
  }
  const result: CompactRow[] = [...rows].map(([key, row]) => ({ key, ...row, role: row.roleId ? roles.get(row.roleId) ?? null : null, ...countBuckets(row.sessions) }));
  result.sort((a, b) => Number(b.kind === "leader") - Number(a.kind === "leader"));
  for (const role of model.waiting) {
    if (!rows.has("role:" + role.id)) result.push({ key: "waiting:" + role.id, kind: "waiting", roleId: role.id, role, sessions: [], counts: [], top: null });
  }
  return result;
}

/** What pressing a compact row shows: its only session, or the role. */
export function compactRowTarget(row: CompactRow): { kind: "session" | "role"; id: string } | null {
  if (row.sessions.length === 1) return { kind: "session", id: row.sessions[0]!.session.id };
  return row.roleId ? { kind: "role", id: row.roleId } : row.sessions[0] ? { kind: "session", id: row.sessions[0].session.id } : null;
}

/** At most `max` status dots, the rest as "+N". */
export function statusDots<T>(items: readonly T[], max = 5): { shown: T[]; more: number } {
  const limit = Math.max(0, Math.floor(max));
  return items.length <= limit ? { shown: [...items], more: 0 } : { shown: items.slice(0, Math.max(0, limit - 1)), more: items.length - Math.max(0, limit - 1) };
}

// ── Motion: shared by the team map, the team list and the sidebar ────

/** How many looping animations (pulse, flow, running ring) each screen may run at once. */
export const MOTION_BUDGET = { map: 8, mapFlows: 4, directory: 6, sidebar: 3, transient: 4 } as const;
/** Motion timings in ms. */
export const MOTION_MS = { spin: 900, pulse: 1600, flow: 1800, flowRest: 600, transition: 200, emphasis: 600, appear: 220 } as const;

export type MotionCandidate = { id: string; running: boolean; changedAt?: number; depth?: number };

/** Which running items may animate: none with reduce motion; otherwise up to `budget`, keeping the
 * ones already animating (so nothing flickers as lists change), then `prefer` (the selected item),
 * then the most recently started, then the shallowest, then input order. The rest show the same
 * state without motion. */
export function pickAnimated(candidates: readonly MotionCandidate[], options: {
  budget: number; keep?: ReadonlySet<string>; prefer?: ReadonlySet<string>; reduced?: boolean;
}): Set<string> {
  const budget = Math.max(0, Math.floor(options.budget));
  if (options.reduced || budget === 0) return new Set();
  const rank = (set: ReadonlySet<string> | undefined, id: string) => set?.has(id) ? 0 : 1;
  const running = candidates.map((candidate, index) => ({ candidate, index })).filter(({ candidate }) => candidate.running);
  running.sort((a, b) => rank(options.keep, a.candidate.id) - rank(options.keep, b.candidate.id)
    || rank(options.prefer, a.candidate.id) - rank(options.prefer, b.candidate.id)
    || (b.candidate.changedAt ?? -Infinity) - (a.candidate.changedAt ?? -Infinity)
    || (a.candidate.depth ?? Infinity) - (b.candidate.depth ?? Infinity)
    || a.index - b.index);
  const picked = new Set<string>();
  for (const { candidate } of running) {
    if (picked.size >= budget) break;
    picked.add(candidate.id);
  }
  return picked;
}

export type EdgeSegment = { x: number; y: number; width: number; height: number };
export type EdgePoint = { x: number; y: number };

/** The path through an edge's segments (parent end first), for a flow dot to follow. Each segment is
 * a thin box: wider than tall runs across, otherwise down. Its direction comes from where the next
 * segment joins it. */
export function edgePath(segments: readonly EdgeSegment[]): EdgePoint[] {
  const ends = segments.map(({ x, y, width, height }): [EdgePoint, EdgePoint] => width >= height
    ? [{ x, y }, { x: x + width, y }] : [{ x, y }, { x, y: y + height }]);
  if (!ends.length) return [];
  const distance = (a: EdgePoint, b: EdgePoint) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
  const near = (point: EdgePoint, pair: readonly [EdgePoint, EdgePoint]) => Math.min(distance(point, pair[0]), distance(point, pair[1]));
  const [a, b] = ends[0]!;
  let current = ends[1] && near(a, ends[1]) < near(b, ends[1]) ? b : a;
  const points = [current];
  for (const pair of ends) {
    const start = distance(current, pair[0]) <= distance(current, pair[1]) ? pair[0] : pair[1];
    const end = start === pair[0] ? pair[1] : pair[0];
    if (distance(current, start) > 0) points.push(start);
    if (distance(start, end) > 0) points.push(end);
    current = end;
  }
  return points;
}

/** Fractions along the path at each point (0 … 1), for interpolating a moving dot. */
export function pathStops(points: readonly EdgePoint[]): number[] {
  const lengths = points.map((point, index) => index === 0 ? 0 : Math.abs(point.x - points[index - 1]!.x) + Math.abs(point.y - points[index - 1]!.y));
  const total = lengths.reduce((sum, length) => sum + length, 0);
  let run = 0;
  return lengths.map(length => {
    run += length;
    return total > 0 ? run / total : 0;
  });
}

// ── Details: what is selected on the map ─────────────────────────────

/** What the details panel or sheet shows. `via` is the role a session was opened from, for "← role". */
export type MapSelection = { kind: "session" | "role"; id: string; via?: string };

/** Whether a map card shows what the details show. */
export function nodeSelected(node: GraphNode, selection: MapSelection | null | undefined): boolean {
  if (!selection) return false;
  return node.kind === "session" ? selection.kind === "session" && node.entry.session.id === selection.id
    : selection.kind === "role" && node.role.id === selection.id;
}

/** Whether a compact row holds what the details show. */
export function compactRowSelected(row: CompactRow, selection: MapSelection | null | undefined): boolean {
  if (!selection) return false;
  return selection.kind === "session" ? row.sessions.some(({ session }) => session.id === selection.id) : row.roleId === selection.id;
}

/** A role's current sessions, listed in its details so one can be opened there. */
export function roleSessionEntries(team: TeamRecord, roleId: string): TeamSessionEntry[] {
  return teamSessions(team).filter(entry => entry.kind === "member" && entry.session.roleId === roleId && !historicalSession(entry));
}

// ── Motion on the map: what moves this time ──────────────────────────

/** States that need someone's attention; arriving in one brightens the card once. */
export const ATTENTION_STATES: ReadonlySet<string> = new Set(["failed", "creation-failed", "missing", "blocked"]);

/** What changed since the map last drew (`previous` is null on its first drawing, when nothing
 * appears or flashes): cards that just appeared and cards that just arrived in a state that needs
 * attention. Together at most `budget`, appearances first; the rest are drawn at once. */
export function motionChanges(previous: ReadonlyMap<string, string> | null, current: ReadonlyMap<string, string>,
  budget: number = MOTION_BUDGET.transient): { appear: Set<string>; flash: Set<string> } {
  const appear = new Set<string>();
  const flash = new Set<string>();
  if (!previous) return { appear, flash };
  const limit = Math.max(0, Math.floor(budget));
  for (const id of current.keys()) {
    if (appear.size >= limit) break;
    if (!previous.has(id)) appear.add(id);
  }
  for (const [id, status] of current) {
    if (appear.size + flash.size >= limit) break;
    const before = previous.get(id);
    if (before !== undefined && ATTENTION_STATES.has(status) && !ATTENTION_STATES.has(before)) flash.add(id);
  }
  return { appear, flash };
}

/** The map's looping motion within its budget: flows on running edges first (at most `mapFlows`),
 * then pulses on running cards with what is left. Running role groups count as running edges. */
export function mapMotion(nodes: readonly { id: string; running: boolean; depth: number; changedAt?: number; card: boolean }[],
  options: { reduced: boolean; selected?: string | null; keep?: { flows: ReadonlySet<string>; pulses: ReadonlySet<string> } }): { flows: Set<string>; pulses: Set<string> } {
  const prefer = options.selected ? new Set([options.selected]) : undefined;
  const flows = pickAnimated(nodes.filter(node => node.depth > 0), {
    budget: Math.min(MOTION_BUDGET.mapFlows, MOTION_BUDGET.map), keep: options.keep?.flows, prefer, reduced: options.reduced,
  });
  const pulses = pickAnimated(nodes.filter(node => node.card), {
    budget: MOTION_BUDGET.map - flows.size, keep: options.keep?.pulses, prefer, reduced: options.reduced,
  });
  return { flows, pulses };
}

// ── Node graph: the team as map items ────────────────────────────────

/** A team session (or a role nobody holds) as an item of the node graph (team-map-logic.ts). */
export type TeamMapItem = MapItem & {
  kind: "leader" | "member" | "waiting";
  /** The session; absent for a role nobody holds. */
  entry: TeamSessionEntry | null;
  role: TeamRole | null;
};

/** The node graph's items: the map's sessions in the order `teamGraph` keeps them, with its role
 * groups undone (the node graph groups by itself, and can open a group), then the roles nobody holds
 * yet under the lead. Sibling members of one role share a group key; the lead, ended ancestors and
 * unheld roles never group. `subagents` gives a session's running built-in subagents. */
export function teamMapItems(team: TeamRecord, model: Pick<ReturnType<typeof teamGraph>, "nodes" | "waiting">,
  subagents: (sessionId: string) => number = () => 0): TeamMapItem[] {
  const roles = new Map(team.composition.roles.map(role => [role.id, role]));
  const groups = new Map(model.nodes.filter(node => node.kind === "role-group").map(node => [node.id, node.parentId]));
  const items: TeamMapItem[] = [];
  let leaderId: string | null = null;
  for (const node of model.nodes) {
    if (node.kind !== "session") continue;
    const { entry, historical } = node;
    const parentId = node.parentId !== null && groups.has(node.parentId) ? groups.get(node.parentId)! : node.parentId;
    const member = entry.kind === "member";
    if (entry.kind === "leader" && !historical) leaderId ??= node.id;
    items.push({
      id: node.id, parentId, kind: member ? "member" : "leader", entry,
      role: member ? roles.get(entry.session.roleId) ?? null : null,
      groupKey: member && !historical ? entry.session.roleId : null,
      status: entry.session.status, historical, subagents: Math.max(0, subagents(node.id)),
    });
  }
  for (const role of model.waiting) items.push({
    id: "waiting:" + role.id, parentId: leaderId, kind: "waiting", entry: null, role,
    groupKey: null, status: "queued", waiting: true,
  });
  return items;
}

/** Each role's color slot (see `roleColorSlots`): roles in the order the team's composition lists
 * them, so a role keeps its color as its sessions start and end, and the compact rows and the node
 * graph agree. Roles a session holds that the composition no longer lists come after. */
export function teamRoleColorSlots(team: TeamRecord): Map<string, number> {
  return roleColorSlots([...team.composition.roles.map(role => role.id), ...team.members.map(member => member.roleId)]);
}
