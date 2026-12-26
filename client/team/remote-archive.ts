import { agentFamily } from "../../shared/agent-family";
import { hasRunningBackgroundWork } from "../../shared/background-work";
import { getPaseoClient } from "@getpaseo/plugin/client";
import { hasTeamOwnershipHint, type TeamArchiveTarget } from "../../shared/team/archive-rpc";

/**
 * What a fresh read of another host says about archiving there.
 * - "ordinary": nothing team-owned; plain archive.
 * - "team": team-owned but idle. Used only when that host's own Atrium is not reachable here (with
 *   it, useArchive plans through it and can close the team); plain archive is still safe because
 *   that host's team server records a session archived from outside as archived. The dialog says so.
 * - "busy": something is running, in the background too, or waiting for permission; never archived from here.
 * - "unavailable": missing data, failed or looping reads; never permission.
 */
export type RemoteArchivePlan = { kind: "ordinary" | "team"; family: string };
export type RemoteArchiveCheck = RemoteArchivePlan | "busy" | "unavailable";

type RemoteClient = ReturnType<typeof getPaseoClient>;
type RemoteAgent = Awaited<ReturnType<RemoteClient["agents"]["list"]>>["entries"][number]["agent"];

async function listAllAgents(client: RemoteClient): Promise<RemoteAgent[] | null> {
  const agents: RemoteAgent[] = [];
  let cursor: string | undefined;
  const cursors = new Set<string>();
  const ids = new Set<string>();
  do {
    const page = await client.agents.list({
      filter: { includeArchived: true, includeBackground: true, includeInternal: true },
      includeBackground: true, page: { limit: 200, cursor },
    });
    for (const { agent } of page.entries) {
      if (!agent.id || ids.has(agent.id)) return null;
      ids.add(agent.id);
      agents.push(agent);
    }
    if (page.pageInfo.hasMore === false && !page.pageInfo.nextCursor) break;
    if (page.pageInfo.hasMore !== true) return null;
    cursor = page.pageInfo.nextCursor ?? undefined;
    if (!cursor || cursors.has(cursor)) return null;
    cursors.add(cursor);
  } while (cursor);
  return agents;
}

const busyAgent = (agent: RemoteAgent) => !agent.archivedAt && (agent.status === "running" || agent.status === "initializing" ||
  !!agent.activeTurn || !!agent.pendingPermissions?.length || agent.attentionReason === "permission" || hasRunningBackgroundWork(agent));

/** An empty local project root must still be one on the second read. */
export async function checkRemoteArchive(target: TeamArchiveTarget, emptyLocal: boolean, rootId?: string): Promise<RemoteArchiveCheck> {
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
      return { kind: team ? "team" : "ordinary", family: "[]" };
    }
    if (!roots.length) return "unavailable";
    // A workspace row with one root is permission for that family only. An unrelated
    // idle session may have opened in the same workspace since the sidebar rendered.
    if (target.kind === "workspace" && !roots.some(agent => agent.id === rootId)) return "unavailable";
    const family = agentFamily([rootId ?? target.id], agents, target.hostId);
    if (family.collision) return "unavailable";
    const selected = family.members.filter(agent => !agent.archivedAt);
    const affected = new Set(selected.map(agent => agent.id));
    if (roots.some(agent => !affected.has(agent.id))) return "unavailable";
    if (selected.some(busyAgent)) return "busy";
    let team = selected.some(hasTeamOwnershipHint);
    const workspaces = new Set(selected.map(agent => agent.workspaceId));
    if (target.kind === "workspace") workspaces.add(target.id);
    for (const id of workspaces) {
      if (!id) return "unavailable";
      const workspace = await client.workspaces.ref(id).refresh();
      if (!workspace || workspace.id !== id || workspace.archivingAt) return "unavailable";
      if (target.kind === "workspace" && id === target.id &&
          (workspace.status === "running" || workspace.status === "needs_input")) return "busy";
      team ||= hasTeamOwnershipHint(workspace);
    }
    // Include placement because a newly moved child can change which checkouts are emptied.
    const placement = selected.map(agent => JSON.stringify([agent.id, agent.workspaceId])).sort();
    return { kind: team ? "team" : "ordinary", family: JSON.stringify(placement) };
  } catch { return "unavailable"; }
}

/** Why an empty worktree on another host cannot be archived from here, if it cannot. */
export type RemoteWorktreeCheck = RemoteArchivePlan | "busy" | "unavailable" | "changes";

/**
 * A worktree with no session on a host without a reachable Atrium. Paseo removes the working
 * folder, and nothing on that host can show what would be lost, so only a worktree Paseo reports
 * clean and fully pushed qualifies; anything unknown counts as changed. Team checkouts belong to
 * the team's lifecycle and are never archived this way.
 */
export async function checkRemoteEmptyWorktree(hostId: string, id: string): Promise<RemoteWorktreeCheck> {
  try {
    const client = getPaseoClient(hostId);
    const agents = await listAllAgents(client);
    if (!agents || agents.some(agent => agent.workspaceId === id && !agent.archivedAt)) return "unavailable";
    if (agents.some(agent => agent.workspaceId === id && hasTeamOwnershipHint(agent))) return "unavailable";
    const workspace = await client.workspaces.ref(id).refresh();
    if (!workspace || workspace.id !== id || workspace.archivingAt || workspace.background || workspace.internal ||
        workspace.workspaceKind !== "worktree" || hasTeamOwnershipHint(workspace)) return "unavailable";
    if (workspace.status === "running" || workspace.status === "needs_input") return "busy";
    if (!["done", "attention", "failed"].includes(workspace.status)) return "unavailable";
    if (!worktreeIsClean(workspace.gitRuntime)) return "changes";
    return { kind: "ordinary", family: "[]" };
  } catch { return "unavailable"; }
}

type GitRuntime = { isDirty?: boolean | null; aheadOfOrigin?: number | null; aheadBehind?: { ahead: number } | null } | null | undefined;

/** Clean and nothing that exists only in this checkout. Missing facts are never read as clean. */
export function worktreeIsClean(git: GitRuntime): boolean {
  if (!git || git.isDirty !== false) return false;
  // With an upstream, unpushed commits are ahead of origin. Without one, every commit ahead of the
  // base branch lives only here.
  if (git.aheadOfOrigin != null) return git.aheadOfOrigin === 0;
  return git.aheadBehind != null && git.aheadBehind.ahead === 0;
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
    if (!workspace || workspace.id !== id || workspace.archivingAt || workspace.internal || workspace.background) return false;
    // An idle team session can be archived remotely. Its managed checkout belongs to the
    // team lifecycle and cannot be removed as a side effect of ordinary cleanup.
    if (hasTeamOwnershipHint(workspace) || (workspace.workspaceKind === "worktree" &&
        agents.some(agent => agent.workspaceId === id && hasTeamOwnershipHint(agent)))) return false;
    return ["done", "attention", "failed"].includes(workspace.status);
  } catch { return false; }
}

/** The session IDs a remote plan was confirmed for (see checkRemoteArchive's family). */
export function remotePlanIds(plan: RemoteArchivePlan): Set<string> {
  try {
    return new Set((JSON.parse(plan.family) as string[]).map(entry => (JSON.parse(entry) as [string, unknown])[0]));
  } catch { return new Set(); }
}

/**
 * Paseo 0.20.2 archives a sub-session with its parent only when both share a workspace and the
 * child has no open tab; any other child is detached and left running as a stray top-level row.
 * Archive the confirmed sub-sessions leaf first, before the root, so the result matches the
 * dialog. Sessions that joined the family after it was confirmed, or started working since, are
 * left alone. Returns how many confirmed sub-sessions could not be archived.
 */
export async function archiveDescendants(hostId: string, rootId: string, approved: ReadonlySet<string>): Promise<number> {
  const client = getPaseoClient(hostId);
  const agents = await listAllAgents(client);
  if (!agents) throw new Error("unavailable");
  const family = agentFamily([rootId], agents, hostId);
  if (family.collision) throw new Error("unavailable");
  let failed = 0;
  for (const agent of family.members) {
    if (agent.id === rootId || !approved.has(agent.id) || agent.archivedAt) continue;
    if (busyAgent(agent)) { failed++; continue; }
    try { await client.agents.ref(agent.id).archive(); } catch { failed++; }
  }
  return failed;
}
