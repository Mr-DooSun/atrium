import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const DEFAULT_CHAT_LIMIT = 3;
export const MAX_CHAT_LIMIT = 10;

export const chatSettings = defineSettings({
  id: "general-chat",
  scope: "device",
  version: 1,
  schema: z.object({
    visibleChats: z.number().int().min(1).max(MAX_CHAT_LIMIT).default(DEFAULT_CHAT_LIMIT),
  }),
});
