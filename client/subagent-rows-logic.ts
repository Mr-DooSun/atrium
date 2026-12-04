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

/** The folded "done" line's counts, or null when there is nothing to count. */
export function doneLine(summary: SubagentSummary): { completed: number; failed: number } | null {
  const done = summary.done;
  if (!done || done.completed + done.failed === 0) return null;
  return { completed: done.completed, failed: done.failed };
}

/** Whether the summary draws anything under its parent row. */
export function hasSubagentRows(summary: SubagentSummary | null | undefined): boolean {
  if (!summary) return false;
  return summary.running.length > 0 || summary.failed.length > 0 || moreRunning(summary) > 0 || doneLine(summary) !== null;
}

/**
 * What a row says: "type · label" (Claude: "general-purpose · find the parser"), or the label alone
 * when there is no type or the label already says it (Codex puts its title in both).
 */
export function subagentRowText(row: Pick<SubagentRow, "label" | "type">): string {
  const label = row.label.trim();
  const type = row.type?.trim();
  if (!type) return label;
  if (!label) return type;
  if (label === type || label.startsWith(`${type} · `)) return label;
  return `${type} · ${label}`;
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
