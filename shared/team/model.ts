import { z } from "zod";
import { TEAM_GOAL_IMAGE_MAX_COUNT, TeamGoalImageRefSchema } from "./attachments";
import { TeamPlanningSchema } from "./planning";

export const TeamIdSchema = z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/);
const scopedIdSchema = z.string().min(1);
const hostIdSchema = z.string().min(1).max(256).regex(/^\S+$/);
const timestampSchema = z.iso.datetime();
const nameSchema = z.string().trim().min(1).max(200);
/** Generated and planner-proposed names stay short enough for sidebar rows and confirmations. */
export const TEAM_NAME_MAX = 40;
const textSchema = z.string().refine((value) => value.trim().length > 0);

/** A profile is a registered Paseo provider ID, never an account credential. */
export const AiSelectionSchema = z.strictObject({
  providerId: z.string().regex(/^[a-z][a-z0-9-]*$/),
  modelId: textSchema.nullable(),
  thinkingOptionId: textSchema.nullable(),
  modeId: textSchema.nullable(),
});
export type AiSelection = z.infer<typeof AiSelectionSchema>;

export const TeamRolePermissionsSchema = z.strictObject({
  canDelegate: z.boolean(),
  canCreateWorktree: z.boolean(),
  /** The AI app's own subagents (Claude Code's Task tool, Codex subagents) inside the member's
   * session. Absent means allowed, as before this field existed; only false is ever written, so an
   * older plugin (whose strict schema has no such key) can still read every role that allows them. */
  appSubagents: z.boolean().optional(),
});
export type TeamRolePermissions = z.infer<typeof TeamRolePermissionsSchema>;

/** How a role may split its own share of the work, from least to most:
 * "solo" does it alone in its session, "app" may use the AI app's own subagents in that session,
 * "team" may also request team members (helpers of its own role or other approved roles). */
export const ROLE_SUBWORK_LEVELS = ["solo", "app", "team"] as const;
export type RoleSubwork = typeof ROLE_SUBWORK_LEVELS[number];

export function roleSubwork(permissions: TeamRolePermissions): RoleSubwork {
  if (permissions.canDelegate) return "team";
  return permissions.appSubagents === false ? "solo" : "app";
}

/** The permissions for a subwork level; the worktree permission is kept as it was. */
export function withRoleSubwork(permissions: TeamRolePermissions, level: RoleSubwork): TeamRolePermissions {
  const { appSubagents: _previous, ...rest } = permissions;
  return { ...rest, canDelegate: level === "team", ...(level === "solo" ? { appSubagents: false } : {}) };
}

/** What a new role gets unless a lower level is chosen for a reason: its member decides by itself
 * whether to work alone, use the app's subagents or request team members. The team limits still
 * hold, and creating worktrees stays a separate permission. Stored roles are never raised to this. */
export const NEW_ROLE_PERMISSIONS: Readonly<TeamRolePermissions> = Object.freeze({ canDelegate: true, canCreateWorktree: false });

/** The permissions a planner's proposal gives a role. A new role starts from NEW_ROLE_PERMISSIONS; a
 * role already in the draft keeps its stored ones, which the user may have picked, unless the
 * planner names it as a change the user asked for. */
export function proposedPermissions(sent: Partial<TeamRolePermissions> | undefined, previous: TeamRolePermissions | undefined,
  changeRequested: boolean): TeamRolePermissions {
  if (previous && !changeRequested) return previous;
  const base = previous ?? NEW_ROLE_PERMISSIONS;
  // appSubagents: false on its own means "alone", which also rules out team members.
  const canDelegate = sent?.canDelegate ?? (sent?.appSubagents === false ? false : base.canDelegate);
  const appSubagents = sent?.appSubagents ?? base.appSubagents;
  return withRoleSubwork({ canDelegate, canCreateWorktree: sent?.canCreateWorktree ?? base.canCreateWorktree },
    canDelegate ? "team" : appSubagents === false ? "solo" : "app");
}

/** Keep appSubagents only where it means something: false on a role that may not delegate ("solo").
 * true is the default, and team helpers include the app's own subagents, so files carry the key
 * only for solo roles. */
function appSubagentsKeyRedundant(permissions: TeamRolePermissions): boolean {
  return permissions.appSubagents !== undefined && (permissions.appSubagents || permissions.canDelegate);
}
function withoutDefaultAppSubagents(permissions: TeamRolePermissions): TeamRolePermissions {
  if (!appSubagentsKeyRedundant(permissions)) return permissions;
  const { appSubagents: _allowed, ...rest } = permissions;
  return rest;
}

/** "pool": every request starts a new member (independent or parallel work). "single": the role
 * keeps one live member and follow-up work goes to it by team_message. */
export const TeamRoleStaffingSchema = z.enum(["pool", "single"]);
export type TeamRoleStaffing = z.infer<typeof TeamRoleStaffingSchema>;

export const TeamRoleSchema = z.strictObject({
  id: TeamIdSchema,
  name: nameSchema,
  instructions: z.string(),
  ai: AiSelectionSchema,
  permissions: TeamRolePermissionsSchema,
  /** Absent on roles saved before this field existed, and never written for "pool" so an older
   * plugin (whose strict schema has no such key) can still read the file. */
  staffing: TeamRoleStaffingSchema.optional(),
});
export type TeamRole = z.infer<typeof TeamRoleSchema>;

/** A role as the planner sends it: permissions left out are the default (new role) or kept (existing). */
export const ProposedTeamRoleSchema = TeamRoleSchema.extend({ permissions: TeamRolePermissionsSchema.partial().optional() });
export type ProposedTeamRole = z.infer<typeof ProposedTeamRoleSchema>;

/** An absent value is pool: roles saved before "single" became the default for new roles, and pool
 * roles (never written). New roles are saved with "single" unless pool is chosen. */
export function roleStaffing(role: Pick<TeamRole, "staffing">): TeamRoleStaffing {
  return role.staffing ?? "pool";
}

/** Drop the default staffing and app-subagent values before writing, so files only carry the keys when they matter. */
export function withoutDefaultStaffing<T extends Pick<TeamComposition, "roles">>(composition: T): T {
  if (!composition.roles.some(role => role.staffing === "pool" || appSubagentsKeyRedundant(role.permissions))) return composition;
  return { ...composition, roles: composition.roles.map(({ staffing, ...role }) => {
    const next = { ...role, permissions: withoutDefaultAppSubagents(role.permissions) };
    return staffing === "pool" || staffing === undefined ? next : { ...next, staffing };
  }) };
}

// JSON null is the explicit unlimited value. Infinity cannot survive a JSON round trip.
const limitSchema = z.union([z.number().int().nonnegative(), z.null()]);
export const TeamLimitsSchema = z.strictObject({
  concurrentMembers: limitSchema,
  totalMembers: limitSchema,
  delegationDepth: limitSchema,
});
export type TeamLimits = z.infer<typeof TeamLimitsSchema>;
export const DEFAULT_TEAM_LIMITS: Readonly<TeamLimits> = Object.freeze({
  concurrentMembers: 5,
  totalMembers: 20,
  delegationDepth: 3,
});

export const TeamCompositionSchema = z.strictObject({
  name: nameSchema,
  /** "auto": generated from the goal (the planner may still rename it). "user": typed by the user.
   * Absent on drafts saved before this field existed; those names are kept as they are. */
  nameSource: z.enum(["auto", "user"]).optional(),
  goal: textSchema,
  plannerAi: AiSelectionSchema,
  leaderAi: AiSelectionSchema,
  /** Where the lead AI came from. Absent on drafts saved before this field existed. */
  leaderAiSource: z.enum(["inherited", "user", "planner"]).optional(),
  leaderInstructions: z.string(),
  limits: TeamLimitsSchema,
  roles: z.array(TeamRoleSchema),
  /** Values the server moved to the closest supported one when a proposal switched a profile.
   * roleId null is the lead. Shown on the review screen; any saved user edit clears it. */
  aiAdjustments: z.array(z.strictObject({
    roleId: TeamIdSchema.nullable(),
    fields: z.array(z.enum(["model", "thinking", "mode"])).min(1),
  })).optional(),
}).superRefine((composition, ctx) => {
  const seen = new Set<string>();
  for (const [index, role] of composition.roles.entries()) {
    if (seen.has(role.id)) ctx.addIssue({ code: "custom", path: ["roles", index, "id"], message: "duplicate-role-id" });
    seen.add(role.id);
  }
});
export type TeamComposition = z.infer<typeof TeamCompositionSchema>;
export type LeaderAiSource = NonNullable<TeamComposition["leaderAiSource"]>;

/** Where the lead AI came from. Drafts saved before the source was recorded have none: their lead
 * was settled before this distinction existed, so it counts as the user's lead everywhere (screen,
 * approval, planner instructions, roster) and is never replaced as a placeholder. */
export function leaderAiSource(composition: Pick<TeamComposition, "plannerAi" | "leaderAi" | "leaderAiSource">): LeaderAiSource {
  return composition.leaderAiSource ?? "user";
}

/** A lead that must still be chosen before the team can start. Only an explicitly recorded
 * placeholder counts: drafts saved before the source existed keep their lead as it was. */
export function isLeaderUnchosen(composition: Pick<TeamComposition, "leaderAiSource">): boolean {
  return composition.leaderAiSource === "inherited";
}

/** Team lifecycle is independent of the observed status of its sessions. */
export const TeamStatusSchema = z.enum([
  "draft", "starting", "active", "paused", "completion-pending", "closing", "closed", "cancelled",
]);
export type TeamStatus = z.infer<typeof TeamStatusSchema>;

export const TeamSessionStatusSchema = z.enum([
  "creating", "creation-failed", "idle", "running", "blocked", "failed", "missing", "archived", "removed", "cancelled",
]);
export type TeamSessionStatus = z.infer<typeof TeamSessionStatusSchema>;

const sessionFields = {
  // ID of the planned operation, assigned before touching the daemon, for retry/reconciliation.
  id: TeamIdSchema,
  agentId: scopedIdSchema.nullable(),
  workspaceId: scopedIdSchema.nullable(),
  status: TeamSessionStatusSchema,
  createdAt: timestampSchema,
  ai: AiSelectionSchema,
  // A launch reservation retains its exact inputs across retries and configuration edits.
  launchTitle: z.string().optional(),
  /** Storage only: the RPC boundary strips it (server/team/client-records.ts), so clients never see it. */
  launchPrompt: z.string().optional(),
  parentAgentId: scopedIdSchema.nullable().optional(),
  deferLaunchPrompt: z.boolean().optional(),
  // A sent message may not appear in the daemon's active-turn snapshot immediately.
  pendingMessage: z.strictObject({ id: TeamIdSchema, digest: z.string().regex(/^[0-9a-f]{64}$/), acknowledged: z.boolean() }).nullable().optional(),
  // Compaction re-brief keys: the last one sent (committed before the send, so never sent twice)
  // and one detected but deferred until the session can take a message.
  compactionNotified: z.string().min(1).max(512).optional(),
  compactionPending: z.string().min(1).max(512).optional(),
};

export const TeamSessionSchema = z.strictObject(sessionFields).superRefine((session, ctx) => {
  // Cancel only when reconciliation established that the reserved session was never created.
  if (session.status === "cancelled" && session.agentId !== null) {
    ctx.addIssue({ code: "custom", path: ["agentId"], message: "cancelled-session-has-agent" });
  }
  const needsAgent = session.status !== "creating" && session.status !== "creation-failed" && session.status !== "cancelled";
  if (needsAgent && session.agentId === null) {
    ctx.addIssue({ code: "custom", path: ["agentId"], message: "missing-session-agent-id" });
  }
  if (needsAgent && session.workspaceId === null) {
    ctx.addIssue({ code: "custom", path: ["workspaceId"], message: "missing-session-workspace-id" });
  }
});
export type TeamSession = z.infer<typeof TeamSessionSchema>;

export const TeamMemberStatusSchema = z.enum([
  "queued", ...TeamSessionStatusSchema.options,
]);
export type TeamMemberStatus = z.infer<typeof TeamMemberStatusSchema>;

export const TeamMemberSchema = z.strictObject({
  ...sessionFields,
  status: TeamMemberStatusSchema,
  roleId: TeamIdSchema,
  // A null parent denotes the logical team leader. This is not the Paseo 'parent' field.
  parentMemberId: TeamIdSchema.nullable(),
  task: textSchema,
}).superRefine((member, ctx) => {
  if (member.status === "queued" || member.status === "cancelled") {
    if (member.agentId !== null) ctx.addIssue({ code: "custom", path: ["agentId"], message: "unstarted-member-has-agent" });
  } else if (member.status !== "creating" && member.status !== "creation-failed") {
    if (member.agentId === null) ctx.addIssue({ code: "custom", path: ["agentId"], message: "missing-member-agent-id" });
    if (member.workspaceId === null) ctx.addIssue({ code: "custom", path: ["workspaceId"], message: "missing-member-workspace-id" });
  }
});
export type TeamMember = z.infer<typeof TeamMemberSchema>;

/** Ownership record for an Atrium-created worktree. Workspace membership is tracked independently. */
export const TeamWorktreeSchema = z.strictObject({
  id: TeamIdSchema,
  // Available after Paseo has provisioned the workspace/path.
  workspaceId: scopedIdSchema.nullable(),
  path: scopedIdSchema.nullable(),
  branch: scopedIdSchema,
  baseRef: scopedIdSchema,
  status: z.enum(["queued", "creating", "created", "creation-failed", "retained", "deleted", "cancelled"]),
  sourceWorkspaceId: scopedIdSchema.optional(),
  callerAgentId: scopedIdSchema.optional(),
}).superRefine((worktree, ctx) => {
  // A cancelled reservation has no actual worktree. Uncertain failures stay reserved.
  if (worktree.status === "cancelled" && (worktree.workspaceId !== null || worktree.path !== null)) {
    ctx.addIssue({ code: "custom", path: ["status"], message: "cancelled-worktree-has-location" });
  }
  if ((worktree.status === "created" || worktree.status === "retained" || worktree.status === "deleted")
    && (worktree.workspaceId === null || worktree.path === null)) {
    ctx.addIssue({ code: "custom", path: ["workspaceId"], message: "missing-worktree-location" });
  }
});
export type TeamWorktree = z.infer<typeof TeamWorktreeSchema>;

export const MAX_TEAM_ORIGIN_CONTEXT = 20_000;
export const TeamOriginSchema = z.strictObject({
  agentId: scopedIdSchema.max(4096),
  context: z.string().max(MAX_TEAM_ORIGIN_CONTEXT),
});
export type TeamOrigin = z.infer<typeof TeamOriginSchema>;

/** Ledger bounds: the team record and the lead's re-brief must not grow without limit. */
export const MAX_TEAM_TASKS = 300;
export const MAX_TASK_NOTES = 100;
export const MAX_TASK_ARTIFACTS = 50;

export const TeamTaskStatusSchema = z.enum(["todo", "in_progress", "blocked", "review", "done", "dropped"]);

export const TeamTaskSchema = z.strictObject({
  id: TeamIdSchema,
  title: nameSchema,
  assigneeId: TeamIdSchema.nullable(),
  createdBy: TeamIdSchema,
  status: TeamTaskStatusSchema,
  doneCriteria: z.string().max(4000),
  notes: z.array(z.strictObject({
    at: timestampSchema,
    by: TeamIdSchema,
    text: z.string().min(1).max(4000),
  })).max(MAX_TASK_NOTES),
  artifacts: z.array(z.string().min(1).max(1000)).max(MAX_TASK_ARTIFACTS),
  dropReason: z.string().max(2000).optional(),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
}).superRefine((task, ctx) => {
  if (task.status === "dropped" && !task.dropReason?.trim()) {
    ctx.addIssue({ code: "custom", path: ["dropReason"], message: "drop-reason-required" });
  }
});
export type TeamTask = z.infer<typeof TeamTaskSchema>;
/** A task as a refused completion report lists it: enough to act on, without notes or artifacts. */
export const TeamTaskSummarySchema = z.strictObject({
  id: TeamIdSchema,
  title: nameSchema,
  status: TeamTaskStatusSchema,
  assigneeId: TeamIdSchema.nullable(),
});
export type TeamTaskSummary = z.infer<typeof TeamTaskSummarySchema>;

export const TeamRecordSchema = z.strictObject({
  id: TeamIdSchema,
  hostId: hostIdSchema,
  projectId: scopedIdSchema,
  // Execution workspace only; ownership is the project. Legacy bindings remain valid.
  workspaceId: scopedIdSchema.nullable(),
  workspaceOwnership: z.literal("dedicated").optional(),
  // Evidence of an explicit primary worktree cleanup attempt; historical workspace binding is preserved.
  primaryWorktreeCleanup: z.strictObject({ workspaceId: scopedIdSchema, path: scopedIdSchema, branch: scopedIdSchema, status: z.enum(["cleaning", "deleted"]) }).optional(),
  origin: TeamOriginSchema.optional(),
  /** Goal images saved as files at team creation. Absent when none were attached. */
  goalImages: z.array(TeamGoalImageRefSchema).max(TEAM_GOAL_IMAGE_MAX_COUNT).optional(),
  /** Planner questions of a draft. Storage only: the RPC boundary strips it (server/team/client-records.ts). */
  planning: TeamPlanningSchema.optional(),
  composition: TeamCompositionSchema,
  status: TeamStatusSchema,
  planner: TeamSessionSchema.nullable(),
  leader: TeamSessionSchema.nullable(),
  previousLeaders: z.array(TeamSessionSchema),
  members: z.array(TeamMemberSchema),
  worktrees: z.array(TeamWorktreeSchema),
  tasks: z.array(TeamTaskSchema).max(MAX_TEAM_TASKS),
  completionReport: z.string().nullable(),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
  closedAt: timestampSchema.optional(),
  revision: z.number().int().nonnegative(),
}).superRefine((team, ctx) => {
  if (team.workspaceOwnership === "dedicated" && team.workspaceId === null) {
    ctx.addIssue({ code: "custom", path: ["workspaceId"], message: "missing-dedicated-workspace-id" });
  }
  if (team.closedAt && !["closed", "cancelled"].includes(team.status)) {
    ctx.addIssue({ code: "custom", path: ["closedAt"], message: "non-terminal-team-closure-time" });
  }
  if (team.primaryWorktreeCleanup && (team.workspaceOwnership !== "dedicated" || team.primaryWorktreeCleanup.workspaceId !== team.workspaceId || !["closed", "cancelled"].includes(team.status))) {
    ctx.addIssue({ code: "custom", path: ["primaryWorktreeCleanup"], message: "invalid-primary-cleanup-evidence" });
  }
  const sessions = [team.planner, team.leader, ...team.previousLeaders, ...team.members].filter(
    (session): session is TeamSession | TeamMember => session !== null,
  );
  const sessionIds = new Set<string>();
  const agentIds = new Set<string>();
  for (const session of sessions) {
    if (sessionIds.has(session.id)) {
      ctx.addIssue({ code: "custom", path: ["members"], message: "duplicate-session-id" });
    }
    sessionIds.add(session.id);
    if (session.agentId !== null) {
      if (agentIds.has(session.agentId)) {
        ctx.addIssue({ code: "custom", path: ["members"], message: "duplicate-agent-id" });
      }
      agentIds.add(session.agentId);
    }
  }

  const roles = new Set(team.composition.roles.map((role) => role.id));
  const members = new Map(team.members.map((member) => [member.id, member]));
  for (const [index, member] of team.members.entries()) {
    if (!roles.has(member.roleId)) {
      ctx.addIssue({ code: "custom", path: ["members", index, "roleId"], message: "unknown-role-id" });
    }
    if (memberDepth(members, member.id) === null) {
      ctx.addIssue({ code: "custom", path: ["members", index, "parentMemberId"], message: "invalid-member-hierarchy" });
    }
  }

  const worktreeIds = new Set<string>();
  const worktreeWorkspaces = new Set<string>();
  const worktreePaths = new Set<string>();
  for (const [index, worktree] of team.worktrees.entries()) {
    if (worktreeIds.has(worktree.id)) {
      ctx.addIssue({ code: "custom", path: ["worktrees", index, "id"], message: "duplicate-worktree-id" });
    }
    worktreeIds.add(worktree.id);
    if (worktree.workspaceId !== null && worktree.status !== "deleted") {
      if (worktreeWorkspaces.has(worktree.workspaceId)) {
        ctx.addIssue({ code: "custom", path: ["worktrees", index, "workspaceId"], message: "duplicate-worktree-workspace" });
      }
      worktreeWorkspaces.add(worktree.workspaceId);
    }
    if (worktree.path !== null && worktree.status !== "deleted") {
      if (worktreePaths.has(worktree.path)) {
        ctx.addIssue({ code: "custom", path: ["worktrees", index, "path"], message: "duplicate-worktree-path" });
      }
      worktreePaths.add(worktree.path);
    }
  }

  if (team.status === "active" || team.status === "paused" || team.status === "completion-pending") {
    const pendingReplacement = team.status === "paused" && team.previousLeaders.length > 0
      && (team.leader?.status === "creating" || team.leader?.status === "creation-failed");
    if ((!pendingReplacement && team.leader?.agentId == null) || team.workspaceId === null) {
      ctx.addIssue({ code: "custom", path: ["leader"], message: "team-has-no-active-leader" });
    }
  }
  if ((team.status === "draft" || team.status === "cancelled")
    && (team.leader !== null || team.previousLeaders.length > 0 || team.members.length > 0 || team.worktrees.length > 0)) {
    ctx.addIssue({ code: "custom", path: ["status"], message: "draft-has-started-sessions" });
  }
  if (team.status === "completion-pending" && !team.completionReport?.trim()) {
    ctx.addIssue({ code: "custom", path: ["completionReport"], message: "missing-completion-report" });
  }
  if (team.status === "closed" || team.status === "cancelled") {
    if (sessions.some((session) => session.status !== "archived" && session.status !== "removed" && session.status !== "cancelled")) {
      ctx.addIssue({ code: "custom", path: ["status"], message: "team-sessions-not-archived" });
    }
    if (team.worktrees.some((worktree) => worktree.status !== "retained" && worktree.status !== "deleted" && worktree.status !== "cancelled")) {
      ctx.addIssue({ code: "custom", path: ["status"], message: "team-worktrees-not-finalized" });
    }
  }
});
export type TeamRecord = z.infer<typeof TeamRecordSchema>;

/** A versioned, isolated store for one daemon host. Invalid records must not be silently dropped. */
export const TeamCollectionSchema = z.strictObject({
  version: z.literal(2),
  hostId: hostIdSchema,
  teams: z.array(TeamRecordSchema),
}).superRefine((collection, ctx) => {
  const teamIds = new Set<string>();
  const agentIds = new Set<string>();
  const worktreeIds = new Set<string>();
  const worktreePaths = new Set<string>();
  for (const [index, team] of collection.teams.entries()) {
    if (team.hostId !== collection.hostId) ctx.addIssue({ code: "custom", path: ["teams", index, "hostId"], message: "foreign-host" });
    if (teamIds.has(team.id)) ctx.addIssue({ code: "custom", path: ["teams", index, "id"], message: "duplicate-team-id" });
    teamIds.add(team.id);
    for (const session of [team.planner, team.leader, ...team.previousLeaders, ...team.members]) {
      if (!session?.agentId) continue;
      if (agentIds.has(session.agentId)) {
        ctx.addIssue({ code: "custom", path: ["teams", index], message: "agent-belongs-to-another-team" });
      }
      agentIds.add(session.agentId);
    }
    for (const worktree of team.worktrees) {
      if (worktree.status === "deleted") continue;
      if (worktree.workspaceId !== null) {
        if (worktreeIds.has(worktree.workspaceId)) {
          ctx.addIssue({ code: "custom", path: ["teams", index, "worktrees"], message: "worktree-belongs-to-another-team" });
        }
        worktreeIds.add(worktree.workspaceId);
      }
      if (worktree.path !== null) {
        if (worktreePaths.has(worktree.path)) {
          ctx.addIssue({ code: "custom", path: ["teams", index, "worktrees"], message: "worktree-path-belongs-to-another-team" });
        }
        worktreePaths.add(worktree.path);
      }
    }
  }
});
export type TeamCollection = z.infer<typeof TeamCollectionSchema>;

/** Depth 0 is the leader; null signals a missing parent or a cycle in stored member records. */
export function memberDepth(members: ReadonlyMap<string, Pick<TeamMember, "parentMemberId">>, memberId: string | null): number | null {
  let depth = 0;
  const seen = new Set<string>();
  let current = memberId;
  while (current !== null) {
    const member = members.get(current);
    if (!member || seen.has(current)) return null;
    seen.add(current);
    depth++;
    current = member.parentMemberId;
  }
  return depth;
}

/** Names and actual workspace or Paseo parent links are not identity. */
export function teamKey(hostId: string, teamId: string): string {
  return JSON.stringify([hostId, teamId]);
}

export function teamsInWorkspace(teams: readonly TeamRecord[], hostId: string, workspaceId: string): TeamRecord[] {
  return teams.filter((team) => team.hostId === hostId && team.workspaceId === workspaceId);
}

/** At rest, yet a message to it is still reserved: it may start working at any moment. */
function awaitsMessage(session: Pick<TeamSession | TeamMember, "status" | "pendingMessage">): boolean {
  return !!session.pendingMessage && (session.status === "idle" || session.status === "failed");
}

/** A message to a session at rest whose sending never got a clear answer. It may never be settled, so
 * the user can look at the conversation and release it. An acknowledged one was taken by Paseo: its
 * turn only has not been seen yet. */
export function unconfirmedMessage(session: Pick<TeamSession | TeamMember, "status" | "pendingMessage">): TeamSession["pendingMessage"] {
  return awaitsMessage(session) && !session.pendingMessage!.acknowledged ? session.pendingMessage : null;
}

/** A queued request does not use capacity until its creation is reserved. A member at rest keeps its
 * slot while a message to it is reserved. */
export function countsTowardConcurrentLimit(member: TeamMember): boolean {
  return member.status === "creating" || member.status === "creation-failed" || member.status === "running"
    || member.status === "blocked" || member.status === "missing" || awaitsMessage(member);
}

/** Creation failures keep the reservation until reconciled, to prevent duplicate launches on retry. */
export function countsTowardTotalLimit(member: TeamMember): boolean {
  return member.status !== "queued" && member.status !== "cancelled";
}

export function teamMemberCounts(team: Pick<TeamRecord, "members">): { concurrent: number; total: number } {
  let concurrent = 0;
  let total = 0;
  for (const member of team.members) {
    if (countsTowardConcurrentLimit(member)) concurrent++;
    if (countsTowardTotalLimit(member)) total++;
  }
  return { concurrent, total };
}

export type TeamCreationBlock =
  | "team-not-active" | "unknown-role" | "parent-unavailable" | "delegation-denied" | "worktree-denied"
  | "invalid-hierarchy" | "depth-limit" | "concurrent-limit" | "total-limit";

export type TeamCreationDecision =
  | { allowed: true; depth: number }
  | { allowed: false; reason: TeamCreationBlock };

const withinLimit = (count: number, limit: number | null) => limit === null || count <= limit;
const availableParent = (session: TeamSession | TeamMember | null | undefined) =>
  !!session?.agentId && (session.status === "running" || session.status === "idle");

/** Evaluates a new member reservation against the user's approved team-wide limits and role rights. */
export function evaluateMemberCreation(
  team: TeamRecord,
  request: { roleId: string; parentMemberId: string | null; requiresNewWorktree?: boolean },
): TeamCreationDecision {
  if (team.status !== "active") return { allowed: false, reason: "team-not-active" };
  const roles = new Map(team.composition.roles.map((role) => [role.id, role]));
  if (!roles.has(request.roleId)) return { allowed: false, reason: "unknown-role" };
  const members = new Map(team.members.map((member) => [member.id, member]));
  const parent = request.parentMemberId === null ? team.leader : members.get(request.parentMemberId);
  if (!availableParent(parent)) return { allowed: false, reason: "parent-unavailable" };
  if (request.parentMemberId !== null) {
    const permissions = roles.get(members.get(request.parentMemberId)!.roleId)?.permissions;
    if (!permissions?.canDelegate) return { allowed: false, reason: "delegation-denied" };
    if (request.requiresNewWorktree && !permissions.canCreateWorktree) return { allowed: false, reason: "worktree-denied" };
  }
  const parentDepth = memberDepth(members, request.parentMemberId);
  if (parentDepth === null) return { allowed: false, reason: "invalid-hierarchy" };
  const depth = parentDepth + 1;
  const limits = team.composition.limits;
  if (!withinLimit(depth, limits.delegationDepth)) return { allowed: false, reason: "depth-limit" };
  const counts = teamMemberCounts(team);
  if (!withinLimit(counts.total + 1, limits.totalMembers)) return { allowed: false, reason: "total-limit" };
  if (!withinLimit(counts.concurrent + 1, limits.concurrentMembers)) return { allowed: false, reason: "concurrent-limit" };
  return { allowed: true, depth };
}

/** A member that still holds its single-staffed role: queued, being created (including a failed
 * creation that is retried under the same reservation), running, blocked or idle. A failed, missing
 * or ended member frees the role so a replacement can be requested, unless a message that may still
 * arrive could set the failed one to work again. */
const ROLE_HOLDING_STATUSES: ReadonlySet<TeamMember["status"]> = new Set(["queued", "creating", "creation-failed", "running", "blocked", "idle"]);

type RoleHoldingTeam = Pick<TeamRecord, "members"> & { leader: Pick<TeamSession, "agentId"> | null };

/** A reservation without an agent whose requesting session was replaced or ended. Its launch is
 * never retried under a new parent (operations.spawnMember), so only the user can resolve it. */
export function reservationParentReplaced(team: RoleHoldingTeam, member: TeamMember): boolean {
  if (member.agentId || !member.parentAgentId || !["queued", "creating", "creation-failed"].includes(member.status)) return false;
  const parent = member.parentMemberId === null ? team.leader : team.members.find(candidate => candidate.id === member.parentMemberId);
  if (!parent || ("status" in parent && ["archived", "removed", "cancelled"].includes(parent.status as string))) return true;
  return parent.agentId !== member.parentAgentId;
}

/** A queued orphan certainly never started, so it holds no role and no lifetime slot. A creation
 * attempt from a replaced requester might have produced an agent: it keeps both until archived. */
export function orphanedReservation(team: RoleHoldingTeam, member: TeamMember): boolean {
  return member.status === "queued" && reservationParentReplaced(team, member);
}

/** A member another member of the same role requested to take part of its own task. It reports to
 * that member, so it never holds the role: follow-up work for the role still goes to the holder. */
export function isRoleHelper(team: Pick<TeamRecord, "members">, member: Pick<TeamMember, "roleId" | "parentMemberId">): boolean {
  if (member.parentMemberId === null) return false;
  return team.members.find(candidate => candidate.id === member.parentMemberId)?.roleId === member.roleId;
}

/** Members of a role that still hold it, oldest first. */
export function roleHolders(team: RoleHoldingTeam, roleId: string): TeamMember[] {
  return team.members.filter(member => member.roleId === roleId && (ROLE_HOLDING_STATUSES.has(member.status) || awaitsMessage(member))
    && !orphanedReservation(team, member) && !isRoleHelper(team, member));
}

/** The live member of a single-staffed role, if any. Pool roles never have one. If an earlier member
 * came back after a replacement was requested (missing, then observed again), the newest one is it. */
export function liveSingleRoleMember(team: RoleHoldingTeam & Pick<TeamRecord, "composition">, roleId: string): TeamMember | undefined {
  const role = team.composition.roles.find(candidate => candidate.id === roleId);
  if (!role || roleStaffing(role) !== "single") return undefined;
  return roleHolders(team, roleId).at(-1);
}

/** Resuming an existing idle/failed agent consumes concurrency but never increases lifetime creations. */
export function evaluateMemberRun(team: TeamRecord, memberId: string):
  { allowed: true } | { allowed: false; reason: "team-not-active" | "member-unavailable" | "concurrent-limit" } {
  if (team.status !== "active") return { allowed: false, reason: "team-not-active" };
  const member = team.members.find((candidate) => candidate.id === memberId);
  if (!member?.agentId || !["idle", "failed", "running", "blocked"].includes(member.status)) {
    return { allowed: false, reason: "member-unavailable" };
  }
  // Steering a turn already occupying a slot does not start a new concurrent run.
  if (countsTowardConcurrentLimit(member)) return { allowed: true };
  return withinLimit(teamMemberCounts(team).concurrent + 1, team.composition.limits.concurrentMembers)
    ? { allowed: true } : { allowed: false, reason: "concurrent-limit" };
}
