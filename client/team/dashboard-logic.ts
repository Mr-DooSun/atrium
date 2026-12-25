import type { TeamRecord, TeamRole } from "../../shared/team/model";
import { teamSessions, type TeamSessionEntry } from "./management-logic";
import { roleColors, type Palette } from "../theme";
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

/** The details panel beside the map on wide team screens, and the gap before it. */
export const DETAILS_PANEL_WIDTH = 360;
export const DETAILS_PANEL_GAP = 24;
/** At this team screen width and wider, details open in a panel beside the map; narrower, in a sheet. */
export const DETAILS_PANEL_MIN_SCREEN = 960;

/** Below this measured map width compact rows leave out their session dots. */
export const COMPACT_MAP_WIDTH = 520;

export const sessionTone = (status: string, p: Palette) =>
  ["failed", "creation-failed", "missing"].includes(status) ? p.danger :
    status === "blocked" || status === "queued" ? p.warning :
      status === "running" || status === "creating" ? p.running : p.muted;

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

export function countBuckets(entries: readonly { session: { status: string } }[]) {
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

// ── Motion: shared by the team map and the team list ────

/** How many looping animations (pulse, flow, running ring) each screen may run at once. */
export const MOTION_BUDGET = { map: 8, mapFlows: 4, mapAsks: 4, directory: 6, transient: 4 } as const;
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

/** The map's looping motion within its budget: rings around nodes waiting for the user's answer
 * first (at most `mapAsks`), then flows on running edges (at most `mapFlows`), then pulses on
 * running cards with what is left. Running role groups count as running edges. */
export function mapMotion(nodes: readonly { id: string; running: boolean; depth: number; changedAt?: number; card: boolean; asking?: boolean }[],
  options: { reduced: boolean; selected?: string | null; keep?: { asks?: ReadonlySet<string>; flows: ReadonlySet<string>; pulses: ReadonlySet<string> } }): { asks: Set<string>; flows: Set<string>; pulses: Set<string> } {
  const prefer = options.selected ? new Set([options.selected]) : undefined;
  const asks = pickAnimated(nodes.filter(node => node.asking).map(({ id, depth }) => ({ id, depth, running: true })), {
    budget: MOTION_BUDGET.mapAsks, keep: options.keep?.asks, prefer, reduced: options.reduced,
  });
  const flows = pickAnimated(nodes.filter(node => node.depth > 0), {
    budget: Math.min(MOTION_BUDGET.mapFlows, MOTION_BUDGET.map - asks.size), keep: options.keep?.flows, prefer, reduced: options.reduced,
  });
  const pulses = pickAnimated(nodes.filter(node => node.card), {
    budget: MOTION_BUDGET.map - asks.size - flows.size, keep: options.keep?.pulses, prefer, reduced: options.reduced,
  });
  return { asks, flows, pulses };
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

/** A role's color on this team's map (compact row bar, node border, edge into the node), or null for
 * the neutral color: the lead, and a session without a role. */
export function teamRoleColor(team: TeamRecord, p: Pick<Palette, "background">): (roleId: string | null | undefined) => string | null {
  const slots = teamRoleColorSlots(team);
  const colors = roleColors(p);
  return roleId => {
    const slot = roleId ? slots.get(roleId) : undefined;
    return slot === undefined ? null : colors[slot % colors.length] ?? null;
  };
}
