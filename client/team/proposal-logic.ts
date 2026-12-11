// What a proposal role row says in one line (docs/design/ui-ux-standards.md §2.2, §11.5):
// profile · model · reasoning, and a mode chip only when the mode is not the team's default.
import type { AiSelection } from "../../shared/team/model";
import { isModeUnselected, teamDefaultModeId, type TeamProvider } from "./ai-selection";

/** At most three items, empty ones left out. */
export function roleSummaryParts(profile: string | null, model: string | null, reasoning: string | null): string[] {
  return [profile, model, reasoning].filter((part): part is string => !!part && !!part.trim()).slice(0, 3);
}

export type ModeChip = { kind: "choose" } | { kind: "differs"; modeId: string | null } | null;

/** The team runs leads and roles unattended by default; anything else is worth a glance, and a
 * mode that must be chosen again is an error next to the row. */
export function modeChip(ai: AiSelection | null, provider: Pick<TeamProvider, "modes"> | undefined): ModeChip {
  if (!ai) return null;
  if (isModeUnselected(ai)) return { kind: "choose" };
  if (!provider) return null;
  const teamDefault = teamDefaultModeId(provider.modes.map(mode => mode.id));
  if (teamDefault === null || ai.modeId === teamDefault) return null;
  return { kind: "differs", modeId: ai.modeId };
}
