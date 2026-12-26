// Subagent rows in the sidebar, without React: folding the `sidebar.subagents` stream into one
// summary per parent agent, finding a row's summary, what a row says, and whether a folded row
// hides running subagents. Subagents are never tree nodes; they hang off their parent agent's row.
import type { AgentRef } from "@getpaseo/plugin/client";
import type { SubagentRow, SubagentSummary } from "../shared/subagents/rpc";
import type { TreeNode } from "../shared/tree";

/** Summaries by parent agent id (Paseo's agent id, not the sidebar's agent key). */
export type SubagentMap = ReadonlyMap<string, SubagentSummary>;

export type SubagentEvent =
  | { type: "snapshot"; summaries: readonly SubagentSummary[] }
  | { type: "update"; parentId: string; summary: SubagentSummary | null };

/** A snapshot replaces everything; an update sets one parent, or drops it when nothing is left. */
export function applySubagentEvent(prev: SubagentMap, event: SubagentEvent): SubagentMap {
  if (event.type === "snapshot") return new Map(event.summaries.map((s) => [s.parentId, s]));
  if (event.summary === null) {
    if (!prev.has(event.parentId)) return prev;
    const next = new Map(prev);
    next.delete(event.parentId);
    return next;
  }
  const next = new Map(prev);
  next.set(event.parentId, event.summary);
  return next;
}

/**
 * The summary for an agent row. The stream only knows the plugin's own daemon, so an agent on any
 * other host (or while the own host is unknown) has none, even if its id happens to match.
 */
export function summaryForAgent(
  map: SubagentMap,
  agent: { readonly id: string; readonly hostId: string } | null | undefined,
  ownHost: string | null,
): SubagentSummary | null {
  if (!agent || ownHost === null || agent.hostId !== ownHost) return null;
  return map.get(agent.id) ?? null;
}

/** Finds an agent's subagent summary on whichever host runs it. */
export type SubagentLookup = (
  agent: { readonly id: string; readonly hostId: string } | null | undefined,
) => SubagentSummary | null;

/**
 * Paseo draws one installation's sidebar for every host, and that installation's stream only
 * knows its own daemon. Agents on the other hosts read the stream of the Atrium installed there
 * (`remote`, empty where none is). The own map answers only for the own host, so the same id
 * on two hosts never mixes.
 */
export function subagentLookup(
  own: SubagentMap,
  ownHost: string | null,
  remote: (hostId: string) => SubagentMap,
): SubagentLookup {
  return (agent) => {
    if (!agent) return null;
    if (ownHost !== null && agent.hostId === ownHost) return own.get(agent.id) ?? null;
    return remote(agent.hostId).get(agent.id) ?? null;
  };
}

export function runningSubagentCount(summary: SubagentSummary | null | undefined): number {
  return Math.max(summary?.runningTotal ?? 0, summary?.running?.length ?? 0);
}

export function backgroundCount(agent: { backgroundWork?: { count?: number } }): number {
  const count = agent.backgroundWork?.count ?? 0;
  return Number.isSafeInteger(count) && count > 0 ? count : 0;
}

export function hasRunningSubagents(summary: SubagentSummary | null | undefined): boolean {
  return runningSubagentCount(summary) > 0;
}

/** How many running subagents have no row of their own ("외 N개 실행 중"); 0 when all are drawn. */
export function moreRunning(summary: SubagentSummary): number {
  return Math.max(0, summary.runningTotal - summary.running.length);
}

/** Only currently running subagents draw rows or make their parent foldable. */
export function hasSubagentRows(summary: SubagentSummary | null | undefined): boolean {
  return hasRunningSubagents(summary);
}

/** One drawn subagent line and the gap after it: SUBAGENT_ROW.minHeight (24) plus ROW.gap (2). */
export const SUBAGENT_LINE_PITCH = 26;
/** Space between a team map card and the subagent lines under it. */
export const SUBAGENT_LINES_TOP = 4;

/** Room under a team map card for its subagent lines (running ones, then "외 N개"); 0 when none. */
export function subagentLinesHeight(summary: SubagentSummary | null | undefined): number {
  if (!summary || !hasSubagentRows(summary)) return 0;
  const lines = summary.running.length + (moreRunning(summary) > 0 ? 1 : 0);
  return SUBAGENT_LINES_TOP + lines * SUBAGENT_LINE_PITCH;
}

/** Longest row text drawn, as the server clips it. */
export const SUBAGENT_TEXT_MAX = 120;

/**
 * What a row says: the server's label as is. It already chose and joined the parts ("Explore ·
 * find the parser" for Claude, the title alone for Codex) and clipped them, so the client adds no
 * type of its own (a clipped label would not start with it and get it twice). The type only stands
 * in for an empty label. Never longer than SUBAGENT_TEXT_MAX.
 */
export function subagentRowText(row: Pick<SubagentRow, "label" | "type">): string {
  const text = row.label.trim() || row.type?.trim() || "";
  return text.length > SUBAGENT_TEXT_MAX ? `${text.slice(0, SUBAGENT_TEXT_MAX - 1)}…` : text;
}

/** Claude's catch-all subagent type: it says nothing beyond "subagent", which the row's tag already says. */
const GENERIC_SUBAGENT_TYPES = new Set(["general-purpose"]);

/**
 * What a row shows next to its "Subagent" tag: the row text without a generic type in front
 * ("general-purpose · find the parser" reads "find the parser"). A telling type stays ("Explore ·
 * find the parser"). A label that is only the generic type keeps it, so the row is never empty.
 */
export function subagentRowShown(row: Pick<SubagentRow, "label" | "type">): string {
  const text = subagentRowText(row);
  const type = row.type?.trim();
  if (!type || !GENERIC_SUBAGENT_TYPES.has(type)) return text;
  const prefix = `${type} · `;
  return text.startsWith(prefix) && text.length > prefix.length ? text.slice(prefix.length) : text;
}

/**
 * The tree-line columns drawn through a parent's subagent lines: every ancestor line that continues
 * past them, plus the parent's own line when its child sessions follow (so it reaches the first).
 * No elbow of their own. `continues` is the parent's children's trail.
 */
export function subagentGuideColumns(continues: readonly boolean[], childrenBelow: boolean): number[] {
  const columns = continues.flatMap((on, column) => (on ? [column] : []));
  if (childrenBelow) columns.push(continues.length);
  return columns;
}

/** The agent a tree row stands for: an agent row, or a workspace drawn as its only agent. */
export function nodeAgentKey(node: TreeNode): string | null {
  return node.kind === "agent" ? node.key : node.agentKey;
}

/** Agent keys under a node (not the node's own). */
export function descendantAgents(node: TreeNode, out = new Set<string>()): Set<string> {
  for (const child of node.children) {
    const key = nodeAgentKey(child);
    if (key) out.add(key);
    descendantAgents(child, out);
  }
  return out;
}

/** Count the running subagents hidden by a parent fold, including nested sessions. */
export function countSubagentsUnder(
  node: TreeNode,
  summaryFor: (agentKey: string) => SubagentSummary | null,
): number {
  const keys = descendantAgents(node);
  const own = nodeAgentKey(node);
  if (own) keys.add(own);
  let count = 0;
  for (const key of keys) {
    const summary = summaryFor(key);
    if (!summary) continue;
    count += Math.max(summary.runningTotal, summary.running.length);
  }
  return count;
}

/**
 * Whether a folded row hides running subagents: its own (its subagent rows fold away with it), or
 * any agent's beneath it. An open row hides nothing: its own rows show, and each child row speaks
 * for itself.
 */
export function subagentsRunningUnder(
  node: TreeNode,
  folded: boolean,
  running: (agentKey: string) => boolean,
): boolean {
  if (!folded) return false;
  const own = nodeAgentKey(node);
  if (own && running(own)) return true;
  for (const key of descendantAgents(node)) if (running(key)) return true;
  return false;
}

export type SoloNode = { kind: "soloChildren" | "soloSubagents" | "soloBackground"; count: number };

/** Whether something with a turn of its own runs here. Background work alone is waiting, not running. */
export function soloRunning(nodes: readonly SoloNode[] | undefined): boolean {
  return (nodes ?? []).some((node) => node.kind !== "soloBackground");
}

const CHILD_GROUP = "children:";
const WORK_GROUP = "work:";

/** One useAgents projection. A running child can also own work under its own row.
 * Group by count so changes are observable even when the agent refs stay the same. */
export function soloActivityGroups(
  agent: { background: boolean; parentAgent?: { key: string } | null; backgroundWork?: { count?: number } },
  activeTurn: boolean,
): string[] {
  if (agent.background) return [];
  const keys: string[] = [];
  if (activeTurn && agent.parentAgent?.key) keys.push(CHILD_GROUP + agent.parentAgent.key);
  const count = backgroundCount(agent);
  if (count > 0) keys.push(WORK_GROUP + count);
  return keys;
}

/** Rebuild from current refs so an ended task or detached child leaves no stale marker.
 * Only the provider feed needs the own-host restriction. Paseo refs are host-qualified. */
export function soloActivityByParent(
  agents: readonly AgentRef[],
  groups: readonly { key: string; items: readonly AgentRef[] }[],
  summaryOf: SubagentLookup,
  isTeamAgent?: (agent: AgentRef) => boolean,
): Map<string, SoloNode[]> {
  const children = new Map<string, number>();
  const work = new Map<string, number>();
  for (const group of groups) {
    if (group.key.startsWith(CHILD_GROUP)) {
      children.set(group.key.slice(CHILD_GROUP.length), group.items.length);
    } else if (group.key.startsWith(WORK_GROUP)) {
      const count = Number(group.key.slice(WORK_GROUP.length));
      for (const ref of group.items) work.set(ref.key, count);
    }
  }
  const result = new Map<string, SoloNode[]>();
  for (const agent of agents) {
    // A team draws its own members and their subagents; its background work has no other row here.
    const team = !!isTeamAgent?.(agent);
    const summary = summaryOf(agent);
    const nodes: SoloNode[] = [];
    const sessions = children.get(agent.key) ?? 0;
    const running = runningSubagentCount(summary);
    const background = work.get(agent.key) ?? 0;
    if (!team && sessions > 0) nodes.push({ kind: "soloChildren", count: sessions });
    if (!team && running > 0) nodes.push({ kind: "soloSubagents", count: running });
    if (background > 0) nodes.push({ kind: "soloBackground", count: background });
    if (nodes.length) result.set(agent.key, nodes);
  }
  return result;
}

/**
 * The mini map's kinds that say something the rows right below it don't. Running subagents always
 * get their own rows (or "N more running") under the map, so they are never repeated in it. Child
 * sessions are left out where they are drawn as rows of their own (the project tree), and kept
 * where they are not (General chats lists root chats only). Background work has no rows anywhere.
 */
export function soloShown(nodes: readonly SoloNode[] | undefined, childRowsBelow: boolean): SoloNode[] {
  return (nodes ?? []).filter((node) =>
    node.kind === "soloBackground" || (node.kind === "soloChildren" && !childRowsBelow));
}
