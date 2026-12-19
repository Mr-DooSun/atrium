import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useHosts } from "@getpaseo/plugin/client";
import { devLabel } from "../dev-label";
import { createHostRegistry, type TeamHost } from "./host-registry";

export type { TeamHost, TeamRoute } from "./host-registry";

// Paseo can render only one installation's sidebar item. Cooperating Atrium bundles in
// the same JS realm publish their own public SDK callbacks here. No Paseo globals are read.
// Isolated realms simply see their own installation and mark the rest unavailable.
const key = Symbol.for("github.com/Mr-DooSun/atrium/team-routes/v1/" + (devLabel ?? "release"));
const scope = globalThis as typeof globalThis & { [key: symbol]: ReturnType<typeof createHostRegistry> };
const registry = scope[key] ??= createHostRegistry();

export const registerTeamHost = registry.install;
export const getTeamRoute = registry.route;
export const getReadyTeamRoute = registry.readyRoute;
export const getSidebarTeamHost = () => registry.selection;
export function setSidebarTeamHost(hostId: string | null) { registry.selection = hostId; }

export function useTeamHosts(): readonly TeamHost[] {
  const hosts = useHosts();
  const revision = useSyncExternalStore(registry.subscribe, registry.read, registry.read);
  useEffect(() => {
    registry.setOnline(new Set(hosts.filter(host => host.status === "online").map(host => host.serverId)));
  }, [hosts, revision]);
  return useMemo(() => hosts.map(host =>
    registry.snapshot(host.serverId, host.label, host.status === "online")), [hosts, revision]);
}

/** Whether another host's verified Atrium is live here, so actions for that host can run on it. */
export function useReadyTeamRoute(hostId: string | null | undefined): boolean {
  const revision = useSyncExternalStore(registry.subscribe, registry.read, registry.read);
  return useMemo(() => !!hostId && registry.readyRoute(hostId) !== null, [hostId, revision]);
}
