import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useHosts, type PluginClientContext } from "@getpaseo/plugin/client";
import { devLabel } from "../dev-label";
import { createHostRegistry, type TeamHost } from "./host-registry";
import { isForeignRegistry, layerRegistries } from "./host-layers";
import { createPlanningRegistry, withPlanning } from "./planning-feed";

export type { TeamHost, TeamRoute } from "./host-registry";

// Paseo can render only one installation's sidebar item. Cooperating Atrium bundles in
// the same JS realm publish their own public SDK callbacks here. No Paseo globals are read.
// Isolated realms simply see their own installation and mark the rest unavailable.
const keyPrefix = "github.com/Mr-DooSun/atrium/team-routes/v1/";
const key = Symbol.for(keyPrefix + (devLabel ?? "release"));
const scope = globalThis as typeof globalThis & { [key: symbol]: unknown };
const own = (scope[key] ??= createHostRegistry()) as ReturnType<typeof createHostRegistry>;
// The registry may come from an older Atrium loaded earlier in this app, without managed hosts.
const routes: ReturnType<typeof createHostRegistry> = {
  ...own,
  teamRoute: typeof own.teamRoute === "function" ? own.teamRoute : own.route,
  readyTeamRoute: typeof own.readyTeamRoute === "function" ? own.readyTeamRoute : own.readyRoute,
  managedBy: typeof own.managedBy === "function" ? own.managedBy : () => null,
};

// A development build also reaches hosts that run only the released Atrium, through that host's
// own release installation (same team files and RPC contracts). The release build stays alone.
const releaseKey = Symbol.for(keyPrefix + "release");
const findRelease = () => { const found = scope[releaseKey]; return isForeignRegistry(found) ? found : null; };
const registry = devLabel ? layerRegistries(routes, findRelease)
  : { ...routes, read: (): string | number => own.read(), snapshot: own.snapshot as ReturnType<typeof layerRegistries>["snapshot"] };

// Its own key and registry: the one above may have been created by an older Atrium in this app,
// which knows nothing of planner questions.
const planningKey = Symbol.for("github.com/Mr-DooSun/atrium/team-planning/v1/" + (devLabel ?? "release"));
const planningScope = globalThis as typeof globalThis & { [key: symbol]: ReturnType<typeof createPlanningRegistry> };
const planning = planningScope[planningKey] ??= createPlanningRegistry();

export function registerTeamHost(client: PluginClientContext): () => void {
  const removeRoutes = own.install(client);
  const removePlanning = planning.install(client);
  return () => { removePlanning(); removeRoutes(); };
}
/** For team operations: the host's own Atrium, or another host's Atrium that runs a host with none
 * (managed). A managed route refuses agent, project, settings, subagent and repair calls. */
export const getTeamRoute = registry.teamRoute;
export const getReadyTeamRoute = registry.readyTeamRoute;
/** The host's own verified Atrium only, never a managed one: for agent and project deletes, sidebar
 * settings, archive repair and chats, which another host's Atrium would run on its own host. */
export const getReadyAtriumRoute = registry.readyRoute;
export const getSidebarTeamHost = () => own.selection;
export function setSidebarTeamHost(hostId: string | null) { own.selection = hostId; }

/** Whether this installation's own host runs the teams of `hostId`, a host with no Atrium of its
 * own (see host-registry's managed sources). Screens opened for such a host are allowed here. */
export function useManagedTeamHost(hostId: string | null | undefined, installationHostId: string): boolean {
  const revision = useSyncExternalStore(registry.subscribe, registry.read, registry.read);
  return useMemo(() => !!hostId && hostId !== installationHostId && registry.managedBy(hostId) === installationHostId,
    [hostId, installationHostId, revision]);
}

export function useTeamHosts(): readonly (TeamHost & { release?: true })[] {
  const hosts = useHosts();
  const revision = useSyncExternalStore(registry.subscribe, registry.read, registry.read);
  useEffect(() => {
    registry.setOnline(new Set(hosts.filter(host => host.status === "online").map(host => host.serverId)));
  }, [hosts, revision]);
  const planned = useSyncExternalStore(planning.subscribe, planning.read, planning.read);
  return useMemo(() => hosts.map(host => {
    const source = registry.snapshot(host.serverId, host.label, host.status === "online");
    // Only a host's drafts are touched: a missing or failing question feed never changes its status.
    return source.records.length ? { ...source, records: withPlanning(source.records, planning.feed(host.serverId)) } : source;
  }), [hosts, revision, planned]);
}

/** Whether another host's own verified Atrium is live here, so actions for that host can run on
 * it. A host whose teams another host's Atrium runs does not count. */
export function useReadyTeamRoute(hostId: string | null | undefined): boolean {
  const revision = useSyncExternalStore(registry.subscribe, registry.read, registry.read);
  return useMemo(() => !!hostId && registry.readyRoute(hostId) !== null, [hostId, revision]);
}
