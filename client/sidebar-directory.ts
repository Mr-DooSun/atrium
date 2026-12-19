import { useMemo } from "react";
import { useAgents, useHosts, useWorkspaces, type AgentRef, type WorkspaceRef } from "@getpaseo/plugin/client";
import { reconcileDirectory, refreshHostDirectories, useHostAttentionStates, useWorkspaceStates } from "./host-attention-feed";
import type { DirectoryState } from "./host-attention-feed";

export const refreshSidebarDirectory = refreshHostDirectories;

/** The SDK supplies refs and row details. Only a complete, host-specific directory can
 * contradict SDK membership. Never infer removals from an unfinished or failed query. */
export function useSidebarDirectory() {
  const hosts = useHosts();
  const online = hosts.filter(host => host.status === "online").map(host => host.serverId);
  const agents = useHostAttentionStates(online);
  const workspaces = useWorkspaceStates(online);
  const sdkAgents = useAgents({ groupBy: agent => agent.hostId });
  const sdkWorkspaces = useWorkspaces({ groupBy: workspace => workspace.hostId });
  return useMemo(() => {
    const connected = new Set(hosts.filter(host => host.status === "online").map(host => host.serverId));
    const listed = {
      agents: new Map(sdkAgents.map(group => [group.key, group.items])),
      workspaces: new Map(sdkWorkspaces.map(group => [group.key, group.items])),
    };
    const trust = new Map<string, boolean>();
    // A directory that shares no row with Paseo's own list for that host answered for another
    // host. The iOS app has routed one host's list request to a different connected host, so the
    // Mac mini's slot held the Mac Studio's sessions and every Mac mini session was hidden. Such a
    // list cannot prove anything about this host's rows, so it hides none of them.
    function trusted(kind: "agents" | "workspaces", hostId: string, ids: ReadonlySet<string>) {
      const key = kind + "\u0000" + hostId;
      let value = trust.get(key);
      if (value === undefined) {
        const rows = listed[kind].get(hostId) ?? [];
        value = ids.size === 0 || rows.length === 0 || rows.some(row => ids.has(row.id));
        trust.set(key, value);
      }
      return value;
    }
    function includes(states: ReadonlyMap<string, DirectoryState>, kind: "agents" | "workspaces", ref: AgentRef | WorkspaceRef) {
      if (!connected.has(ref.hostId)) return false;
      const state = states.get(ref.hostId);
      const ids = state?.ids;
      if (!ids || ids.has(ref.id)) return true;
      if (!trusted(kind, ref.hostId, ids)) return true;
      // While the directory is failing (a relay that keeps dropping the list), its last list is
      // old. Keep hiding rows it saw disappear (a confirmed archive must not come back), but
      // show rows it never knew: they are newer than its list.
      if (state.status !== "ready") return !state.known?.has(ref.id);
      // Hidden for now, but a stale directory must not hide new rows forever: re-check it.
      reconcileDirectory(ref.hostId, kind, ref.id);
      return false;
    }
    return {
      hasAgent: (ref: AgentRef) => includes(agents, "agents", ref),
      hasWorkspace: (ref: WorkspaceRef) => includes(workspaces, "workspaces", ref),
      workspaceName: (ref: WorkspaceRef) => workspaces.get(ref.hostId)?.names?.get(ref.id),
    };
  }, [hosts, agents, workspaces, sdkAgents, sdkWorkspaces]);
}
