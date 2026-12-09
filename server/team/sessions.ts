import { createHash } from "node:crypto";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import { deleteIdSchema } from "../../shared/delete-rpc";
import { AiSelectionSchema, TeamIdSchema, type AiSelection, type TeamSessionStatus } from "../../shared/team/model";
import { collectDescendants } from "../delete";
import { run, failure } from "../core/exec";
import { ownHostId } from "../core/host-id";
import { paseoHomeArgs, resolvePaseoCommand } from "../core/paseo-bin";

type Paseo = PluginHandlerContext["paseo"];
type AgentHandle = ReturnType<Paseo["agents"]["ref"]>;
type AgentSnapshot = NonNullable<ReturnType<AgentHandle["current"]>>;
type WorkspaceHandle = ReturnType<Paseo["workspaces"]["ref"]>;
type WorkspaceSnapshot = NonNullable<ReturnType<WorkspaceHandle["current"]>>;

export type TeamSessionKind = "planner" | "leader" | "member";

export interface TeamSessionTarget {
  teamId: string;
  projectId: string;
  sessionId: string;
  workspaceId: string;
  kind: TeamSessionKind;
  roleId?: string;
}

export interface TeamSessionCreate extends TeamSessionTarget {
  ai: AiSelection;
  title: string;
  prompt?: string;
  parentAgentId?: string;
}

export interface TeamWorktreeTarget {
  teamId: string;
  projectId: string;
  worktreeId: string;
  baseRef: string;
  branch: string;
}

export interface TeamWorktreeCreate extends TeamWorktreeTarget {
  sourceWorkspaceId: string;
  callerAgentId?: string;
  title?: string;
}

export interface TeamSessionObservation {
  agentId: string;
  workspaceId: string;
  status: TeamSessionStatus;
}

export interface TeamWorktreeObservation {
  workspaceId: string;
  path: string;
}

export type TeamSdkErrorCode = "other-host" | "invalid-target" | "workspace-unavailable" |
  "agent-unavailable" | "ownership-mismatch" | "provider-unavailable" | "invalid-model" |
  "invalid-parent" | "has-descendants" | "cli-failed" | "sdk-failed";

export class TeamSdkError extends Error {
  constructor(readonly code: TeamSdkErrorCode) { super(code); }
}

function refuse(code: TeamSdkErrorCode): never {
  throw new TeamSdkError(code);
}

function hash(hostId: string, teamId: string, kind: "session" | "worktree", reservationId: string): string {
  return createHash("sha256").update(JSON.stringify(["atrium-team", 1, hostId, teamId, kind, reservationId])).digest("hex");
}

export function plannedAgentId(hostId: string, teamId: string, sessionId: string): string {
  const text = hash(hostId, teamId, "session", sessionId);
  // The creation RPC accepts an RFC 4122 UUID; the hash retains the stable reservation identity.
  const variant = ((Number.parseInt(text[16], 16) & 3) | 8).toString(16);
  return [text.slice(0, 8), text.slice(8, 12), "4" + text.slice(13, 16),
    variant + text.slice(17, 20), text.slice(20, 32)].join("-");
}

export function plannedWorktreeWorkspaceId(hostId: string, teamId: string, worktreeId: string): string {
  return "wks_" + hash(hostId, teamId, "worktree", worktreeId).slice(0, 16);
}

const sessionMetadataKey = "atrium.team.session";
const worktreeMetadataKey = "atrium.team.worktree";
const teamLabelKey = "atrium.team-id";
const sessionLabelKey = "atrium.team-session-id";
const kindLabelKey = "atrium.team-kind";
const roleLabelKey = "atrium.team-role-id";

const sessionMetadataSchema = z.strictObject({
  version: z.literal(1),
  hostId: z.string(),
  teamId: TeamIdSchema,
  projectId: z.string(),
  sessionId: TeamIdSchema,
  kind: z.enum(["planner", "leader", "member"]),
  roleId: TeamIdSchema.nullable(),
});

const worktreeMetadataSchema = z.strictObject({
  version: z.literal(1),
  hostId: z.string(),
  teamId: TeamIdSchema,
  projectId: z.string(),
  worktreeId: TeamIdSchema,
  baseRef: z.string(),
  branch: z.string(),
});

function sessionMetadata(hostId: string, target: TeamSessionTarget) {
  return {
    version: 1 as const,
    hostId,
    teamId: target.teamId,
    projectId: target.projectId,
    sessionId: target.sessionId,
    kind: target.kind,
    roleId: target.roleId ?? null,
  };
}

function worktreeMetadata(hostId: string, target: TeamWorktreeTarget) {
  return {
    version: 1 as const,
    hostId,
    teamId: target.teamId,
    projectId: target.projectId,
    worktreeId: target.worktreeId,
    baseRef: target.baseRef,
    branch: target.branch,
  };
}

function exactId(value: string): void {
  if (!deleteIdSchema.safeParse(value).success) refuse("invalid-target");
}

function reservationId(value: string): void {
  if (!TeamIdSchema.safeParse(value).success) refuse("invalid-target");
}

function validateSessionTarget(target: TeamSessionTarget): void {
  reservationId(target.teamId);
  reservationId(target.sessionId);
  exactId(target.projectId);
  exactId(target.workspaceId);
  if (target.kind === "member") {
    if (!target.roleId) refuse("invalid-target");
    reservationId(target.roleId);
  } else if (target.roleId !== undefined || !["leader", "planner"].includes(target.kind)) {
    refuse("invalid-target");
  }
}

function validateWorktreeTarget(target: TeamWorktreeTarget): void {
  reservationId(target.teamId);
  reservationId(target.worktreeId);
  exactId(target.projectId);
  // Only ref values are sent to the SDK, never command strings. Reject option-like refs.
  exactId(target.branch);
  exactId(target.baseRef);
}

function verifySession(hostId: string, target: TeamSessionTarget, agent: AgentSnapshot): TeamSessionObservation {
  const actual = sessionMetadataSchema.safeParse(agent.metadata?.[sessionMetadataKey]);
  const expected = sessionMetadata(hostId, target);
  if (agent.id !== plannedAgentId(hostId, target.teamId, target.sessionId) ||
      agent.workspaceId !== target.workspaceId ||
      !actual.success || Object.keys(expected).some((key) =>
        actual.data[key as keyof typeof expected] !== expected[key as keyof typeof expected])) {
    refuse("ownership-mismatch");
  }
  return { agentId: agent.id, workspaceId: agent.workspaceId, status: teamSessionStatus(agent) };
}

function verifyWorktree(hostId: string, target: TeamWorktreeTarget, workspace: WorkspaceSnapshot): TeamWorktreeObservation {
  const actual = worktreeMetadataSchema.safeParse(workspace.metadata?.[worktreeMetadataKey]);
  const expected = worktreeMetadata(hostId, target);
  if (workspace.id !== plannedWorktreeWorkspaceId(hostId, target.teamId, target.worktreeId) ||
      workspace.projectId !== target.projectId || workspace.workspaceKind !== "worktree" ||
      !workspace.workspaceDirectory || workspace.archivingAt ||
      !actual.success || Object.keys(expected).some((key) =>
        actual.data[key as keyof typeof expected] !== expected[key as keyof typeof expected])) {
    refuse("ownership-mismatch");
  }
  return { workspaceId: workspace.id, path: workspace.workspaceDirectory };
}

// SDK's initializing/active turn occupy a slot; closed with an unarchived snapshot can resume.
export function teamSessionStatus(agent: Pick<AgentSnapshot, "status" | "archivedAt" |
  "pendingPermissions" | "attentionReason" | "providerUnavailable" | "activeTurn">): TeamSessionStatus {
  if (agent.archivedAt) return "archived";
  if (agent.pendingPermissions.length || agent.attentionReason === "permission") return "blocked";
  if (agent.status === "error" || agent.providerUnavailable) return "failed";
  if (agent.status === "running" || agent.status === "initializing" || agent.activeTurn) return "running";
  return "idle";
}

interface AdapterDependencies {
  getOwnHostId: typeof ownHostId;
  resolveCommand: typeof resolvePaseoCommand;
  homeArgs: typeof paseoHomeArgs;
  runCommand: typeof run;
}

const defaultDependencies: AdapterDependencies = {
  getOwnHostId: ownHostId,
  resolveCommand: resolvePaseoCommand,
  homeArgs: paseoHomeArgs,
  runCommand: run,
};

/**
 * Exact-ID access to sessions created through persisted team reservations. The store/controller
 * decides who may create a reservation and whether a team may run; this adapter checks host,
 * project, workspace and explicit ownership again at the daemon boundary.
 */
export function createTeamSessionAdapter(paseo: Paseo, hostId: string, overrides: Partial<AdapterDependencies> = {}) {
  const deps = { ...defaultDependencies, ...overrides };
  async function guardHost() {
    exactId(hostId);
    if (await deps.getOwnHostId(paseo) !== hostId) refuse("other-host");
  }

  // SDK exceptions can include provider error output. Return typed codes, never raw error text.
  async function sdk<T>(call: () => Promise<T>): Promise<T> {
    try { return await call(); }
    catch (error) {
      if (error instanceof TeamSdkError) throw error;
      refuse("sdk-failed");
    }
  }

  async function openWorkspace(id: string, projectId: string) {
    exactId(id);
    const handle = paseo.workspaces.ref(id);
    const workspace = await sdk(() => handle.refresh());
    if (!workspace || workspace.id !== id || workspace.projectId !== projectId ||
        !workspace.workspaceDirectory || workspace.archivingAt || workspace.background || workspace.internal) {
      refuse("workspace-unavailable");
    }
    return { handle, workspace };
  }

  async function readSession(target: TeamSessionTarget): Promise<{ handle: AgentHandle; observation: TeamSessionObservation } | null> {
    await guardHost();
    validateSessionTarget(target);
    const id = plannedAgentId(hostId, target.teamId, target.sessionId);
    const handle = paseo.agents.ref(id);
    const snapshot = (await sdk(() => handle.refresh()))?.agent;
    if (!snapshot) return null;
    return { handle, observation: verifySession(hostId, target, snapshot) };
  }

  async function readParent(agentId: string, target: { teamId: string; projectId: string }) {
    exactId(agentId);
    const parent = (await sdk(() => paseo.agents.ref(agentId).refresh()))?.agent;
    const meta = sessionMetadataSchema.safeParse(parent?.metadata?.[sessionMetadataKey]);
    if (!parent || parent.id !== agentId || parent.archivedAt || parent.background || parent.internal ||
        !meta.success || meta.data.hostId !== hostId || meta.data.teamId !== target.teamId ||
        meta.data.projectId !== target.projectId || meta.data.kind === "planner" ||
        parent.id !== plannedAgentId(hostId, target.teamId, meta.data.sessionId)) {
      refuse("invalid-parent");
    }
  }

  async function selectConfig(ai: AiSelection, cwd: string) {
    if (!AiSelectionSchema.safeParse(ai).success) refuse("invalid-model");
    let model = ai.modelId;
    if (!model) {
      const result = await sdk(() => paseo.providers.listModels(ai.providerId, { cwd }));
      if (result.error || result.provider !== ai.providerId) refuse("provider-unavailable");
      const defaults = (result.models ?? []).filter((item) =>
        item.provider === ai.providerId && item.isSelectable !== false && item.isDefault);
      if (defaults.length !== 1 || !defaults[0].id) refuse("invalid-model");
      model = defaults[0].id;
    }
    return {
      provider: ai.providerId + "/" + model,
      ...(ai.thinkingOptionId === null ? {} : { thinkingOptionId: ai.thinkingOptionId }),
      ...(ai.modeId === null ? {} : { modeId: ai.modeId }),
    };
  }

  async function reconcileSession(target: TeamSessionTarget): Promise<TeamSessionObservation | null> {
    return (await readSession(target))?.observation ?? null;
  }

  async function createSession(target: TeamSessionCreate): Promise<TeamSessionObservation> {
    // Crash recovery finds the original resource by its preallocated ID, without sending
    // the initial prompt again. An ambiguous SDK error leaves the reservation for reconciliation.
    const existing = await readSession(target);
    if (existing) return existing.observation;
    const { handle, workspace } = await openWorkspace(target.workspaceId, target.projectId);
    if (target.kind === "member") {
      if (!target.parentAgentId) refuse("invalid-parent");
      await readParent(target.parentAgentId, target);
    } else if (target.parentAgentId) refuse("invalid-parent");
    const config = await selectConfig(target.ai, workspace.workspaceDirectory!);
    const id = plannedAgentId(hostId, target.teamId, target.sessionId);
    const operationKey = "atrium-team-session-" + hash(hostId, target.teamId, "session", target.sessionId);
    const created = await sdk(() => handle.agents.create({
      agentId: id,
      idempotencyKey: operationKey,
      config,
      title: target.title,
      ...(target.parentAgentId ? { parent: target.parentAgentId } : {}),
      ...(target.prompt === undefined ? {} : { prompt: target.prompt, clientMessageId: id }),
      labels: {
        [teamLabelKey]: target.teamId,
        [sessionLabelKey]: target.sessionId,
        [kindLabelKey]: target.kind,
        ...(target.roleId ? { [roleLabelKey]: target.roleId } : {}),
      },
      metadata: { [sessionMetadataKey]: sessionMetadata(hostId, target) },
    }));
    if (created.id !== id) refuse("ownership-mismatch");
    const snapshot = created.current() ?? (await sdk(() => created.refresh()))?.agent;
    if (!snapshot) refuse("sdk-failed");
    return verifySession(hostId, target, snapshot);
  }

  async function reconcileWorktree(target: TeamWorktreeTarget): Promise<TeamWorktreeObservation | null> {
    await guardHost();
    validateWorktreeTarget(target);
    const id = plannedWorktreeWorkspaceId(hostId, target.teamId, target.worktreeId);
    const handle = paseo.workspaces.ref(id);
    const workspace = await sdk(() => handle.refresh());
    return workspace === null ? null : verifyWorktree(hostId, target, workspace);
  }

  async function createWorktree(target: TeamWorktreeCreate): Promise<TeamWorktreeObservation> {
    const existing = await reconcileWorktree(target);
    if (existing) return existing;
    const { workspace } = await openWorkspace(target.sourceWorkspaceId, target.projectId);
    if (workspace.projectKind !== "git") refuse("workspace-unavailable");
    if (target.callerAgentId) await readParent(target.callerAgentId, target);
    const id = plannedWorktreeWorkspaceId(hostId, target.teamId, target.worktreeId);
    const operationKey = "atrium-team-worktree-" + hash(hostId, target.teamId, "worktree", target.worktreeId);
    const created = await sdk(() => paseo.workspaces.create({
      workspaceId: id,
      idempotencyKey: operationKey,
      ...(target.title ? { title: target.title } : {}),
      ...(target.callerAgentId ? { callerAgentId: target.callerAgentId } : {}),
      metadata: { [worktreeMetadataKey]: worktreeMetadata(hostId, target) },
      source: {
        kind: "worktree",
        action: "branch-off",
        projectId: target.projectId,
        cwd: workspace.workspaceDirectory!,
        refName: target.baseRef,
        baseBranch: target.baseRef,
        branchName: target.branch,
        worktreeSlug: id,
      },
    }));
    if (created.id !== id) refuse("ownership-mismatch");
    const snapshot = created.current() ?? await sdk(() => created.refresh());
    if (!snapshot) refuse("sdk-failed");
    return verifyWorktree(hostId, target, snapshot);
  }

  async function requireSession(target: TeamSessionTarget) {
    const found = await readSession(target);
    if (!found) refuse("agent-unavailable");
    return found;
  }

  async function send(target: TeamSessionTarget, message: string, options: {
    messageId: string;
    sourceAgentId?: string;
  }): Promise<void> {
    const found = await requireSession(target);
    if (found.observation.status === "archived") refuse("agent-unavailable");
    if (!message.trim()) refuse("invalid-target");
    exactId(options.messageId);
    if (options.sourceAgentId) await readParent(options.sourceAgentId, target);
    await sdk(() => found.handle.send(message, {
      messageId: options.messageId,
      ...(options.sourceAgentId ? { sourceAgentId: options.sourceAgentId, sourceAgentServerId: hostId } : {}),
      activeTurnBehavior: "steer",
    }));
  }

  async function stop(target: TeamSessionTarget): Promise<TeamSessionObservation> {
    const found = await requireSession(target);
    if (found.observation.status === "archived" || found.observation.status === "idle") return found.observation;
    const id = found.observation.agentId;
    const home = deps.homeArgs();
    if (!home.length) refuse("cli-failed");
    const command = await deps.resolveCommand();
    const inspect = await deps.runCommand(command, [...home, "inspect", id, "--json"], { timeoutMs: 30_000 });
    if (failure(inspect)) refuse("cli-failed");
    try {
      const output = z.object({ Id: z.string() }).parse(JSON.parse(inspect.stdout));
      if (output.Id !== id) refuse("ownership-mismatch");
    } catch (error) {
      if (error instanceof TeamSdkError) throw error;
      refuse("cli-failed");
    }
    const stopped = await deps.runCommand(command, [...home, "stop", id, "--json"], { timeoutMs: 30_000 });
    if (failure(stopped)) refuse("cli-failed");
    return (await requireSession(target)).observation;
  }

  async function listAllAgents(): Promise<AgentSnapshot[]> {
    const agents: AgentSnapshot[] = [];
    const ids = new Set<string>();
    const cursors = new Set<string>();
    let cursor: string | undefined;
    do {
      const page = await sdk(() => paseo.agents.list({
        filter: { includeArchived: true, includeBackground: true, includeInternal: true },
        includeBackground: true,
        page: { limit: 200, cursor },
      }));
      for (const { agent } of page.entries) {
        if (ids.has(agent.id)) refuse("sdk-failed");
        ids.add(agent.id);
        agents.push(agent);
      }
      cursor = page.pageInfo.nextCursor ?? undefined;
      if (page.pageInfo.hasMore && !cursor) refuse("sdk-failed");
      if (cursor && cursors.has(cursor)) refuse("sdk-failed");
      if (cursor) cursors.add(cursor);
    } while (cursor);
    return agents;
  }

  async function archive(target: TeamSessionTarget): Promise<TeamSessionObservation> {
    const found = await requireSession(target);
    if (found.observation.status === "archived") return found.observation;
    // Paseo's archive cascades down the real parent hierarchy. Team coordinators must archive
    // leaf-first; never archive another team's agent just because its actual parent is ours.
    const id = found.observation.agentId;
    const descendants = collectDescendants(id, await listAllAgents());
    if (!descendants.some((agent) => agent.id === id)) refuse("agent-unavailable");
    if (descendants.some((agent) => agent.id !== id && !agent.archivedAt)) refuse("has-descendants");
    await sdk(() => found.handle.archive());
    const observed = await requireSession(target);
    if (observed.observation.status !== "archived") refuse("sdk-failed");
    return observed.observation;
  }

  return { createSession, reconcileSession, createWorktree, reconcileWorktree, send, archive, stop };
}
