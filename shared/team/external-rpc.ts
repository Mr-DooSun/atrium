// The contract other programs on this computer use to run a team: docs/external-team-api.md. Change
// that document with this file. Within version 1, fields and values are only ever added.
import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { TeamIdSchema } from "./model";

export const EXTERNAL_CONTRACT_VERSIONS = [1] as const;
/** Teams under one program name that have not ended yet: it stops a mistake, not a program that changes its name. */
export const MAX_OPEN_EXTERNAL_TEAMS = 5;
export const MAX_EXTERNAL_INPUT_BYTES = 1024 * 1024;
export const MAX_EXTERNAL_MESSAGE = 100_000;
export const MAX_QUESTION_TEXT = 4000;

const name = z.string().max(200).refine(value => value.trim().length > 0);
const instructions = z.string().max(20_000);
const option = z.string().max(200).refine(value => value.trim().length > 0).optional();
const profileId = z.string().max(200).regex(/^[a-z][a-z0-9-]*$/);
/** What a program calls itself. It keeps the teams of several programs apart and proves nothing. */
export const ExternalProgramSchema = z.string().max(60).regex(/^[a-z][a-z0-9-]*$/);

const AiSchema = z.strictObject({ profile: profileId, model: option, reasoning: option, mode: option });
export type ExternalAi = z.infer<typeof AiSchema>;
/** An allowed profile, with the settings to use when a session moves to it. */
export const ExternalProfileSchema = z.strictObject({ id: profileId, model: option, reasoning: option, mode: option });
export type ExternalProfile = z.infer<typeof ExternalProfileSchema>;

const target = { program: ExternalProgramSchema, requestId: TeamIdSchema };
export const ExternalInfoInputSchema = z.strictObject({});
export const ExternalCreateInputSchema = z.strictObject({
  ...target,
  project: z.union([z.strictObject({ id: z.string().min(1).max(4096) }), z.strictObject({ path: z.string().min(1).max(4096) })]),
  name,
  goal: z.string().max(50_000).refine(value => value.trim().length > 0),
  lead: z.strictObject({ instructions: instructions.optional(), ai: AiSchema }),
  roles: z.array(z.strictObject({
    id: TeamIdSchema, name, instructions, ai: AiSchema,
    staffing: z.enum(["single", "pool"]).optional(),
    canCreateWorktree: z.boolean().optional(),
    canDelegate: z.boolean().optional(),
  })).max(20),
  members: z.strictObject({
    concurrent: z.number().int().min(0).max(20),
    total: z.number().int().min(0).max(100),
    delegationDepth: z.number().int().min(1).max(5).optional(),
  }),
  profiles: z.array(ExternalProfileSchema).min(1).max(20),
}).superRefine((input, ctx) => {
  const issue = (path: (string | number)[]) => ctx.addIssue({ code: "custom", path, message: "invalid" });
  const repeated = (ids: string[], at: string) => ids.forEach((id, index) => { if (ids.indexOf(id) !== index) issue([at, index, "id"]); });
  repeated(input.roles.map(role => role.id), "roles");
  repeated(input.profiles.map(profile => profile.id), "profiles");
  const allowed = new Set(input.profiles.map(profile => profile.id));
  if (!allowed.has(input.lead.ai.profile)) issue(["lead", "ai", "profile"]);
  input.roles.forEach((role, index) => { if (!allowed.has(role.ai.profile)) issue(["roles", index, "ai", "profile"]); });
});
export type ExternalCreateInput = z.infer<typeof ExternalCreateInputSchema>;
export const ExternalTeamInputSchema = z.strictObject(target);
export const ExternalMessageInputSchema = z.strictObject({
  ...target, messageId: TeamIdSchema, text: z.string().max(MAX_EXTERNAL_MESSAGE).refine(value => value.trim().length > 0),
});
export const ExternalCloseInputSchema = z.strictObject({ ...target, reportId: z.string().min(1).max(200).optional() });

/** Whether the same request may work when it is sent again unchanged. */
export const EXTERNAL_ERRORS = {
  "disabled": false, "invalid-input": false, "not-found": false, "request-conflict": false,
  "team-removed": false, "project-not-found": false, "profile-unavailable": false, "model-unavailable": false,
  "team-limit": true, "not-ready": true, "team-paused": true, "limit-waiting": true, "team-ended": false,
  "lead-unavailable": false, "lead-busy": true, "message-conflict": false, "not-finished": false, "report-changed": false,
  "sessions-working": true, "other-sessions": false, "record-lost": false, "storage-error": false,
  "workspace-failed": true, "start-interrupted": false, "host-unavailable": true, "internal": true,
} as const satisfies Record<string, boolean>;
export type ExternalErrorCode = keyof typeof EXTERNAL_ERRORS;
export type ExternalFailure = { status: "error"; code: ExternalErrorCode; retryable: boolean; fields?: string[] };

export type ExternalTeamState = "starting" | "active" | "paused" | "completion-pending" | "cancelling" | "cancelled" | "closing" | "closed";
export type ExternalLimitReason = "all-profiles-limited" | "no-allowed-profile" | "switch-unsupported" | "switch-failed" | "reset-unknown";
export type ExternalLimit = {
  state: "switching" | "waiting" | "needs-person";
  resetsAt: string | null;
  sessions: { sessionId: string; profile: string; reason: ExternalLimitReason | null; resetsAt: string | null }[];
};
export type ExternalQuestion = {
  id: string; kind: "permission" | "question" | "plan" | "lead-idle"; sessionId: string; text: string; options: string[];
};
export type ExternalCheckout = { branch: string | null; path: string | null; state: "pending" | "present" | "removed" };
export type ExternalSession = {
  id: string; kind: "lead" | "member"; roleId: string | null;
  status: "queued" | "starting" | "working" | "waiting" | "idle" | "failed" | "missing" | "ended";
  profile: { requested: string; actual: string | null; model: string | null };
};
export type ExternalTeam = {
  requestId: string; teamId: string; name: string;
  project: { id: string; path: string | null };
  state: ExternalTeamState;
  outcome: "completed" | "cancelled" | "ended-by-user" | null;
  startProblem: { code: ExternalErrorCode; retryable: boolean } | null;
  createdAt: string; updatedAt: string; closedAt: string | null;
  tasks: {
    total: number;
    counts: Record<"todo" | "in_progress" | "blocked" | "review" | "done" | "dropped", number>;
    items: { id: string; title: string; status: string; sessionId: string | null }[];
  };
  questions: ExternalQuestion[];
  report: { id: string; text: string } | null;
  workspace: ExternalCheckout | null;
  worktrees: ExternalCheckout[];
  sessions: ExternalSession[];
  limit: ExternalLimit | null;
  close: { ready: boolean; blockedBy: ExternalErrorCode[] };
};
export type ExternalInfo = {
  status: "ok"; versions: number[]; enabled: boolean; features: string[]; hostId: string;
};

// Paseo reports a refused input as the validator's own text. These take anything, and the handler
// answers with "invalid-input" and where, never with what was sent.
const external = (method: string) => defineRpc({ name: method, input: z.unknown(), output: z.unknown() });
export const externalInfo = external("external.info");
export const externalTeamCreate = external("external.v1.team.create");
export const externalTeamStatus = external("external.v1.team.status");
export const externalTeamMessage = external("external.v1.team.message");
export const externalTeamCancel = external("external.v1.team.cancel");
export const externalTeamClose = external("external.v1.team.close");
