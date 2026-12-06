// Pure decisions for folding sidebar tree rows and remembering explicit choices.
// Kept free of React so tests can load it.
import type { TreeNode } from "../shared/tree";

/** All tree rows with nested sessions or built-in subagents, in tree order. */
export function parentRowKeys(roots: readonly TreeNode[], hasSubagents: (node: TreeNode) => boolean): string[] {
  const keys: string[] = [];
  const walk = (nodes: readonly TreeNode[]) => {
    for (const node of nodes) {
      if (node.children.length > 0 || hasSubagents(node)) keys.push(node.key);
      walk(node.children);
    }
  };
  walk(roots);
  return keys;
}

/** Count the top-level rows that represent sessions, including workspaces with sessions inside. */
export function topLevelSessions(roots: readonly TreeNode[]): number {
  const hasAgent = (node: TreeNode): boolean => node.kind === "agent" || node.children.some(hasAgent);
  return roots.filter((node) => node.kind === "agent" || node.agentKey !== null || node.children.some(hasAgent)).length;
}

/** The rows above a target row, including workspace rows that stand for its agent. */
export function ancestorRows(roots: readonly TreeNode[], key: string): string[] {
  const walk = (nodes: readonly TreeNode[], ancestors: string[]): string[] | undefined => {
    for (const node of nodes) {
      if (node.key === key || (node.kind === "workspace" && node.agentKey === key)) return ancestors;
      const found = walk(node.children, [...ancestors, node.key]);
      if (found) return found;
    }
  };
  return walk(roots, []) ?? [];
}

/** Open parent rows whose ancestors are also open. */
export function openParentRows(
  roots: readonly TreeNode[],
  hasSubagents: (node: TreeNode) => boolean,
  shown: ReadonlySet<string>,
): string[] {
  const keys: string[] = [];
  const walk = (nodes: readonly TreeNode[]) => {
    for (const node of nodes) {
      if (shown.has(node.key)) continue;
      if (node.children.length > 0 || hasSubagents(node)) keys.push(node.key);
      walk(node.children);
    }
  };
  walk(roots);
  return keys;
}

/** Add default folds while respecting explicit expansions and keeping manual folds. */
export function effectiveCollapsed(
  collapsed: ReadonlySet<string>,
  expanded: ReadonlySet<string>,
  parentRows: readonly string[],
  byDefault: boolean,
): ReadonlySet<string> {
  if (!byDefault) return collapsed;
  const additions = parentRows.filter((key) => !expanded.has(key) && !collapsed.has(key));
  return additions.length ? new Set([...collapsed, ...additions]) : collapsed;
}

/** Drop rows first, keeping the remaining keys in their original order. */
export function capKeys(keys: readonly string[], rows: ReadonlySet<string>, max: number): string[] {
  const excess = Math.max(0, keys.length - max);
  const rowKeys = keys.filter((key) => rows.has(key));
  const otherKeys = keys.filter((key) => !rows.has(key));
  const dropped = new Set([...rowKeys, ...otherKeys].slice(0, excess));
  return keys.filter((key) => !dropped.has(key));
}

/** Apply a row choice to both saved lists, keeping each list within its cap. */
export function foldRows(
  state: { collapsed: readonly string[]; expanded: readonly string[] },
  rows: readonly string[],
  folded: boolean,
  max: number,
  { bulk = true, remember = true }: { bulk?: boolean; remember?: boolean } = {},
): { collapsed: string[]; expanded: string[] } {
  const rowKeys = new Set(rows);
  const collapsed = state.collapsed.filter((key) => !rowKeys.has(key));
  const expanded = folded || remember ? state.expanded.filter((key) => !rowKeys.has(key)) : [...state.expanded];
  if (folded) collapsed.push(...rowKeys);
  else if (remember) expanded.push(...rowKeys);
  // A bulk fold should make room by dropping its own oldest rows first. A single fold
  // keeps the newly chosen key by using the usual oldest-first order.
  return {
    collapsed: capKeys(collapsed, bulk ? rowKeys : new Set(), max),
    expanded: capKeys(expanded, new Set(), max),
  };
}
