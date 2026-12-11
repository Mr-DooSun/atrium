import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { AiSelectionSchema, type AiSelection } from "../../shared/team/model";
import { adaptAiSelection, isModeUnselected, teamDefaultModeId, withTeamDefaultMode, type AdjustedAiField } from "../../shared/team/ai-compat";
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
  quota?: ProfileQuota;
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
      // A mode left for the user to choose may be saved in a draft; starting it is refused elsewhere.
      (selection.modeId !== null && !isModeUnselected(selection) && !provider.modes.some(mode => mode.id === selection.modeId))) {
    throw new TeamSdkError("invalid-model");
  }
  return model;
}

/** Profile switch on the server: keep model, reasoning and mode where the new profile supports
 * them, otherwise use the closest supported value. Unknown profiles are left for validation. */
export function adaptCatalogSelection(catalog: readonly CatalogProvider[], previous: AiSelection, next: AiSelection): { selection: AiSelection; adjusted: AdjustedAiField[] } {
  const provider = catalog.find(entry => entry.id === next.providerId);
  if (!provider) return { selection: next, adjusted: [] };
  const defaultOf = (entry: CatalogProvider | undefined) => {
    const defaults = entry?.models.filter(model => model.isDefault) ?? [];
    return defaults.length === 1 ? defaults[0]!.id : null;
  };
  // A null model ran as the old profile's default; that is the model to keep.
  const previousDefault = previous.modelId === null ? defaultOf(catalog.find(entry => entry.id === previous.providerId)) : null;
  return adaptAiSelection(previous, next.providerId, {
    models: provider.models.map(model => ({ id: model.id, thinkingOptionIds: model.thinkingOptionIds })),
    defaultModelId: defaultOf(provider),
    modeIds: provider.modes.map(mode => mode.id),
  }, previousDefault);
}

/** New leads and roles run unattended by default (bypassPermissions / full-access when offered). */
export function withCatalogDefaultMode(catalog: readonly CatalogProvider[], selection: AiSelection): AiSelection {
  const provider = catalog.find(entry => entry.id === selection.providerId);
  return provider ? withTeamDefaultMode(selection, provider.modes.map(mode => mode.id)) : selection;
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
    profiles: { providerId: string; label: string; quota?: ProfileQuota }[];
    models: CatalogModel[];
    modes: CatalogProvider["modes"];
    defaultModeId: string | null;
    /** The mode new leads and roles should use unless the user asks otherwise. */
    teamDefaultModeId: string | null;
  }>();
  for (const { id, label, models, modes, defaultModeId, quota } of catalog) {
    const key = JSON.stringify({ models, modes, defaultModeId });
    const group = groups.get(key);
    const profile = { providerId: id, label, ...(quota ? { quota } : {}) };
    if (group) group.profiles.push(profile);
    else groups.set(key, { profiles: [profile], models, modes, defaultModeId, teamDefaultModeId: teamDefaultModeId(modes.map(mode => mode.id)) });
  }
  // The planner chooses every model on its merits. A "default" marker would anchor it to one
  // model per profile, so the planner's view omits it (a null modelId stays valid on the server).
  return [...groups.values()].map(group => ({ ...group, models: group.models.map(({ isDefault: _default, ...model }) => model) }));
}

/** Provider quota reports expose limit percentages, not an exact number of remaining tokens.
 * Only uniquely matched, fresh profile reports may influence automatic assignments. */
export interface ProfileQuota {
  weekly?: number;
  fiveHour?: number;
  models: Record<string, number>;
}

const USAGE_MAX_AGE_MS = 15 * 60 * 1000;
const asObject = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
const timestamp = (value: unknown): number => typeof value === "string" ? Date.parse(value) : NaN;

export function attachProfileQuotas(catalog: readonly CatalogProvider[], reports: unknown, now = Date.now()): CatalogProvider[] {
  if (!Array.isArray(reports)) return [...catalog];
  return catalog.map(provider => {
    if (!provider.models.some(model => model.family === "claude") ||
      catalog.filter(entry => entry.label === provider.label).length !== 1) return provider;
    const matches = reports.map(asObject).filter(report => report?.sourceId === "claude-profiles" &&
      asObject(report.account)?.label === provider.label);
    if (matches.length !== 1) return provider;
    const entry = matches[0]!;
    const report = asObject(entry.report);
    if (!report || report.status !== "available" || !Array.isArray(report.windows)) return provider;
    const observed = timestamp(report.observedAt ?? entry.successfulAt);
    if (!Number.isFinite(observed) || observed > now + 60_000 || now - observed > USAGE_MAX_AGE_MS) return provider;
    const quotas: ProfileQuota = { models: {} };
    const windows = report.windows.map(asObject).filter((window): window is Record<string, unknown> => window !== null);
    for (const window of windows) {
      const id = window.id;
      if (typeof id !== "string" || windows.filter(other => other.id === id).length !== 1) continue;
      const percent = window.remainingPct;
      const resets = timestamp(window.resetsAt);
      if (typeof percent !== "number" || !Number.isFinite(percent) || percent < 0 || percent > 100 ||
        (window.resetsAt != null && (!Number.isFinite(resets) || resets <= now))) continue;
      if (id === "weekly") quotas.weekly = percent;
      else if (id === "five_hour") quotas.fiveHour = percent;
      else if (/^model:[a-z0-9-]+$/.test(id)) quotas.models[id.slice(6)] = percent;
    }
    // Model-only reports cannot tell us whether the overall account has room.
    return quotas.weekly !== undefined || quotas.fiveHour !== undefined ? { ...provider, quota: quotas } : provider;
  });
}

export function quotaHeadroom(provider: CatalogProvider, model: CatalogModel): number | undefined {
  const quota = provider.quota;
  if (!quota) return undefined;
  const limits = [quota.weekly, quota.fiveHour, ...Object.entries(quota.models)
    .filter(([name]) => model.id.toLowerCase().split(/[-/]/).includes(name)).map(([, remaining]) => remaining)]
    .filter((value): value is number => value !== undefined);
  return limits.length ? Math.min(...limits) : undefined;
}

/** Only reassign a Claude profile to the exact equivalent model, reasoning and mode.
 * Avoid concentrating work on one account when similarly healthy alternatives exist.
 * Never treat unknown or exhausted quota as a better alternative. */
export function preferClaudeHeadroom(catalog: readonly CatalogProvider[], selection: AiSelection, assigned: ReadonlyMap<string, number>): AiSelection {
  const original = catalog.find(provider => provider.id === selection.providerId);
  if (!original) return selection;
  const model = selectedCatalogModel(original, selection);
  if (!model || model.family !== "claude") return selection;
  const candidates = catalog.flatMap(provider => {
    const candidate = { ...selection, providerId: provider.id };
    const equivalent = selectedCatalogModel(provider, candidate);
    if (!equivalent || equivalent.id !== model.id || equivalent.family !== model.family ||
      (selection.thinkingOptionId === null && equivalent.defaultThinkingOptionId !== model.defaultThinkingOptionId) ||
      (selection.modeId === null && provider.defaultModeId !== original.defaultModeId)) return [];
    try { validateCatalogSelection(catalog, candidate); } catch { return []; }
    const remaining = quotaHeadroom(provider, equivalent);
    return remaining !== undefined && remaining > 0 ? [{ candidate, remaining, load: assigned.get(provider.id) ?? 0 }] : [];
  });
  // Prefer a less busy profile only among similarly healthy accounts (within 10 percentage points).
  const max = Math.max(0, ...candidates.map(candidate => candidate.remaining));
  const best = candidates.filter(candidate => candidate.remaining >= max - 10)
    .sort((a, b) => a.load - b.load || b.remaining - a.remaining ||
      Number(b.candidate.providerId === selection.providerId) - Number(a.candidate.providerId === selection.providerId) ||
      a.candidate.providerId.localeCompare(b.candidate.providerId))[0];
  return best?.candidate ?? selection;
}
