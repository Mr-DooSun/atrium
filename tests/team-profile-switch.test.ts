// Requirement 1: switching Claude profile A -> B changes only providerId. Model, reasoning and mode
// are kept when B supports them and otherwise moved to the closest value, with a visible notice.
import assert from "node:assert/strict";
import { test } from "node:test";
import { adaptAiSelection } from "../shared/team/ai-compat.ts";
import * as selection from "../client/team/ai-selection.ts";
import { preferClaudeHeadroom, projectProviderCatalog } from "../server/team/provider-catalog.ts";
import { createReact, findAll, loadClient, plain } from "./helpers/client-sandbox.ts";
import { claudeProfile, codexProfile, composition, gpt, pb1, plannerFixture, role, saved } from "./helpers/team-planner.ts";

const providers = selection.teamProviders([
  claudeProfile("claude-pb1"), claudeProfile("claude-pb4"),
  // A profile that offers fewer models, efforts and modes than PB1.
  claudeProfile("claude-small", {
    models: [{ provider: "claude-small", id: "claude-sonnet-5-5", label: "Sonnet", isDefault: true, thinkingOptions: [{ id: "low", label: "Low" }, { id: "medium", label: "Medium" }] }],
    modes: [{ id: "plan", label: "Plan" }, { id: "default", label: "Ask" }, { id: "acceptEdits", label: "Edits" }],
  } as never),
  codexProfile(),
]);
const find = (id: string) => providers.find(entry => entry.id === id)!;

test("PB1 Opus 5.5 / High / Bypass -> PB4 keeps model, reasoning and mode", () => {
  const switched = selection.switchTeamProvider(pb1, find("claude-pb4"));
  assert.deepEqual(switched, { selection: { ...pb1, providerId: "claude-pb4" }, adjusted: [] });
  // A provider-default selection stays a provider-default selection.
  const defaults = { providerId: "claude-pb1", modelId: null, thinkingOptionId: null, modeId: null };
  assert.deepEqual(selection.switchTeamProvider(defaults, find("claude-pb4")).selection, { ...defaults, providerId: "claude-pb4" });
});

test("unsupported model and effort move to the closest value; an unmatched mode is left to choose", () => {
  const switched = selection.switchTeamProvider(pb1, find("claude-small"));
  // Opus is missing: the shared family name picks Sonnet. High -> Medium (nearest lower on a tie).
  // Bypass is missing and the profile has no unattended mode: modes are never guessed.
  assert.deepEqual(switched.selection, { providerId: "claude-small", modelId: "claude-sonnet-5-5", thinkingOptionId: "medium", modeId: selection.MODE_UNSELECTED });
  assert.deepEqual(switched.adjusted, ["model", "thinking", "mode"]);
  // Across families: no shared model name -> the profile default (whose efforts are medium/xhigh:
  // high is equally far from both, so the lower one); bypassPermissions -> full-access.
  const codex = selection.switchTeamProvider(pb1, find("codex"));
  assert.deepEqual(codex.selection, { providerId: "codex", modelId: null, thinkingOptionId: "medium", modeId: "full-access" });
  assert.deepEqual(codex.adjusted, ["model", "thinking", "mode"]);
  // An unknown mode is never replaced by a guess or by the provider default.
  assert.deepEqual(adaptAiSelection({ ...pb1, modeId: "custom" }, "codex", { models: [], defaultModelId: null, modeIds: ["auto"] }).selection.modeId, selection.MODE_UNSELECTED);
});

type SelectorModule = typeof import("../client/team/ai-select.tsx");
test("the selector keeps settings on a profile change and shows a notice only when something changed", () => {
  const { react, mount } = createReact();
  const mod = loadClient<SelectorModule>("client/team/ai-select.tsx", [], {
    react,
    modules: {
      "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string) => key }) },
      "@getpaseo/plugin/client/ui": { SettingsSelect: "SettingsSelect", SettingsRow: "SettingsRow", SettingsAction: "SettingsAction" },
      "./ai-selection": selection, "./strings": { teamText: {} },
    },
  });
  const catalog = { state: "ready" as const, providers, refresh() {} };
  const changes: unknown[] = [];
  let value = pb1;
  const props = () => ({ catalog, value, onChange: (next: typeof pb1) => { changes.push(next); value = next; } });
  const view = mount(mod.TeamAiSelect, props());
  const control = (testID: string) => findAll(view.tree(), el => el.props.testID === testID)[0]?.props;
  control("team-provider").onValueChange("claude-pb4");
  view.update(props());
  assert.deepEqual(plain(changes.at(-1)), { ...pb1, providerId: "claude-pb4" });
  assert.equal(control("team-ai-adjusted"), undefined, "no notice when nothing changed");
  assert.equal(control("team-model").value, "claude-opus-5-5");

  control("team-provider").onValueChange("claude-small");
  view.update(props());
  assert.equal(control("team-ai-adjusted").label, "aiAdjusted");
  assert.equal(control("team-ai-adjusted").hint, "model · reasoning · mode");
  // Any later edit is a different selection; the notice no longer describes it.
  control("team-model").onValueChange("");
  view.update(props());
  assert.equal(control("team-ai-adjusted"), undefined);
});

test("server: a planner that moves an existing role or lead to another profile keeps its settings", async t => {
  const f = await plannerFixture(t, composition());
  const first = saved(await f.operations.propose(f.actor, { leaderInstructions: "Lead.", leaderAi: pb1, roles: [role("fix", pb1), role("check", gpt)] }));
  assert.deepEqual(first.composition.roles.map(r => r.ai), [pb1, gpt]);
  // Revision: only the providerId changes, to a smaller profile. Values move to the closest supported.
  const small = projectProviderCatalog([claudeProfile("claude-small", {
    models: [{ provider: "claude-small", id: "claude-sonnet-5-5", label: "Sonnet", isDefault: true, thinkingOptions: [{ id: "medium", label: "Medium" }] }],
    modes: [{ id: "default", label: "Ask" }, { id: "bypassPermissions", label: "Bypass" }],
  } as never)]);
  const g = await plannerFixture(t, composition({ leaderAi: pb1, leaderAiSource: "user", roles: [role("fix", pb1)] }),
    [claudeProfile("claude-pb1"), claudeProfile("claude-pb4"), codexProfile()], catalog => [...catalog, ...small]);
  const moved = saved(await g.operations.propose(g.actor, { leaderInstructions: "Lead.", roles: [
    role("fix", { ...pb1, providerId: "claude-pb4" }),
  ] }));
  assert.deepEqual(moved.composition.roles[0]!.ai, { ...pb1, providerId: "claude-pb4" });
  const narrowed = saved(await g.operations.propose(g.actor, { leaderInstructions: "Lead.", roles: [role("fix", { ...pb1, providerId: "claude-small" })] }));
  assert.deepEqual(narrowed.composition.roles[0]!.ai, { providerId: "claude-small", modelId: "claude-sonnet-5-5", thinkingOptionId: "medium", modeId: "bypassPermissions" });
});

test("server: profile balancing moves a selection to an equivalent profile without resetting any value", () => {
  const catalog = projectProviderCatalog([claudeProfile("claude-pb1"), claudeProfile("claude-pb4")]).map(provider =>
    ({ ...provider, quota: { weekly: provider.id === "claude-pb4" ? 90 : 5, fiveHour: 90, models: {} } }));
  const balanced = preferClaudeHeadroom(catalog, pb1, new Map());
  assert.deepEqual(balanced, { ...pb1, providerId: "claude-pb4" });
});
