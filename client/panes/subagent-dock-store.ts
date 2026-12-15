// Which built-in subagent each parent's pane shows in its read-only dock. Module level, like the
// pane focus requests in drop-bus.ts: the sidebar asks, the pane (another React tree) shows it.
// At most one subagent per parent pane; the latest click wins.
import { useSyncExternalStore } from "react";

export interface SubagentDock {
  /** The parent pane's agent key. */
  agentKey: string;
  /** The subagent row's id (its tool callId). */
  id: string;
  /** The row's text, shown until the panel has its own. */
  label: string;
  /** Tells two opens of the same subagent apart (a second click un-pins nothing, but restarts). */
  seq: number;
}

let docks: ReadonlyMap<string, SubagentDock> = new Map();
let seq = 0;
const listeners = new Set<() => void>();

function notify() {
  for (const listener of [...listeners]) listener();
}

export function openSubagentDock(agentKey: string, id: string, label: string): SubagentDock {
  const dock = { agentKey, id, label, seq: ++seq };
  const next = new Map(docks);
  next.set(agentKey, dock);
  docks = next;
  notify();
  return dock;
}

/** Closes the dock, unless a newer open for this pane came in meanwhile. */
export function closeSubagentDock(agentKey: string, dockSeq: number): void {
  if (docks.get(agentKey)?.seq !== dockSeq) return;
  const next = new Map(docks);
  next.delete(agentKey);
  docks = next;
  notify();
}

export function getSubagentDock(agentKey: string): SubagentDock | null {
  return docks.get(agentKey) ?? null;
}

export function subscribeSubagentDocks(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useSubagentDock(agentKey: string): SubagentDock | null {
  const get = () => getSubagentDock(agentKey);
  return useSyncExternalStore(subscribeSubagentDocks, get, get);
}

/** Test helper. */
export function resetSubagentDocks(): void {
  docks = new Map();
  listeners.clear();
}
