import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { cloneTeam, createTeam, getTeam, listTeams, saveTeamDraft, teamSnapshots, type TeamGetResult, type TeamListResult, type TeamMutationResult, type TeamRpcErrorCode } from "../../shared/team/rpc";
import { ownHostId } from "../core/host-id";
import { createTeamStore, teamStorePath, TeamStoreError } from "./store";

/** Resolve the serving daemon, never trust a caller-provided host or filesystem path. */
export async function teamStoreFor(context: PluginHandlerContext, expectedHostId?: string) {
  const hostId = await ownHostId(context?.paseo);
  if (!hostId) throw new TeamStoreError("host-unavailable");
  if (expectedHostId !== undefined && hostId !== expectedHostId) throw new TeamStoreError("host-mismatch");
  const home = process.env.PASEO_HOME;
  if (!home) throw new TeamStoreError("storage-unavailable");
  return createTeamStore(teamStorePath(home, hostId), hostId);
}

/** A location must exist on the serving daemon and the selected workspace must belong to the exact project. */
export async function validateTeamScope(context: PluginHandlerContext, projectId: string, workspaceId: string | null): Promise<void> {
  const { paseo } = context;
  try {
    const { projects } = await paseo.projects.list();
    if (!projects.some(project => project.projectId === projectId)) throw new TeamStoreError("project-missing");
    if (workspaceId === null) return;
    const workspace = await paseo.workspaces.ref(workspaceId).refresh();
    if (!workspace || workspace.id !== workspaceId || workspace.archivingAt || workspace.background || workspace.internal || ("archivedAt" in workspace && workspace.archivedAt != null)) {
      throw new TeamStoreError("workspace-missing");
    }
    if (workspace.projectId !== projectId) throw new TeamStoreError("workspace-project-mismatch");
  } catch (error) {
    if (error instanceof TeamStoreError) throw error;
    throw new TeamStoreError("scope-unavailable");
  }
}

function failure(error: unknown): { status: "error"; code: TeamRpcErrorCode } {
  // Raw SDK and filesystem errors may contain local paths or input data. Never return them.
  return { status: "error", code: error instanceof TeamStoreError ? error.code : "invalid-team" };
}

export function registerTeam(server: PluginServerContext) {
  server.handle(listTeams, async ({ hostId }, context): Promise<TeamListResult> => {
    try { return { status: "ready", collection: await (await teamStoreFor(context, hostId)).list() }; }
    catch (error) { return failure(error); }
  });
  server.handle(getTeam, async ({ hostId, id }, context): Promise<TeamGetResult> => {
    try {
      const team = await (await teamStoreFor(context, hostId)).get(id);
      return team ? { status: "ready", team } : { status: "not-found" };
    } catch (error) { return failure(error); }
  });
  server.handle(createTeam, async ({ hostId, ...input }, context) => {
    try {
      const store = await teamStoreFor(context, hostId);
      await validateTeamScope(context, input.projectId, input.workspaceId);
      return await store.create(input);
    } catch (error) { return failure(error); }
  });
  server.handle(cloneTeam, async ({ hostId, ...input }, context) => {
    try {
      const store = await teamStoreFor(context, hostId);
      await validateTeamScope(context, input.projectId, input.workspaceId);
      return await store.clone(input);
    } catch (error) { return failure(error); }
  });
  server.handle(saveTeamDraft, async ({ hostId, id, expectedRevision, composition }, context): Promise<TeamMutationResult> => {
    try {
      const store = await teamStoreFor(context, hostId);
      const current = await store.get(id);
      if (!current) return { status: "not-found" };
      if (current.revision !== expectedRevision) return { status: "conflict", team: current };
      if (current.status !== "draft") throw new TeamStoreError("not-draft");
      await validateTeamScope(context, current.projectId, current.workspaceId);
      return await store.saveDraft(id, expectedRevision, composition);
    } catch (error) { return failure(error); }
  });
  server.handle(teamSnapshots, ({ hostId }, context) => {
    const { signal, push } = context;
    // Return synchronously: Paseo keeps the subscription open until its signal aborts.
    void (async () => {
      try {
        const store = await teamStoreFor(context, hostId);
        await store.subscribe(collection => {
          if (!signal.aborted) void push({ status: "ready", collection }).catch(() => {});
        }, signal);
      } catch (error) {
        if (!signal.aborted) void push(failure(error)).catch(() => {});
      }
    })();
  });
}
