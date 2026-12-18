// A tiny module-level bus that carries a session drag from the sidebar into the panes screen.
// The two live in different React trees (sidebar view vs. screen), so they meet here instead of
// through context. The core is plain TypeScript; only `useSessionDrag` touches React.
//
// Coordinates are page coordinates (React Native `pageX`/`pageY`, the same space as
// `View.measureInWindow`).
import { useSyncExternalStore } from "react";
import type { AgentRef } from "@getpaseo/plugin/client";
import { openSubagentDock } from "./subagent-dock-store";

export interface SessionDragPayload {
  kind: "atrium.session";
  agent: AgentRef;
  title?: string;
  /**
   * A chat row to bring into view once the pane is open (e.g. `tool:<callId>` for a subagent's
   * call). Optional, so older payloads stay valid; a row that isn't loaded is simply not scrolled to.
   */
  focus?: string;
  /** A built-in subagent of this agent to show in the pane's read-only dock (its row id and text). */
  subagent?: { id: string; label: string };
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
// in one object per JS realm. Opening from a menu, pane focus requests and the subagent dock stay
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
  // Recorded before the screen hears of it, so a pane that mounts later (or one already open
  // whose agent is opened again) finds the row to bring into view. An open without a row is
  // recorded too: the latest action wins, so it cancels a row asked for before.
  requestPaneFocus(p.agent.key, p.focus ?? null);
  if (p.subagent) openSubagentDock(p.agent.key, p.subagent.id, p.subagent.label);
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

/**
 * A chat row a pane should bring into view: at most one at a time (the latest click wins). The pane
 * showing `agentKey` takes it once its rows are in, whether or not the row is there.
 */
export interface PaneFocus {
  agentKey: string;
  /** null: a plain open, which only cancels any earlier row request (and pending scroll). */
  rowId: string | null;
  /** When it was asked for (ms); a request older than PANE_FOCUS_TTL_MS is dropped unused. */
  at: number;
  /** Tells two requests for the same row apart, so clicking it again scrolls again. */
  seq: number;
}

/** How long a focus request waits for its pane (the screen opening, the snapshot arriving). */
export const PANE_FOCUS_TTL_MS = 15_000;
let focusRequest: PaneFocus | null = null;
let focusSeq = 0;
const focusListeners = new Set<() => void>();

function notifyFocus() {
  for (const listener of [...focusListeners]) listener();
}

export function requestPaneFocus(agentKey: string, rowId: string | null, now = Date.now()): PaneFocus {
  focusRequest = { agentKey, rowId, at: now, seq: ++focusSeq };
  notifyFocus();
  return focusRequest;
}

/** The pending request for this agent's pane, or null. */
export function getPaneFocus(agentKey: string): PaneFocus | null {
  return focusRequest && focusRequest.agentKey === agentKey ? focusRequest : null;
}

/** Marks a request as handled; a newer one asked for meanwhile stays. */
export function clearPaneFocus(seq: number): void {
  if (focusRequest?.seq !== seq) return;
  focusRequest = null;
  notifyFocus();
}

export function isPaneFocusStale(focus: PaneFocus, now = Date.now()): boolean {
  return now - focus.at > PANE_FOCUS_TTL_MS;
}

export function subscribePaneFocus(listener: () => void): () => void {
  focusListeners.add(listener);
  return () => {
    focusListeners.delete(listener);
  };
}

/** The row this agent's pane should bring into view, or null. */
export function usePaneFocus(agentKey: string): PaneFocus | null {
  const get = () => getPaneFocus(agentKey);
  return useSyncExternalStore(subscribePaneFocus, get, get);
}

/** Test helper: forget every zone, listener and drag. */
export function resetDropBus(): void {
  S.generation++;
  focusRequest = null;
  focusListeners.clear();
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
