import { useMemo } from "react";
import { useHosts, type AgentRef, type WorkspaceRef } from "@getpaseo/plugin/client";
import { refreshHostDirectories, useHostAttentionStates, useWorkspaceStates } from "./host-attention-feed";
import type { AgentAttentionState } from "./host-attention";

export const refreshSidebarDirectory = refreshHostDirectories;

/** The SDK supplies refs and row details. Only a complete, host-specific directory can
 * contradict SDK membership. Never infer removals from an unfinished or failed query. */
export function useSidebarDirectory() {
  const hosts = useHosts();
  const online = hosts.filter(host => host.status === "online").map(host => host.serverId);
  const agents = useHostAttentionStates(online);
  const workspaces = useWorkspaceStates(online);
  return useMemo(() => {
    const connected = new Set(hosts.filter(host => host.status === "online").map(host => host.serverId));
    function includes(states: ReadonlyMap<string, AgentAttentionState>, ref: AgentRef | WorkspaceRef) {
      const state = states.get(ref.hostId);
      return connected.has(ref.hostId) && (state?.ids?.has(ref.id) ?? true);
    }
    return {
      hasAgent: (ref: AgentRef) => includes(agents, ref),
      hasWorkspace: (ref: WorkspaceRef) => includes(workspaces, ref),
      workspaceName: (ref: WorkspaceRef) => workspaces.get(ref.hostId)?.names?.get(ref.id),
    };
  }, [hosts, agents, workspaces]);
}
