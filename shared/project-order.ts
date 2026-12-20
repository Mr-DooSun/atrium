// The sidebar's own order, set by hand: of projects, and of the sessions under each parent at
// every depth. Kept on the daemon so every client shows the same order. Projects are named by host
// and root folder (`projectOrderKey`), so a project removed and added again keeps its place, and the
// same folder on two hosts is two places; sessions by their entity key.
import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";
import type { TreeNode } from "./tree";
import { hiddenProjectSchema, projectHostIdSchema } from "./project-rpc";
import { projectGroupsSchema } from "./project-groups";
import { sessionGroupsSchema } from "./session-groups";

const Order = z.array(z.string().min(1)).max(1000);
/** Parent key → its children's keys in order. A project's own rows go under `rootsGroup(path)`. */
const NodeOrders = z.record(z.string().min(1), Order);
const ProjectName = z.string().trim().min(1).max(80);
export const projectNamesSchema = z.record(z.string().min(1), ProjectName);
export type NodeOrders = Readonly<Record<string, readonly string[]>>;

export const getProjectOrder = defineRpc({
  name: "project.order.get",
  input: z.object({}),
  output: z.object({
    order: Order,
    nodes: NodeOrders,
    hiddenProjects: z.array(hiddenProjectSchema).default([]),
    // Absent from servers before session groups.
    groups: sessionGroupsSchema.default([]),
    projectGroups: projectGroupsSchema.default([]),
    projectNames: projectNamesSchema.default({}),
  }),
});

/**
 * Tells a sidebar that this daemon's saved preferences changed, so it reads them again: another
 * client (another device, or the same app reconnected) may have saved meanwhile. One event when
 * the subscription opens, then one per change. `boot` changes when the daemon restarts; within one
 * boot `revision` only grows. `attempt` only makes a new subscription after one closed.
 */
export const projectOrderChanges = defineSubscription({
  name: "project.order.changes",
  input: z.object({ attempt: z.number().int().nonnegative().optional() }),
  event: z.object({ boot: z.string().min(1).max(64), revision: z.number().int().nonnegative() }),
});

/** Change only one host/root alias; null restores the native project name. */
export const setProjectName = defineRpc({
  name: "project.name.set",
  input: z.object({ hostId: projectHostIdSchema, rootPath: z.string().min(1).max(8192), name: ProjectName.nullable() }),
  output: z.object({ name: ProjectName.nullable() }),
});

/** Sets the order of one parent's children; an empty order goes back to the default. */
export const setNodeOrder = defineRpc({
  name: "project.order.nodes.set",
  input: z.object({ group: z.string().min(1), order: Order }),
  output: z.object({ ok: z.literal(true) }),
});

/** The group a project's top rows are ordered in, by its `projectOrderKey` (or, saved before hosts, its root). */
export const rootsGroup = (projectKey: string) => `project:${projectKey}`;

/**
 * A project's name in the saved order: its host and root folder. Orders saved before hosts were
 * told apart name the root folder alone; `upgradeOrder` and `legacyRoot` read those.
 */
export const projectOrderKey = (hostId: string, rootPath: string) => JSON.stringify([hostId, rootPath]);

/** The root folder of an order key saved before hosts were told apart; null for a host-named key. */
export function legacyRoot(key: string): string | null {
  if (!key.startsWith("[")) return key;
  try {
    const value: unknown = JSON.parse(key);
    if (Array.isArray(value) && value.length === 2 && value.every((v) => typeof v === "string")) return null;
  } catch {
    // A folder whose name starts with "[": a legacy key after all.
  }
  return key;
}

/**
 * The saved project order with each root-only entry (saved before hosts were told apart) replaced
 * by the shown projects in that folder, on every host, in their shown order, where the saved
 * order does not already name them. Root-only entries no shown project matches stay as they are.
 */
export function upgradeOrder(
  saved: readonly string[],
  shown: readonly { key: string; root: string }[],
): string[] {
  const named = new Set(saved);
  const out: string[] = [];
  for (const entry of saved) {
    const root = legacyRoot(entry);
    if (root === null) {
      out.push(entry);
      continue;
    }
    const matches = shown.filter((s) => s.root === root && !named.has(s.key)).map((s) => s.key);
    if (matches.length === 0) out.push(entry);
    for (const key of matches) {
      out.push(key);
      named.add(key);
    }
  }
  return out;
}

/**
 * The node orders for a project whose top rows are grouped under `group`: when nothing is saved
 * there yet, the order saved under its root folder alone (before hosts were told apart) stands in.
 * Its keys name sessions of one host, so it only ever orders that host's rows.
 */
export function nodesFor(nodes: NodeOrders, group: string, legacyGroup: string): NodeOrders {
  if (nodes[group] || !nodes[legacyGroup]) return nodes;
  return { ...nodes, [group]: nodes[legacyGroup] };
}

/**
 * Replaces the whole project order. `expected` is the order this change was made from: when the
 * daemon holds another (another app saved meanwhile, perhaps in another host's section), nothing is
 * written and the call fails, so that save is not silently lost; the client reads the order again.
 * Without `expected` (older clients) the order is written as is.
 */
export const setProjectOrder = defineRpc({
  name: "project.order.set",
  input: z.object({ order: Order, expected: Order.optional() }),
  output: z.object({ order: Order }),
});

/**
 * Items in the saved order. Items the saved order does not name yet (added since) come first or
 * last, in their default order, so they are seen where new items appear by default. An empty
 * saved order is the default.
 */
export function applyOrder<T>(
  items: readonly T[],
  saved: readonly string[],
  keyOf: (item: T) => string,
  fresh: "first" | "last" = "first",
): T[] {
  if (saved.length === 0) return [...items];
  const rank = new Map<string, number>();
  saved.forEach((key, i) => {
    if (!rank.has(key)) rank.set(key, i);
  });
  const unplaced = items.filter((item) => !rank.has(keyOf(item)));
  const placed = items
    .filter((item) => rank.has(keyOf(item)))
    .sort((a, b) => rank.get(keyOf(a))! - rank.get(keyOf(b))!);
  return fresh === "first" ? [...unplaced, ...placed] : [...placed, ...unplaced];
}

/**
 * The order to save after moving `key` one place up (-1) or down (+1) among the shown keys.
 * Saved keys not shown now (a project removed for the moment) stay at the end, so they keep a
 * place if they come back.
 */
export function move(shown: readonly string[], saved: readonly string[], key: string, delta: -1 | 1): string[] {
  const list = [...new Set(shown)];
  const from = list.indexOf(key);
  const to = from + delta;
  if (from >= 0 && to >= 0 && to < list.length) [list[from], list[to]] = [list[to], list[from]];
  const kept = new Set(list);
  return [...list, ...saved.filter((k) => !kept.has(k) && kept.add(k))];
}

/** The order to save after putting `key` at `index` among the shown keys (index counts the others). */
export function placeAt(shown: readonly string[], saved: readonly string[], key: string, index: number): string[] {
  const others = [...new Set(shown)].filter((k) => k !== key);
  const list = shown.includes(key)
    ? [...others.slice(0, Math.max(0, index)), key, ...others.slice(Math.max(0, index))]
    : others;
  const kept = new Set(list);
  return [...list, ...saved.filter((k) => !kept.has(k) && kept.add(k))];
}

export interface BlockLayout {
  readonly key: string;
  readonly y: number;
  readonly height: number;
  /** Height of the item's own row (its header), above anything nested under it. */
  readonly head?: number;
}

/**
 * Where a dragged item lands, by its row rather than its whole block: how many of the other items
 * have their row's middle above the dragged row's middle. A long project or session with many rows
 * under it is passed once the pointer passes its row, not its whole block. -1 when the dragged key
 * is not laid out.
 */
export function dropIndex(blocks: readonly BlockLayout[], key: string, dy: number): number {
  const me = blocks.find((b) => b.key === key);
  if (!me) return -1;
  const rowMiddle = (b: BlockLayout) => b.y + (b.head ?? b.height) / 2;
  const pointer = rowMiddle(me) + dy;
  return blocks.filter((b) => b.key !== key && rowMiddle(b) < pointer).length;
}

/**
 * A project's tree in the saved order, at every depth. Top rows are newest first by default, so
 * new ones go first; children are oldest first, so new ones go last.
 */
export function orderTree(roots: readonly TreeNode[], group: string, nodes: NodeOrders): TreeNode[] {
  const sort = (list: readonly TreeNode[], key: string, fresh: "first" | "last"): TreeNode[] =>
    applyOrder(list, nodes[key] ?? [], (n) => n.key, fresh).map((n) =>
      n.children.length === 0 ? n : { ...n, children: sort(n.children, n.key, "last") },
    );
  return sort(roots, group, "first");
}

/**
 * Items split into one run per host, hosts in `hostOrder` (hosts it does not list last), each
 * run keeping the items' own order. Used to show a section per host when there is more than one.
 */
export function sectionByHost<T>(items: readonly T[], hostOf: (item: T) => string | null, hostOrder: readonly string[]): T[] {
  const rank = new Map(hostOrder.map((h, i) => [h, i]));
  const rankOf = (item: T) => rank.get(hostOf(item) ?? "") ?? hostOrder.length;
  return items
    .map((item, i) => ({ item, i }))
    .sort((x, y) => rankOf(x.item) - rankOf(y.item) || x.i - y.i)
    .map(({ item }) => item);
}

/** Groups the sidebar rows, including a section for each host with no visible rows. */
export function hostProjectSections<T>(items: readonly T[], hostOf: (item: T) => string | null, hostOrder: readonly string[]) {
  const sections = new Map<string | null, T[]>(hostOrder.map((hostId) => [hostId, []]));
  for (const item of items) {
    const hostId = hostOf(item);
    const section = sections.get(hostId);
    if (section) section.push(item);
    else sections.set(hostId, [item]);
  }
  return [...sections].map(([hostId, items]) => ({ hostId, items }));
}

export type SidebarProjectRow<T> =
  | { kind: "host"; hostId: string; empty: boolean }
  | { kind: "project"; project: T };

/** Insert headers as siblings. Changing hosts never moves a project's subtree into another wrapper. */
export function sidebarProjectRows<T>(
  items: readonly T[],
  hostOf: (item: T) => string | null,
  hostOrder: readonly string[],
  selectedHostId: string | null = null,
): SidebarProjectRow<T>[] {
  const projectRows = (items: readonly T[]): SidebarProjectRow<T>[] =>
    items.map((project) => ({ kind: "project", project }));
  if (hostOrder.length <= 1 && items.length) return projectRows(items);
  return hostProjectSections(items, hostOf, hostOrder)
    .filter(({ hostId }) => selectedHostId === null || hostId === selectedHostId)
    .flatMap(({ hostId, items }): SidebarProjectRow<T>[] => [
      ...(hostId === null ? [] : [{ kind: "host" as const, hostId, empty: items.length === 0 }]),
      ...projectRows(items),
    ]);
}

export interface SidebarHostSection<T> {
  /** Null when there is only one host: the rows are drawn as they are, with no card. */
  hostId: string | null;
  empty: boolean;
  projects: T[];
}

/** Each host header with the projects under it, so a host's rows can be drawn inside its own card. */
export function sidebarHostSections<T>(rows: readonly SidebarProjectRow<T>[]): SidebarHostSection<T>[] {
  const sections: SidebarHostSection<T>[] = [];
  for (const row of rows) {
    if (row.kind === "host") sections.push({ hostId: row.hostId, empty: row.empty, projects: [] });
    else {
      if (!sections.length) sections.push({ hostId: null, empty: false, projects: [] });
      sections[sections.length - 1]!.projects.push(row.project);
    }
  }
  return sections;
}

/** The fold key of a host's card. Kept apart from project, group and row keys. */
export function hostFoldKey(hostId: string): string {
  return "host:" + hostId;
}
