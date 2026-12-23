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

test("a first profile choice starts from provider defaults", () => {
  assert.deepEqual(selection.selectTeamProvider("claude-profile-b"),
    { providerId: "claude-profile-b", modelId: null, thinkingOptionId: null, modeId: null });
});

const effortProvider = selection.teamProviders([{
  provider: "efforts", status: "ready", enabled: true,
  models: [
    { provider: "efforts", id: "wide", label: "Wide", isDefault: true, thinkingOptions: ["low", "medium", "high", "xhigh"].map(id => ({ id, label: id })) },
    { provider: "efforts", id: "deep", label: "Deep", thinkingOptions: ["medium", "high"].map(id => ({ id, label: id })) },
    { provider: "efforts", id: "light", label: "Light", thinkingOptions: ["low", "medium"].map(id => ({ id, label: id })) },
    { provider: "efforts", id: "named", label: "Named", thinkingOptions: [{ id: "turbo", label: "Turbo" }] },
    { provider: "efforts", id: "plain", label: "Plain" },
  ],
}])[0]!;
const effort = (modelId: string | null, thinkingOptionId: string | null): AiSelection =>
  ({ providerId: "efforts", modelId, thinkingOptionId, modeId: "plan" });
const change = (from: AiSelection, modelId: string | null) => selection.selectTeamModel(from, modelId, effortProvider);

test("changing model keeps the reasoning effort the new model supports", () => {
  assert.deepEqual(change(effort("wide", "high"), "deep"), effort("deep", "high"));
  // To and from the provider's default model, which is resolved to read what it supports.
  assert.deepEqual(change(effort("deep", "high"), null), effort(null, "high"));
  assert.deepEqual(change(effort(null, "medium"), "light"), effort("light", "medium"));
});

test("changing model moves an unsupported reasoning effort to the closest one", () => {
  assert.deepEqual(change(effort("wide", "xhigh"), "deep"), effort("deep", "high"));
  assert.deepEqual(change(effort("wide", "high"), "light"), effort("light", "medium"));
  assert.deepEqual(change(effort("light", "low"), "deep"), effort("deep", "medium"));
  // Nothing to compare with: back to the provider default.
  assert.deepEqual(change(effort("wide", "high"), "named"), effort("named", null));
});

test("changing model leaves no effort on a model without reasoning, or one that used the default", () => {
  assert.deepEqual(change(effort("wide", "high"), "plain"), effort("plain", null));
  assert.deepEqual(change(effort("wide", null), "deep"), effort("deep", null));
  assert.deepEqual(change(effort("deep", null), null), effort(null, null));
});

test("the model selector keeps or adjusts the effort and says when it adjusted it", () => {
  const { mod, mount } = loadSelector();
  const catalog = { state: "ready" as const, providers: [effortProvider], refresh() {} };
  let value = effort("wide", "xhigh");
  const view = mount(mod.TeamAiSelect, { catalog, value, onChange: (next) => { value = next; } });
  const find = (testID: string) => findAll(view.tree(), (el) => el.props.testID === testID);
  const pick = (modelId: string) => {
    find("team-model")[0]!.props.onValueChange(modelId);
    view.update({ catalog, value, onChange: (next) => { value = next; } });
  };
  pick("deep");
  assert.deepEqual(plain(value), effort("deep", "high"));
  assert.equal(find("team-ai-adjusted")[0]!.props.hint, "reasoning");
  // Says the model changed it, not the account profile.
  assert.equal(find("team-ai-adjusted")[0]!.props.label, "modelEffortAdjusted");
  pick("wide");
  assert.deepEqual(plain(value), effort("wide", "high"));
  assert.equal(find("team-ai-adjusted").length, 0);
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
  // A registered profile without an advertised default cannot launch until a model is resolved.
  assert.equal(selection.isTeamAiSelectionAvailable(providers, selection.selectTeamProvider("codex-profile-a")), false);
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
    models: [{ id: "model", label: "Model", named: true, isDefault: false, isSelectable: true, thinkingOptions: [] }],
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
  assert.equal(findAll(view.tree(), el => el.props.testID === "team-effort").length, 0, "advanced effort hidden initially");
  assert.equal(findAll(view.tree(), el => el.props.testID === "team-mode").length, 0);
  control("team-ai-advanced").onPress();
  assert.deepEqual(ids("team-effort"), ["", "high"]);
  control("team-provider").onValueChange("unavailable");
  control("team-model").onValueChange("old");
  control("team-effort").onValueChange("low");
  control("team-mode").onValueChange("missing");
  assert.equal(changed.length, 0);
  control("team-model").onValueChange("haiku");
  control("team-provider").onValueChange("claude-profile-b");
  // Profile B lacks haiku (closest model) and offers no modes: the plan mode is left for the user to choose.
  const switched = { providerId: "claude-profile-b", modelId: "other-model", thinkingOptionId: null, modeId: selection.MODE_UNSELECTED };
  assert.deepEqual(plain(changed), [selection.selectTeamModel(approved, "haiku", providers[0]!), switched]);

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
  assert.deepEqual(plain(changed.at(-1)), selection.selectTeamModel(approved, null, providers[0]!));
});

test("a saved model, reasoning or mode the profile no longer offers reads as a status, never its stored ID", () => {
  const { mod, mount } = loadSelector();
  const catalog = { state: "ready" as const, providers, refresh() {} };
  const value: AiSelection = { ...approved, modelId: "claude-gone-9-9", thinkingOptionId: "gone-effort", modeId: "gone-mode" };
  const view = mount(mod.TeamAiSelect, { catalog, value, onChange: () => {} });
  const control = (testID: string) => findAll(view.tree(), (el) => el.props.testID === testID)[0]!.props;
  const labelOf = (testID: string, id: string) => (Array.from(control(testID).options) as { value: string; label: string }[])
    .find(option => option.value === id)?.label;
  assert.equal(labelOf("team-model", "claude-gone-9-9"), "unavailableModel");
  // The model is gone, so its reasoning cannot be named either; neither stored ID shows in the summary.
  const hint = String(control("team-ai-advanced").hint);
  assert.equal(hint, "unavailableSetting · unavailableSetting");
  control("team-ai-advanced").onPress();
  assert.equal(labelOf("team-effort", "gone-effort"), "unavailableSetting");
  assert.equal(labelOf("team-mode", "gone-mode"), "unavailableSetting");
  // What people see or hear: every label and hint (option values stay the stored IDs).
  const shown = JSON.stringify(plain(view.tree()), (key, item) => key === "value" ? undefined : item);
  assert.doesNotMatch(shown, /claude-gone-9-9|gone-effort|gone-mode/);

  // A profile ID is the name its owner gave it in Paseo, so a removed profile keeps it.
  view.update({ catalog, value: { ...approved, providerId: "removed" }, onChange: () => {} });
  assert.equal(labelOf("team-provider", "removed"), "unavailableChoice:removed");
});

test("disabled and loading/unavailable selectors do not accept changes", () => {
  const { mod, mount } = loadSelector();
  let changes = 0;
  let retries = 0;
  const catalog = { state: "ready" as const, providers, refresh() { retries++; } };
  const view = mount<Parameters<SelectorModule["TeamAiSelect"]>[0]>(mod.TeamAiSelect, { catalog, value: approved, onChange: () => changes++, disabled: true });
  findAll(view.tree(), el => el.props.testID === "team-ai-advanced")[0]!.props.onPress();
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

test("default is valid exactly once and cannot resolve to a blank or ambiguous model ID", () => {
  const entry = "profile";
  const model = (id: string, isDefault = false, isSelectable = true, provider = entry) => ({ provider, id, label: id || "Blank", isDefault, isSelectable });
  const catalog = (models: ReturnType<typeof model>[]) => selection.teamProviders([{ provider: entry, enabled: true, status: "ready", models }]);
  const check = (models: ReturnType<typeof model>[], modelId: string | null = null) =>
    selection.isTeamAiSelectionAvailable(catalog(models), { ...selection.selectTeamProvider(entry), modelId });

  assert.equal(check([]), false);
  assert.equal(check([model("one")]), false);
  assert.equal(check([model("", true)]), false);
  assert.equal(check([model("   ", true)]), false);
  assert.equal(check([model("one", true, false)]), false);
  assert.equal(check([model("one", true), model("two", true)]), false);
  assert.equal(check([model("one", true), model("one", false)]), false);
  assert.equal(check([model("one", true), model("one", true)]), false);
  assert.equal(check([model("one", true), model("two", true), model("two")]), false);
  assert.equal(check([model("one", true, true, "other-profile")]), false);

  assert.equal(check([model("one", true), model("two")]), true);
  assert.equal(check([model("one", true), model("one", false, false)]), true);
  assert.equal(check([model("one", true), model("one", true, true, "other-profile")]), true);
  assert.equal(check([model("one")], "one"), true);
  assert.equal(check([model("one"), model("one")], "one"), false);
  assert.equal(check([model("one", true, true, "other-profile")], "one"), false);
  assert.deepEqual(selection.selectableTeamModels(catalog([model("one"), model("one"), model("two"), model("   "), model("three", false, true, "other-profile")])[0]!).map(({ id }) => id), ["two"]);
});

test("missing or ambiguous defaults offer only explicit unambiguous model IDs", () => {
  const { mod, mount } = loadSelector();
  const changed: AiSelection[] = [];
  const profile = "claude-profile-b";
  const catalog = { state: "ready" as const, providers, refresh() {} };
  const value = selection.selectTeamProvider(profile);
  const view = mount(mod.TeamAiSelect, { catalog, value, onChange: (next) => changed.push(next) });
  const control = () => findAll(view.tree(), (el) => el.props.testID === "team-model")[0]!.props;
  assert.deepEqual(plain(control().options), [
    { label: "selectModel", value: "" }, { label: "Other model", value: "other-model" },
  ]);
  assert.equal(control().error, "modelRequired");
  control().onValueChange("");
  assert.equal(changed.length, 0);
  control().onValueChange("other-model");
  assert.deepEqual(plain(changed[0]), { ...value, modelId: "other-model" });
  view.update({ catalog, value: changed[0]!, onChange: (next) => changed.push(next) });
  assert.deepEqual(plain(control().options), [{ label: "Other model", value: "other-model" }]);
  control().onValueChange("");
  assert.equal(changed.length, 1);

  const ambiguous = selection.teamProviders([{
    provider: profile, status: "ready", enabled: true,
    models: [
      { provider: profile, id: "same", label: "Same 1", isDefault: true },
      { provider: profile, id: "same", label: "Same 2" },
      { provider: profile, id: "explicit", label: "Explicit" },
      { provider: "other", id: "foreign", label: "Foreign" },
    ],
  }]);
  view.update({ catalog: { ...catalog, providers: ambiguous }, value, onChange: (next) => changed.push(next) });
  assert.deepEqual(Array.from(control().options, (option) => (option as { value: string }).value), ["", "explicit"]);
  control().onValueChange("same");
  control().onValueChange("foreign");
  assert.equal(changed.length, 1);
  view.update({ catalog, value: selection.selectTeamProvider("codex-profile-a"), onChange: (next) => changed.push(next) });
  assert.equal(control().disabled, true);
  assert.equal(control().error, "noModels");
});

test("a catalog that could not be read says why; the development install also names the host and folder", () => {
  const load = (devLabel: string | undefined) => loadClient<{ catalogError(error: unknown, hostId: string | null, cwd?: string): string }>("client/team/ai-select.tsx", [], {
    modules: { "./ai-selection": selection, "./strings": { teamText: {} }, "../dev-label": { devLabel } },
  });
  const error = new Error("cwd not found\nstack line");
  assert.equal(load(undefined).catalogError(error, "h1", "/tree"), "cwd not found");
  assert.equal(load("Atrium Dev").catalogError(error, "h1", "/tree"), "cwd not found · h1 · /tree");
  assert.equal(load("Atrium Dev").catalogError("timeout", null), "timeout · - · -");
});

test("a compact provider snapshot (entries: [] plus compactSnapshot) still lists its profiles", async () => {
  const { compactProviderSnapshot } = await import("../node_modules/@getpaseo/protocol/dist/provider-snapshot-codec.js");
  const thinking = [{ id: "low", label: "Low" }, { id: "high", label: "High" }];
  const full = [
    { provider: "claude-ubion", label: "Claude · Probe", status: "ready" as const, enabled: true, modes: [{ id: "plan", label: "Plan" }],
      models: [
        { provider: "claude-ubion", id: "opus", label: "Opus", isDefault: true, thinkingOptions: thinking, defaultThinkingOptionId: "high" },
        { provider: "claude-ubion", id: "sonnet", label: "Sonnet", thinkingOptions: thinking },
        { provider: "claude-ubion", id: "haiku", label: "Haiku" },
      ] },
    { provider: "copilot", status: "unavailable" as const, enabled: true },
  ];
  const wire = { entries: [], compactSnapshot: compactProviderSnapshot(full) };
  assert.deepEqual(selection.snapshotEntries(wire as never), full);
  assert.deepEqual(selection.teamProviders(selection.snapshotEntries(wire as never)).map((p) => [p.id, p.available, p.models.length]),
    [["claude-ubion", true, 3], ["copilot", false, 0]]);
  // A full answer is read as is.
  assert.equal(selection.snapshotEntries({ entries: full } as never), full);
});
