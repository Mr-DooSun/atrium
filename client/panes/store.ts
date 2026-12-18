// The open panes, kept at module level so they survive the screen unmounting and remounting,
// and mirrored to localStorage where the platform has it (web, Electron).
import { validatePaneLayout, type PaneLayout } from "../../shared/panes/layout-rpc";
import { parsePaneGroups, serializePaneGroups, type PaneGroupSnapshot } from "../../shared/panes/groups";
import { useSyncExternalStore } from "react";
import { clampPaneWidth, parsePaneWidths, parsePanes, serializePanes, type PaneRef } from "./layout";
import { parseTiles, serializeTiles, reconcileTiles, settleTiles, type Tile } from "./tiles";

const STORAGE_KEY = "atrium.panes.v1";
/** The tiled layout of wide screens, kept apart so older versions keep reading the pane list. */
const TILES_KEY = "atrium.panes.tiles.v1";
const FOCUS_KEY = "atrium.panes.focus.v1";
const GROUPS_KEY = "atrium.panes.groups.v1";
const HISTORY_KEY = "atrium.panes.return.v1";

interface MaybeStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function storage(): MaybeStorage | null {
  try {
    const s = (globalThis as { localStorage?: MaybeStorage }).localStorage;
    return s && typeof s.getItem === "function" ? s : null;
  } catch {
    return null;
  }
}

function readSaved(key = STORAGE_KEY): string | null {
  try {
    return storage()?.getItem(key) ?? null;
  } catch {
    // Storage access can throw (blocked cookies, sandboxed frames): start empty.
    return null;
  }
}

const saved = readSaved();
let panes: readonly PaneRef[] = parsePanes(saved);
/** Custom widths by pane key; panes without one use the screen's default width. */
let widths: ReadonlyMap<string, number> = parsePaneWidths(saved);
/** The saved tile tree; the screen reconciles it with the open panes before use. */
let tiles: Tile | null = parseTiles(readSaved(TILES_KEY));
let focusedKey = readSaved(FOCUS_KEY) || null;
function readHistory(text: string | null | undefined): PaneLayout[] {
  try {
    const parsed: unknown = JSON.parse(text ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((value): value is PaneLayout => validatePaneLayout(value)).slice(-20) : [];
  } catch { return []; }
}
let history: readonly PaneLayout[] = readHistory(readSaved(HISTORY_KEY));
function getHistory() { return history; }
export function useReturnHistory() { return useSyncExternalStore(subscribe, getHistory, getHistory); }
function writeHistory(next: readonly PaneLayout[]) {
  history = next;
  const text = JSON.stringify(history);
  try { storage()?.setItem(HISTORY_KEY, text); } catch { /* device storage unavailable */ }
  announce(HISTORY_KEY, text);
  for (const listener of [...listeners]) listener();
}
export function pushReturnLayout(layout: PaneLayout) {
  writeHistory([...history.slice(-19), layout]);
}
export function popReturnLayout(): PaneLayout | null {
  const previous = history[history.length - 1];
  if (!previous) return null;
  writeHistory(history.slice(0, -1));
  return previous;
}

let groups: readonly PaneGroupSnapshot[] = parsePaneGroups(readSaved(GROUPS_KEY));
function getGroups() { return groups; }
export function usePaneGroups() { return useSyncExternalStore(subscribe, getGroups, getGroups); }
export function setPaneGroups(update: (groups: readonly PaneGroupSnapshot[]) => readonly PaneGroupSnapshot[]) {
  groups = update(groups);
  const text = serializePaneGroups(groups);
  try { storage()?.setItem(GROUPS_KEY, text); } catch { /* device storage unavailable */ }
  announce(GROUPS_KEY, text);
  for (const listener of [...listeners]) listener();
}
const listeners = new Set<() => void>();
/** Explicit opens that happened before the daemon layout finished loading. */
const pendingOpens = new Map<string, PaneRef>();
export function noteOpen(ref: PaneRef) { pendingOpens.set(ref.key, ref); }
function pendingForHost(hostId: string): PaneRef[] {
  return [...pendingOpens.values()].filter(p => p.hostId === hostId);
}
/** A requested pane stays pending until the daemon confirms a layout containing it. */
export function acknowledgePaneOpens(hostId: string, layout: PaneLayout) {
  const savedKeys = new Set(parsePanes(layout.panes).filter(p => p.hostId === hostId).map(p => p.key));
  for (const ref of pendingForHost(hostId)) if (savedKeys.has(ref.key)) pendingOpens.delete(ref.key);
}
export function getFocusedKey() { return focusedKey; }
export function useFocusedKey() { return useSyncExternalStore(subscribe, getFocusedKey, getFocusedKey); }
export function setFocusedKey(key: string | null) {
  if (key === focusedKey) return;
  focusedKey = key;
  persist();
}
export function layoutSnapshot() {
  return { version: 1 as const, panes: serializePanes(panes, widths), tiles: serializeTiles(tiles), focusedKey };
}
/** Atomically replace the daemon-owned partition while leaving foreign panes local. */
export function applyHostLayout(hostId: string, layout: ReturnType<typeof layoutSnapshot>, confirmed = true) {
  const foreign = panes.filter(p => p.hostId !== hostId);
  const local = parsePanes(layout.panes).filter(p => p.hostId === hostId);
  const pending = pendingForHost(hostId);
  if (confirmed) acknowledgePaneOpens(hostId, layout);
  const incoming = pending.filter(p => !local.some(q => q.key === p.key));
  const oldTree = tiles;
  panes = [...local, ...incoming, ...foreign];
  widths = new Map([...widths].filter(([key]) => foreign.some(p => p.key === key)).concat([...parsePaneWidths(layout.panes)]));
  const foreignKeys = foreign.map(p => p.key);
  const hostTree = parseTiles(layout.tiles);
  const merged = reconcileTiles(hostTree, [...local, ...incoming, ...foreign].map(p => p.key));
  // Keep foreign placement on this device when the own-host tree is unchanged.
  const projected = reconcileTiles(oldTree, local.map(p => p.key));
  tiles = serializeTiles(projected) === serializeTiles(hostTree) && foreignKeys.length
    ? reconcileTiles(oldTree, panes.map(p => p.key))
    : settleTiles(hostTree, merged);
  focusedKey = pending.at(-1)?.key ?? (foreign.some(p => p.key === focusedKey) ? focusedKey : layout.focusedKey);
  persist();
}


function persist() {
  const written: [string, string][] = [
    [STORAGE_KEY, serializePanes(panes, widths)],
    [TILES_KEY, serializeTiles(tiles)],
    [FOCUS_KEY, focusedKey ?? ""],
  ];
  try {
    for (const [key, text] of written) storage()?.setItem(key, text);
  } catch {
    // Quota or private mode: the in-memory list still works.
  }
  for (const [key, text] of written) announce(key, text);
  for (const listener of [...listeners]) listener();
}

export function replaceLayout(layout: ReturnType<typeof layoutSnapshot>) {
  pendingOpens.clear();
  panes = parsePanes(layout.panes);
  widths = parsePaneWidths(layout.panes);
  tiles = parseTiles(layout.tiles);
  focusedKey = layout.focusedKey;
  persist();
}
export function getPanes(): readonly PaneRef[] {
  return panes;
}

export function setPanes(next: readonly PaneRef[] | ((prev: readonly PaneRef[]) => readonly PaneRef[])): void {
  const value = typeof next === "function" ? next(panes) : next;
  if (value === panes) return;
  panes = value;
  if (!panes.some(p => p.key === focusedKey)) focusedKey = panes[0]?.key ?? null;
  // A closed pane forgets its width, in memory as on disk (serializePanes only writes open
  // panes): otherwise reopening it would bring the old width back before a reload but not after.
  const open = new Set(value.map((p) => p.key));
  for (const key of pendingOpens.keys()) if (!open.has(key)) pendingOpens.delete(key);
  if ([...widths.keys()].some((key) => !open.has(key))) {
    widths = new Map([...widths].filter(([key]) => open.has(key)));
  }
  persist();
}

export function getTiles(): Tile | null {
  return tiles;
}

/** Saves the tile tree (the screen passes it reconciled with the open panes). */
export function setTiles(next: Tile | null): void {
  if (next === tiles) return;
  const text = serializeTiles(next);
  if (text === serializeTiles(tiles)) return;
  tiles = next;
  try {
    storage()?.setItem(TILES_KEY, text);
  } catch {
    // Quota or private mode: the in-memory layout still works.
  }
  announce(TILES_KEY, text);
  for (const listener of [...listeners]) listener();
}

export function useTiles(): Tile | null {
  return useSyncExternalStore(subscribe, getTiles, getTiles);
}

export function getPaneWidths(): ReadonlyMap<string, number> {
  return widths;
}

/** Sets a pane's custom width (clamped), or resets it to the default with null. */
export function setPaneWidth(key: string, width: number | null): void {
  const clamped = width === null ? null : clampPaneWidth(width);
  if ((widths.get(key) ?? null) === clamped) return;
  const next = new Map(widths);
  if (clamped === null) next.delete(key);
  else next.set(key, clamped);
  widths = next;
  persist();
}

/**
 * Another window of the same app (Electron, a second browser tab) saved its panes: take them, so
 * this window's next save doesn't bring back panes closed there (or drop ones opened there).
 */
function onStorage(event: { key?: string | null; newValue?: string | null }) {
  if (event.key === HISTORY_KEY || event.key === null) {
    history = readHistory(event.key === null ? readSaved(HISTORY_KEY) : event.newValue);
    for (const listener of [...listeners]) listener();
  }
  if (event.key === GROUPS_KEY || event.key === null) {
    groups = parsePaneGroups(event.key === null ? readSaved(GROUPS_KEY) : event.newValue);
    for (const listener of [...listeners]) listener();
  }
  if (event.key === FOCUS_KEY || event.key === null) {
    focusedKey = readSaved(FOCUS_KEY) || null;
    for (const listener of [...listeners]) listener();
  }
  if (event.key === TILES_KEY || event.key === null) {
    const text = event.key === null ? readSaved(TILES_KEY) : (event.newValue ?? null);
    if (text !== serializeTiles(tiles)) {
      tiles = parseTiles(text);
      for (const listener of [...listeners]) listener();
    }
  }
  if (event.key !== STORAGE_KEY && event.key !== null) return;
  const text = event.key === null ? readSaved() : (event.newValue ?? null);
  if (text === serializePanes(panes, widths)) return;
  panes = parsePanes(text);
  widths = parsePaneWidths(text);
  for (const listener of [...listeners]) listener();
}

// Every Atrium installation (one per connected host) is its own bundle with its own copy of this
// store, in the same window and on the same device storage. The browser's `storage` event does
// not reach the window that wrote, so installations tell each other through one set per JS realm:
// whoever saved announces the text it saved, and the others take it in as another window's save.
// A copy that never calls watchOtherWindows (an inactive installation) neither listens nor is told.
type Peer = (event: { key: string; newValue: string | null }) => void;
const BUS = Symbol.for("github.com/Mr-DooSun/atrium/panes-store-peers/v1");
const scope = globalThis as typeof globalThis & { [BUS]?: Set<Peer> };
const peers: Set<Peer> = (scope[BUS] ??= new Set());

function announce(key: string, newValue: string) {
  for (const peer of [...peers]) {
    if (peer === onStorage) continue;
    try { peer({ key, newValue }); } catch { /* one installation failing must not stop the others */ }
  }
}

type EventTarget = {
  addEventListener?(type: string, listener: (event: never) => void): void;
  removeEventListener?(type: string, listener: (event: never) => void): void;
};

/**
 * Follows other windows' saves until the returned function is called (the plugin's cleanup).
 * A no-op where there are no window events or no storage (native: one window only).
 */
export function watchOtherWindows(): () => void {
  const target = globalThis as EventTarget;
  let listening = false;
  try {
    if (!storage()) return () => {};
    peers.add(onStorage);
    if (typeof target.addEventListener === "function") {
      target.addEventListener("storage", onStorage);
      listening = true;
    }
  } catch {
    // No window events: the other installations of this window still reach us.
  }
  return () => {
    peers.delete(onStorage);
    if (!listening) return;
    try {
      target.removeEventListener?.("storage", onStorage);
    } catch {
      // Window already gone.
    }
  };
}

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function usePanes(): readonly PaneRef[] {
  return useSyncExternalStore(subscribe, getPanes, getPanes);
}

export function usePaneWidths(): ReadonlyMap<string, number> {
  return useSyncExternalStore(subscribe, getPaneWidths, getPaneWidths);
}
