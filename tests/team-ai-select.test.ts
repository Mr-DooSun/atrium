import assert from "node:assert/strict";
import { test } from "node:test";
import * as selection from "../client/team/ai-selection.ts";
import type { AiSelection } from "../shared/team/model.ts";
import { createReact, findAll, loadClient, plain } from "./helpers/client-sandbox.ts";

const providers = selection.teamProviders([
  {
    provider: "claude-profile-a",
    label: "Claude profile A",
    status: "ready",
    enabled: true,
    source: "custom",
    models: [
      { provider: "claude-profile-a", id: "sonnet", label: "Sonnet", isDefault: true, thinkingOptions: [{ id: "high", label: "High" }] },
      { provider: "claude-profile-a", id: "haiku", label: "Haiku", thinkingOptions: [{ id: "low", label: "Low" }] },
      { provider: "claude-profile-a", id: "old", label: "Old", isSelectable: false },
    ],
    modes: [{ id: "plan", label: "Plan" }, { id: "default", label: "Default" }],
  },
  {
    provider: "claude-profile-b",
    label: "Claude profile B",
    status: "ready",
    enabled: true,
    source: "custom",
    models: [{ provider: "claude-profile-b", id: "other-model", label: "Other model" }],
  },
  { provider: "codex-profile-a", label: "Codex profile A", status: "ready", enabled: true },
  { provider: "unavailable", status: "unavailable", enabled: true },
  { provider: "disabled", status: "ready", enabled: false },
  { provider: "loading", status: "loading", enabled: true },
  { provider: "failed", status: "error", enabled: true },
]);

const approved: AiSelection = {
  providerId: "claude-profile-a",
  modelId: "sonnet",
  thinkingOptionId: "high",
  modeId: "plan",
};

test("selectable profiles retain exact configured IDs and exclude disabled/unavailable profiles", () => {
  assert.deepEqual(providers.filter((entry) => entry.available).map((entry) => entry.id),
    ["claude-profile-a", "claude-profile-b", "codex-profile-a"]);
  assert.equal(selection.isTeamAiSelectionAvailable(providers, approved), true);
  for (const id of ["claude", "unavailable", "disabled", "loading", "failed"]) {
    assert.equal(selection.isTeamAiSelectionAvailable(providers, selection.selectTeamProvider(id)), false, id);
  }
  assert.equal(selection.isTeamAiSelectionAvailable(providers, null), false);
});

test("changing the provider resets model, reasoning and mode; changing model resets reasoning only", () => {
  assert.deepEqual(selection.selectTeamProvider("claude-profile-b"),
    { providerId: "claude-profile-b", modelId: null, thinkingOptionId: null, modeId: null });
  assert.deepEqual(selection.selectTeamModel(approved, "haiku"),
    { providerId: "claude-profile-a", modelId: "haiku", thinkingOptionId: null, modeId: "plan" });
  assert.deepEqual(selection.selectTeamModel(approved, null),
    { providerId: "claude-profile-a", modelId: null, thinkingOptionId: null, modeId: "plan" });
});

test("saved unavailable model, effort and mode cannot be silently used on another provider or model", () => {
  const check = (patch: Partial<AiSelection>) => selection.isTeamAiSelectionAvailable(providers, { ...approved, ...patch });
  assert.equal(check({ providerId: "claude-profile-b" }), false);
  assert.equal(check({ modelId: "old" }), false);
  assert.equal(check({ modelId: "missing" }), false);
  assert.equal(check({ modelId: "haiku" }), false);
  assert.equal(check({ thinkingOptionId: "low" }), false);
  assert.equal(check({ modeId: "missing" }), false);
  assert.equal(check({ modelId: null }), true); // default model advertises "high"
  assert.equal(check({ modelId: "haiku", thinkingOptionId: "low" }), true);
  // Providers that advertise no selectable model/mode/effort still permit their default settings.
  assert.equal(selection.isTeamAiSelectionAvailable(providers, selection.selectTeamProvider("codex-profile-a")), true);
});

test("old provider results from another host or worktree are not reused", () => {
  const catalog = { scope: { hostId: "h1", cwd: "/tree-a" }, providers };
  assert.equal(selection.providersForScope(catalog, { hostId: "h1", cwd: "/tree-a" }), providers);
  assert.equal(selection.providersForScope(catalog, { hostId: "h2", cwd: "/tree-a" }), null);
  assert.equal(selection.providersForScope(catalog, { hostId: "h1", cwd: "/tree-b" }), null);
  assert.equal(selection.providersForScope(catalog, { hostId: "h1" }), null);
});

test("provider catalog drops unrelated snapshot metadata and diagnostics", () => {
  const entry = selection.teamProviders([{
    provider: "sample",
    status: "ready",
    enabled: true,
    error: "diagnostic detail",
    description: "not needed",
    label: "account@invalid",
    models: [{ provider: "sample", id: "model", label: "Model", metadata: { opaque: "not needed" } }],
  }])[0]!;
  assert.deepEqual(entry, {
    id: "sample", label: "sample", available: true,
    models: [{ id: "model", label: "Model", isDefault: false, isSelectable: true, thinkingOptions: [] }],
    modes: [],
  });
});

type SelectorModule = typeof import("../client/team/ai-select.tsx");
function loadSelector() {
  const { react, mount } = createReact();
  const mod = loadClient<SelectorModule>("client/team/ai-select.tsx", [], {
    react,
    modules: {
      "@getpaseo/plugin/client": {
        useTranslation: () => ({ t: (key: string, params?: Record<string, string>) => params ? key + ":" + params.name : key }),
      },
      "@getpaseo/plugin/client/ui": {
        SettingsSelect: "SettingsSelect", SettingsRow: "SettingsRow", SettingsAction: "SettingsAction",
      },
      "./ai-selection": selection,
      "./strings": { teamText: {} },
    },
  });
  return { mod, mount };
}

test("selector displays retained unavailable IDs and invokes changes only for advertised options", () => {
  const { mod, mount } = loadSelector();
  const changed: AiSelection[] = [];
  const catalog = { state: "ready" as const, providers, refresh() {} };
  const view = mount(mod.TeamAiSelect, { catalog, value: approved, onChange: (next) => changed.push(next) });
  const control = (testID: string) => findAll(view.tree(), (el) => el.props.testID === testID)[0]!.props;
  const ids = (testID: string) => Array.from(control(testID).options, (option) => (option as { value: string }).value);
  assert.deepEqual(ids("team-provider"), ["claude-profile-a", "claude-profile-b", "codex-profile-a"]);
  assert.deepEqual(ids("team-model"), ["", "sonnet", "haiku"]);
  assert.deepEqual(ids("team-effort"), ["", "high"]);
  control("team-provider").onValueChange("unavailable");
  control("team-model").onValueChange("old");
  control("team-effort").onValueChange("low");
  control("team-mode").onValueChange("missing");
  assert.equal(changed.length, 0);
  control("team-model").onValueChange("haiku");
  control("team-provider").onValueChange("claude-profile-b");
  assert.deepEqual(plain(changed), [selection.selectTeamModel(approved, "haiku"), selection.selectTeamProvider("claude-profile-b")]);

  // Removing a selected profile is not an implicit change to the default account.
  view.update({ catalog, value: { ...approved, providerId: "removed" }, onChange: (next) => changed.push(next) });
  assert.equal(control("team-provider").value, "removed");
  assert.equal(control("team-provider").error, "selectedUnavailable");
  assert.deepEqual(ids("team-provider"), ["removed", "claude-profile-a", "claude-profile-b", "codex-profile-a"]);
  assert.equal(findAll(view.tree(), (el) => el.props.testID === "team-model").length, 0);

  // A removed model can be replaced explicitly, including a reset to the provider's default.
  view.update({ catalog, value: { ...approved, modelId: "removed" }, onChange: (next) => changed.push(next) });
  assert.deepEqual(ids("team-model"), ["removed", "", "sonnet", "haiku"]);
  control("team-model").onValueChange("");
  assert.deepEqual(plain(changed.at(-1)), selection.selectTeamModel(approved, null));
});

test("disabled and loading/unavailable selectors do not accept changes", () => {
  const { mod, mount } = loadSelector();
  let changes = 0;
  let retries = 0;
  const catalog = { state: "ready" as const, providers, refresh() { retries++; } };
  const view = mount<Parameters<SelectorModule["TeamAiSelect"]>[0]>(mod.TeamAiSelect, { catalog, value: approved, onChange: () => changes++, disabled: true });
  for (const el of findAll(view.tree(), (element) => element.type === "SettingsSelect")) {
    assert.equal(el.props.disabled, true);
    el.props.onValueChange("");
    el.props.onValueChange("claude-profile-b");
  }
  assert.equal(changes, 0);
  view.update({ catalog: { ...catalog, state: "loading" }, value: approved, onChange: () => changes++ });
  assert.equal(findAll(view.tree(), (element) => element.type === "SettingsSelect").length, 0);
  view.update({ catalog: { ...catalog, state: "unavailable" }, value: approved, onChange: () => changes++ });
  const actions = findAll(view.tree(), (element) => element.type === "SettingsAction");
  assert.equal(actions.length, 1);
  actions[0]!.props.onPress();
  assert.equal(retries, 1);
});

test("catalog hook scopes provider discovery to the requested host and cwd and suppresses stale responses", async () => {
  const { react, mount } = createReact();
  let current: selection.ScopedProviderCatalog | undefined = { scope: { hostId: "h1", cwd: "/tree-a" }, providers };
  const calls: [string, { cwd?: string }][] = [];
  let queryKey: unknown = null;
  let queryFn: (() => Promise<selection.ScopedProviderCatalog>) | undefined;
  let enabled = false;
  let refetches = 0;
  const mod = loadClient<SelectorModule>("client/team/ai-select.tsx", [], {
    react,
    modules: {
      "@getpaseo/plugin/client": {
        getPaseoClient: (hostId: string) => ({
          providers: {
            waitForReady: async (options: { cwd?: string }) => {
              calls.push([hostId, options]);
              return { entries: [{ provider: "sample", status: "ready", enabled: true }] };
            },
          },
        }),
      },
      "@tanstack/react-query": {
        useQuery: (options: { queryKey: unknown; queryFn: () => Promise<selection.ScopedProviderCatalog>; enabled: boolean }) => {
          queryKey = options.queryKey;
          queryFn = options.queryFn;
          enabled = options.enabled;
          return { isSuccess: current !== undefined, isPending: current === undefined, data: current, refetch: () => { refetches++; } };
        },
      },
      "./ai-selection": selection,
      "./strings": { teamText: {} },
    },
  });
  const hook = mount<{ hostId: string | null; cwd?: string }>(({ hostId, cwd }) => mod.useTeamProviderCatalog(hostId, cwd), { hostId: "h1", cwd: "/tree-a" });
  assert.equal(hook.tree().state, "ready");
  assert.equal(hook.tree().providers, providers);
  hook.update({ hostId: "h2", cwd: "/tree-b" });
  assert.equal(hook.tree().state, "unavailable");
  assert.equal(hook.tree().providers.length, 0);
  assert.deepEqual(plain(queryKey), ["atrium", "team", "providers", "h2", "/tree-b"]);
  assert.equal(enabled, true);
  current = await queryFn!();
  assert.deepEqual(plain(calls), [["h2", { cwd: "/tree-b" }]]);
  hook.update({ hostId: "h2", cwd: "/tree-b" });
  assert.equal(hook.tree().state, "ready");
  assert.deepEqual(plain(hook.tree().providers.map((entry: selection.TeamProvider) => entry.id)), ["sample"]);
  hook.tree().refresh();
  assert.equal(refetches, 1);
  hook.update({ hostId: null });
  assert.equal(enabled, false);
  assert.equal(hook.tree().state, "unavailable");
  hook.tree().refresh();
  assert.equal(refetches, 1);
});
