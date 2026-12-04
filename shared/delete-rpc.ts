import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/** IDs are opaque, exact identifiers (never CLI prefixes or option arguments). */
export const deleteIdSchema = z.string().min(1).refine((id) => !id.startsWith("-") && !/[\s\x00-\x1f\x7f]/.test(id), "Invalid delete ID.");
export const deleteErrorCodeSchema = z.enum([
  "agent-running", "dirty-worktree", "other-host", "not-found", "cli-failed", "in-flight",
]);
export type DeleteErrorCode = z.infer<typeof deleteErrorCodeSchema>;

/** Map code to localized UI text; detail is a short English fallback.
 * A CLI failure can mean a multi-agent deletion completed only in part: refresh the sidebar.
 * in-flight means another delete is already underway on this daemon; do not enqueue a retry.
 * deleted contains agent IDs for agent.delete and the project + archived workspace IDs for
 * project.delete. Project removal uses Paseo's own semantics (archives workspace contents).
 */
export const deleteOutputSchema = z.discriminatedUnion("ok", [
  // keptWorkspaces (session delete): emptied workspaces left in place, e.g. a worktree with
  // uncommitted changes. Each other workspace the deleted sessions left empty was archived.
  z.object({ ok: z.literal(true), deleted: z.array(deleteIdSchema), keptWorkspaces: z.number().int().min(0).optional() }),
  z.object({ ok: z.literal(false), code: deleteErrorCodeSchema, detail: z.string() }),
]);
export type DeleteOutput = z.infer<typeof deleteOutputSchema>;

export const agentDeleteInputSchema = z.object({ agentId: deleteIdSchema, hostId: deleteIdSchema });
export const projectDeleteInputSchema = z.object({ projectId: deleteIdSchema, hostId: deleteIdSchema });
export const deleteAgent = defineRpc({ name: "agent.delete", input: agentDeleteInputSchema, output: deleteOutputSchema });
export const deleteProject = defineRpc({ name: "project.delete", input: projectDeleteInputSchema, output: deleteOutputSchema });
