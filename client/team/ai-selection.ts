import type { getPaseoClient } from "@getpaseo/plugin/client";
import type { AiSelection } from "../../shared/team/model";
import { adaptAiSelection, adaptThinking, isModeUnselected, teamDefaultModeId, withTeamDefaultMode, type AdjustedAiField, type AiProfileChoices } from "../../shared/team/ai-compat";

type Snapshot = Awaited<ReturnType<ReturnType<typeof getPaseoClient>["providers"]["snapshot"]>>;
type Entry = Snapshot["entries"][number];

interface Option {
  id: string;
  label: string;
}
interface Model extends Option {
  /** The catalog gave the model a display name; label falls back to the ID for the selector only. */
  named?: boolean;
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
      named: !!model.label,
      isDefault: model.isDefault === true,
      isSelectable: model.isSelectable !== false,
      thinkingOptions: (model.thinkingOptions ?? []).map(({ id, label }) => ({ id, label })),
    })),
    modes: (entry.modes ?? []).map(({ id, label }) => ({ id, label })),
  }));
}

type CompactSnapshot = NonNullable<Snapshot["compactSnapshot"]>;
type CompactModel = NonNullable<CompactSnapshot["entries"][number]["models"]>[number];

/** The entries of a provider snapshot in either wire form. Paseo 0.22's app hands plugins its host
 * connection in "wire" mode, so a host that sends compact snapshots answers with `entries: []` and the
 * real list in `compactSnapshot` (models share `thinkingSets` by index). Reading only `entries` made
 * every profile look missing. Mirrors `expandProviderSnapshot` in @getpaseo/protocol, which plugin
 * code cannot import at runtime. */
export function snapshotEntries(snapshot: Pick<Snapshot, "entries" | "compactSnapshot">): Entry[] {
  const compact = snapshot.compactSnapshot;
  if (snapshot.entries.length > 0 || !compact) return snapshot.entries;
  return compact.entries.map(({ models, ...entry }) => {
    if (models === undefined) return entry as Entry;
    return {
      ...entry,
      models: models.map(({ thinkingSet: index, ...model }: CompactModel) => {
        const set = index === undefined ? undefined : compact.thinkingSets[index];
        return {
          provider: entry.provider,
          ...model,
          ...(set ? { thinkingOptions: set.options, ...(set.defaultOptionId !== undefined ? { defaultThinkingOptionId: set.defaultOptionId } : {}) } : {}),
        };
      }),
    } as Entry;
  });
}

/** A prior host/cwd result cannot become the catalog for a new scope. */
export function providersForScope(catalog: ScopedProviderCatalog | undefined, scope: ProviderScope): TeamProvider[] | null {
  if (!catalog || catalog.scope.hostId !== scope.hostId || catalog.scope.cwd !== scope.cwd) return null;
  return catalog.providers;
}

/** A first selection: the profile's default model and reasoning. */
export function selectTeamProvider(providerId: string): AiSelection {
  return { providerId, modelId: null, thinkingOptionId: null, modeId: null };
}

function profileChoices(provider: TeamProvider): AiProfileChoices {
  return {
    models: selectableTeamModels(provider).map(model => ({ id: model.id, thinkingOptionIds: model.thinkingOptions.map(option => option.id) })),
    defaultModelId: selectedTeamModel(provider, null)?.id ?? null,
    modeIds: provider.modes.map(mode => mode.id),
  };
}

export interface ProviderSwitch {
  selection: AiSelection;
  /** Fields the new profile could not keep and which were moved to the closest supported value. */
  adjusted: AdjustedAiField[];
}

/** Choosing another account profile changes only the profile. Model, reasoning and mode carry
 * over when the new profile supports them; otherwise the closest value is used and reported.
 * With nothing chosen before, a lead or role starts in the profile's unattended mode. */
export function switchTeamProvider(previous: AiSelection | null, provider: TeamProvider,
  options: { defaultMode?: boolean; /** The profile being left, to resolve what its default model was. */ from?: TeamProvider } = {}): ProviderSwitch {
  if (previous === null) {
    const first = selectTeamProvider(provider.id);
    return { selection: options.defaultMode ? withTeamDefaultMode(first, provider.modes.map(mode => mode.id)) : first, adjusted: [] };
  }
  const from = options.from?.id === previous.providerId ? options.from : undefined;
  const previousDefault = previous.modelId === null && from ? selectedTeamModel(from, null)?.id ?? null : null;
  return adaptAiSelection(previous, provider.id, profileChoices(provider), previousDefault);
}

/** A new lead or role leaves the mode at the provider default only if the user chose so. */
export function withTeamDefaultModeFor(providers: readonly TeamProvider[], selection: AiSelection | null): AiSelection | null {
  if (selection === null || selection.modeId !== null) return selection;
  const provider = providers.find(entry => entry.id === selection.providerId);
  return provider ? withTeamDefaultMode(selection, provider.modes.map(mode => mode.id)) : selection;
}

export { teamDefaultModeId };
export { isModeUnselected, MODE_UNSELECTED } from "../../shared/team/ai-compat";

/** Another model of the same profile: the reasoning effort carries over like on a profile switch. */
export function selectTeamModel(selection: AiSelection, modelId: string | null, provider: TeamProvider): AiSelection {
  const supported = selectedTeamModel(provider, modelId)?.thinkingOptions.map(option => option.id) ?? [];
  return { ...selection, modelId, thinkingOptionId: adaptThinking(selection.thinkingOptionId, supported) };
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
  // An unselected mode is not an unavailable profile; needsModeChoice gates starting instead.
  if (selection.modeId !== null && !isModeUnselected(selection) && !provider.modes.some((mode) => mode.id === selection.modeId)) return false;
  return true;
}
