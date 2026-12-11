import { hasTeamOwnershipHint } from "../shared/team/archive-rpc";
import type { getPaseoClient } from "@getpaseo/plugin/client";

/** The public SDK can reload an archived agent but cannot restore a workspace by its ID.
 * Opening by cwd instead can create or choose a different workspace, even at the same path.
 * Require the original workspace before reloading, or direct the user to native Paseo History. */
export class WorkspaceRestoreRequired extends Error {}
export class TeamRestoreUnavailable extends Error {}

export async function restoreArchivedSession(client: ReturnType<typeof getPaseoClient>, id: string): Promise<void> {
  const agent = client.agents.ref(id);
  const before = await agent.refresh();
  const workspaceId = agent.workspaceId;
  if (!before?.agent || before.agent.id !== id || !workspaceId) throw new Error("Original session workspace is unavailable");
  if (hasTeamOwnershipHint(before.agent)) throw new TeamRestoreUnavailable();
  const originalWorkspace = await client.workspaces.ref(workspaceId).refresh();
  if (!originalWorkspace || originalWorkspace.id !== workspaceId) throw new WorkspaceRestoreRequired();
  if (hasTeamOwnershipHint(originalWorkspace)) throw new TeamRestoreUnavailable();
  const result = await agent.reload();
  if (!result || result.agent.id !== id || agent.workspaceId !== workspaceId || agent.archivedAt) {
    throw new Error("Session was not restored");
  }
}
