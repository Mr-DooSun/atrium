// What a proposal role row says in one line (docs/design/ui-ux-standards.md §2.2, §11.5):
// profile · model · reasoning, and a mode chip only when the mode is not the team's default.
import type { AiSelection } from "../../shared/team/model";
import { isModeUnselected, selectedTeamModel, teamDefaultModeId, type TeamProvider } from "./ai-selection";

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

/** A saved AI selection in words people chose, not stored IDs: the catalog's names for the
 * profile, model, reasoning and mode. The ID is the fallback only while the catalog has no entry
 * (still loading, or a profile that is gone). The mode sentinel always reads as what to do. */
export function aiSummaryParts(ai: AiSelection, providers: readonly TeamProvider[] | null | undefined,
  words: { providerDefault: string; modeChoiceRequired: string }): string[] {
  const provider = providers?.find(entry => entry.id === ai.providerId);
  const profile = provider && provider.label !== ai.providerId ? `${provider.label} (${ai.providerId})` : ai.providerId;
  // With no model chosen the profile's default model (isDefault) still names the reasoning level.
  const model = provider ? selectedTeamModel(provider, ai.modelId) : undefined;
  const modelLabel = ai.modelId === null ? words.providerDefault : model?.label ?? ai.modelId;
  const reasoning = ai.thinkingOptionId === null ? null
    : model?.thinkingOptions.find(option => option.id === ai.thinkingOptionId)?.label ?? ai.thinkingOptionId;
  const mode = isModeUnselected(ai) ? words.modeChoiceRequired
    : ai.modeId === null ? null : provider?.modes.find(option => option.id === ai.modeId)?.label ?? ai.modeId;
  return [profile, modelLabel, reasoning, mode].filter((part): part is string => !!part);
}
