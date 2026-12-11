import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { TeamRecordSchema } from "./model";

export const teamArchiveTargetSchema = z.strictObject({
  hostId: z.string().min(1), kind: z.enum(["agent", "workspace", "team"]), id: z.string().min(1),
  /** The user agreed to archive the sessions opened under the team's sessions (extraAgentIds) too. */
  includeDescendants: z.boolean().optional(),
});
export type TeamArchiveTarget = z.infer<typeof teamArchiveTargetSchema>;
export const teamArchivePlanSchema = z.strictObject({
  kind: z.enum(["ordinary", "close", "member"]),
  teamId: z.string().nullable(), revision: z.number().int().nonnegative().nullable(),
  sessionId: z.string().nullable(), agentIds: z.array(z.string()),
  /** Ordinary sessions opened under the team's sessions (a tab, a helper agent). Paseo's archive
   * cascades down the parent chain, so they are archived first. Empty ones go without asking;
   * if any was used, blockedReason is "foreign-descendants" until includeDescendants is set.
   * "foreign-descendants" with no extraAgentIds means another team's session: never archived. */
  extraAgentIds: z.array(z.string()),
  blockedReason: z.enum(["busy", "foreign-descendants", "shared-workspace", "historical-session", "ambiguous", "unavailable"]).nullable(),
});
export type TeamArchivePlan = z.infer<typeof teamArchivePlanSchema>;
const error = z.strictObject({ status: z.literal("error"), code: z.string() });
export const previewTeamArchive = defineRpc({ name: "team.archive.preview", input: teamArchiveTargetSchema,
  output: z.discriminatedUnion("status", [z.strictObject({ status: z.literal("ready"), plan: teamArchivePlanSchema }), error]),
});
export const executeTeamArchive = defineRpc({ name: "team.archive.execute", input: teamArchiveTargetSchema.extend({ plan: teamArchivePlanSchema }),
  output: z.discriminatedUnion("status", [z.strictObject({ status: z.literal("ordinary") }),
    z.strictObject({ status: z.literal("completed"), team: TeamRecordSchema }),
    z.strictObject({ status: z.literal("pending"), team: TeamRecordSchema }), error]),
});
/** Labels/metadata are only a reason to refuse an ordinary fallback, never proof of membership. */
export function hasTeamOwnershipHint(entity: { labels?: unknown; metadata?: unknown }): boolean {
  const labels = entity.labels as Record<string, unknown> | undefined;
  const metadata = entity.metadata as Record<string, unknown> | undefined;
  return !!(labels && (Array.isArray(labels) ? labels.some(label => typeof label === "string" && label.startsWith("atrium.team-")) : Object.keys(labels).some(key => key.startsWith("atrium.team-"))) ||
    metadata && Object.keys(metadata).some(key => key.startsWith("atrium.team.")));
}
