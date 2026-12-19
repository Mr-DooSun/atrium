// Sidebar settings about one host's projects (display names, hidden projects, the order of that
// host's projects, its project groups and the order of each project's own rows) are kept by the
// Atrium on that host. Paseo draws the sidebar with one installation, and which one can change
// (a reload, a host going offline). Kept only by the drawing daemon, the settings would switch
// with it. Here each daemon that can be reached in this window is a "file"; a host's entries are
// read from its own file first, and from any other file as a fallback for what was saved before
// (or while that host had no reachable Atrium). Every write goes to the owner and clears the same
// entries from the other files, so the copies converge on the owner.
//
// Session groups and the order of rows under a session are not tied to one host's project and
// stay with the drawing daemon, as before.
import type { NodeOrders } from "../shared/project-order";
import type { ProjectGroup } from "../shared/project-groups";
import type { HiddenProject } from "../shared/project-rpc";
import type { SessionGroup } from "../shared/session-groups";

export interface SavedSettings {
  order: readonly string[];
  nodes: NodeOrders;
  hiddenProjects?: readonly HiddenProject[];
  groups?: readonly SessionGroup[];
  projectGroups?: readonly ProjectGroup[];
  projectNames?: Readonly<Record<string, string>>;
}

/** Daemon host id → its saved settings, for every daemon reachable here. */
export type SettingsFiles = ReadonlyMap<string, SavedSettings>;

const PROJECT_GROUP_PREFIX = "project:";

/** The host in a `projectOrderKey` ([hostId, rootPath] as JSON); null for a legacy root-only key. */
export function orderKeyHost(key: string): string | null {
  if (!key.startsWith("[")) return null;
  try {
    const parsed: unknown = JSON.parse(key);
    return Array.isArray(parsed) && parsed.length === 2 && typeof parsed[0] === "string" && parsed[0] && typeof parsed[1] === "string"
      ? parsed[0] : null;
  } catch { return null; }
}

/** The host of a node-order group: a project's own rows (`rootsGroup`) belong to its host. */
export function nodeGroupHost(group: string): string | null {
  return group.startsWith(PROJECT_GROUP_PREFIX) ? orderKeyHost(group.slice(PROJECT_GROUP_PREFIX.length)) : null;
}

/** Whose file keeps a host's entries: its own when reachable, else the drawing daemon's. */
export function settingsOwner(host: string | null, ownHost: string, files: SettingsFiles): string {
  return host !== null && files.has(host) ? host : ownHost;
}

/** Own file first, then the rest by host id, so fallbacks are stable. */
function fileOrder(ownHost: string, files: SettingsFiles): string[] {
  return [...files.keys()].sort((a, b) => a === ownHost ? -1 : b === ownHost ? 1 : a < b ? -1 : a > b ? 1 : 0);
}

function pick<T>(ownHost: string, files: SettingsFiles, owner: string, read: (saved: SavedSettings) => T | undefined): T | undefined {
  const own = files.get(owner);
  const found = own ? read(own) : undefined;
  if (found !== undefined) return found;
  for (const id of fileOrder(ownHost, files)) {
    if (id === owner) continue;
    const value = read(files.get(id)!);
    if (value !== undefined) return value;
  }
  return undefined;
}

/** What the sidebar shows: each host's entries from its owner, with fallbacks. */
export function mergeSettings(ownHost: string, files: SettingsFiles): SavedSettings {
  const own = files.get(ownHost) ?? { order: [], nodes: {} };
  const ids = fileOrder(ownHost, files);
  const all = ids.map(id => files.get(id)!);
  const owner = (host: string | null) => settingsOwner(host, ownHost, files);

  // Project order: one list per host, from the first file (owner first) naming that host's projects.
  const hostsInOrder: (string | null)[] = [];
  for (const saved of all) for (const key of saved.order) {
    const host = orderKeyHost(key);
    if (!hostsInOrder.includes(host)) hostsInOrder.push(host);
  }
  const order: string[] = [];
  for (const host of hostsInOrder) {
    // Keys with no host (saved before hosts) only ever lived with the drawing daemon.
    if (host === null) { order.push(...own.order.filter(key => orderKeyHost(key) === null)); continue; }
    const list = pick(ownHost, files, owner(host), saved => {
      const keys = saved.order.filter(key => orderKeyHost(key) === host);
      return keys.length ? keys : undefined;
    });
    if (list) order.push(...list);
  }

  const nodes: Record<string, readonly string[]> = {};
  for (const [group, keys] of Object.entries(own.nodes)) if (nodeGroupHost(group) === null) nodes[group] = keys;
  for (const saved of all) for (const group of Object.keys(saved.nodes)) {
    const host = nodeGroupHost(group);
    if (host === null || group in nodes) continue;
    const keys = pick(ownHost, files, owner(host), s => s.nodes[group]?.length ? s.nodes[group] : undefined);
    if (keys) nodes[group] = keys;
  }

  const names: Record<string, string> = {};
  for (const saved of all) for (const key of Object.keys(saved.projectNames ?? {})) {
    if (key in names) continue;
    const name = pick(ownHost, files, owner(orderKeyHost(key)), s => s.projectNames?.[key]);
    if (name !== undefined) names[key] = name;
  }

  // Hidden anywhere is hidden: showing a project again clears it from every file.
  const hidden: HiddenProject[] = [];
  const seen = new Set<string>();
  for (const saved of all) for (const entry of saved.hiddenProjects ?? []) {
    const key = JSON.stringify([entry.hostId, entry.projectId]);
    if (!seen.has(key)) { seen.add(key); hidden.push(entry); }
  }

  const projectGroups: ProjectGroup[] = [];
  const groupHosts: string[] = [];
  for (const saved of all) for (const group of saved.projectGroups ?? []) if (!groupHosts.includes(group.hostId)) groupHosts.push(group.hostId);
  for (const host of groupHosts) {
    const list = pick(ownHost, files, owner(host), s => {
      const groups = (s.projectGroups ?? []).filter(group => group.hostId === host);
      return groups.length ? groups : undefined;
    });
    if (list) projectGroups.push(...list);
  }

  return { order, nodes, hiddenProjects: hidden, groups: own.groups ?? [], projectGroups, projectNames: names };
}

const same = (a: readonly unknown[], b: readonly unknown[]) => JSON.stringify(a) === JSON.stringify(b);

/** A full project order as each file should keep it: only the entries that file owns. */
export function splitOrder(ownHost: string, files: SettingsFiles, order: readonly string[]): Map<string, string[]> {
  const result = new Map<string, string[]>();
  for (const [id, saved] of files) {
    const next = order.filter(key => settingsOwner(orderKeyHost(key), ownHost, files) === id);
    if (!same(next, saved.order)) result.set(id, next);
  }
  return result;
}

/** Project groups as each file should keep them. */
export function splitProjectGroups(ownHost: string, files: SettingsFiles, groups: readonly ProjectGroup[]): Map<string, ProjectGroup[]> {
  const result = new Map<string, ProjectGroup[]>();
  for (const [id, saved] of files) {
    const next = groups.filter(group => settingsOwner(group.hostId, ownHost, files) === id);
    if (!same(next, saved.projectGroups ?? [])) result.set(id, next);
  }
  return result;
}

/** Files other than the owner that still hold an entry and must clear it. */
export function staleCopies(owner: string, files: SettingsFiles, holds: (saved: SavedSettings) => boolean): string[] {
  return [...files].filter(([id, saved]) => id !== owner && holds(saved)).map(([id]) => id);
}
