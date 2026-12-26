import { agentFamily } from "../shared/agent-family";
import { hasRunningBackgroundWork } from "../shared/background-work";
import { hasTeamOwnershipHint } from "../shared/team/archive-rpc";
import { createTeamStore, teamStorePath } from "./team/store";
import { plannedAgentId, plannedTeamWorkspaceId, plannedWorktreeWorkspaceId } from "./team/sessions";
import type { TeamRecord } from "../shared/team/model";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { readdir } from "node:fs/promises";
import { z } from "zod";
import {
  agentDeleteInputSchema, projectDeleteInputSchema, deleteIdSchema,
  type DeleteErrorCode, type DeleteOutput,
} from "../shared/delete-rpc.ts";
import { ownHostId } from "./core/host-id.ts";
import { paseoHomeArgs } from "./core/paseo-bin.ts";
import { checkWorktreeDirty } from "./core/worktree.ts";
import { pruneDeletedProject } from "./project-order";
import { isGeneralWorkspace } from "../shared/chat/folder";
import { archiveProjectlessWorkspace, paseoCli, projectlessWorkspaces, verifySessions, withCliSessions, type SdkAgent } from "./cli-sessions.ts";

export type DeleteAgentRecord = {
  id: string;
  status: string;
  labels?: Record<string, string>;
  parentAgentId?: string | null;
  workspaceId?: string | null;
  archivedAt?: string | null;
  metadata?: unknown;
  pendingPermissions?: readonly unknown[];
  activeTurn?: unknown;
  attentionReason?: string | null;
  backgroundWork?: { count?: number; runningCount?: number } | null;
};

class DeleteRefusal extends Error {
  constructor(readonly code: DeleteErrorCode, message: string) { super(message); }
}
function refuse(code: DeleteErrorCode, detail: string): never {
  throw new DeleteRefusal(code, detail);
}

/** Leaf-first local descendants. Mutations also check the daemon's cascade scope. */
export function collectDescendants<T extends DeleteAgentRecord>(rootId: string, agents: readonly T[], hostId?: string): T[] {
  return agentFamily([rootId], agents, hostId).members;
}

function deleteFamily(hostId: string, roots: string[], agents: readonly DeleteAgentRecord[]) {
  const family = agentFamily(roots, agents, hostId);
  if (family.collision) refuse("cli-failed", "A session on another host has the same parent ID. Deletion was blocked.");
  return family.members;
}

/**
 * Settled statuses: idle, closed, and error (a turn that ended in failure, e.g. a failed API
 * call). The sidebar offers delete for a failed session, and team archive already treats error
 * as settled. Callers still check activeTurn and pending permissions. Unknown statuses fail closed.
 */
export function isDeleteIdle(status: string): boolean {
  return status === "idle" || status === "closed" || status === "error";
}

function checkAgents(agents: readonly DeleteAgentRecord[]): void {
  for (const agent of agents) {
    if (!deleteIdSchema.safeParse(agent.id).success) refuse("cli-failed", "Paseo returned an invalid session ID.");
    if (!isDeleteIdle(agent.status) || agent.activeTurn || agent.pendingPermissions?.length || agent.attentionReason === "permission" || hasRunningBackgroundWork(agent)) refuse("agent-running", "A session is not idle.");
  }
}

type Paseo = PluginHandlerContext["paseo"];
async function recordedTeams(paseo: Paseo): Promise<TeamRecord[]> {
  const host = await ownHostId(paseo);
  const home = process.env.PASEO_HOME;
  if (!host || !home) refuse("cli-failed", "Team ownership could not be verified.");
  return (await createTeamStore(teamStorePath(home, host), host).list()).teams;
}
function teamSessions(team: TeamRecord) {
  return [team.planner, team.leader, ...team.previousLeaders, ...team.members].filter(session => session !== null);
}
function teamWorkspaceProtected(team: TeamRecord, id: string): boolean {
  return (team.workspaceOwnership === "dedicated" && (team.workspaceId === id || plannedTeamWorkspaceId(team.hostId, team.id) === id)) ||
    team.worktrees.some(w => w.status !== "deleted" && (w.workspaceId === id || plannedWorktreeWorkspaceId(team.hostId, team.id, w.id) === id)) ||
    (!["closed", "cancelled"].includes(team.status) && (team.workspaceId === id || teamSessions(team).some(s => s.workspaceId === id)));
}
async function checkTeamDelete(paseo: Paseo, targets: readonly DeleteAgentRecord[]) {
  const teams = await recordedTeams(paseo);
  if (targets.some(a => hasTeamOwnershipHint(a) || teams.some(t => teamSessions(t).some(s => s.agentId === a.id || plannedAgentId(t.hostId, t.id, s.id) === a.id))))
    refuse("cli-failed", "Team sessions must be managed through their team.");
}


/** Every session on this daemon. Those with no project are unverified until read (see cli-sessions). */
async function listAgents(paseo: Paseo): Promise<SdkAgent[]> {
  // The SDK returns exact workspace IDs, unabridged fields and internal agents, but leaves out
  // sessions in a workspace with no project; the CLI adds those (never internal ones).
  const agents = new Map<string, SdkAgent>();
  const cursors = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await paseo.agents.list({
      filter: { includeArchived: true, includeBackground: true, includeInternal: true },
      includeBackground: true,
      page: { limit: 200, cursor },
    });
    for (const { agent } of page.entries) {
      if (agents.has(agent.id)) refuse("cli-failed", "Paseo repeated an agent across pages.");
      agents.set(agent.id, agent);
    }
    cursor = page.pageInfo.nextCursor ?? undefined;
    if (page.pageInfo.hasMore && !cursor) refuse("cli-failed", "Paseo returned an incomplete agent page.");
    if (cursor && cursors.has(cursor)) refuse("cli-failed", "Paseo repeated an agent page.");
    if (cursor) cursors.add(cursor);
  } while (cursor);
  return withCliSessions(paseo, [...agents.values()]);
}

/** The session and its descendants as they are now, each on its full state. */
async function readFamily(paseo: Paseo, hostId: string, agentId: string) {
  const all = await listAgents(paseo);
  const ids = deleteFamily(hostId, [agentId], all).map((agent) => agent.id);
  return deleteFamily(hostId, [agentId], await verifySessions(paseo, all, ids));
}

/** Active workspaces: every one, or one project's (exact ID) when given. */
async function listWorkspaces(paseo: Paseo, projectId?: string) {
  // CLI workspace ls only returns the project display name, which need not be unique.
  // The SDK's exact project ID matches the daemon's project removal scope.
  const cursors = new Set<string>();
  let cursor: string | undefined;
  const workspaces = [];
  const ids = new Set<string>();
  do {
    const page = await paseo.workspaces.list({
      filter: { ...(projectId ? { projectId } : {}), includeBackground: true, includeInternal: true },
      includeBackground: true,
      page: { limit: 200, cursor },
    });
    for (const workspace of page.entries) {
      if (projectId && workspace.projectId !== projectId) refuse("cli-failed", "Paseo returned an unrelated workspace.");
      if (!deleteIdSchema.safeParse(workspace.id).success || ids.has(workspace.id)) {
        refuse("cli-failed", "Paseo returned an invalid or repeated workspace.");
      }
      ids.add(workspace.id);
      workspaces.push(workspace);
    }
    cursor = page.pageInfo.nextCursor ?? undefined;
    if (page.pageInfo.hasMore && !cursor) refuse("cli-failed", "Paseo returned an incomplete workspace page.");
    if (cursor && cursors.has(cursor)) refuse("cli-failed", "Paseo repeated a workspace page.");
    if (cursor) cursors.add(cursor);
  } while (cursor);
  return workspaces;
}

const agentInspectSchema = z.object({ Id: deleteIdSchema, Status: z.string() });
const agentDeletedSchema = z.object({ deletedCount: z.number().int(), agentIds: z.array(deleteIdSchema) });
const projectDeletedSchema = z.object({ projectId: deleteIdSchema, removedWorkspaceIds: z.array(deleteIdSchema) });
const cliProjectSchema = z.array(z.object({ projectId: deleteIdSchema, path: z.string().min(1).optional() }));
const cliWorkspacesSchema = z.array(z.object({ workspaceId: deleteIdSchema, cwd: z.string().min(1) }));

async function cliRunner() {
  // Do not guess a default daemon for an irreversible operation.
  if (!paseoHomeArgs().length) refuse("cli-failed", "The plugin daemon home is unknown.");
  return <T>(schema: z.ZodType<T>, ...args: string[]): Promise<T> =>
    paseoCli(schema, ...args).catch((error: unknown) => refuse("cli-failed", error instanceof Error ? error.message : "A Paseo CLI command failed."));
}

// Serialize plugin deletions, including overlapping project/descendant requests. Do not queue a
// duplicate: its target may be gone by the time it executes.
let deleting = false;

async function guardedDelete(
  hostId: string,
  context: PluginHandlerContext | undefined,
  action: (paseo: Paseo) => Promise<string[] | { deleted: string[]; keptWorkspaces: number }>,
): Promise<DeleteOutput> {
  try {
    if (await ownHostId(context?.paseo) !== hostId || !context?.paseo) {
      refuse("other-host", "Delete is only available on the session's own host.");
    }
    if (deleting) refuse("in-flight", "Another delete is already in progress.");
    deleting = true;
    try {
      const done = await action(context.paseo);
      return Array.isArray(done) ? { ok: true, deleted: done } : { ok: true, ...done };
    } finally {
      deleting = false;
    }
  } catch (error) {
    if (error instanceof DeleteRefusal) return { ok: false, code: error.code, detail: error.message };
    return { ok: false, code: "cli-failed", detail: "Paseo could not verify or complete the delete." };
  }
}

export async function handleAgentDelete(input: z.infer<typeof agentDeleteInputSchema>, context?: PluginHandlerContext): Promise<DeleteOutput> {
  const { agentId, hostId } = agentDeleteInputSchema.parse(input);
  return guardedDelete(hostId, context, async (paseo) => {
    const cli = await cliRunner();
    const targets = await readFamily(paseo, hostId, agentId);
    if (!targets.length) refuse("not-found", "Session not found.");
    checkAgents(targets);
    await checkTeamDelete(paseo, targets);
    // Inspect every target BEFORE the first delete, rejecting CLI prefix matches.
    // Paseo's hard-delete removes its snapshot/timeline, not the checkout or other files.
    const inspect = async (id: string) => {
      const agent = await cli(agentInspectSchema, "inspect", id);
      if (agent.Id !== id) refuse("not-found", "Session not found.");
      if (!isDeleteIdle(agent.Status)) refuse("agent-running", "A session is not idle.");
    };
    for (const target of targets) await inspect(target.id);
    const deleted: string[] = [];
    for (const target of targets) {
      // The CLI itself may interrupt an agent. Revalidate immediately and check for newly
      // created descendants before each destructive command, not only once for the parent.
      const remaining = await readFamily(paseo, hostId, agentId);
      checkAgents(remaining);
      await checkTeamDelete(paseo, remaining);
      const expected = new Set(targets.map((agent) => agent.id).filter((id) => !deleted.includes(id)));
      if (remaining.length !== expected.size || remaining.some((agent) => !expected.has(agent.id))) {
        refuse("cli-failed", "The session tree changed during deletion.");
      }
      await inspect(target.id);
      const result = await cli(agentDeletedSchema, "delete", target.id);
      if (result.deletedCount !== 1 || result.agentIds.length !== 1 || result.agentIds[0] !== target.id) {
        refuse("cli-failed", "Paseo did not confirm session deletion.");
      }
      deleted.push(target.id);
    }
    // Some daemon versions acknowledge agent_deleted even if persistence failed.
    const after = await listAgents(paseo);
    const remaining = new Set(after.map((agent) => agent.id));
    if (deleted.some((id) => remaining.has(id))) refuse("cli-failed", "A deleted session is still present.");
    // The delete is done: from here nothing may turn it into an error (or invite a retry).
    const keptWorkspaces = await archiveEmptiedWorkspaces(paseo, targets, after);
    return { deleted, keptWorkspaces };
  });
}

/** True for a folder with no entries, or none at all. Anything unreadable counts as not empty. */
async function isEmptyFolder(path: string): Promise<boolean> {
  return readdir(path).then((entries) => entries.length === 0, (error: NodeJS.ErrnoException) => error.code === "ENOENT");
}

/**
 * Paseo's agent delete leaves the workspace the session ran in, which then stays in Paseo's own
 * sidebar as an empty row. Archive each workspace the deleted sessions leave with no active
 * session, except General workspaces still containing an archived (recoverable) conversation.
 * A worktree's folder goes with its archive, so one with
 * uncommitted changes (or that can't be checked) is kept. Returns how many emptied workspaces
 * stay, whether kept or failing to archive.
 */
export async function archiveEmptiedWorkspaces(
  paseo: Paseo,
  deleted: readonly DeleteAgentRecord[],
  remaining: readonly DeleteAgentRecord[],
): Promise<number> {
  try {
    const candidates = new Set(deleted.map((agent) => agent.workspaceId).filter((id): id is string => !!id));
    if (!candidates.size) return 0;
    for (const agent of remaining) {
      if (agent.workspaceId && !agent.archivedAt) candidates.delete(agent.workspaceId);
    }
    if (!candidates.size) return 0;
    const listed = await listWorkspaces(paseo);
    const workspaces = listed.filter((workspace) => candidates.has(workspace.id));
    const previouslyArchived = new Map(remaining.filter(agent => agent.archivedAt).map(agent => [agent.id, agent.workspaceId]));
    let kept = 0;
    for (const workspace of workspaces) {
      // General archive retains its workspace so a different archived chat can be restored.
      // Only the last permanent delete may remove that workspace; do not change project/team
      // workspace cleanup semantics.
      // General selects by project root, including linked Git worktrees in that project, and
      // takes every workspace that belongs to no project.
      const general = isGeneralWorkspace(workspace, null);
      if (general && remaining.some(agent => agent.workspaceId === workspace.id)) continue;
      if (hasTeamOwnershipHint(workspace) || (await recordedTeams(paseo)).some(team => teamWorkspaceProtected(team, workspace.id))) {
        kept += 1;
        continue;
      }
      if (workspace.status === "running" || workspace.status === "needs_input" || workspace.archivingAt) {
        kept += 1;
        continue;
      }
      if (workspace.workspaceKind === "worktree") {
        const state = workspace.workspaceDirectory ? await checkWorktreeDirty(workspace.workspaceDirectory) : "unknown";
        if (state !== "clean") {
          kept += 1;
          continue;
        }
      }
      // Workspace lookup, ownership and Git checks are asynchronous. Re-read all agent pages
      // immediately before archiving so a newly occupied checkout is not treated as empty.
      // Keep existing non-General historical-session policy, but never archive a new occupant
      // (even if it was archived in the meantime). The SDK offers no atomic check-and-archive.
      try {
        const current = await listAgents(paseo);
        if (current.some(agent => agent.workspaceId === workspace.id &&
            (general || !agent.archivedAt || previouslyArchived.get(agent.id) !== workspace.id))) {
          kept += 1;
          continue;
        }
      } catch {
        kept += 1;
        continue;
      }
      const result = await paseo.workspaces.archive(workspace.id).catch(() => ({ error: "failed" }));
      if (result.error) kept += 1;
    }
    // Workspaces with no project never reach the SDK list. Same rules, read through the CLI.
    const known = new Set(listed.map((workspace) => workspace.id));
    if ([...candidates].some((id) => !known.has(id))) {
      for (const workspace of await projectlessWorkspaces(known)) {
        const id = workspace.workspaceId;
        if (!candidates.has(id) || remaining.some((agent) => agent.workspaceId === id)) continue;
        const settled = ["done", "attention", "failed"].includes(workspace.status ?? "");
        const free = settled && !(await recordedTeams(paseo)).some((team) => teamWorkspaceProtected(team, id)) &&
          // Its folder goes with it, so nothing may be left in there.
          await isEmptyFolder(workspace.cwd) &&
          !(await listAgents(paseo)).some((agent) => agent.workspaceId === id);
        if (!free || !await archiveProjectlessWorkspace(id)) kept += 1;
      }
    }
    return kept;
  } catch (error) {
    console.warn("Atrium: could not archive workspaces emptied by a delete.", error);
    return 1;
  }
}

export async function handleProjectDelete(input: z.infer<typeof projectDeleteInputSchema>, context?: PluginHandlerContext): Promise<DeleteOutput> {
  const { projectId, hostId } = projectDeleteInputSchema.parse(input);
  return guardedDelete(hostId, context, async (paseo) => {
    const cli = await cliRunner();
    const project = (await cli(cliProjectSchema, "project", "ls")).find((entry) => entry.projectId === projectId);
    if (!project) refuse("not-found", "Project not found.");
    const workspaces = await listWorkspaces(paseo, projectId);
    const ids = new Set(workspaces.map((workspace) => workspace.id));
    const checkProjectAgents = async () => {
      const listed = await listAgents(paseo);
      const inProject = (agent: DeleteAgentRecord) => !!agent.workspaceId && ids.has(agent.workspaceId);
      const all = await verifySessions(paseo, listed, listed.filter(inProject).map((agent) => agent.id));
      const agents = all.filter(inProject);
      checkAgents(agents);
      await checkTeamDelete(paseo, deleteFamily(hostId, agents.map(agent => agent.id), all));
      if (workspaces.some(hasTeamOwnershipHint) || (await recordedTeams(paseo)).some(team => team.projectId === projectId || [...ids].some(id => teamWorkspaceProtected(team, id))))
        refuse("cli-failed", "Manage the project's teams before removing the project.");
    };
    await checkProjectAgents();
    if (workspaces.some((workspace) => workspace.status === "running" || workspace.status === "needs_input" || workspace.archivingAt)) {
      refuse("agent-running", "A workspace is busy.");
    }
    // Older SDKs can omit workspaceDirectory; use the CLI's path for the exact workspace ID.
    const fallback = workspaces.some((workspace) => !workspace.workspaceDirectory)
      ? new Map((await cli(cliWorkspacesSchema, "workspace", "ls", "--background")).map((workspace) => [workspace.workspaceId, workspace.cwd]))
      : new Map<string, string>();
    const paths = new Set(workspaces.map((workspace) => workspace.workspaceDirectory ?? fallback.get(workspace.id)));
    for (const path of paths) {
      if (!path) refuse("cli-failed", "A workspace folder could not be located.");
      const state = await checkWorktreeDirty(path);
      if (state === "dirty") refuse("dirty-worktree", "A workspace has uncommitted changes.");
      if (state === "unknown") refuse("cli-failed", "A workspace could not be checked for changes.");
    }
    // Reject a changed workspace set and check for running agents again just before deletion.
    const latest = await listWorkspaces(paseo, projectId);
    if (latest.length !== ids.size || latest.some((workspace) => !ids.has(workspace.id) ||
        workspace.workspaceDirectory !== workspaces.find((previous) => previous.id === workspace.id)?.workspaceDirectory)) {
      refuse("cli-failed", "The project workspace set changed during deletion.");
    }
    if (latest.some((workspace) => workspace.status === "running" || workspace.status === "needs_input" || workspace.archivingAt)) {
      refuse("agent-running", "A workspace is busy.");
    }
    await checkProjectAgents();
    // The current CLI permanently unregisters the project and archives active workspaces/agents.
    // Unlike workspace archive, this path does not remove checkout directories.
    const result = await cli(projectDeletedSchema, "project", "delete", projectId);
    if (result.projectId !== projectId || result.removedWorkspaceIds.length !== ids.size || new Set(result.removedWorkspaceIds).size !== ids.size ||
        result.removedWorkspaceIds.some((id) => !ids.has(id)) ||
        (await cli(cliProjectSchema, "project", "ls")).some((project) => project.projectId === projectId)) {
      refuse("cli-failed", "Paseo did not confirm project deletion.");
    }
    // The daemon has confirmed the delete. A sidebar preference problem must not turn
    // that completed operation into an error (or invite a retry of the destructive CLI).
    try {
      await pruneDeletedProject(hostId, projectId, project.path ?? workspaces[0]?.projectRootPath ?? undefined);
    } catch (error) {
      console.warn("Atrium: could not prune deleted project preferences.", error);
    }
    return [projectId, ...result.removedWorkspaceIds];
  });
}
