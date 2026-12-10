import { hasTeamOwnershipHint } from "../shared/team/archive-rpc";
import type { getPaseoClient } from "@getpaseo/plugin/client";

/** Reopen the original workspace before reloading the agent. Reloading alone clears archivedAt
 * but can leave an agent attached to a workspace absent from the sidebar. Never report success
 * if the provider or workspace identity cannot be verified. */
export class WorkspaceRestoreRequired extends Error {}

export async function restoreArchivedSession(client: ReturnType<typeof getPaseoClient>, id: string): Promise<void> {
  const agent = client.agents.ref(id);
  const before = await agent.refresh();
  const workspaceId = agent.workspaceId;
  const cwd = agent.cwd;
  if (!before || hasTeamOwnershipHint(before.agent ?? {}) || !workspaceId || !cwd) throw new Error("Original session workspace is unavailable");
  if (!await client.workspaces.ref(workspaceId).refresh()) {
    // Opening an archived workspace can restore its other archived sessions too. Do not
    // widen a single-session Restore to a whole workspace or reopen a completed team.
    let cursor: string | undefined;
    do {
      const page = await client.agents.list({ filter: { includeArchived: true }, page: { limit: 100, ...(cursor ? { cursor } : {}) } });
      if (page.entries.some(({ agent: other }) => other.id !== id && other.workspaceId === workspaceId)) {
        throw new WorkspaceRestoreRequired();
      }
      cursor = page.pageInfo.hasMore ? page.pageInfo.nextCursor ?? undefined : undefined;
    } while (cursor);
    const reopened = await client.workspaces.open(cwd);
    if (reopened.id !== workspaceId || !await reopened.refresh()) {
      throw new Error("Original session workspace could not be reopened");
    }
  }
  const result = await agent.reload();
  if (!result || agent.workspaceId !== workspaceId || agent.archivedAt) {
    throw new Error("Session was not restored");
  }
}
