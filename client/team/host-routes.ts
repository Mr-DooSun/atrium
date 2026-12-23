import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useHosts } from "@getpaseo/plugin/client";
import { devLabel } from "../dev-label";
import { createHostRegistry, type TeamHost } from "./host-registry";
import { isForeignRegistry, layerRegistries } from "./host-layers";

export type { TeamHost, TeamRoute } from "./host-registry";

// Paseo can render only one installation's sidebar item. Cooperating Atrium bundles in
// the same JS realm publish their own public SDK callbacks here. No Paseo globals are read.
// Isolated realms simply see their own installation and mark the rest unavailable.
const keyPrefix = "github.com/Mr-DooSun/atrium/team-routes/v1/";
const key = Symbol.for(keyPrefix + (devLabel ?? "release"));
const scope = globalThis as typeof globalThis & { [key: symbol]: unknown };
const own = (scope[key] ??= createHostRegistry()) as ReturnType<typeof createHostRegistry>;

// A development build also reaches hosts that run only the released Atrium, through that host's
// own release installation (same team files and RPC contracts). The release build stays alone.
const releaseKey = Symbol.for(keyPrefix + "release");
const findRelease = () => { const found = scope[releaseKey]; return isForeignRegistry(found) ? found : null; };
const registry = devLabel ? layerRegistries(own, findRelease)
  : { ...own, read: (): string | number => own.read(), snapshot: own.snapshot as ReturnType<typeof layerRegistries>["snapshot"] };

export const registerTeamHost = own.install;
export const getTeamRoute = registry.route;
export const getReadyTeamRoute = registry.readyRoute;
export const getSidebarTeamHost = () => own.selection;
export function setSidebarTeamHost(hostId: string | null) { own.selection = hostId; }

export function useTeamHosts(): readonly (TeamHost & { release?: true })[] {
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
