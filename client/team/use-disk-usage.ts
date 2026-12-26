// Build output and free disk space of the hosts on screen: read when the list opens, every minute
// while it stays open, and every two seconds only while the host is measuring.
import { useEffect, useRef, useState } from "react";
import type { TeamDiskUsage } from "../../shared/team/disk-rpc";
import { sameContent } from "../keep-same";
import { isDiskUnsupported, isMeasuring } from "./disk-usage-logic";
import type { TeamRoute } from "./host-routes";

export const DISK_POLL_MS = 2_000;
export const DISK_REFRESH_MS = 60_000;

export interface DiskHostView { status: "loading" | "ready" | "remote" | "error" | "unsupported"; usage: TeamDiskUsage | null }
interface Host extends DiskHostView { route: TeamRoute; timer: ReturnType<typeof setTimeout> | null }

export function useDiskUsage(wanted: readonly string[], routeOf: (hostId: string) => TeamRoute | null) {
  const hosts = useRef(new Map<string, Host>());
  const alive = useRef(true);
  const [, setVersion] = useState(0);
  const bump = () => { if (alive.current) setVersion(value => value + 1); };
  const current = (hostId: string, host: Host) => alive.current && hosts.current.get(hostId) === host && routeOf(hostId) === host.route;
  function drop(hostId: string) {
    const host = hosts.current.get(hostId);
    if (host?.timer) clearTimeout(host.timer);
    hosts.current.delete(hostId);
  }

  async function read(hostId: string, host: Host): Promise<void> {
    let next: DiskHostView;
    try {
      const result = await host.route.disk!.read({ hostId });
      next = result.status === "ready" ? { status: "ready", usage: result.usage }
        : { status: result.status === "remote" ? "remote" : "error", usage: host.usage };
    } catch (error) { next = { status: isDiskUnsupported(error) ? "unsupported" : "error", usage: host.usage }; }
    if (!current(hostId, host)) return;
    // Most answers say the same again; drawing the list for them would be wasted.
    const changed = host.status !== next.status || !sameContent(host.usage, next.usage);
    if (changed) { host.status = next.status; host.usage = next.usage; }
    if (next.status === "ready" || next.status === "error")
      host.timer = setTimeout(() => { host.timer = null; if (current(hostId, host)) void read(hostId, host); }, next.status === "ready" && next.usage!.folders.some(isMeasuring) ? DISK_POLL_MS : DISK_REFRESH_MS);
    if (changed) bump();
  }

  // Every render: follow the hosts on screen. A replaced route starts over.
  useEffect(() => {
    let changed = false;
    for (const hostId of [...hosts.current.keys()]) if (!wanted.includes(hostId)) { drop(hostId); changed = true; }
    wanted.forEach(hostId => {
      const route = routeOf(hostId);
      if (hosts.current.get(hostId)?.route === route) return;
      if (hosts.current.has(hostId)) { drop(hostId); changed = true; }
      // An installation loaded before this feature has routes without it: nothing to show.
      if (!route?.disk) return;
      const host: Host = { route, status: "loading", usage: null, timer: null };
      hosts.current.set(hostId, host);
      void read(hostId, host);
    });
    if (changed) bump();
  });
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; [...hosts.current.keys()].forEach(drop); };
  }, []);

  return (hostId: string): DiskHostView | null => {
    const host = hosts.current.get(hostId);
    return host && routeOf(hostId) === host.route ? host : null;
  };
}
