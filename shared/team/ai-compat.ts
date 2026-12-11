import type { AiSelection } from "./model";

/** What one provider/profile advertises, reduced to the fields that decide whether an existing
 * model, reasoning effort and execution mode can be carried over unchanged. */
export interface AiProfileChoices {
  models: readonly { id: string; thinkingOptionIds: readonly string[] }[];
  /** The model a `null` modelId resolves to, if the profile has exactly one usable default. */
  defaultModelId: string | null;
  modeIds: readonly string[];
}

export type AdjustedAiField = "model" | "thinking" | "mode";

/** Team members act on the user's own repository without someone watching each prompt. A
 * permission prompt stalls the whole team, so new leads and roles start with the provider's
 * unattended mode when it advertises one. An explicit user choice is never replaced. */
export const TEAM_DEFAULT_MODE_IDS = ["bypassPermissions", "full-access"] as const;

export function teamDefaultModeId(modeIds: readonly string[]): string | null {
  return TEAM_DEFAULT_MODE_IDS.find(id => modeIds.includes(id)) ?? null;
}

/** A null mode means "provider default". For a new lead or role, fill it with the team default. */
export function withTeamDefaultMode(selection: AiSelection, modeIds: readonly string[]): AiSelection {
  if (selection.modeId !== null) return selection;
  const modeId = teamDefaultModeId(modeIds);
  return modeId === null ? selection : { ...selection, modeId };
}

// Relative permission level. Unknown IDs never match by rank; they fall back to the default.
const MODE_RANK: Readonly<Record<string, number>> = {
  plan: 0, "read-only": 0,
  default: 1, auto: 1, "auto-review": 1,
  acceptEdits: 2,
  dontAsk: 3, bypassPermissions: 3, "full-access": 3,
};
const THINKING_RANK = ["none", "off", "minimal", "low", "medium", "high", "xhigh", "max"];

function nearestByRank(previous: string, candidates: readonly string[], rank: (id: string) => number | undefined): string | null {
  const wanted = rank(previous);
  if (wanted === undefined) return null;
  let best: { id: string; distance: number; level: number } | null = null;
  for (const id of candidates) {
    const level = rank(id);
    if (level === undefined) continue;
    const distance = Math.abs(level - wanted);
    // On a tie, prefer the lower level: never escalate past the user's choice by accident.
    if (!best || distance < best.distance || (distance === best.distance && level < best.level)) best = { id, distance, level };
  }
  return best?.id ?? null;
}

const tokens = (id: string) => new Set(id.toLowerCase().split(/[-_./:\s]+/).filter(Boolean));
// A shared family or tier name ("claude", "opus", "gpt") matters far more than a shared version digit.
const tokenWeight = (token: string) => /^\d+$/.test(token) ? 1 : 10;
function nearestModel(previous: string, choices: AiProfileChoices): string | null {
  const wanted = tokens(previous);
  let best: { id: string; score: number } | null = null;
  for (const model of choices.models) {
    const score = [...tokens(model.id)].filter(token => wanted.has(token)).reduce((sum, token) => sum + tokenWeight(token), 0);
    if (score > (best?.score ?? 0)) best = { id: model.id, score };
  }
  if (best) return best.id;
  // Nothing in common (e.g. another provider family): the new profile's default is the closest.
  return choices.defaultModelId !== null ? null : choices.models[0]?.id ?? null;
}

/** Switching account profile changes only the profile. Model, reasoning and mode are kept when
 * the new profile supports them; otherwise each is moved to the closest supported value and
 * reported so the screen (or the planner) can say what changed. */
export function adaptAiSelection(previous: AiSelection, providerId: string, choices: AiProfileChoices): { selection: AiSelection; adjusted: AdjustedAiField[] } {
  const adjusted: AdjustedAiField[] = [];
  const has = (id: string) => choices.models.some(model => model.id === id);

  let modelId = previous.modelId;
  if (modelId !== null && !has(modelId)) {
    modelId = nearestModel(modelId, choices);
    adjusted.push("model");
  }
  const resolved = choices.models.find(model => model.id === (modelId ?? choices.defaultModelId));

  let thinkingOptionId = previous.thinkingOptionId;
  if (thinkingOptionId !== null && resolved && !resolved.thinkingOptionIds.includes(thinkingOptionId)) {
    thinkingOptionId = nearestByRank(thinkingOptionId, resolved.thinkingOptionIds, id => {
      const index = THINKING_RANK.indexOf(id.toLowerCase());
      return index < 0 ? undefined : index;
    });
    adjusted.push("thinking");
  }

  let modeId = previous.modeId;
  if (modeId !== null && !choices.modeIds.includes(modeId)) {
    modeId = nearestByRank(modeId, choices.modeIds, id => MODE_RANK[id]);
    adjusted.push("mode");
  }
  return { selection: { providerId, modelId, thinkingOptionId, modeId }, adjusted };
}
