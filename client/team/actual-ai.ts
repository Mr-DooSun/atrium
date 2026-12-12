import type { AiSelection } from "../../shared/team/model";

/** The provider profile and model a team session runs on right now, from its live agent snapshot.
 * The user may switch them while the session runs; it is shown, never saved to the team record. */
export interface ActualAi {
  providerId: string;
  modelId: string | null;
}

/** A switch is another account, or another model than an explicitly approved one. A profile default
 * (approved model null) resolving to a concrete model is not a switch, nor is an unknown model. */
export function actualAiDiffers(approved: Pick<AiSelection, "providerId" | "modelId">, actual: ActualAi | null): actual is ActualAi {
  if (!actual) return false;
  if (actual.providerId !== approved.providerId) return true;
  return approved.modelId !== null && actual.modelId !== null && actual.modelId !== approved.modelId;
}

/** Live snapshots are grouped by what they run on, so one query reads a session's provider and model. */
export function actualAiGroupKey(agent: { provider: string; model: string | null }): string {
  return JSON.stringify([agent.provider, agent.model ?? null]);
}

export function parseActualAiGroupKey(key: string): ActualAi | null {
  try {
    const value: unknown = JSON.parse(key);
    if (!Array.isArray(value) || value.length !== 2 || typeof value[0] !== "string" || (value[1] !== null && typeof value[1] !== "string")) return null;
    return { providerId: value[0], modelId: value[1] };
  } catch { return null; }
}

/** The card's short form: account IDs only, plus the models when they differ, so both parts fit. */
export function switchedAiShort(approved: Pick<AiSelection, "providerId" | "modelId">, actual: ActualAi): { actual: string; approved: string } {
  const modelDiffers = approved.modelId !== null && actual.modelId !== null && actual.modelId !== approved.modelId;
  return modelDiffers ? { actual: aiIdName(actual), approved: aiIdName(approved) } : { actual: actual.providerId, approved: approved.providerId };
}

/** "provider · model" by ID, for places without the provider catalog (the map, accessibility labels). */
export function aiIdName(ai: Pick<AiSelection, "providerId" | "modelId">): string {
  return [ai.providerId, ai.modelId].filter(Boolean).join(" · ");
}
