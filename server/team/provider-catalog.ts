import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { AiSelectionSchema, type AiSelection } from "../../shared/team/model";
import { TeamSdkError } from "./sessions";

type Paseo = PluginHandlerContext["paseo"];
type Entry = Awaited<ReturnType<Paseo["providers"]["snapshot"]>>["entries"][number];
type Family = "claude" | "gpt" | "other";

export interface CatalogModel {
  id: string;
  label: string;
  description?: string;
  family: Family;
  isDefault: boolean;
  thinkingOptionIds: string[];
  defaultThinkingOptionId?: string;
}
export interface CatalogProvider {
  id: string;
  label: string;
  models: CatalogModel[];
  modes: { id: string; label: string }[];
  defaultModeId: string | null;
}

const safeLabel = (label: string | undefined, id: string) => label && !label.includes("@") ? label : id;
const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id);
function uniqueById<T extends { id: string }>(items: readonly T[]): T[] {
  return items.filter(item => item.id.trim() && items.filter(other => other.id === item.id).length === 1);
}

export function modelFamily(providerId: string, modelId: string): Family {
  if (/^claude(?:[-/]|$)/i.test(modelId)) return "claude";
  if (/^gpt(?:[-/]|$)/i.test(modelId)) return "gpt";
  if (/^claude(?:-|$)/i.test(providerId)) return "claude";
  if (/^codex(?:-|$)/i.test(providerId)) return "gpt";
  return "other";
}

/** Sanitize the public discovery snapshot: omit credentials, provider/account diagnostics,
 * raw metadata, and unselectable, disabled or ambiguous entries. No configuration-file access. */
export function projectProviderCatalog(entries: readonly Entry[]): CatalogProvider[] {
  return uniqueById(entries.map(entry => ({ id: entry.provider, entry })))
    .filter(({ id, entry }) => /^[a-z][a-z0-9-]*$/.test(id) && entry.enabled !== false && entry.status === "ready")
    .map(({ id, entry }) => {
      const models = (entry.models ?? []).filter(model => model.provider === id && model.isSelectable !== false);
      const hasUniqueDefault = models.filter(model => model.isDefault === true).length === 1;
      return {
        id,
        label: safeLabel(entry.label, id),
        models: uniqueById(models)
          .map(model => ({
            id: model.id,
            label: safeLabel(model.label, model.id),
            // Capability descriptions help the planner pick the right tier. Never include opaque metadata.
            ...(model.description && !model.description.includes("@") ? { description: model.description } : {}),
            family: modelFamily(id, model.id),
            isDefault: hasUniqueDefault && model.isDefault === true,
            thinkingOptionIds: uniqueById(model.thinkingOptions ?? []).map(option => option.id).sort(),
            ...(model.defaultThinkingOptionId ? { defaultThinkingOptionId: model.defaultThinkingOptionId } : {}),
          })).sort(byId),
        modes: uniqueById(entry.modes ?? []).map(mode => ({ id: mode.id, label: safeLabel(mode.label, mode.id) })).sort(byId),
        defaultModeId: entry.defaultModeId ?? null,
      };
    }).filter(provider => provider.models.length > 0).sort(byId);
}

/** Discovery is scoped to the already-validated team execution workspace. */
export async function readProviderCatalog(paseo: Paseo, cwd: string): Promise<CatalogProvider[]> {
  try {
    const snapshot = await paseo.providers.waitForReady({ cwd });
    return projectProviderCatalog(snapshot.entries);
  } catch {
    throw new TeamSdkError("provider-unavailable");
  }
}

function selectedCatalogModel(provider: CatalogProvider, selection: AiSelection) {
  const models = provider.models.filter(model => selection.modelId === null ? model.isDefault : model.id === selection.modelId);
  return models.length === 1 ? models[0] : undefined;
}

export function validateCatalogSelection(catalog: readonly CatalogProvider[], selection: AiSelection): CatalogModel {
  if (!AiSelectionSchema.safeParse(selection).success) throw new TeamSdkError("invalid-model");
  const provider = catalog.find(entry => entry.id === selection.providerId);
  if (!provider) throw new TeamSdkError("provider-unavailable");
  const model = selectedCatalogModel(provider, selection);
  if (!model || (selection.thinkingOptionId !== null && !model.thinkingOptionIds.includes(selection.thinkingOptionId)) ||
      (selection.modeId !== null && !provider.modes.some(mode => mode.id === selection.modeId))) {
    throw new TeamSdkError("invalid-model");
  }
  return model;
}

export function hasMixedFamilyChoices(catalog: readonly CatalogProvider[]): boolean {
  const families = new Set(catalog.flatMap(provider => provider.models.map(model => model.family)));
  return families.has("claude") && families.has("gpt");
}

export function selectedFamily(catalog: readonly CatalogProvider[], ai: AiSelection): Family {
  const provider = catalog.find(entry => entry.id === ai.providerId);
  return (provider && selectedCatalogModel(provider, ai)?.family) ?? "other";
}

/** Account profiles commonly advertise identical models. Group them to avoid multiplying
 * the planner's context while retaining exact provider/model IDs for each group. */
export function plannerCatalog(catalog: readonly CatalogProvider[]) {
  const groups = new Map<string, {
    profiles: { providerId: string; label: string }[];
    models: CatalogModel[];
    modes: CatalogProvider["modes"];
    defaultModeId: string | null;
  }>();
  for (const { id, label, models, modes, defaultModeId } of catalog) {
    const key = JSON.stringify({ models, modes, defaultModeId });
    const group = groups.get(key);
    const profile = { providerId: id, label };
    if (group) group.profiles.push(profile);
    else groups.set(key, { profiles: [profile], models, modes, defaultModeId });
  }
  return [...groups.values()];
}
