// The settings screen for other programs that may run teams. Like every RPC of a plugin, any process
// that can reach the daemon may call these; docs/external-team-api.md (section 3) says so.
import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

const result = z.discriminatedUnion("status", [
  z.object({ status: z.literal("ready"), enabled: z.boolean() }),
  z.object({ status: z.literal("error"), code: z.literal("storage-error") }),
]);
export type ExternalProgramsResult = z.infer<typeof result>;

export const readExternalPrograms = defineRpc({ name: "external.programs.read", input: z.strictObject({}), output: result });
export const enableExternalPrograms = defineRpc({ name: "external.programs.enable", input: z.strictObject({ enabled: z.boolean() }), output: result });
