// The read-only subagent dock without React: folding `subagent.transcript` events into rows, and
// when the dock closes by itself. Pure, so it can be unit tested.
import type { ChatItem } from "../../shared/chat/rpc";
import type { SubagentPanelStatus } from "../../shared/subagents/rpc";
import { mergeItems } from "./timeline";

/** How long a finished subagent's dock stays before it closes by itself (unless kept open). */
export const DOCK_CLOSE_MS = 8_000;

export interface DockState {
  items: ChatItem[];
  fromStart: boolean;
  status: SubagentPanelStatus;
  /** Whether the first snapshot arrived. */
  loaded: boolean;
}

export const EMPTY_DOCK: DockState = { items: [], fromStart: false, status: "unknown", loaded: false };

export type DockEvent =
  | { type: "snapshot"; items: ChatItem[]; fromStart: boolean; status: SubagentPanelStatus }
  | { type: "append"; items: ChatItem[] }
  | { type: "status"; status: SubagentPanelStatus };

export function applyDockEvent(state: DockState, event: DockEvent): DockState {
  switch (event.type) {
    case "snapshot":
      return { items: mergeItems([], event.items), fromStart: event.fromStart, status: event.status, loaded: true };
    case "append":
      return { ...state, items: mergeItems(state.items, event.items) };
    case "status":
      return { ...state, status: event.status };
  }
}

/**
 * - `live`: still running.
 * - `closing`: finished normally; the dock goes away after DOCK_CLOSE_MS unless kept open.
 * - `stay`: a failure (worth reading), an unknown state (the server may still be catching up, or
 *   forgot it long ago), or kept open: only the close button ends it.
 */
export type DockPhase = "live" | "closing" | "stay";

export function dockPhase(status: SubagentPanelStatus, keptOpen: boolean): DockPhase {
  if (status === "running") return "live";
  if (keptOpen) return "stay";
  return status === "completed" || status === "canceled" ? "closing" : "stay";
}

/** The status word's key in the panes strings. */
export function dockStatusKey(status: SubagentPanelStatus) {
  return ({
    running: "subagentRunning",
    completed: "subagentCompleted",
    failed: "subagentFailed",
    canceled: "subagentCanceled",
    unknown: "subagentUnknown",
  } as const)[status];
}
