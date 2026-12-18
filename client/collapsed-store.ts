// Which sidebar rows are folded, kept across reloads where the platform has localStorage (web,
// Electron). Native apps keep it for the session only, as before. Keys are row keys (host-scoped
// refs) plus a few fixed section names, so one set serves the tree and the General section.
import { useCallback, useSyncExternalStore } from "react";
import { foldRows } from "./collapse-logic";

const STORAGE_KEY = "atrium.sidebar.collapsed.v1";
const EXPANDED_STORAGE_KEY = "atrium.sidebar.expanded.v1";
/** Oldest entries go first past this: rows of projects long removed should not pile up. */
export const MAX_COLLAPSED = 500;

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

/** Saved text to keys; anything malformed reads as nothing folded. */
export function parseCollapsed(text: string | null): ReadonlySet<string> {
  if (!text) return new Set();
  try {
    const value: unknown = JSON.parse(text);
    if (!Array.isArray(value)) return new Set();
    return new Set(value.filter((k): k is string => typeof k === "string").slice(-MAX_COLLAPSED));
  } catch {
    return new Set();
  }
}

// Every Atrium installation (one per connected host with Atrium) is its own bundle, and Paseo
// shows the sidebar of whichever it lists first, so the shown one can change between hosts. All
// of them share this device's storage. State lives in one object per JS realm, and every change
// starts from what storage holds now: a set kept per bundle and written whole would drop the
// rows another installation folded (it read storage before them).
interface Store {
  collapsed: ReadonlySet<string>;
  expanded: ReadonlySet<string>;
  /** Text last read from or written to each key; other text there was written by someone else. */
  readonly seen: Map<string, string | null>;
  readonly listeners: Set<() => void>;
}
const STORE = Symbol.for("github.com/Mr-DooSun/atrium/sidebar-collapsed/v1");

function text(key: string): string | null | undefined {
  try {
    const s = storage();
    return s ? s.getItem(key) : undefined;
  } catch {
    return undefined;
  }
}

function createStore(): Store {
  const seen = new Map<string, string | null>();
  const load = (key: string) => {
    const saved = text(key);
    if (saved !== undefined) seen.set(key, saved);
    return parseCollapsed(saved ?? null);
  };
  return { collapsed: load(STORAGE_KEY), expanded: load(EXPANDED_STORAGE_KEY), seen, listeners: new Set() };
}

const scope = globalThis as typeof globalThis & { [STORE]?: Store };
const store: Store = (scope[STORE] ??= createStore());

/**
 * Takes in what another installation (or an older bundle without the shared store) wrote since
 * this realm last looked. When storage cannot be read, or a write failed and nobody wrote since,
 * the in-memory sets stand. True when anything changed.
 */
function sync(): boolean {
  let changed = false;
  for (const [key, field] of [[STORAGE_KEY, "collapsed"], [EXPANDED_STORAGE_KEY, "expanded"]] as const) {
    const saved = text(key);
    if (saved === undefined || (store.seen.has(key) && store.seen.get(key) === saved)) continue;
    store.seen.set(key, saved);
    const next = parseCollapsed(saved);
    const prev = store[field];
    if (next.size !== prev.size || [...next].some((k) => !prev.has(k))) {
      store[field] = next;
      changed = true;
    }
  }
  return changed;
}

function save(key: string, keys: Iterable<string>) {
  const value = JSON.stringify([...keys]);
  try {
    const s = storage();
    if (!s) return;
    s.setItem(key, value);
    store.seen.set(key, value);
  } catch {
    // Quota or private mode: the in-memory set still works.
  }
}

function notify() {
  for (const listener of [...store.listeners]) listener();
}

function set(next: ReadonlySet<string>) {
  store.collapsed = next.size > MAX_COLLAPSED ? new Set([...next].slice(-MAX_COLLAPSED)) : next;
  save(STORAGE_KEY, store.collapsed);
  notify();
}

export function toggleCollapsed(key: string): void {
  sync();
  const next = new Set(store.collapsed);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  set(next);
}

function subscribe(listener: () => void): () => void {
  store.listeners.add(listener);
  // A sidebar shown again (or another installation's, after a host switch) starts from storage.
  if (sync()) notify();
  return () => {
    store.listeners.delete(listener);
  };
}

const get = () => store.collapsed;

export function useCollapsed(): [ReadonlySet<string>, (key: string) => void] {
  const value = useSyncExternalStore(subscribe, get, get);
  return [value, useCallback((key: string) => toggleCollapsed(key), [])];
}

function updateRows(keys: readonly string[], folded: boolean, opts: { bulk: boolean; remember?: boolean }): void {
  if (!keys.length) return;
  sync();
  const next = foldRows({ collapsed: [...store.collapsed], expanded: [...store.expanded] }, keys, folded, MAX_COLLAPSED, opts);
  store.expanded = new Set(next.expanded);
  save(EXPANDED_STORAGE_KEY, store.expanded);
  set(new Set(next.collapsed));
}

/** Remember explicit row choices even when parents are folded by default. */
export function setRowsCollapsed(keys: readonly string[], folded: boolean, opts?: { remember?: boolean }): void {
  updateRows(keys, folded, { ...opts, bulk: true });
}

export function setRowCollapsed(key: string, folded: boolean, opts?: { remember?: boolean }): void {
  updateRows([key], folded, { ...opts, bulk: false });
}

const getExpanded = () => store.expanded;

export function useExpanded(): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, getExpanded, getExpanded);
}
