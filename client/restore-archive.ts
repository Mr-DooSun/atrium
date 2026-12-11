import { hasTeamOwnershipHint } from "../shared/team/archive-rpc";
import { CHAT_DIR_NAME } from "../shared/chat/folder";
import type { getPaseoClient } from "@getpaseo/plugin/client";

/** The public SDK can reload an archived agent but cannot restore a workspace by its ID.
 * When the original workspace is archived too, reopening by cwd is accepted only on this host,
 * outside the General chat folder (there it yields a different workspace), when the session is
 * alone in that workspace, and only if the reopened workspace has the original ID. Otherwise
 * the user is directed to native Paseo History. */
export class WorkspaceRestoreRequired extends Error {}
export class TeamRestoreUnavailable extends Error {}

export async function restoreArchivedSession(client: ReturnType<typeof getPaseoClient>, id: string, requireExistingWorkspace = false): Promise<void> {
  const agent = client.agents.ref(id);
  const before = await agent.refresh();
  const workspaceId = agent.workspaceId;
  const cwd = agent.cwd;
  if (!before?.agent || before.agent.id !== id || !workspaceId) throw new Error("Original session workspace is unavailable");
  if (hasTeamOwnershipHint(before.agent)) throw new TeamRestoreUnavailable();
  const originalWorkspace = await client.workspaces.ref(workspaceId).refresh();
  if (originalWorkspace && originalWorkspace.id !== workspaceId) throw new WorkspaceRestoreRequired();
  if (originalWorkspace && hasTeamOwnershipHint(originalWorkspace)) throw new TeamRestoreUnavailable();
  if (!originalWorkspace) {
    // Another host's owner ledger is unavailable, and the chat folder never reopens to the same ID.
    if (requireExistingWorkspace || !cwd || cwd.split(/[\\/]+/).includes(CHAT_DIR_NAME)) throw new WorkspaceRestoreRequired();
    // Opening an archived workspace can restore its other archived sessions too. Do not widen a
    // single-session Restore to a whole workspace or reopen a completed team.
    let cursor: string | undefined;
    const cursors = new Set<string>();
    do {
      const page = await client.agents.list({ filter: { includeArchived: true }, page: { limit: 100, ...(cursor ? { cursor } : {}) } });
      if (page.entries.some(({ agent: other }) => other.id !== id && other.workspaceId === workspaceId)) throw new WorkspaceRestoreRequired();
      cursor = page.pageInfo.hasMore ? page.pageInfo.nextCursor ?? undefined : undefined;
      if (page.pageInfo.hasMore && (!cursor || cursors.has(cursor))) throw new WorkspaceRestoreRequired();
      if (cursor) cursors.add(cursor);
    } while (cursor);
    const reopened = await client.workspaces.open(cwd);
    const reopenedWorkspace = reopened.id === workspaceId ? await reopened.refresh() : null;
    if (reopenedWorkspace && hasTeamOwnershipHint(reopenedWorkspace)) throw new TeamRestoreUnavailable();
    if (!reopenedWorkspace) throw new WorkspaceRestoreRequired();
  }
  const result = await agent.reload();
  if (!result || result.agent.id !== id || agent.workspaceId !== workspaceId || agent.archivedAt) {
    throw new Error("Session was not restored");
  }
}
