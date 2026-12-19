import { useMemo } from "react";
import { useHosts, type AgentRef, type WorkspaceRef } from "@getpaseo/plugin/client";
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
  return useMemo(() => {
    const connected = new Set(hosts.filter(host => host.status === "online").map(host => host.serverId));
    function includes(states: ReadonlyMap<string, DirectoryState>, kind: "agents" | "workspaces", ref: AgentRef | WorkspaceRef) {
      if (!connected.has(ref.hostId)) return false;
      const state = states.get(ref.hostId);
      const ids = state?.ids;
      if (!ids || ids.has(ref.id)) return true;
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
  }, [hosts, agents, workspaces]);
}
