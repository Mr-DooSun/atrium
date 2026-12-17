import { getPaseoClient } from "@getpaseo/plugin/client";
import { hasTeamOwnershipHint, type TeamArchiveTarget } from "../../shared/team/archive-rpc";

/** The plugin's RPC only addresses its own daemon. On other hosts fresh SDK evidence
 * must rule out team-owned sessions/workspaces before ordinary archive is offered.
 * An empty row must still be an empty local project root on the second read. */
export async function checkRemoteArchive(target: TeamArchiveTarget, emptyLocal: boolean): Promise<"ordinary" | "team" | "busy" | "unavailable"> {
  if (target.kind === "team") return "unavailable";
  try {
    const client = getPaseoClient(target.hostId);
    const agents = [];
    let cursor: string | undefined;
    const cursors = new Set<string>();
    do {
      const page = await client.agents.list({
        filter: { includeArchived: true, includeBackground: true, includeInternal: true },
        includeBackground: true, page: { limit: 200, cursor },
      });
      agents.push(...page.entries.map(entry => entry.agent));
      if (page.pageInfo.hasMore === false && !page.pageInfo.nextCursor) break;
      if (page.pageInfo.hasMore !== true) return "unavailable";
      cursor = page.pageInfo.nextCursor ?? undefined;
      if (!cursor || cursors.has(cursor)) return "unavailable";
      cursors.add(cursor);
    } while (cursor);
    const roots = agents.filter(agent => !agent.archivedAt && (target.kind === "agent" ? agent.id === target.id : agent.workspaceId === target.id));
    if (emptyLocal) {
      if (target.kind !== "workspace" || roots.length) return "unavailable";
      // Archived team sessions still carry ownership evidence even when no session row is visible.
      if (agents.some(agent => agent.workspaceId === target.id && hasTeamOwnershipHint(agent))) return "team";
      const workspace = await client.workspaces.ref(target.id).refresh();
      if (!workspace || workspace.id !== target.id || !workspace.metadata || workspace.archivingAt ||
          workspace.background || workspace.internal || !workspace.projectRootPath ||
          workspace.projectRootPath !== workspace.workspaceDirectory ||
          !["local_checkout", "directory"].includes(workspace.workspaceKind) ||
          workspace.project?.checkout?.isPaseoOwnedWorktree || workspace.gitRuntime?.isPaseoOwnedWorktree) return "unavailable";
      if (hasTeamOwnershipHint(workspace)) return "team";
      if (workspace.status === "running" || workspace.status === "needs_input") return "busy";
      return ["done", "attention", "failed"].includes(workspace.status) ? "ordinary" : "unavailable";
    }
    if (!roots.length) return "unavailable";
    const affected = new Set(roots.map(agent => agent.id));
    // Real parent links, not the sidebar's presentation tree.
    for (let changed = true; changed;) {
      changed = false;
      for (const agent of agents) {
        const parent = (agent as typeof agent & { parentAgentId?: string }).parentAgentId ?? agent.labels?.["paseo.parent-agent-id"];
        if (parent && affected.has(parent) && !affected.has(agent.id)) {
          affected.add(agent.id); changed = true;
        }
      }
    }
    const selected = agents.filter(agent => affected.has(agent.id));
    if (selected.some(hasTeamOwnershipHint)) return "team";
    if (selected.some(agent => !agent.archivedAt && (agent.status === "running" || agent.status === "initializing" || !!agent.activeTurn || !!agent.pendingPermissions?.length || agent.attentionReason === "permission"))) return "busy";
    const workspaces = new Set(selected.map(agent => agent.workspaceId));
    if (target.kind === "workspace") workspaces.add(target.id);
    for (const id of workspaces) {
      if (!id) return "unavailable";
      const workspace = await client.workspaces.ref(id).refresh();
      if (!workspace || workspace.id !== id) return "unavailable";
      if (hasTeamOwnershipHint(workspace)) return "team";
    }
    return "ordinary";
  } catch { return "unavailable"; }
}
