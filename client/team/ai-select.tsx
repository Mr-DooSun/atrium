import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { getPaseoClient, useTranslation } from "@getpaseo/plugin/client";
import { SettingsRow, SettingsSelect, SettingsAction } from "@getpaseo/plugin/client/ui";
import type { AiSelection } from "../../shared/team/model";
import {
  providersForScope,
  isTeamAiSelectionAvailable,
  switchTeamProvider,
  selectTeamModel,
  selectedTeamModel,
  selectableTeamModels,
  teamProviders,
  snapshotEntries,
  type ProviderSwitch,
  isModeUnselected,
  MODE_UNSELECTED,
  type ScopedProviderCatalog,
  type TeamProvider,
} from "./ai-selection";
import { teamText } from "./strings";
import { devLabel } from "../dev-label";
import { useHoldScreen } from "../screen-stack";

export interface TeamProviderCatalog {
  state: "loading" | "ready" | "unavailable";
  providers: TeamProvider[];
  /** Why the catalog could not be read, when the host gave a reason. */
  error?: string;
  refresh(): void;
}

const EMPTY: TeamProvider[] = [];

/** Share one catalog across the planner, team lead and all roles. The query never reads raw daemon
 * config; the public provider snapshot is scoped to the host and workspace's working directory. */
export function useTeamProviderCatalog(hostId: string | null, cwd?: string): TeamProviderCatalog {
  const query = useQuery({
    queryKey: ["atrium", "team", "providers", hostId, cwd],
    enabled: hostId !== null,
    queryFn: async (): Promise<ScopedProviderCatalog> => {
      if (hostId === null) throw new Error("Provider catalog host is unavailable");
      const api = getPaseoClient(hostId).providers;
      let entries = snapshotEntries(await api.waitForReady({ cwd }));
      // waitForReady only sees `entries`; a compact answer can still hold profiles that are loading.
      for (let tries = 0; tries < 30 && entries.some((entry) => entry.status === "loading"); tries++) {
        await new Promise((resolve) => setTimeout(resolve, 1_000));
        entries = snapshotEntries(await api.snapshot({ cwd }));
      }
      return { scope: { hostId, cwd }, providers: teamProviders(entries) };
    },
    staleTime: 10_000,
    refetchInterval: 30_000,
    refetchIntervalInBackground: false,
    retry: 1,
  });
  const providers = hostId !== null && query.isSuccess
    ? providersForScope(query.data, { hostId, cwd }) : null;
  const failure = providers === null && query.error ? catalogError(query.error, hostId, cwd) : undefined;
  return {
    state: providers !== null ? "ready" : hostId !== null && query.isPending ? "loading" : "unavailable",
    providers: providers ?? EMPTY,
    ...(failure ? { error: failure } : {}),
    refresh: () => { if (hostId !== null) void query.refetch(); },
  };
}

/** The host's own reason; the development install also names the host and folder it asked. */
export function catalogError(error: unknown, hostId: string | null, cwd?: string): string {
  const message = (error instanceof Error ? error.message : String(error)).split("\n")[0]!.slice(0, 200);
  return devLabel ? `${message} · ${hostId ?? "-"} · ${cwd ?? "-"}` : message;
}

type SelectOption = { label: string; value: string };
function withRetained(options: SelectOption[], value: string, label: (id: string) => string): SelectOption[] {
  return value !== "" && !options.some((option) => option.value === value)
    ? [{ value, label: label(value) }, ...options] : options;
}

export function TeamAiSelect({
  catalog, value, onChange, disabled = false, defaultMode = true, expanded = false,
}: {
  catalog: TeamProviderCatalog;
  value: AiSelection | null;
  onChange: (selection: AiSelection) => void;
  disabled?: boolean;
  /** Leads and roles start in the profile's unattended mode; the planner keeps the provider default. */
  defaultMode?: boolean;
  /** Reasoning and mode always in view, with nothing to unfold: for a screen that shows only this. */
  expanded?: boolean;
}) {
  const { t } = useTranslation(teamText);
  // A mode that must be chosen again keeps the mode selector in view until it is.
  const [advancedShown, setAdvancedOpen] = useState(() => isModeUnselected(value));
  const modeUnselected = isModeUnselected(value);
  const advancedOpen = expanded || advancedShown || modeUnselected;
  // One of many on a screen, so held rather than kept by name.
  useHoldScreen(advancedShown && !modeUnselected);
  // The notice belongs to the exact selection it describes and disappears after any other edit.
  const [lastSwitch, setLastSwitch] = useState<ProviderSwitch & { byModel?: boolean } | null>(null);
  if (catalog.state !== "ready") {
    return catalog.state === "loading"
      ? <SettingsRow label={t("loadingProviders")} />
      : <SettingsAction label={t("providersFailed")} actionLabel={t("retry")} onPress={catalog.refresh} disabled={disabled} />;
  }

  const available = catalog.providers.filter((entry) => entry.available);
  const providerId = value?.providerId ?? "";
  const provider = available.find((entry) => entry.id === providerId);
  // A profile ID is the name its owner gave it in Paseo, so a profile that is gone keeps it. A model,
  // reasoning or mode ID is a stored internal value: a saved one the profile no longer offers reads
  // as a translated status instead (docs/design/ui-ux-standards.md §8).
  const unavailable = (id: string) => t("unavailableChoice", { name: id });
  const defaultOption = { label: t("providerDefault"), value: "" };
  const providerOptions = [
    ...(providerId === "" ? [{ value: "", label: t("selectProvider") }] : []),
    ...available.map((entry) => ({ value: entry.id, label: entry.label === entry.id ? entry.id : `${entry.label} (${entry.id})` })),
  ];
  const model = provider && value ? selectedTeamModel(provider, value.modelId) : undefined;
  const models = provider ? selectableTeamModels(provider) : [];
  const defaultModel = provider ? selectedTeamModel(provider, null) : undefined;
  const modelOptions = [
    ...(defaultModel ? [defaultOption] : value?.modelId == null ? [{ label: t("selectModel"), value: "" }] : []),
    ...models.map(({ id, label }) => ({ value: id, label })),
  ];
  const thinkingOptions = model?.thinkingOptions ?? [];
  const modes = provider?.modes ?? [];
  const invalid = value !== null && !isTeamAiSelectionAvailable(catalog.providers, value);

  return <>
    <SettingsSelect
      testID="team-provider"
      label={t("provider")}
      value={providerId}
      options={withRetained(providerOptions, providerId, unavailable)}
      onValueChange={(next) => {
        const target = available.find((entry) => entry.id === next);
        if (disabled || next === providerId || !target) return;
        const switched = switchTeamProvider(value, target, { defaultMode, from: provider });
        setLastSwitch(switched.adjusted.length ? switched : null);
        onChange(switched.selection);
      }}
      disabled={disabled || available.length === 0}
      error={invalid ? t("selectedUnavailable") : undefined}
    />
    {lastSwitch && value && JSON.stringify(lastSwitch.selection) === JSON.stringify(value) && <SettingsRow
      testID="team-ai-adjusted"
      label={t(lastSwitch.byModel ? "modelEffortAdjusted" : "aiAdjusted")}
      hint={lastSwitch.adjusted.map((field) => t(field === "model" ? "model" : field === "thinking" ? "reasoning" : "mode")).join(" · ")}
    />}
    {available.length === 0 && <SettingsAction label={t("noProviders")} {...(catalog.error ? { hint: catalog.error } : {})}
      actionLabel={t("retry")} onPress={catalog.refresh} disabled={disabled} />}
    {provider && value && <>
      <SettingsSelect
        testID="team-model"
        label={t("model")}
        value={value.modelId ?? ""}
        options={withRetained(modelOptions, value.modelId ?? "", () => t("unavailableModel"))}
        onValueChange={(next) => {
          if (disabled || next === (value.modelId ?? "")) return;
          if (!((next === "" && defaultModel) || models.some((entry) => entry.id === next))) return;
          const selection = selectTeamModel(value, next || null, provider);
          setLastSwitch(selection.thinkingOptionId === value.thinkingOptionId ? null : { selection, adjusted: ["thinking"], byModel: true });
          onChange(selection);
        }}
        disabled={disabled || models.length === 0}
        error={model ? undefined : t(models.length === 0 ? "noModels" : "modelRequired")}
      />
      {models.length === 0 && <SettingsAction label={t("noModels")} actionLabel={t("retry")} onPress={catalog.refresh} disabled={disabled} />}
      {!expanded && (thinkingOptions.length > 0 || value.thinkingOptionId !== null || modes.length > 0 || value.modeId !== null) && <SettingsAction
        testID="team-ai-advanced"
        label={[
          thinkingOptions.length > 0 || value.thinkingOptionId !== null ? t("reasoning") : null,
          modes.length > 0 || value.modeId !== null ? t("mode") : null,
        ].filter(Boolean).join(" · ")}
        hint={[
          value.thinkingOptionId === null ? null : thinkingOptions.find(option => option.id === value.thinkingOptionId)?.label || t("unavailableSetting"),
          // Never the stored sentinel: say what to do instead.
          modeUnselected ? t("modeChoiceRequired") : value.modeId === null ? null : modes.find(option => option.id === value.modeId)?.label || t("unavailableSetting"),
        ].filter(Boolean).join(" · ") || t("providerDefault")}
        actionLabel={t(advancedOpen ? "directoryHideDetails" : "directoryDetails")}
        onPress={() => setAdvancedOpen(open => !open)}
      />}
      {advancedOpen && (thinkingOptions.length > 0 || value.thinkingOptionId !== null) && <SettingsSelect
        testID="team-effort"
        label={t("reasoning")}
        value={value.thinkingOptionId ?? ""}
        options={withRetained([defaultOption, ...thinkingOptions.map(({ id, label }) => ({ value: id, label }))], value.thinkingOptionId ?? "", () => t("unavailableSetting"))}
        onValueChange={(next) => {
          if (!disabled && (next === "" || thinkingOptions.some((entry) => entry.id === next))) onChange({ ...value, thinkingOptionId: next || null });
        }}
        disabled={disabled}
      />}
      {advancedOpen && (modes.length > 0 || value.modeId !== null) && <SettingsSelect
        testID="team-mode"
        label={t("mode")}
        value={value.modeId ?? ""}
        options={withRetained([defaultOption, ...modes.map(({ id, label }) => ({ value: id, label }))], value.modeId ?? "",
          (id) => id === MODE_UNSELECTED ? t("chooseMode") : t("unavailableSetting"))}
        onValueChange={(next) => {
          if (!disabled && (next === "" || modes.some((entry) => entry.id === next))) onChange({ ...value, modeId: next || null });
        }}
        error={modeUnselected ? t("modeChoiceRequired") : undefined}
        disabled={disabled}
      />}
    </>}
  </>;
}
