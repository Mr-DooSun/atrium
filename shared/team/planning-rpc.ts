import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";
import { MAX_ROUND_QUESTIONS, TeamAnswerSchema, TeamPlanningSchema } from "./planning";
import { TeamIdSchema } from "./model";
import { TeamOperationResultSchema } from "./operations-rpc";
import { TeamRpcErrorCodeSchema } from "./rpc";

const hostId = z.string().min(1).max(256).regex(/^\S+$/);

/** The planner questions of a host's drafts, apart from the team records: a client older than this
 * feature parses records strictly and would lose the host's whole list over one unknown field.
 * An installation without this subscription does not support planner questions. */
export const TeamPlanningEventSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("ready"), hostId, teams: z.array(z.object({ id: TeamIdSchema, planning: TeamPlanningSchema })) }),
  z.object({ status: z.literal("error"), code: TeamRpcErrorCodeSchema }),
]);
export type TeamPlanningEvent = z.infer<typeof TeamPlanningEventSchema>;
export const teamPlanningSnapshots = defineSubscription({
  name: "team.planning.snapshots",
  // Without a host the serving daemon answers for itself and says who it is.
  input: z.strictObject({ hostId: hostId.optional(), reconnect: z.number().int().nonnegative().optional() }),
  event: TeamPlanningEventSchema,
});

/** Resolves one round of questions. The round ID is the key: a round resolved elsewhere is refused
 * as "already-answered". "resend" delivers the stored answer again under the same message ID. */
export const answerTeamPlanner = defineRpc({
  name: "team.planner.answer",
  input: z.strictObject({
    hostId, id: TeamIdSchema, roundId: TeamIdSchema,
    reply: z.discriminatedUnion("kind", [
      z.strictObject({ kind: z.literal("answer"), answers: z.array(TeamAnswerSchema).min(1).max(MAX_ROUND_QUESTIONS) }),
      z.strictObject({ kind: z.literal("skip") }),
      z.strictObject({ kind: z.literal("resend") }),
    ]),
  }),
  output: TeamOperationResultSchema,
});
export type PlannerReply = z.infer<typeof answerTeamPlanner.input>["reply"];
