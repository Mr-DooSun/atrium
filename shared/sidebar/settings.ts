import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";
import { sidebarFeatureDefaults } from "./settings-logic";

export const sidebarSettings = defineSettings({
  id: "sidebar",
  scope: "device",
  version: 1,
  schema: z.object({
    collapseParentsByDefault: z.boolean().default(false),
    showSubagents: z.boolean().default(sidebarFeatureDefaults.showSubagents),
    showWorktreeBadges: z.boolean().default(sidebarFeatureDefaults.showWorktreeBadges),
    showPanes: z.boolean().default(sidebarFeatureDefaults.showPanes),
    // Set once Atrium has picked its own sidebar view on this device, so a later switch back to
    // Paseo's default sidebar sticks.
    sidebarViewChosen: z.boolean().default(false),
    // Whether Atrium's view was showing the last time Atrium ran here. Paseo falls back to its
    // default sidebar while a plugin is down (a failed build or reload) and does not switch back;
    // a switch made while Atrium runs is the user's and clears this.
    sidebarViewActive: z.boolean().default(false),
  }),
});
