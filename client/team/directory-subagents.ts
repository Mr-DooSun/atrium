import { useCallback, useEffect, useRef, useState } from "react";
import { useSettings, type PluginSubscriptionHandle } from "@getpaseo/plugin/client";
import { sidebarSettings } from "../../shared/sidebar/settings";
import { sidebarFeatures } from "../../shared/sidebar/settings-logic";
import { applySubagentEvent, type SubagentMap } from "../subagent-rows-logic";
import { getTeamRoute, useTeamHosts, type TeamRoute } from "./host-routes";
import { observeDirectSubagents } from "./direct-subagents";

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

/** A host's own Atrium stream, or, for an online host without one, this installation's direct
 * stream keyed by host ID. Route objects and host ID strings never collide as Map keys. */
type Key = TeamRoute | string;

export function useRemoteSubagents(hostIds: readonly string[], ownHostId: string) {
  const enabled = sidebarFeatures(useSettings(sidebarSettings)).showSubagents;
  // Redraws when a host goes on or offline and when an Atrium route appears or goes, so the
  // effect below can move a host between its own Atrium and the direct stream (offline: neither).
  const teamHosts = useTeamHosts();
  const [maps, setMaps] = useState(() => new Map<Key, SubagentMap>());
  const active = useRef(new Map<Key, () => void>());
  // Match by route identity on every render. Plugin reload can replace a route without
  // changing the configured host IDs, while ordinary updates should not restart streams.
  useEffect(() => {
    // Only hosts settled as having no Atrium: right after a host connects its Atrium may still be
    // identifying itself, and starting the direct stream then would seed every parent twice.
    const bare = new Set(teamHosts.filter(host => host.status === "not-installed").map(host => host.hostId));
    const wanted = new Map<Key, (listener: Listener) => () => void>();
    if (enabled) for (const id of hostIds) {
      if (id === ownHostId) continue;
      const route = getTeamRoute(id);
      // The host's own Atrium stays the source whenever it is there (same rows as its own sidebar).
      if (route) wanted.set(route, listener => {
        const observe = sources.get(route) ?? source(route);
        sources.set(route, observe);
        return observe(listener);
      });
      else if (bare.has(id)) wanted.set(id, listener => observeDirectSubagents(id, listener));
    }
    const subscriptions = active.current;
    for (const [key, stop] of subscriptions) {
      if (wanted.has(key)) continue;
      subscriptions.delete(key);
      stop();
      setMaps(previous => {
        const next = new Map(previous);
        next.delete(key);
        return next;
      });
    }
    for (const [key, start] of wanted) {
      if (subscriptions.has(key)) continue;
      subscriptions.set(key, start(map => setMaps(previous => new Map(previous).set(key, map))));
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
    if (!enabled) return empty;
    const route = getTeamRoute(id);
    return maps.get(route ?? id) ?? empty;
  }, [enabled, maps]);
}
