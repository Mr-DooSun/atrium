import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { TeamCompositionSchema, TeamIdSchema, TeamRecordSchema, TeamTaskSummarySchema } from "./model";
import { TeamRpcErrorCodeSchema } from "./rpc";

const hostId = z.string().min(1).max(256).regex(/^\S+$/);
const revision = z.number().int().nonnegative();
const scope = { hostId, id: TeamIdSchema };
const withRevision = { ...scope, expectedRevision: revision };

export const TeamOperationErrorCodeSchema = z.enum([
  ...TeamRpcErrorCodeSchema.options,
  "other-host", "invalid-target", "workspace-unavailable", "agent-unavailable", "ownership-mismatch",
  "provider-unavailable", "invalid-model", "mixed-provider-required", "leader-ai-required", "mode-required", "invalid-parent", "has-descendants", "cli-failed", "sdk-failed",
  "invalid-state", "session-unavailable", "team-not-active", "unknown-role", "parent-unavailable",
  "delegation-denied", "worktree-denied", "invalid-hierarchy", "depth-limit", "concurrent-limit",
  "total-limit", "member-unavailable", "role-has-member", "request-conflict", "not-current-leader", "role-in-use",
  "invalid-assignee", "task-not-found", "task-edit-denied", "drop-reason-required", "tasks-remaining",
  "task-limit", "reserved-message-id", "message-id-used", "message-unconfirmed",
  "questions-closed", "questions-pending", "already-answered", "invalid-answer",
]);
export type TeamOperationErrorCode = z.infer<typeof TeamOperationErrorCodeSchema>;
export const TeamOperationResultSchema = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("saved"), team: TeamRecordSchema }),
  z.strictObject({ status: z.literal("conflict"), team: TeamRecordSchema }),
  z.strictObject({ status: z.literal("not-found") }),
  z.strictObject({ status: z.literal("error"), code: TeamOperationErrorCodeSchema, remainingTasks: z.array(TeamTaskSummarySchema).optional() }),
]);
export type TeamOperationResult = z.infer<typeof TeamOperationResultSchema>;

export const startTeamPlanner = defineRpc({
  name: "team.planner.start",
  input: z.strictObject(withRevision),
  output: TeamOperationResultSchema,
});
export const approveTeam = defineRpc({
  name: "team.approve",
  input: z.strictObject(withRevision),
  output: TeamOperationResultSchema,
});
export const updateTeamComposition = defineRpc({
  name: "team.composition.update",
  input: z.strictObject({ ...withRevision, composition: TeamCompositionSchema }),
  output: TeamOperationResultSchema,
});
export const teamCommand = defineRpc({
  name: "team.command",
  input: z.strictObject({ ...withRevision, command: z.enum(["cancel", "pause", "resume", "close", "replace-leader"]) }),
  output: TeamOperationResultSchema,
});
export const teamSessionCommand = defineRpc({
  name: "team.session.command",
  input: z.strictObject({ ...withRevision, sessionId: TeamIdSchema, command: z.enum(["stop", "archive", "retry"]) }),
  output: TeamOperationResultSchema,
});
export const sendTeamMessage = defineRpc({
  name: "team.message.send",
  input: z.strictObject({ ...scope, sessionId: TeamIdSchema, message: z.string().trim().min(1), messageId: TeamIdSchema, expectedRevision: revision.optional() }),
  output: TeamOperationResultSchema,
});
/** The user looked at the conversation and gives up waiting for this message. Nothing is sent again.
 * expectedRevision is the one the user was shown: the same message sent again meanwhile has the same ID
 * and digest, yet it is another attempt. */
export const releaseTeamMessage = defineRpc({
  name: "team.message.release",
  input: z.strictObject({ ...scope, sessionId: TeamIdSchema, messageId: TeamIdSchema, digest: z.string().regex(/^[0-9a-f]{64}$/), expectedRevision: revision }),
  output: TeamOperationResultSchema,
});
export const refreshTeam = defineRpc({
  name: "team.refresh",
  input: z.strictObject(scope),
  output: TeamOperationResultSchema,
});

/** Current, read-only diagnostics; never persist new fields in historical team records. */
export const TeamClosureIssueSchema = z.strictObject({
  sessionId: TeamIdSchema.optional(),
  worktreeId: TeamIdSchema.optional(),
  reason: z.enum(["pending", "ownership", "descendants", "lookup", "worktree"]),
});
export type TeamClosureIssue = z.infer<typeof TeamClosureIssueSchema>;
export const inspectTeamClosure = defineRpc({
  name: "team.closure.inspect",
  input: z.strictObject(scope),
  output: z.discriminatedUnion("status", [
    z.strictObject({ status: z.literal("ready"), hostId, id: TeamIdSchema, revision, issues: z.array(TeamClosureIssueSchema) }),
    z.strictObject({ status: z.literal("not-found") }),
    z.strictObject({ status: z.literal("error"), code: TeamOperationErrorCodeSchema }),
  ]),
});

/** Worktree inspection is read-only and reports uncertainty instead of inferring safety. */
export const TeamWorktreeInspectionSchema = z.strictObject({
  id: TeamIdSchema,
  kind: z.enum(["primary", "member"]),
  branch: z.string().optional(),
  path: z.string().optional(),
  state: z.enum(["safe", "dirty", "unmerged", "in-use", "unknown", "deleted", "not-applicable"]),
});
export const inspectTeamWorktrees = defineRpc({
  name: "team.worktree.inspect",
  input: z.strictObject(scope),
  output: z.discriminatedUnion("status", [
    z.strictObject({ status: z.literal("ready"), worktrees: z.array(TeamWorktreeInspectionSchema) }),
    z.strictObject({ status: z.literal("not-found") }),
    z.strictObject({ status: z.literal("error"), code: TeamOperationErrorCodeSchema }),
  ]),
});
export const cleanTeamWorktree = defineRpc({
  name: "team.worktree.clean",
  input: z.strictObject({ ...withRevision, worktreeId: TeamIdSchema, kind: z.enum(["primary", "member"]).optional(),
    /** The user saw the branch is not on the base yet and removes the folder anyway; the branch stays. */
    allowUnmerged: z.boolean().optional() }),
  output: TeamOperationResultSchema,
});
export const deleteTeamRecord = defineRpc({
  name: "team.record.delete",
  input: z.strictObject(withRevision),
  output: z.discriminatedUnion("status", [
    z.strictObject({ status: z.literal("deleted") }),
    z.strictObject({ status: z.literal("conflict"), team: TeamRecordSchema }),
    z.strictObject({ status: z.literal("not-found") }),
    z.strictObject({ status: z.literal("error"), code: TeamOperationErrorCodeSchema }),
  ]),
});

/** Archive the workspaces every session has left (see server/team/workspace-sweep.ts). */
export const sweepWorkspaces = defineRpc({
  name: "workspace.sweep",
  input: z.strictObject({ hostId, dryRun: z.boolean().optional() }),
  output: z.discriminatedUnion("status", [
    z.strictObject({
      status: z.literal("ready"),
      archived: z.array(z.string()),
      kept: z.array(z.strictObject({ id: z.string(), reason: z.string() })),
      teams: z.array(z.string()),
    }),
    z.strictObject({ status: z.literal("error"), code: TeamOperationErrorCodeSchema }),
  ]),
});

/** Read-only comparison of team records, Paseo sessions and leftover workspaces on one host. */
const AuditWorkspaceSchema = z.strictObject({ id: z.string(), name: z.string().nullable(), worktree: z.boolean(), reason: z.string() });
export const auditArchive = defineRpc({
  name: "archive.audit",
  input: z.strictObject({ hostId }),
  output: z.discriminatedUnion("status", [
    z.strictObject({
      status: z.literal("ready"),
      sessions: z.array(z.strictObject({
        teamId: z.string(), teamName: z.string(), agentId: z.string(), title: z.string().nullable(),
        reason: z.enum(["team-ended", "session-archived"]),
      })),
      archivable: z.array(AuditWorkspaceSchema),
      kept: z.array(AuditWorkspaceSchema),
      closing: z.array(z.strictObject({ teamId: z.string(), teamName: z.string() })),
    }),
    z.strictObject({ status: z.literal("error"), code: TeamOperationErrorCodeSchema }),
  ]),
});
/** Archive what the audit found finished: open sessions the record ended, then empty workspaces. */
export const repairArchive = defineRpc({
  name: "archive.repair",
  input: z.strictObject({ hostId }),
  output: z.discriminatedUnion("status", [
    z.strictObject({
      status: z.literal("ready"),
      archivedSessions: z.array(z.string()),
      skippedSessions: z.array(z.strictObject({ agentId: z.string(), reason: z.enum(["busy", "descendants", "unavailable", "archive-failed"]) })),
      archived: z.array(z.string()),
      kept: z.array(z.strictObject({ id: z.string(), reason: z.string() })),
    }),
    z.strictObject({ status: z.literal("error"), code: TeamOperationErrorCodeSchema }),
  ]),
});
