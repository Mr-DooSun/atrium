import type { getPaseoClient } from "@getpaseo/plugin/client";
import type { AiSelection } from "../../shared/team/model";

type Snapshot = Awaited<ReturnType<ReturnType<typeof getPaseoClient>["providers"]["snapshot"]>>;
type Entry = Snapshot["entries"][number];

interface Option {
  id: string;
  label: string;
}
interface Model extends Option {
  isDefault: boolean;
  isSelectable: boolean;
  thinkingOptions: Option[];
}

export interface TeamProvider extends Option {
  available: boolean;
  models: Model[];
  modes: Option[];
}

export interface ProviderScope {
  hostId: string;
  cwd?: string;
}

export interface ScopedProviderCatalog {
  scope: ProviderScope;
  providers: TeamProvider[];
}

/** Keep registered provider/profile IDs verbatim and project only fields needed by the selector.
 * Provider diagnostics and metadata may contain environment details; the selector never stores them. */
export function teamProviders(entries: readonly Entry[]): TeamProvider[] {
  return entries.map((entry) => ({
    id: entry.provider,
    // A custom profile may have an account email as its display label. Keep the public ID.
    label: entry.label && !entry.label.includes("@") ? entry.label : entry.provider,
    available: entry.enabled !== false && entry.status === "ready",
    models: (entry.models ?? []).filter((model) => model.provider === entry.provider).map((model) => ({
      id: model.id,
      label: model.label || model.id,
      isDefault: model.isDefault === true,
      isSelectable: model.isSelectable !== false,
      thinkingOptions: (model.thinkingOptions ?? []).map(({ id, label }) => ({ id, label })),
    })),
    modes: (entry.modes ?? []).map(({ id, label }) => ({ id, label })),
  }));
}

/** A prior host/cwd result cannot become the catalog for a new scope. */
export function providersForScope(catalog: ScopedProviderCatalog | undefined, scope: ProviderScope): TeamProvider[] | null {
  if (!catalog || catalog.scope.hostId !== scope.hostId || catalog.scope.cwd !== scope.cwd) return null;
  return catalog.providers;
}

export function selectTeamProvider(providerId: string): AiSelection {
  // Account/profile changes invalidate every selection from the previous provider.
  return { providerId, modelId: null, thinkingOptionId: null, modeId: null };
}

export function selectTeamModel(selection: AiSelection, modelId: string | null): AiSelection {
  return { ...selection, modelId, thinkingOptionId: null };
}

/** The server resolves model IDs against the requested provider's selectable catalog.
 * A duplicate ID is ambiguous even if only one of its records was marked default. */
export function selectableTeamModels(provider: TeamProvider): Model[] {
  const selectable = provider.models.filter((model) => model.isSelectable);
  const counts = new Map<string, number>();
  for (const model of selectable) counts.set(model.id, (counts.get(model.id) ?? 0) + 1);
  return selectable.filter((model) => model.id.trim().length > 0 && counts.get(model.id) === 1);
}

/** A default is usable only when exactly one selectable catalog entry is marked default,
 * its ID is nonblank, and no other selectable entry has that same ID. */
export function selectedTeamModel(provider: TeamProvider, modelId: string | null): Model | undefined {
  const models = selectableTeamModels(provider);
  if (modelId !== null) return models.find((model) => model.id === modelId);
  const defaults = provider.models.filter((model) => model.isSelectable && model.isDefault);
  return defaults.length === 1 ? models.find((model) => model.id === defaults[0].id) : undefined;
}

/** Do not silently substitute accounts or models when a saved selection no longer exists. */
export function isTeamAiSelectionAvailable(providers: readonly TeamProvider[], selection: AiSelection | null): boolean {
  if (!selection) return false;
  const provider = providers.find((entry) => entry.id === selection.providerId);
  if (!provider?.available) return false;
  const model = selectedTeamModel(provider, selection.modelId);
  if (!model) return false;
  if (selection.thinkingOptionId !== null && !model?.thinkingOptions.some((option) => option.id === selection.thinkingOptionId)) return false;
  if (selection.modeId !== null && !provider.modes.some((mode) => mode.id === selection.modeId)) return false;
  return true;
}
