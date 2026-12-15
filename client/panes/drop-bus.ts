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

const zones = new Map<string, DropZone>();
let current: SessionDragPayload | null = null;
/** Zone rects measured when the drag began, refreshed while it moves. */
let rects = new Map<string, Rect>();
let hovered: string | null = null;
/** The hovered zone refused the drop at the last point. */
let refused = false;
let measuring = false;
const dragListeners = new Set<() => void>();
/** Where the pointer is during a drag (page coordinates), and whether a zone is under it. */
export interface SessionDragPoint {
  x: number;
  y: number;
  overZone: boolean;
  /** The zone under the pointer said it can't take the drop there. */
  refused?: boolean;
}
let point: SessionDragPoint | null = null;
const pointListeners = new Set<() => void>();

function notifyPoint() {
  for (const listener of [...pointListeners]) listener();
}
const openListeners = new Set<(p: SessionDragPayload) => void>();

function notifyDrag() {
  for (const listener of [...dragListeners]) listener();
}

export function contains(rect: Rect, x: number, y: number): boolean {
  return x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height;
}

/** The zone under the point; the most recently registered wins when zones overlap. */
function zoneAt(measured: ReadonlyMap<string, Rect>, x: number, y: number): DropZone | null {
  const ids = [...zones.keys()].reverse();
  for (const id of ids) {
    const rect = measured.get(id);
    if (rect && contains(rect, x, y)) return zones.get(id) ?? null;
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
    [...zones.values()].map(async (zone) => {
      const rect = await measureZone(zone);
      if (rect) out.set(zone.id, rect);
    }),
  );
  return out;
}

/** Bumped by every beginSessionDrag; work started for an older drag must not touch a newer one. */
let generation = 0;

function refreshRects() {
  if (measuring) return;
  measuring = true;
  const gen = generation;
  void measureAll()
    .then((next) => {
      if (current && gen === generation) rects = next;
    })
    .finally(() => {
      measuring = false;
    });
}

function setHovered(next: DropZone | null, at?: { x: number; y: number }) {
  const prevId = hovered;
  hovered = next?.id ?? null;
  if (prevId && prevId !== hovered) zones.get(prevId)?.onHover?.(null);
  refused = false;
  if (next && current) refused = next.onHover?.(current, at) === false;
}

export function registerDropZone(zone: DropZone): () => void {
  zones.set(zone.id, zone);
  if (current) refreshRects();
  return () => {
    if (zones.get(zone.id) !== zone) return;
    zones.delete(zone.id);
    rects.delete(zone.id);
    if (hovered === zone.id) hovered = null;
  };
}

export function hasDropZones(): boolean {
  return zones.size > 0;
}

export function beginSessionDrag(p: SessionDragPayload): void {
  generation++;
  measuring = false;
  current = p;
  rects = new Map();
  hovered = null;
  point = null;
  refreshRects();
  notifyDrag();
  notifyPoint();
}

let moves = 0;
export function moveSessionDrag(pageX: number, pageY: number): void {
  if (!current) return;
  // Zones scroll and resize; re-measure now and then rather than on every frame.
  if (++moves % 10 === 0) refreshRects();
  setHovered(zoneAt(rects, pageX, pageY), { x: pageX, y: pageY });
  point = hovered !== null && refused ? { x: pageX, y: pageY, overZone: true, refused: true } : { x: pageX, y: pageY, overZone: hovered !== null };
  notifyPoint();
}

export async function endSessionDrag(pageX: number | null, pageY: number | null): Promise<boolean> {
  const payload = current;
  if (!payload) return false;
  const gen = generation;
  let accepted = false;
  if (pageX !== null && pageY !== null) {
    // Measure fresh: the cached rects may be stale or still pending.
    const zone = zoneAt(await measureAll(), pageX, pageY);
    if (zone) {
      try {
        zone.onDrop(payload, { x: pageX, y: pageY });
        accepted = true;
      } catch {
        accepted = false;
      }
    }
  }
  // A new drag began while this one was measuring: leave the new one alone.
  if (gen !== generation) return accepted;
  setHovered(null);
  current = null;
  rects = new Map();
  moves = 0;
  point = null;
  notifyDrag();
  notifyPoint();
  return accepted;
}

export function getSessionDrag(): SessionDragPayload | null {
  return current;
}

export function subscribeSessionDrag(listener: () => void): () => void {
  dragListeners.add(listener);
  return () => {
    dragListeners.delete(listener);
  };
}

/** The drag in progress, or null. */
export function useSessionDrag(): SessionDragPayload | null {
  return useSyncExternalStore(subscribeSessionDrag, getSessionDrag, getSessionDrag);
}

export function getSessionDragPoint(): SessionDragPoint | null {
  return point;
}

export function subscribeSessionDragPoint(listener: () => void): () => void {
  pointListeners.add(listener);
  return () => {
    pointListeners.delete(listener);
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
  generation++;
  focusRequest = null;
  focusListeners.clear();
  zones.clear();
  rects = new Map();
  current = null;
  hovered = null;
  measuring = false;
  moves = 0;
  point = null;
  pending.length = 0;
  dragListeners.clear();
  pointListeners.clear();
  openListeners.clear();
}
