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

// Relative permission level: how much runs without the user's approval. Unknown IDs have no rank.
// dontAsk denies everything that is not pre-approved, so it sits below the asking modes.
// Claude's "auto" lets a classifier approve prompts, which is wider than asking every time.
const MODE_RANK: Readonly<Record<string, number>> = {
  plan: 0, "read-only": 0,
  dontAsk: 0.5,
  default: 1,
  auto: 1.5, "auto-review": 1.5,
  acceptEdits: 2,
  bypassPermissions: 3, "full-access": 3,
};
/** Asking modes never run anything unapproved; they are a safe fallback from any mode. */
const ASKING_LEVEL = 1;
const THINKING_RANK = ["none", "off", "minimal", "low", "medium", "high", "xhigh", "max"];

function nearestThinking(previous: string, candidates: readonly string[]): string | null {
  const rank = (id: string) => { const index = THINKING_RANK.indexOf(id.toLowerCase()); return index < 0 ? undefined : index; };
  const wanted = rank(previous);
  if (wanted === undefined) return null;
  let best: { id: string; distance: number; level: number } | null = null;
  for (const id of candidates) {
    const level = rank(id);
    if (level === undefined) continue;
    const distance = Math.abs(level - wanted);
    // On a tie, prefer the lower effort.
    if (!best || distance < best.distance || (distance === best.distance && level < best.level)) best = { id, distance, level };
  }
  return best?.id ?? null;
}

/** The closest mode that does not widen permissions: the widest one at or below the old level,
 * else the narrowest asking mode, else the provider default (null). Never a wider mode. */
function nearestMode(previous: string, candidates: readonly string[]): string | null {
  const wanted = MODE_RANK[previous];
  if (wanted === undefined) return null;
  const ranked = candidates.flatMap(id => MODE_RANK[id] === undefined ? [] : [{ id, level: MODE_RANK[id]! }]);
  const notWider = ranked.filter(mode => mode.level <= wanted).sort((a, b) => b.level - a.level)[0];
  if (notWider) return notWider.id;
  return ranked.filter(mode => mode.level <= ASKING_LEVEL).sort((a, b) => a.level - b.level)[0]?.id ?? null;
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
 * reported so the screen (or the planner) can say what changed.
 * `previousDefaultModelId` is the model a null modelId ran as on the old profile. */
export function adaptAiSelection(previous: AiSelection, providerId: string, choices: AiProfileChoices,
  previousDefaultModelId: string | null = null): { selection: AiSelection; adjusted: AdjustedAiField[] } {
  const adjusted: AdjustedAiField[] = [];
  const has = (id: string) => choices.models.some(model => model.id === id);

  let modelId = previous.modelId;
  if (modelId !== null) {
    if (!has(modelId)) { modelId = nearestModel(modelId, choices); adjusted.push("model"); }
  } else if (previousDefaultModelId !== null && previousDefaultModelId !== choices.defaultModelId) {
    // "Default" meant a concrete model on the old profile. Keep running that model if possible.
    if (has(previousDefaultModelId)) modelId = previousDefaultModelId;
    else { modelId = nearestModel(previousDefaultModelId, choices); adjusted.push("model"); }
  } else if (choices.defaultModelId === null && choices.models.length > 0) {
    // The new profile has no default to resolve a null model against: pick a concrete one.
    modelId = nearestModel("", choices);
    adjusted.push("model");
  }
  if (modelId !== null && modelId === choices.defaultModelId && previous.modelId === null) modelId = null;
  const resolved = choices.models.find(model => model.id === (modelId ?? choices.defaultModelId));

  let thinkingOptionId = previous.thinkingOptionId;
  if (thinkingOptionId !== null && !resolved?.thinkingOptionIds.includes(thinkingOptionId)) {
    // Without a resolvable model no effort can be kept; the selector then asks for a model.
    thinkingOptionId = resolved ? nearestThinking(thinkingOptionId, resolved.thinkingOptionIds) : null;
    adjusted.push("thinking");
  }

  let modeId = previous.modeId;
  if (modeId !== null && !choices.modeIds.includes(modeId)) {
    modeId = nearestMode(modeId, choices.modeIds);
    adjusted.push("mode");
  }
  return { selection: { providerId, modelId, thinkingOptionId, modeId }, adjusted };
}
