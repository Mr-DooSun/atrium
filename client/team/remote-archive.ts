import { getPaseoClient } from "@getpaseo/plugin/client";
import { hasTeamOwnershipHint, type TeamArchiveTarget } from "../../shared/team/archive-rpc";

/** The plugin's RPC only addresses its own daemon. On other hosts fresh SDK evidence
 * must rule out team-owned sessions/workspaces before ordinary archive is offered.
 * Missing data, empty workspace, pagination loops and failed reads are not permission. */
export async function remoteArchiveIsOrdinary(target: TeamArchiveTarget): Promise<boolean> {
  if (target.kind === "team") return false;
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
      if (!page.pageInfo.hasMore) break;
      cursor = page.pageInfo.nextCursor ?? undefined;
      if (!cursor || cursors.has(cursor)) return false;
      cursors.add(cursor);
    } while (cursor);
    const roots = agents.filter(agent => !agent.archivedAt && (target.kind === "agent" ? agent.id === target.id : agent.workspaceId === target.id));
    if (!roots.length) return false;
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
    if (selected.some(agent => hasTeamOwnershipHint(agent) || (!agent.archivedAt && (agent.status === "running" || agent.status === "initializing" || !!agent.activeTurn || !!agent.pendingPermissions?.length || agent.attentionReason === "permission")))) return false;
    const workspaces = new Set(selected.map(agent => agent.workspaceId));
    if (target.kind === "workspace") workspaces.add(target.id);
    for (const id of workspaces) {
      if (!id) return false;
      const workspace = await client.workspaces.ref(id).refresh();
      if (!workspace || hasTeamOwnershipHint(workspace)) return false;
    }
    return true;
  } catch { return false; }
}
