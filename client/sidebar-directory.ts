import { useMemo } from "react";
import { useHosts, type AgentRef, type WorkspaceRef } from "@getpaseo/plugin/client";
import { reconcileDirectory, refreshHostDirectories, useHostAttentionStates, useWorkspaceStates } from "./host-attention-feed";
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
    function includes(states: ReadonlyMap<string, AgentAttentionState>, kind: "agents" | "workspaces", ref: AgentRef | WorkspaceRef) {
      if (!connected.has(ref.hostId)) return false;
      const ids = states.get(ref.hostId)?.ids;
      if (!ids || ids.has(ref.id)) return true;
      // Hidden for now, but a stale directory must not hide new rows forever: re-check it.
      reconcileDirectory(ref.hostId, kind, ref.id);
      return false;
    }
    return {
      hasAgent: (ref: AgentRef) => includes(agents, "agents", ref),
      hasWorkspace: (ref: WorkspaceRef) => includes(workspaces, "workspaces", ref),
      workspaceName: (ref: WorkspaceRef) => workspaces.get(ref.hostId)?.names?.get(ref.id),
    };
  }, [hosts, agents, workspaces]);
}
