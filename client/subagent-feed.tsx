// The `sidebar.subagents` stream as a mountable feed, shared by the sidebar tree and the team map.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useSubscription } from "@getpaseo/plugin/client";
import { sidebarSubagents } from "../shared/subagents/rpc";
import { applySubagentEvent, type SubagentEvent, type SubagentMap } from "./subagent-rows-logic";

const NO_INPUT = {};
const SUBAGENT_RETRY_MS = 1_000;
const SUBAGENT_RECONNECT_GRACE_MS = 5_000;

/**
 * The `sidebar.subagents` stream. It reaches the plugin's own daemon only, so it is mounted only
 * once that host is known. Reconnect promptly on reload, holding the previous rows briefly until
 * a new snapshot confirms them. Clear them if the connection stays down.
 */
export function SubagentFeed({ onEvent, onLost }: { onEvent(event: SubagentEvent): void; onLost(): void }) {
  const [attempt, setAttempt] = useState(0);
  const failures = useRef(0);
  const retry = useCallback(() => {
    failures.current += 1;
    setAttempt((n) => n + 1);
  }, []);
  const expiry = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelExpiry = useCallback(() => {
    if (expiry.current !== null) clearTimeout(expiry.current);
    expiry.current = null;
  }, []);
  useEffect(() => cancelExpiry, [cancelExpiry]);
  const disconnected = useCallback(() => {
    if (expiry.current !== null) return;
    expiry.current = setTimeout(() => {
      expiry.current = null;
      onLost();
    }, SUBAGENT_RECONNECT_GRACE_MS);
  }, [onLost]);
  const receive = useCallback((event: SubagentEvent) => {
    if (event.type === "snapshot") {
      failures.current = 0;
      cancelExpiry();
    }
    onEvent(event);
  }, [onEvent, cancelExpiry]);
  const delay = SUBAGENT_RETRY_MS * Math.min(10, failures.current + 1);
  return <SubagentStream key={attempt} onEvent={receive} onLost={disconnected} retry={retry} delay={delay} />;
}

function SubagentStream({ onEvent, onLost, retry, delay }: {
  onEvent(event: SubagentEvent): void; onLost(): void; retry(): void; delay: number;
}) {
  const live = useSubscription(sidebarSubagents, NO_INPUT, onEvent);
  const lost = live.status === "error" || live.status === "closed";
  const error = live.status === "error" ? live.error : null;
  useEffect(() => {
    if (!lost) return;
    if (error) console.warn("[atrium] subagents: live updates stopped", error);
    onLost();
    const timer = setTimeout(retry, delay);
    return () => clearTimeout(timer);
  }, [lost, error, onLost, retry, delay]);
  return null;
}

// Directory screens only read summaries already held by a mounted sidebar or team map.
// Keep sources separate so closing one view never clears another view's live snapshot.
const empty: SubagentMap = new Map();
const sources = new Map<object, { hostId: string; map: SubagentMap }>();
const listeners = new Set<() => void>();
function listen(change: () => void) {
  listeners.add(change);
  return () => { listeners.delete(change); };
}

export function useExistingSubagents(hostId: string): SubagentMap {
  const read = () => {
    for (const source of sources.values()) if (source.hostId === hostId) return source.map;
    return empty;
  };
  return useSyncExternalStore(listen, read, read);
}

/**
 * Subagent summaries by parent agent id for the enabled host, and the feed element to mount for them.
 * Disabled, the map is empty and nothing subscribes.
 */
export function useSubagentMap(hostId: string | null): { map: SubagentMap; feed: ReactNode } {
  const [snapshot, setSnapshot] = useState({ hostId, map: empty });
  const map = snapshot.hostId === hostId ? snapshot.map : empty;
  const [source] = useState(() => ({}));
  const onEvent = useCallback((event: SubagentEvent) => setSnapshot(prev => ({
    hostId, map: applySubagentEvent(prev.hostId === hostId ? prev.map : empty, event),
  })), [hostId]);
  const clear = useCallback(() => setSnapshot(prev => prev.hostId === hostId && prev.map === empty ? prev : { hostId, map: empty }), [hostId]);
  useEffect(() => {
    if (!hostId) clear();
    if (hostId && map.size) sources.set(source, { hostId, map });
    else sources.delete(source);
    for (const change of listeners) change();
  }, [hostId, map, source, clear]);
  useEffect(() => () => {
    sources.delete(source);
    for (const change of listeners) change();
  }, [source]);
  return { map, feed: hostId ? <SubagentFeed key={hostId} onEvent={onEvent} onLost={clear} /> : null };
}
