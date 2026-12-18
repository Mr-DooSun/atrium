import { getPaseoClient } from "@getpaseo/plugin/client";
import { hasTeamOwnershipHint, type TeamArchiveTarget } from "../../shared/team/archive-rpc";

/**
 * What a fresh read of another host says about archiving there.
 * - "ordinary": nothing team-owned; plain archive.
 * - "team": team-owned but idle. This plugin's RPC only reaches its own daemon, so the team on
 *   that host cannot close the team for us; plain archive is still safe because that host's team
 *   server records a session archived from outside as archived. The dialog says so.
 * - "busy": something is running or waiting for permission; never archived from here.
 * - "unavailable": missing data, failed or looping reads; never permission.
 */
export type RemoteArchiveCheck = "ordinary" | "team" | "busy" | "unavailable";

type RemoteClient = ReturnType<typeof getPaseoClient>;
type RemoteAgent = Awaited<ReturnType<RemoteClient["agents"]["list"]>>["entries"][number]["agent"];

async function listAllAgents(client: RemoteClient): Promise<RemoteAgent[] | null> {
  const agents: RemoteAgent[] = [];
  let cursor: string | undefined;
  const cursors = new Set<string>();
  do {
    const page = await client.agents.list({
      filter: { includeArchived: true, includeBackground: true, includeInternal: true },
      includeBackground: true, page: { limit: 200, cursor },
    });
    agents.push(...page.entries.map(entry => entry.agent));
    if (page.pageInfo.hasMore === false && !page.pageInfo.nextCursor) break;
    if (page.pageInfo.hasMore !== true) return null;
    cursor = page.pageInfo.nextCursor ?? undefined;
    if (!cursor || cursors.has(cursor)) return null;
    cursors.add(cursor);
  } while (cursor);
  return agents;
}

const busyAgent = (agent: RemoteAgent) => !agent.archivedAt && (agent.status === "running" || agent.status === "initializing" ||
  !!agent.activeTurn || !!agent.pendingPermissions?.length || agent.attentionReason === "permission");

/** An empty local project root must still be one on the second read. */
export async function checkRemoteArchive(target: TeamArchiveTarget, emptyLocal: boolean): Promise<RemoteArchiveCheck> {
  if (target.kind === "team") return "unavailable";
  try {
    const client = getPaseoClient(target.hostId);
    const agents = await listAllAgents(client);
    if (!agents) return "unavailable";
    const roots = agents.filter(agent => !agent.archivedAt && (target.kind === "agent" ? agent.id === target.id : agent.workspaceId === target.id));
    if (emptyLocal) {
      if (target.kind !== "workspace" || roots.length) return "unavailable";
      // Archived team sessions still carry ownership evidence even when no session row is visible.
      let team = agents.some(agent => agent.workspaceId === target.id && hasTeamOwnershipHint(agent));
      const workspace = await client.workspaces.ref(target.id).refresh();
      if (!workspace || workspace.id !== target.id || !workspace.metadata || workspace.archivingAt ||
          workspace.background || workspace.internal || !workspace.projectRootPath ||
          workspace.projectRootPath !== workspace.workspaceDirectory ||
          !["local_checkout", "directory"].includes(workspace.workspaceKind) ||
          workspace.project?.checkout?.isPaseoOwnedWorktree || workspace.gitRuntime?.isPaseoOwnedWorktree) return "unavailable";
      team ||= hasTeamOwnershipHint(workspace);
      if (workspace.status === "running" || workspace.status === "needs_input") return "busy";
      if (!["done", "attention", "failed"].includes(workspace.status)) return "unavailable";
      return team ? "team" : "ordinary";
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
    if (selected.some(busyAgent)) return "busy";
    let team = selected.some(hasTeamOwnershipHint);
    const workspaces = new Set(selected.map(agent => agent.workspaceId));
    if (target.kind === "workspace") workspaces.add(target.id);
    for (const id of workspaces) {
      if (!id) return "unavailable";
      const workspace = await client.workspaces.ref(id).refresh();
      if (!workspace || workspace.id !== id) return "unavailable";
      team ||= hasTeamOwnershipHint(workspace);
    }
    return team ? "team" : "ordinary";
  } catch { return "unavailable"; }
}

/**
 * A workspace another host's archive left with no live session. Archived along so it does not
 * stay behind as an empty row (on mobile Paseo lists it as a ghost session).
 */
export async function checkRemoteEmptied(hostId: string, id: string): Promise<boolean> {
  try {
    const client = getPaseoClient(hostId);
    const agents = await listAllAgents(client);
    if (!agents || agents.some(agent => agent.workspaceId === id && !agent.archivedAt)) return false;
    const workspace = await client.workspaces.ref(id).refresh();
    if (!workspace || workspace.id !== id || workspace.archivingAt || workspace.internal) return false;
    return workspace.status !== "running" && workspace.status !== "needs_input";
  } catch { return false; }
}
