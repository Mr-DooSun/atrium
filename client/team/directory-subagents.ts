import { useCallback, useEffect, useRef, useState } from "react";
import { useSettings, type PluginSubscriptionHandle } from "@getpaseo/plugin/client";
import { sidebarSettings } from "../../shared/sidebar/settings";
import { sidebarFeatures } from "../../shared/sidebar/settings-logic";
import { applySubagentEvent, type SubagentMap } from "../subagent-rows-logic";
import { getTeamRoute, type TeamRoute } from "./host-routes";

const empty: SubagentMap = new Map();
type Listener = (map: SubagentMap) => void;

// The menu and the directory share a single provider stream for each remote installation.
// Keys are route objects, so replacing a plugin drops its old summaries even for identical IDs.
function source(route: TeamRoute) {
  const listeners = new Set<Listener>();
  let map = empty;
  let handle: PluginSubscriptionHandle | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let epoch = 0;
  const publish = (value: SubagentMap) => {
    map = value;
    for (const listener of listeners) listener(map);
  };
  function connect() {
    const attempt = ++epoch;
    function lost() {
      if (epoch !== attempt) return;
      epoch++;
      publish(empty);
      timer = setTimeout(connect, 10_000);
    }
    try {
      handle = route.observeSubagents(event => {
        if (epoch === attempt) publish(applySubagentEvent(map, event));
      }, lost);
      void handle.ready.catch(lost);
    } catch { lost(); }
  }
  return (listener: Listener) => {
    listeners.add(listener);
    if (map.size) listener(map);
    if (listeners.size === 1) connect();
    return () => {
      listeners.delete(listener);
      if (listeners.size) return;
      epoch++;
      clearTimeout(timer);
      void handle?.release().catch(() => {});
      map = empty;
    };
  };
}
const sources = new WeakMap<TeamRoute, ReturnType<typeof source>>();

export function useRemoteSubagents(hostIds: readonly string[], ownHostId: string) {
  const enabled = sidebarFeatures(useSettings(sidebarSettings)).showSubagents;
  const [maps, setMaps] = useState(() => new Map<TeamRoute, SubagentMap>());
  const active = useRef(new Map<TeamRoute, () => void>());
  // Match by route identity on every render. Plugin reload can replace a route without
  // changing the configured host IDs, while ordinary updates should not restart streams.
  useEffect(() => {
    const wanted = new Set<TeamRoute>();
    if (enabled) for (const id of hostIds) {
      if (id === ownHostId) continue;
      const route = getTeamRoute(id);
      if (route) wanted.add(route);
    }
    const subscriptions = active.current;
    for (const [route, stop] of subscriptions) {
      if (wanted.has(route)) continue;
      subscriptions.delete(route);
      stop();
      setMaps(previous => {
        const next = new Map(previous);
        next.delete(route);
        return next;
      });
    }
    for (const route of wanted) {
      if (subscriptions.has(route)) continue;
      const observe = sources.get(route) ?? source(route);
      sources.set(route, observe);
      subscriptions.set(route, observe(map => setMaps(previous => new Map(previous).set(route, map))));
    }
  });
  useEffect(() => {
    const subscriptions = active.current;
    return () => {
      for (const stop of subscriptions.values()) stop();
      subscriptions.clear();
    };
  }, []);
  // Stable while nothing arrives, so callers can memoize on it. Routes are read at call time;
  // a replaced route starts a new stream above, which changes `maps`.
  return useCallback((id: string) => {
    const route = enabled && getTeamRoute(id);
    return route ? maps.get(route) ?? empty : empty;
  }, [enabled, maps]);
}
