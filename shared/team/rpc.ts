import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";
import { TEAM_GOAL_IMAGE_MAX_COUNT, TeamGoalImageSchema } from "./attachments";
import { TeamCollectionSchema, TeamCompositionSchema, TeamIdSchema, TeamRecordSchema, TeamOriginSchema, MAX_TEAM_ORIGIN_CONTEXT } from "./model";

const hostId = z.string().min(1).max(256).regex(/^\S+$/);
const scopeId = z.string().min(1).max(4096);
const revision = z.number().int().nonnegative();
const scope = { hostId, projectId: scopeId };

// Error codes travel without raw filesystem, SDK or validation details. The UI translates them.
export const TeamRpcErrorCodeSchema = z.enum([
  "host-unavailable", "host-mismatch", "scope-unavailable", "project-missing", "workspace-missing",
  "workspace-project-mismatch", "storage-unavailable", "storage-corrupt", "invalid-team", "not-draft", "invalid-attachment",
]);
export type TeamRpcErrorCode = z.infer<typeof TeamRpcErrorCodeSchema>;
const error = z.strictObject({ status: z.literal("error"), code: TeamRpcErrorCodeSchema });
const notFound = z.strictObject({ status: z.literal("not-found") });

export const TeamMutationResultSchema = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("saved"), team: TeamRecordSchema }),
  z.strictObject({ status: z.literal("conflict"), team: TeamRecordSchema }),
  notFound,
  error,
]);
export type TeamMutationResult = z.infer<typeof TeamMutationResultSchema>;

export const TeamListResultSchema = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("ready"), collection: TeamCollectionSchema }),
  error,
]);
export type TeamListResult = z.infer<typeof TeamListResultSchema>;

export const TeamGetResultSchema = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("ready"), team: TeamRecordSchema }),
  notFound,
  error,
]);
export type TeamGetResult = z.infer<typeof TeamGetResultSchema>;

export const listTeams = defineRpc({ name: "team.list", input: z.strictObject({ hostId }), output: TeamListResultSchema });
export const getTeam = defineRpc({ name: "team.get", input: z.strictObject({ hostId, id: TeamIdSchema }), output: TeamGetResultSchema });

/** A client-generated ID makes retries safe; an existing ID always returns a conflict.
 * `images` are goal attachments; the server checks them again, writes them to files and keeps
 * only references on the record (`TeamRecord.goalImages`). A bad list returns "invalid-attachment". */
export const createTeam = defineRpc({
  name: "team.create",
  input: z.strictObject({
    ...scope, id: TeamIdSchema, composition: TeamCompositionSchema, origin: TeamOriginSchema.optional(),
    images: z.array(TeamGoalImageSchema).max(TEAM_GOAL_IMAGE_MAX_COUNT).optional(),
    /** Sent only to turn planner questions off, so a host without them still accepts the rest. */
    plannerQuestions: z.literal("off").optional(),
  }),
  output: TeamMutationResultSchema,
});

export const cloneTeam = defineRpc({
  name: "team.clone",
  input: z.strictObject({ ...scope, id: TeamIdSchema, sourceId: TeamIdSchema, expectedRevision: revision, name: z.string().trim().min(1).max(200).optional() }),
  output: TeamMutationResultSchema,
});

/** Draft edits expose only composition, never the team status, sessions, ownership or counters. */
export const saveTeamDraft = defineRpc({
  name: "team.draft.save",
  input: z.strictObject({ hostId, id: TeamIdSchema, expectedRevision: revision, composition: TeamCompositionSchema,
    /** Sent only to change the saved choice, before the planner starts. */
    plannerQuestions: z.enum(["on", "off"]).optional() }),
  output: TeamMutationResultSchema,
});

/** Snapshot on connect and after every committed storage change. Reconnect obtains current state. */
export const teamSnapshots = defineSubscription({
  name: "team.snapshots",
  // Client generation forces the SDK to reopen a terminal subscription; never used for routing.
  input: z.strictObject({ hostId, reconnect: z.number().int().nonnegative().optional() }),
  event: TeamListResultSchema,
});

/** The same feed for a client that follows it: every team once, then only what changed. A host can hold
 * megabytes of teams, and the app keeps up to 128 received events of a subscription in memory, so
 * the whole list must not travel with every change. `sequence` grows by one per event; a client that
 * misses one asks again. An Atrium without this subscription still has `teamSnapshots`, which stays
 * as it is for older clients. */
export const teamChanges = defineSubscription({
  name: "team.changes",
  input: teamSnapshots.input,
  event: z.discriminatedUnion("status", [
    z.object({ status: z.literal("ready"), collection: TeamCollectionSchema, sequence: revision }),
    z.object({ status: z.literal("changed"), hostId, sequence: revision, teams: z.array(TeamRecordSchema), removed: z.array(TeamIdSchema) }),
    error,
  ]),
});
export type TeamChangesEvent = z.infer<typeof teamChanges.event>;

/** Explicit session context preview. No context is sent to an agent by this read-only call. */
export const previewTeamOrigin = defineRpc({
  name: "team.origin.preview",
  input: z.strictObject({ ...scope, agentId: scopeId }),
  output: z.discriminatedUnion("status", [
    z.strictObject({ status: z.literal("ready"), context: z.string().max(MAX_TEAM_ORIGIN_CONTEXT) }),
    error,
  ]),
});
