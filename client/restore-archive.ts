import { hasTeamOwnershipHint } from "../shared/team/archive-rpc";
import type { getPaseoClient } from "@getpaseo/plugin/client";

/** Reopen the original workspace before reloading the agent. Reloading alone clears archivedAt
 * but can leave an agent attached to a workspace absent from the sidebar. Never report success
 * if the provider or workspace identity cannot be verified. */
export class WorkspaceRestoreRequired extends Error {}
export class TeamRestoreUnavailable extends Error {}

export async function restoreArchivedSession(client: ReturnType<typeof getPaseoClient>, id: string, requireExistingWorkspace = false): Promise<void> {
  const agent = client.agents.ref(id);
  const before = await agent.refresh();
  const workspaceId = agent.workspaceId;
  const cwd = agent.cwd;
  if (!before?.agent || !workspaceId || !cwd) throw new Error("Original session workspace is unavailable");
  if (hasTeamOwnershipHint(before.agent)) throw new TeamRestoreUnavailable();
  const originalWorkspace = await client.workspaces.ref(workspaceId).refresh();
  if (originalWorkspace && hasTeamOwnershipHint(originalWorkspace)) throw new TeamRestoreUnavailable();
  if (!originalWorkspace) {
    // The remote owner ledger is unavailable. Reopening a missing workspace could revive a team.
    if (requireExistingWorkspace) throw new Error("Original session workspace is unavailable");
    // Opening an archived workspace can restore its other archived sessions too. Do not
    // widen a single-session Restore to a whole workspace or reopen a completed team.
    let cursor: string | undefined;
    const cursors = new Set<string>();
    do {
      const page = await client.agents.list({ filter: { includeArchived: true }, page: { limit: 100, ...(cursor ? { cursor } : {}) } });
      if (page.entries.some(({ agent: other }) => other.id !== id && other.workspaceId === workspaceId)) {
        throw new WorkspaceRestoreRequired();
      }
      cursor = page.pageInfo.hasMore ? page.pageInfo.nextCursor ?? undefined : undefined;
      if (page.pageInfo.hasMore && (!cursor || cursors.has(cursor))) throw new WorkspaceRestoreRequired();
      if (cursor) cursors.add(cursor);
    } while (cursor);
    const reopened = await client.workspaces.open(cwd);
    const reopenedWorkspace = reopened.id === workspaceId ? await reopened.refresh() : null;
    if (reopenedWorkspace && hasTeamOwnershipHint(reopenedWorkspace)) throw new TeamRestoreUnavailable();
    if (reopened.id !== workspaceId || !reopenedWorkspace) {
      throw new Error("Original session workspace could not be reopened");
    }
  }
  const result = await agent.reload();
  if (!result || agent.workspaceId !== workspaceId || agent.archivedAt) {
    throw new Error("Session was not restored");
  }
}
