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

/** Whether a new team's planner may ask questions first: the last choice made on this device. */
export const teamPlannerSettings = defineSettings({
  id: "team-planner-preferences",
  scope: "device",
  version: 1,
  schema: z.object({
    askFirst: z.boolean().default(true),
  }),
});

/** The team map's view on this device: "auto" (compact for big teams) until the user picks one. */
export const teamMapSettings = defineSettings({
  id: "team-map-preferences",
  scope: "device",
  version: 1,
  schema: z.object({
    view: z.enum(["auto", "compact", "detailed"]).default("auto"),
  }),
});

/** How the Agent Teams list shows current teams on this device: one map per project, or cards. */
export const teamDirectorySettings = defineSettings({
  id: "team-directory-preferences",
  scope: "device",
  version: 1,
  schema: z.object({
    view: z.enum(["map", "list"]).default("map"),
  }),
});

/** Unsent "create team" text on devices without localStorage. Entries are checked when read
 * (parseUnsent), so one bad entry does not make the rest unreadable. */
export const teamUnsentSettings = defineSettings({
  id: "team-unsent",
  scope: "device",
  version: 1,
  schema: z.object({
    entries: z.array(z.unknown()).default([]),
  }),
});
