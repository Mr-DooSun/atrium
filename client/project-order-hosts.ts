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
  // The last time it was hidden counts, whichever file has it.
  const hidden = new Map<string, HiddenProject>();
  for (const saved of all) for (const entry of saved.hiddenProjects ?? []) {
    const key = JSON.stringify([entry.hostId, entry.projectId]);
    const first = hidden.get(key);
    if (!first || (entry.hiddenAt ?? -1) > (first.hiddenAt ?? -1)) hidden.set(key, entry);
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

  return { order, nodes, hiddenProjects: [...hidden.values()], groups: own.groups ?? [], projectGroups, projectNames: names };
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

/**
 * Edits saved with the drawing daemon because their host's Atrium was not reachable then. When
 * that host comes back its own (older) copy would win; these are moved to it instead, once.
 * Kept per drawing daemon, in memory and, where the platform has it, in localStorage.
 */
export type OfflineEdit = { kind: "name" | "order" | "nodes" | "groups"; host: string; key: string };

type MaybeStorage = { getItem(key: string): string | null; setItem(key: string, value: string): void };
const offline = new Map<string, OfflineEdit[]>();
const STORAGE = "atrium:offline-settings:";
function storage(): MaybeStorage | null {
  try { return (globalThis as { localStorage?: MaybeStorage }).localStorage ?? null; } catch { return null; }
}

/** Read from storage each time where there is one: another installation in this window may have
 * moved them since. */
export function offlineEdits(self: string): OfflineEdit[] {
  const s = storage();
  if (s || !offline.has(self)) {
    let stored: OfflineEdit[] = s ? [] : offline.get(self) ?? [];
    try {
      const raw = s?.getItem(STORAGE + self);
      const parsed: unknown = raw ? JSON.parse(raw) : s ? [] : stored;
      if (Array.isArray(parsed)) stored = parsed.filter((e): e is OfflineEdit => !!e && typeof e.host === "string" && typeof e.key === "string" &&
        ["name", "order", "nodes", "groups"].includes(e.kind));
    } catch { /* none */ }
    offline.set(self, stored);
  }
  return offline.get(self)!;
}

function store(self: string, edits: OfflineEdit[]) {
  offline.set(self, edits);
  try { storage()?.setItem(STORAGE + self, JSON.stringify(edits)); } catch { /* memory still holds them */ }
}

export function recordOfflineEdit(self: string, edit: OfflineEdit) {
  const edits = offlineEdits(self).filter(e => !(e.kind === edit.kind && e.host === edit.host && e.key === edit.key));
  store(self, [...edits, edit]);
}

/**
 * Takes the recorded edits whose host now has a reachable file, with the daemon that kept them
 * meanwhile. Any installation drawing in this window can move them: the one that recorded them
 * may not be the one drawing when the host comes back.
 */
export function takeOfflineEdits(files: SettingsFiles): { source: string; edit: OfflineEdit }[] {
  const taken: { source: string; edit: OfflineEdit }[] = [];
  for (const source of files.keys()) {
    const edits = offlineEdits(source);
    const ready = edits.filter(edit => files.has(edit.host));
    if (!ready.length) continue;
    store(source, edits.filter(edit => !files.has(edit.host)));
    taken.push(...ready.map(edit => ({ source, edit })));
  }
  return taken;
}

/** The host a fallback write was for, when it belongs to another host that is not reachable now. */
export function unreachableHost(host: string | null, self: string, files: SettingsFiles): host is string {
  return host !== null && host !== self && !files.has(host);
}
