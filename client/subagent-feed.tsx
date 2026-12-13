// The `sidebar.subagents` stream as a mountable feed, shared by the sidebar tree and the team map.
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useSubscription } from "@getpaseo/plugin/client";
import { sidebarSubagents } from "../shared/subagents/rpc";
import { applySubagentEvent, type SubagentEvent, type SubagentMap } from "./subagent-rows-logic";

const NO_INPUT = {};
/** How long a feed waits before subscribing again after the subagent stream ended. */
const SUBAGENT_RETRY_MS = 10_000;

/**
 * The `sidebar.subagents` stream. It reaches the plugin's own daemon only, so it is mounted only
 * once that host is known. When it ends (plugin reload, daemon restart) the rows go away rather
 * than show a "running" that no longer updates, and it subscribes again a little later.
 */
export function SubagentFeed({ onEvent, onLost }: { onEvent(event: SubagentEvent): void; onLost(): void }) {
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return <SubagentStream key={attempt} onEvent={onEvent} onLost={onLost} retry={retry} />;
}

function SubagentStream({ onEvent, onLost, retry }: { onEvent(event: SubagentEvent): void; onLost(): void; retry(): void }) {
  const live = useSubscription(sidebarSubagents, NO_INPUT, onEvent);
  const lost = live.status === "error" || live.status === "closed";
  const error = live.status === "error" ? live.error : null;
  useEffect(() => {
    if (!lost) return;
    if (error) console.warn("[atrium] subagents: live updates stopped", error);
    onLost();
    const timer = setTimeout(retry, SUBAGENT_RETRY_MS);
    return () => clearTimeout(timer);
  }, [lost, error, onLost, retry]);
  return null;
}

/**
 * Subagent summaries by parent agent id while `enabled`, and the feed element to mount for them.
 * Disabled, the map is empty and nothing subscribes.
 */
export function useSubagentMap(enabled: boolean): { map: SubagentMap; feed: ReactNode } {
  const [map, setMap] = useState<SubagentMap>(() => new Map());
  const onEvent = useCallback((event: SubagentEvent) => setMap((prev) => applySubagentEvent(prev, event)), []);
  const clear = useCallback(() => setMap(new Map()), []);
  useEffect(() => {
    if (!enabled) clear();
  }, [enabled, clear]);
  return { map, feed: enabled ? <SubagentFeed onEvent={onEvent} onLost={clear} /> : null };
}
