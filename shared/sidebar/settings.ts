import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const sidebarSettings = defineSettings({
  id: "sidebar",
  scope: "device",
  version: 1,
  schema: z.object({
    collapseParentsByDefault: z.boolean().default(false),
    /** The one-time "moved to Atrium Toolbox" notice was closed on this device; see client/toolbox-moved.tsx. */
    toolboxMovedDismissed: z.boolean().default(false),
  }),
});
