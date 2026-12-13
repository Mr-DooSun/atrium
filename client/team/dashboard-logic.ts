import type { TeamRecord, TeamRole } from "../../shared/team/model";
import { teamSessions, type TeamSessionEntry } from "./management-logic";
import type { Palette } from "../theme";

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
  below: (id: string) => number = () => 0): GraphLayout {
  const NODE_H = nodeHeight;
  const room = new Map(nodes.map(node => [node.id, Math.max(0, Math.round(below(node.id)))]));
  const roomOf = (id: string) => room.get(id) ?? 0;
  const width = Math.max(1, Math.floor(availableWidth));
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
  const useBranch = width >= 500 && leaves * MIN_CARD + Math.max(0, leaves - 1) * WIDE_GAP <= width;
  const placements: GraphPlacement[] = [];
  const strokes: GraphStroke[] = [];
  const placed = new Set<string>();
  const segment = (x1: number, y1: number, x2: number, y2: number, parentId: string, childId: string) =>
    strokes.push({ x: Math.min(x1, x2), y: Math.min(y1, y2), width: Math.max(1, Math.abs(x2 - x1)), height: Math.max(1, Math.abs(y2 - y1)), parentId, childId });

  // Shallow/sparse trees benefit from a left-to-right flow, using width instead of a tall,
  // mostly empty vertical canvas. Deeper or fan-out trees retain the ranked branch layout.
  const ranks = maxDepth + 1;
  if (width >= 620 && leaves <= 2 && ranks >= 2 && ranks * 220 + (ranks - 1) * 64 + 32 <= width) {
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
