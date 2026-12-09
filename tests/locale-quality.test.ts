// Locale quality of Atrium's string tables (see helpers/locale-quality.ts). Key and placeholder
// parity for the sidebar, chat and panes tables is in i18n-parity.test.ts.
import { chatText, panesText } from "../client/chat-strings.ts";
import { sidebarText } from "../client/sidebar-strings.ts";
import { teamText } from "../client/team/strings.ts";
import { localeQualityTests, type Nested } from "./helpers/locale-quality.ts";

localeQualityTests({
  sidebar: sidebarText.resources as unknown as Record<string, Nested>,
  chat: chatText.resources as unknown as Record<string, Nested>,
  panes: panesText.resources as unknown as Record<string, Nested>,
  team: teamText.resources as unknown as Record<string, Nested>,
});
