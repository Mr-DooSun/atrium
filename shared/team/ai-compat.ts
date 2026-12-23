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

/** A lead or role whose execution mode must be chosen again. Mode IDs mean different things per
 * provider (Claude acceptEdits is not Claude auto; Codex auto is workspace-write), so a profile
 * switch never guesses one. This value is stored and shown, but never launched: approve, start,
 * configuration updates and session creation all refuse it. Unlike null ("provider default"),
 * it can never fall back to whatever the new provider's default happens to be. */
export const MODE_UNSELECTED = "atrium:choose-mode";

export function isModeUnselected(selection: Pick<AiSelection, "modeId"> | null | undefined): boolean {
  return selection?.modeId === MODE_UNSELECTED;
}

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

/** The reasoning effort to run on a model that offers `supported`: the current one when offered,
 * otherwise the closest. A provider default stays a default, and a model without reasoning gets none. */
export function adaptThinking(previous: string | null, supported: readonly string[]): string | null {
  if (previous === null || supported.includes(previous)) return previous;
  return nearestThinking(previous, supported);
}

const tokens = (id: string) => new Set(id.toLowerCase().split(/[-_./:\s]+/).filter(Boolean));
// A shared family or tier name ("claude", "opus", "gpt") matters far more than a shared version digit.
const tokenWeight = (token: string) => /^\d+$/.test(token) ? 1 : 10;
function nearestModel(previous: string, choices: AiProfileChoices): string | null {
  const wanted = tokens(previous);
  let best: { id: string; score: number } | null = null;
  for (const model of choices.models) {
    const score = [...tokens(model.id)].filter(token => wanted.has(token)).reduce((sum, token) => sum + tokenWeight(token), 0);
    // A shared version digit alone ("5" in gpt-5.4 and claude-haiku-4-5) is not a match.
    if (score >= 10 && score > (best?.score ?? 0)) best = { id: model.id, score };
  }
  if (best) return best.id;
  // Nothing in common (e.g. another provider family): the new profile's default is the closest.
  return choices.defaultModelId !== null ? null : choices.models[0]?.id ?? null;
}

/** Switching account profile changes only the profile. Model, reasoning and mode are kept when
 * the new profile supports them; otherwise each is moved to the closest supported value and
 * reported so the screen (or the planner) can say what changed. Model and effort move to the
 * closest supported value; the execution mode follows the stricter rule above.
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

  // Without a resolvable model no effort can be kept; the selector then asks for a model.
  const thinkingOptionId = adaptThinking(previous.thinkingOptionId, resolved?.thinkingOptionIds ?? []);
  if (thinkingOptionId !== previous.thinkingOptionId) adjusted.push("thinking");

  // Modes are kept, or mapped from one unattended team default to the other ("keep running
  // unattended"); anything else is left for the user to choose. Never ranked, never null.
  let modeId = previous.modeId;
  if (modeId !== null && !choices.modeIds.includes(modeId)) {
    const teamDefault = teamDefaultModeId(choices.modeIds);
    modeId = TEAM_DEFAULT_MODE_IDS.some(id => id === previous.modeId) && teamDefault !== null ? teamDefault : MODE_UNSELECTED;
    adjusted.push("mode");
  }
  return { selection: { providerId, modelId, thinkingOptionId, modeId }, adjusted };
}
