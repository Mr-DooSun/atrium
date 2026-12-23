import { z } from "zod";

/** Questions the planner asks the user before its first proposal. Kept on the draft's record only
 * while it is a draft (server/team/store.ts drops it afterwards) and never sent with the record:
 * older clients parse records strictly, so it travels in its own subscription (planning-rpc.ts). */
export const MAX_QUESTION_ROUNDS = 2;
export const MAX_ROUND_QUESTIONS = 3;
export const MAX_QUESTION_TEXT = 300;
export const MAX_QUESTION_OPTIONS = 4;
export const MAX_OPTION_LABEL = 80;
export const MAX_OPTION_DESCRIPTION = 200;
export const MAX_ANSWER_TEXT = 2000;

const id = z.string().min(1).max(100).regex(/^[a-zA-Z0-9_-]+$/);
const timestamp = z.iso.datetime();

/** What the planner sends (team_ask_user). No options means a free answer only. */
export const TeamQuestionInputSchema = z.strictObject({
  question: z.string().trim().min(1).max(MAX_QUESTION_TEXT),
  options: z.array(z.strictObject({
    label: z.string().trim().min(1).max(MAX_OPTION_LABEL),
    description: z.string().trim().min(1).max(MAX_OPTION_DESCRIPTION).optional(),
  })).min(2).max(MAX_QUESTION_OPTIONS).optional(),
  multiple: z.boolean().optional(),
});
export type TeamQuestionInput = z.infer<typeof TeamQuestionInputSchema>;
export const TeamQuestionsInputSchema = z.array(TeamQuestionInputSchema).min(1).max(MAX_ROUND_QUESTIONS);

/** One answer per question, by position. Options are named by their index; an empty answer leaves
 * the question to the planner's assumption. */
export const TeamAnswerSchema = z.strictObject({
  choices: z.array(z.number().int().nonnegative().max(MAX_QUESTION_OPTIONS - 1)).max(MAX_QUESTION_OPTIONS),
  text: z.string().max(MAX_ANSWER_TEXT),
});
export type TeamAnswer = z.infer<typeof TeamAnswerSchema>;

export const TeamQuestionRoundSchema = z.strictObject({
  id,
  askedAt: timestamp,
  questions: TeamQuestionsInputSchema,
  /** Absent while the round waits for the user. */
  resolution: z.strictObject({
    /** "chat": the planner went on after the user wrote in its conversation instead. */
    kind: z.enum(["answered", "skipped", "chat"]),
    at: timestamp,
    answers: z.array(TeamAnswerSchema).max(MAX_ROUND_QUESTIONS),
    /** False until the planner is known to have the message; the screen then offers to resend it. */
    delivered: z.boolean(),
  }).optional(),
});
export type TeamQuestionRound = z.infer<typeof TeamQuestionRoundSchema>;

export const TeamPlanningSchema = z.strictObject({
  /** Only "off" is ever written; absent means the planner may ask. */
  questions: z.literal("off").optional(),
  rounds: z.array(TeamQuestionRoundSchema).max(MAX_QUESTION_ROUNDS).optional(),
});
export type TeamPlanning = z.infer<typeof TeamPlanningSchema>;

type Draft = { planning?: TeamPlanning; composition: { roles: readonly unknown[]; leaderInstructions: string } };

/** A draft with roles or lead instructions has something to review; questions are over. */
export function hasProposal(composition: Draft["composition"]): boolean {
  return composition.roles.length > 0 || composition.leaderInstructions.trim().length > 0;
}
export const plannerQuestionsOff = (planning: TeamPlanning | undefined): boolean => planning?.questions === "off";
export const openRound = (planning: TeamPlanning | undefined): TeamQuestionRound | undefined =>
  planning?.rounds?.find(round => !round.resolution);
/** Answered or skipped, but the planner is not known to have received it. */
export const undeliveredRound = (planning: TeamPlanning | undefined): TeamQuestionRound | undefined =>
  planning?.rounds?.find(round => round.resolution && !round.resolution.delivered);

/** How many more rounds the planner may ask. Rounds count on the draft, not on the session. */
export function questionRoundsLeft(team: Draft): number {
  const rounds = team.planning?.rounds ?? [];
  if (plannerQuestionsOff(team.planning) || hasProposal(team.composition) || rounds.some(round => round.resolution?.kind === "skipped")) return 0;
  return MAX_QUESTION_ROUNDS - rounds.length;
}

/** Stable per round, so a resend is recognized as the same message. */
export const roundMessageId = (round: Pick<TeamQuestionRound, "id">): string => "planner-answer-" + round.id;

/** True when the answers fit the round: one per question, existing options, one choice unless multiple. */
export function answersFit(round: Pick<TeamQuestionRound, "questions">, answers: readonly TeamAnswer[]): boolean {
  return answers.length === round.questions.length && answers.every((answer, index) => {
    const { options = [], multiple } = round.questions[index];
    return new Set(answer.choices).size === answer.choices.length && answer.choices.every(choice => choice < options.length)
      && (multiple || answer.choices.length <= 1);
  }) && answers.some(isAnswered);
}
export const isAnswered = (answer: TeamAnswer): boolean => answer.choices.length > 0 || answer.text.trim().length > 0;

/** The questions and the user's answers as plain text for the planner and the lead. */
export function describeRound(round: TeamQuestionRound): string {
  const { resolution } = round;
  return round.questions.map((question, index) => {
    const answer = resolution?.answers[index];
    const parts = answer ? [...answer.choices.map(choice => question.options?.[choice]?.label ?? ""), answer.text.trim()].filter(Boolean) : [];
    const said = parts.length ? parts.join("; ")
      : resolution?.kind === "chat" ? "(answered in the planner conversation)" : "(not answered; use a reasonable assumption)";
    return `Q: ${question.question}\nA: ${said}`;
  }).join("\n");
}
