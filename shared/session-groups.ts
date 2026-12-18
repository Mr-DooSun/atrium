// Session groups the user makes by hand: a name and the sessions in it, across projects. A session
// in a group shows there, with the rows under it, instead of in its project's tree; out of the
// group it goes back to its place there. Kept on the daemon with the sidebar order, so every
// client shows the same groups. Members are tree node keys (entity ref keys), so a key names one
// session on one host.
import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import type { TreeNode } from "./tree";

export const MAX_GROUPS = 50;
export const MAX_GROUP_NAME = 60;
const MAX_MEMBERS = 500;

export const sessionGroupSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().trim().min(1).max(MAX_GROUP_NAME),
  members: z.array(z.string().min(1)).max(MAX_MEMBERS),
});
export type SessionGroup = z.infer<typeof sessionGroupSchema>;
export const sessionGroupsSchema = z.array(sessionGroupSchema).max(MAX_GROUPS);

/** Replaces every group at once: the groups' order is their order in the sidebar. */
export const setSessionGroups = defineRpc({
  name: "session.groups.set",
  // `expected`: the groups this change was made from; a mismatch writes nothing and fails.
  input: z.object({ groups: sessionGroupsSchema, expected: sessionGroupsSchema.optional() }),
  output: z.object({ ok: z.literal(true) }),
});

/** Stored groups, cleaned: known shapes only, ids and member keys once each. */
export function cleanGroups(value: unknown): SessionGroup[] {
  const out: SessionGroup[] = [];
  const ids = new Set<string>();
  const placed = new Set<string>();
  for (const entry of Array.isArray(value) ? value : []) {
    const parsed = sessionGroupSchema.safeParse(entry);
    if (!parsed.success || ids.has(parsed.data.id)) continue;
    ids.add(parsed.data.id);
    const members = parsed.data.members.filter((key) => !placed.has(key) && placed.add(key));
    out.push({ ...parsed.data, members });
    if (out.length >= MAX_GROUPS) break;
  }
  return out;
}

/** The group a session is in, by id; null when none. */
export function groupOf(groups: readonly SessionGroup[], key: string): string | null {
  return groups.find((g) => g.members.includes(key))?.id ?? null;
}

const without = (groups: readonly SessionGroup[], key: string) =>
  groups.map((g) => (g.members.includes(key) ? { ...g, members: g.members.filter((k) => k !== key) } : g));

/** `key` moved into group `id` (out of any other), at its end. Unknown id: unchanged. */
export function addToGroup(groups: readonly SessionGroup[], id: string, key: string): SessionGroup[] {
  if (!groups.some((g) => g.id === id)) return [...groups];
  return without(groups, key).map((g) => (g.id === id ? { ...g, members: [...g.members, key] } : g));
}

export function removeFromGroups(groups: readonly SessionGroup[], key: string): SessionGroup[] {
  return without(groups, key);
}

/** A new group at the end, holding `key` when given (taken out of any other group). */
export function createGroup(groups: readonly SessionGroup[], id: string, name: string, key?: string): SessionGroup[] {
  const trimmed = name.trim().slice(0, MAX_GROUP_NAME);
  if (!trimmed || groups.length >= MAX_GROUPS || groups.some((g) => g.id === id)) return [...groups];
  const rest = key ? without(groups, key) : [...groups];
  return [...rest, { id, name: trimmed, members: key ? [key] : [] }];
}

export function renameGroup(groups: readonly SessionGroup[], id: string, name: string): SessionGroup[] {
  const trimmed = name.trim().slice(0, MAX_GROUP_NAME);
  if (!trimmed) return [...groups];
  return groups.map((g) => (g.id === id ? { ...g, name: trimmed } : g));
}

/** The group is gone; its sessions go back to their projects. */
export function deleteGroup(groups: readonly SessionGroup[], id: string): SessionGroup[] {
  return groups.filter((g) => g.id !== id);
}

/** The group's members in a new order: `shown` first as given, then members not shown now. */
export function orderMembers(groups: readonly SessionGroup[], id: string, shown: readonly string[]): SessionGroup[] {
  return groups.map((g) => {
    if (g.id !== id) return g;
    const set = new Set(g.members);
    const first = shown.filter((k) => set.has(k));
    const kept = new Set(first);
    return { ...g, members: [...first, ...g.members.filter((k) => !kept.has(k))] };
  });
}

/** Move one place among visible groups, leaving every other group in its slot. */
export function moveGroup(
  groups: readonly SessionGroup[],
  id: string,
  delta: -1 | 1,
  visibleIds?: ReadonlySet<string>,
): SessionGroup[] {
  const list = [...groups];
  const from = list.findIndex((g) => g.id === id);
  if (from < 0 || (visibleIds && !visibleIds.has(id))) return list;
  for (let to = from + delta; to >= 0 && to < list.length; to += delta) {
    if (visibleIds && !visibleIds.has(list[to].id)) continue;
    [list[from], list[to]] = [list[to], list[from]];
    break;
  }
  return list;
}

/** A session taken out of its project's tree into a group, with the rows under it. */
export interface GroupedNode {
  readonly node: TreeNode;
  readonly projectKey: string;
}

export interface SplitBlock {
  readonly projectKey: string;
  readonly roots: readonly TreeNode[];
  /** How many of the project's sessions (at any depth) went to groups. */
  readonly grouped: number;
}

/**
 * The projects' trees with grouped sessions taken out, and each group's sessions in the group's
 * order. A grouped session takes the rows under it along, except those in a group of their own.
 * Members not in any tree now (archived, or on a host that is offline) are left out. Trees with
 * nothing taken out keep their identity.
 */
export function splitGroups<B extends { readonly projectKey: string; readonly roots: readonly TreeNode[] }>(
  blocks: readonly B[],
  groups: readonly SessionGroup[],
): { blocks: (B & { grouped: number })[]; groups: Map<string, GroupedNode[]> } {
  const memberOf = new Map<string, string>();
  for (const g of groups) for (const key of g.members) if (!memberOf.has(key)) memberOf.set(key, g.id);
  const found = new Map<string, GroupedNode>();
  const outBlocks = blocks.map((block) => {
    let grouped = 0;
    const prune = (nodes: readonly TreeNode[]): readonly TreeNode[] => {
      let changed = false;
      const kept: TreeNode[] = [];
      for (const node of nodes) {
        const children = prune(node.children);
        const next = children === node.children ? node : ({ ...node, children } as TreeNode);
        if (next !== node) changed = true;
        if (memberOf.has(node.key)) {
          found.set(node.key, { node: next, projectKey: block.projectKey });
          grouped++;
          changed = true;
        } else {
          kept.push(next);
        }
      }
      return changed ? kept : nodes;
    };
    const roots = memberOf.size === 0 ? block.roots : prune(block.roots);
    return { ...block, roots, grouped };
  });
  const byGroup = new Map<string, GroupedNode[]>();
  for (const g of groups) {
    byGroup.set(
      g.id,
      g.members.flatMap((key) => {
        const hit = memberOf.get(key) === g.id ? found.get(key) : undefined;
        return hit ? [hit] : [];
      }),
    );
  }
  return { blocks: outBlocks, groups: byGroup };
}

/** A fresh group id. */
export function newGroupId(now = Date.now(), random = Math.random()): string {
  return `g${now.toString(36)}${Math.floor(random * 36 ** 4).toString(36)}`;
}
