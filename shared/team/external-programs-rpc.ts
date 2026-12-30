// The settings screen for other programs that may run teams. Like every RPC of a plugin, any process
// that can reach the daemon may call these; docs/external-team-api.md (section 3) says so.
import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { TeamIdSchema } from "./model";

export const MAX_EXTERNAL_PROGRAMS = 20;
export const EXTERNAL_PROGRAM_NAME_MAX = 60;

const ProgramSchema = z.object({ id: TeamIdSchema, name: z.string(), createdAt: z.string(), tokenIssuedAt: z.string() });
export type ExternalProgramSummary = z.infer<typeof ProgramSchema>;
const state = { enabled: z.boolean(), programs: z.array(ProgramSchema) };
const ready = z.object({ status: z.literal("ready"), ...state });
/** The token is in this answer only; nothing keeps it. */
const issued = z.object({ status: z.literal("issued"), programId: TeamIdSchema, token: z.string(), ...state });
const ErrorCodeSchema = z.enum(["storage-error", "name-taken", "too-many", "not-found"]);
export type ExternalProgramsErrorCode = z.infer<typeof ErrorCodeSchema>;
const error = z.object({ status: z.literal("error"), code: ErrorCodeSchema });
const readyResult = z.discriminatedUnion("status", [ready, error]);
const issuedResult = z.discriminatedUnion("status", [issued, error]);
export type ExternalProgramsResult = z.infer<typeof readyResult>;
export type ExternalTokenResult = z.infer<typeof issuedResult>;

export const readExternalPrograms = defineRpc({ name: "external.programs.read", input: z.strictObject({}), output: readyResult });
export const enableExternalPrograms = defineRpc({ name: "external.programs.enable", input: z.strictObject({ enabled: z.boolean() }), output: readyResult });
export const addExternalProgram = defineRpc({
  name: "external.programs.add", input: z.strictObject({ name: z.string().trim().min(1).max(EXTERNAL_PROGRAM_NAME_MAX) }), output: issuedResult,
});
export const renewExternalToken = defineRpc({ name: "external.programs.renew", input: z.strictObject({ id: TeamIdSchema }), output: issuedResult });
export const removeExternalProgram = defineRpc({ name: "external.programs.remove", input: z.strictObject({ id: TeamIdSchema }), output: readyResult });
