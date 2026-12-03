// Named split views are device-local. They may contain sessions from multiple hosts;
// never put a group library in the daemon RPC payload.
import { parsePanes, parsePaneWidths, serializePanes } from "./layout";
import { normalizeTile, parseTiles, serializeTiles, type Tile, type TileSide } from "./tiles";
import { validatePaneLayout, type PaneLayout } from "./layout-rpc";

export interface PaneGroupSnapshot {
  readonly id: string;
  readonly name: string;
  readonly layout: PaneLayout;
}

export const PANE_GROUPS_MAX = 50;
const MAX_NAME = 40;
const MAX_ID = 128;

function groupName(name: string): string {
  return name.replace(/\s+/gu, " ").trim().slice(0, MAX_NAME);
}

function membership(layout: PaneLayout): string {
  return JSON.stringify(parsePanes(layout.panes).map(p => p.key).sort());
}

function validView(layout: unknown): layout is PaneLayout {
  // Omit the host restriction only here: views remain entirely device-local.
  return validatePaneLayout(layout) && parsePanes(layout.panes).length > 0;
}

function copyLayout(layout: PaneLayout): PaneLayout {
  return { ...layout };
}

/** A stable deterministic initial ID (caller may supply its own). Resolve even hash collisions
 * against the group's current IDs before returning it. */
function freshId(groups: readonly PaneGroupSnapshot[], members: string, preferred?: string): string {
  let hash = 2166136261;
  for (let i = 0; i < members.length; i++) hash = Math.imul(hash ^ members.charCodeAt(i), 16777619);
  const base = preferred?.trim().slice(0, MAX_ID - 12) || "group-" + (hash >>> 0).toString(36);
  const used = new Set(groups.map(g => g.id));
  let id = base;
  for (let n = 2; used.has(id); n++) id = base + "-" + n;
  return id;
}

/** Capturing the same membership updates its existing view, preserving the stable ID even when
 * the tile order or proportions changed. A full library refuses new groups rather than evicting. */
export function capturePaneGroup(
  groups: readonly PaneGroupSnapshot[], name: string, layout: PaneLayout, id?: string,
): PaneGroupSnapshot[] {
  name = groupName(name);
  if (!name || !validView(layout) || parsePanes(layout.panes).length < 2) return [...groups];
  const members = membership(layout);
  const existing = groups.find(g => membership(g.layout) === members);
  if (existing) return groups.map(g => g.id === existing.id ? { ...g, name, layout: copyLayout(layout) } : g);
  if (groups.length >= PANE_GROUPS_MAX) return [...groups];
  return [...groups, { id: freshId(groups, members, id), name, layout: copyLayout(layout) }];
}

/** Update a group's split without renaming it. A membership already owned by another group is
 * left unchanged: no unrelated named view is silently deleted. */
export function updatePaneGroup(groups: readonly PaneGroupSnapshot[], id: string, layout: PaneLayout): PaneGroupSnapshot[] {
  if (!validView(layout)) return [...groups];
  const members = membership(layout);
  if (groups.some(g => g.id !== id && membership(g.layout) === members)) return [...groups];
  return groups.map(g => g.id === id ? { ...g, layout: copyLayout(layout) } : g);
}

export function renamePaneGroup(groups: readonly PaneGroupSnapshot[], id: string, name: string): PaneGroupSnapshot[] {
  name = groupName(name);
  return name ? groups.map(g => g.id === id ? { ...g, name } : g) : [...groups];
}

export function restorePaneGroup(groups: readonly PaneGroupSnapshot[], id: string): PaneLayout | null {
  const group = groups.find(g => g.id === id);
  return group ? copyLayout(group.layout) : null;
}

export function removePaneGroup(groups: readonly PaneGroupSnapshot[], id: string): PaneGroupSnapshot[] {
  return groups.filter(g => g.id !== id);
}

/** The version is separate from the version of each pane layout. Invalid entries are skipped,
 * duplicates retain the first valid entry, and unsupported versions never throw. */
export function parsePaneGroups(text: string | null | undefined): PaneGroupSnapshot[] {
  if (!text) return [];
  try {
    const raw: unknown = JSON.parse(text);
    if (!raw || typeof raw !== "object" || !("version" in raw) || raw.version !== 1 ||
        !("groups" in raw) || !Array.isArray(raw.groups)) return [];
    const result: PaneGroupSnapshot[] = [];
    const ids = new Set<string>(), memberships = new Set<string>();
    for (const value of raw.groups) {
      if (result.length >= PANE_GROUPS_MAX) break;
      if (!value || typeof value !== "object" || typeof value.id !== "string" ||
          !value.id || value.id.length > MAX_ID || typeof value.name !== "string" || !validView(value.layout)) continue;
      const name = groupName(value.name);
      const members = membership(value.layout);
      if (!name || ids.has(value.id) || memberships.has(members)) continue;
      ids.add(value.id);
      memberships.add(members);
      result.push({ id: value.id, name, layout: copyLayout(value.layout) });
    }
    return result;
  } catch {
    return [];
  }
}

export function serializePaneGroups(groups: readonly PaneGroupSnapshot[]): string {
  return JSON.stringify({ version: 1, groups: groups.slice(0, PANE_GROUPS_MAX) });
}

/** Dock a saved split around the selected pane without moving already-open members. The
 * destination gives half its share to the incoming subtree; every other existing branch
 * retains its share. When a duplicate is pruned, surviving incoming sibling proportions
 * are normalized rather than redistributing space to an arbitrary neighbor.
 *
 * This is a device-local operation, not a host RPC: both views may contain multiple hosts.
 */
export function dockPaneGroup(
  current: PaneLayout, incoming: PaneLayout, targetKey: string, side: TileSide,
): PaneLayout {
  if (!validatePaneLayout(current) || !validView(incoming) || !["left", "right", "top", "bottom"].includes(side)) return current;
  const currentPanes = parsePanes(current.panes);
  const existing = new Set(currentPanes.map(p => p.key));
  if (!existing.has(targetKey)) return current;
  const added = parsePanes(incoming.panes).filter(p => !existing.has(p.key));
  if (!added.length) return current;

  const prune = (tile: Tile): Tile | null => {
    if (tile.kind === "leaf") return existing.has(tile.key) ? null : tile;
    const children: Tile[] = [];
    const sizes: number[] = [];
    tile.children.forEach((child, i) => {
      const kept = prune(child);
      if (kept) { children.push(kept); sizes.push(tile.sizes[i]); }
    });
    return { ...tile, children, sizes };
  };
  const incomingTree = parseTiles(incoming.tiles);
  const destination = parseTiles(current.tiles);
  const subtree = normalizeTile(incomingTree ? prune(incomingTree) : null);
  if (!destination || !subtree) return current;
  const dir = side === "left" || side === "right" ? "row" : "col";
  const first = side === "left" || side === "top";
  const attach = (tile: Tile): Tile => {
    if (tile.kind === "leaf") return tile.key !== targetKey ? tile : {
      kind: "split", dir, children: first ? [subtree, tile] : [tile, subtree], sizes: [0.5, 0.5],
    };
    return { ...tile, children: tile.children.map(attach) };
  };
  const tree = normalizeTile(attach(destination));
  const widths = parsePaneWidths(current.panes);
  const incomingWidths = parsePaneWidths(incoming.panes);
  for (const pane of added) {
    const width = incomingWidths.get(pane.key);
    if (width !== undefined) widths.set(pane.key, width);
  }
  const result: PaneLayout = {
    version: current.version,
    panes: serializePanes([...currentPanes, ...added], widths),
    tiles: serializeTiles(tree),
    focusedKey: current.focusedKey,
  };
  return validatePaneLayout(result) ? result : current;
}
