// A tiny module-level bus that carries a session drag from the sidebar into the panes screen.
// The two live in different React trees (sidebar view vs. screen), so they meet here instead of
// through context. The core is plain TypeScript; only `useSessionDrag` touches React.
//
// Coordinates are page coordinates (React Native `pageX`/`pageY`, the same space as
// `View.measureInWindow`).
import { useSyncExternalStore } from "react";
import type { AgentRef } from "@getpaseo/plugin/client";

export interface SessionDragPayload {
  kind: "atrium.session";
  agent: AgentRef;
  title?: string;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DropZone {
  id: string;
  measure(): Promise<Rect | null>;
  onDrop(p: SessionDragPayload, at: { x: number; y: number }): void;
  /** Returns false when the zone can't take the drop at that point (the drag card says so). */
  onHover?(p: SessionDragPayload | null, at?: { x: number; y: number }): void | boolean;
}

/** Where the pointer is during a drag (page coordinates), and whether a zone is under it. */
export interface SessionDragPoint {
  x: number;
  y: number;
  overZone: boolean;
  /** The zone under the pointer said it can't take the drop there. */
  refused?: boolean;
}

// Every Atrium installation (one per connected host) is its own bundle with its own copy of this
// module, yet the sidebar that starts a drag belongs to one of them and the panes screen that takes
// the drop to another. The drag itself (zones, the drag in progress, hover, pointer) therefore lives
// in one object per JS realm. Opening from a menu stays
// per bundle: the listener of each installation already opens its own screen.
interface DragState {
  /** Registered zones by `owner + id`: two bundles may both number their zones from 1. */
  zones: Map<string, DropZone>;
  current: SessionDragPayload | null;
  /** Zone rects measured when the drag began, refreshed while it moves (by zone key). */
  rects: Map<string, Rect>;
  hovered: string | null;
  /** The hovered zone refused the drop at the last point. */
  refused: boolean;
  measuring: boolean;
  point: SessionDragPoint | null;
  /** Bumped by every beginSessionDrag; work started for an older drag must not touch a newer one. */
  generation: number;
  moves: number;
  owners: number;
  dragListeners: Set<() => void>;
  pointListeners: Set<() => void>;
}
const DRAG = Symbol.for("github.com/Mr-DooSun/atrium/panes-drag/v1");
const scope = globalThis as typeof globalThis & { [DRAG]?: DragState };
const S: DragState = (scope[DRAG] ??= {
  zones: new Map(), current: null, rects: new Map(), hovered: null, refused: false, measuring: false,
  point: null, generation: 0, moves: 0, owners: 0, dragListeners: new Set(), pointListeners: new Set(),
});
/** This copy of the module, so its zone ids never meet another bundle's. */
const owner = ++S.owners;
const keyOf = (zone: Pick<DropZone, "id">) => `${owner}\u0000${zone.id}`;

const openListeners = new Set<(p: SessionDragPayload) => void>();
function notifyPoint() {
  for (const listener of [...S.pointListeners]) listener();
}

function notifyDrag() {
  for (const listener of [...S.dragListeners]) listener();
}

export function contains(rect: Rect, x: number, y: number): boolean {
  return x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height;
}

/** The zone under the point; the most recently registered wins when zones overlap. */
function zoneAt(measured: ReadonlyMap<string, Rect>, x: number, y: number): { key: string; zone: DropZone } | null {
  const keys = [...S.zones.keys()].reverse();
  for (const key of keys) {
    const rect = measured.get(key);
    const zone = S.zones.get(key);
    if (rect && zone && contains(rect, x, y)) return { key, zone };
  }
  return null;
}

/** How long a zone gets to measure itself before it counts as unmeasurable (null). */
export const MEASURE_TIMEOUT_MS = 150;

/**
 * A zone's rect, or null when it throws, rejects, doesn't answer within `timeoutMs` (e.g.
 * measureInWindow never calls back for a view going away), or has no area (0 wide or tall: a
 * hidden or stacked screen must not capture drops).
 */
export async function measureZone(zone: Pick<DropZone, "measure">, timeoutMs = MEASURE_TIMEOUT_MS): Promise<Rect | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const rect = await Promise.race([
      zone.measure(),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs);
      }),
    ]);
    return rect && rect.width > 0 && rect.height > 0 ? rect : null;
  } catch {
    return null;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function measureAll(): Promise<Map<string, Rect>> {
  const out = new Map<string, Rect>();
  await Promise.all(
    [...S.zones].map(async ([key, zone]) => {
      const rect = await measureZone(zone);
      // Gone, or replaced under the same key, while it measured: the answer is not its successor's.
      if (rect && S.zones.get(key) === zone) out.set(key, rect);
    }),
  );
  return out;
}

function refreshRects() {
  if (S.measuring) return;
  S.measuring = true;
  const gen = S.generation;
  void measureAll()
    .then((next) => {
      if (S.current && gen === S.generation) S.rects = next;
    })
    .finally(() => {
      // A newer drag reset the flag and may be measuring on its own: not this run's to clear.
      if (gen === S.generation) S.measuring = false;
    });
}

function setHovered(next: { key: string; zone: DropZone } | null, at?: { x: number; y: number }) {
  const prevKey = S.hovered;
  S.hovered = next?.key ?? null;
  if (prevKey && prevKey !== S.hovered) S.zones.get(prevKey)?.onHover?.(null);
  S.refused = false;
  if (next && S.current) S.refused = next.zone.onHover?.(S.current, at) === false;
}

export function registerDropZone(zone: DropZone): () => void {
  const key = keyOf(zone);
  S.zones.set(key, zone);
  if (S.current) refreshRects();
  return () => {
    if (S.zones.get(key) !== zone) return;
    S.zones.delete(key);
    S.rects.delete(key);
    if (S.hovered === key) S.hovered = null;
  };
}

export function hasDropZones(): boolean {
  return S.zones.size > 0;
}

export function beginSessionDrag(p: SessionDragPayload): void {
  S.generation++;
  S.measuring = false;
  S.current = p;
  S.rects = new Map();
  S.hovered = null;
  S.point = null;
  refreshRects();
  notifyDrag();
  notifyPoint();
}

export function moveSessionDrag(pageX: number, pageY: number): void {
  if (!S.current) return;
  // Zones scroll and resize; re-measure now and then rather than on every frame.
  if (++S.moves % 10 === 0) refreshRects();
  setHovered(zoneAt(S.rects, pageX, pageY), { x: pageX, y: pageY });
  S.point = S.hovered !== null && S.refused ? { x: pageX, y: pageY, overZone: true, refused: true } : { x: pageX, y: pageY, overZone: S.hovered !== null };
  notifyPoint();
}

export async function endSessionDrag(pageX: number | null, pageY: number | null): Promise<boolean> {
  const payload = S.current;
  if (!payload) return false;
  const gen = S.generation;
  let accepted = false;
  if (pageX !== null && pageY !== null) {
    // Measure fresh: the cached rects may be stale or still pending.
    const measured = await measureAll();
    // Another drag began (in any installation) while this one measured: its zones were measured
    // for a drag that is over, so nothing is dropped.
    if (gen !== S.generation) return false;
    const hit = zoneAt(measured, pageX, pageY);
    if (hit) {
      try {
        hit.zone.onDrop(payload, { x: pageX, y: pageY });
        accepted = true;
      } catch {
        accepted = false;
      }
    }
  }
  // A new drag began while this one was measuring: leave the new one alone.
  if (gen !== S.generation) return accepted;
  setHovered(null);
  S.current = null;
  S.rects = new Map();
  S.moves = 0;
  S.point = null;
  notifyDrag();
  notifyPoint();
  return accepted;
}

export function getSessionDrag(): SessionDragPayload | null {
  return S.current;
}

export function subscribeSessionDrag(listener: () => void): () => void {
  S.dragListeners.add(listener);
  return () => {
    S.dragListeners.delete(listener);
  };
}

/** The drag in progress, or null. */
export function useSessionDrag(): SessionDragPayload | null {
  return useSyncExternalStore(subscribeSessionDrag, getSessionDrag, getSessionDrag);
}

export function getSessionDragPoint(): SessionDragPoint | null {
  return S.point;
}

export function subscribeSessionDragPoint(listener: () => void): () => void {
  S.pointListeners.add(listener);
  return () => {
    S.pointListeners.delete(listener);
  };
}

/** The pointer during a drag, or null; updates on every move, so only small views should use it. */
export function useSessionDragPoint(): SessionDragPoint | null {
  return useSyncExternalStore(subscribeSessionDragPoint, getSessionDragPoint, getSessionDragPoint);
}

/**
 * Non-drag fallback (mobile, keyboard, accessibility): ask the panes screen to open a session.
 * Queued until a listener shows up, so it works even when the screen opens afterwards.
 */
const pending: SessionDragPayload[] = [];
export function openInPanes(p: SessionDragPayload): void {
  if (openListeners.size === 0) {
    pending.push(p);
    return;
  }
  for (const listener of [...openListeners]) listener(p);
}

export function onOpenInPanes(listener: (p: SessionDragPayload) => void): () => void {
  openListeners.add(listener);
  while (pending.length > 0) listener(pending.shift()!);
  return () => {
    openListeners.delete(listener);
  };
}

/** Test helper: forget every zone, listener and drag. */
export function resetDropBus(): void {
  S.generation++;
  S.zones.clear();
  S.rects = new Map();
  S.current = null;
  S.hovered = null;
  S.measuring = false;
  S.moves = 0;
  S.point = null;
  pending.length = 0;
  S.dragListeners.clear();
  S.pointListeners.clear();
  openListeners.clear();
}
