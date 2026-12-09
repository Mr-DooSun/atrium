import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";
import { AiSelectionSchema } from "../../shared/team/model";

/** Device preferences contain only IDs already exposed by Paseo's provider catalog. A selection
 * for another host never becomes this host's default by name or by provider-family inference. */
export const teamAiSettings = defineSettings({
  id: "team-ai-preferences",
  scope: "device",
  version: 1,
  schema: z.object({
    last: z.object({
      hostId: z.string().min(1),
      plannerAi: AiSelectionSchema,
      leaderAi: AiSelectionSchema,
      roleAi: AiSelectionSchema.nullable(),
    }).nullable().default(null),
  }),
});
