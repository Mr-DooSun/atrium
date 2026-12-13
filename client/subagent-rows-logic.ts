// Subagent rows in the sidebar, without React: folding the `sidebar.subagents` stream into one
// summary per parent agent, finding a row's summary, what a row says, and whether a folded row
// hides running subagents. Subagents are never tree nodes; they hang off their parent agent's row.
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

export function hasRunningSubagents(summary: SubagentSummary | null | undefined): boolean {
  return !!summary && (summary.runningTotal > 0 || summary.running.length > 0);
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

/** The chat row a subagent's tool call becomes in the parent's timeline. */
export function subagentChatRowId(callId: string): string {
  return `tool:${callId}`;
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
