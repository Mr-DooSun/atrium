// The stored "choose the mode again" sentinel never reaches the screen (docs/design/ui-ux-standards.md
// §1.4): the AI selector's summary, its options and the read-only proposal details all say what to do.
import assert from "node:assert/strict";
import { test } from "node:test";
import * as selection from "../client/team/ai-selection.ts";
import * as form from "../client/team/form.ts";
import * as proposalLogic from "../client/team/proposal-logic.ts";
import type { AiSelection } from "../shared/team/model.ts";
import { DEFAULT_TEAM_LIMITS, ROLE_SUBWORK_LEVELS, roleSubwork, withRoleSubwork } from "../shared/team/model.ts";
import { createReact, findAll, loadClient } from "./helpers/client-sandbox.ts";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const SENTINEL = selection.MODE_UNSELECTED;
const providers = selection.teamProviders([{
  provider: "claude-profile-b", label: "Claude profile B", status: "ready", enabled: true, source: "custom",
  models: [{ provider: "claude-profile-b", id: "sonnet", label: "Sonnet", isDefault: true, thinkingOptions: [{ id: "high", label: "High" }] }],
  modes: [{ id: "default", label: "Default" }, { id: "bypassPermissions", label: "Bypass" }],
}]);
const catalog = { state: "ready", providers, refresh() {} };
const unchosen: AiSelection = { providerId: "claude-profile-b", modelId: "sonnet", thinkingOptionId: "high", modeId: SENTINEL };
const t = (key: string, params?: Record<string, string>) => params ? key + ":" + JSON.stringify(params) : key;

/** Every string a user could see or hear: text, labels, hints, errors and option labels (not values). */
function shownStrings(tree: Any): string[] {
  const out: string[] = [];
  const visit = (node: Any) => {
    if (typeof node === "string") { out.push(node); return; }
    if (Array.isArray(node)) { node.forEach(visit); return; }
    if (!node || typeof node !== "object" || !("props" in node)) return;
    for (const key of ["label", "hint", "error", "accessibilityLabel", "title", "placeholder"]) {
      if (typeof node.props[key] === "string") out.push(node.props[key]);
    }
    if (Array.isArray(node.props.options)) for (const option of node.props.options) out.push(option.label);
    visit(node.props.children);
  };
  visit(tree);
  return out;
}

test("the AI selector opens the mode choice and names it, never the sentinel", () => {
  const { react, mount } = createReact();
  const { TeamAiSelect } = loadClient<Any>("client/team/ai-select.tsx", [], {
    react,
    modules: {
      "@getpaseo/plugin/client": { useTranslation: () => ({ t }) },
      "@getpaseo/plugin/client/ui": { SettingsSelect: "SettingsSelect", SettingsRow: "SettingsRow", SettingsAction: "SettingsAction" },
      "./ai-selection": selection, "./strings": { teamText: {} },
    },
  });
  const tree = mount(TeamAiSelect, { catalog, value: unchosen, onChange() {} }).tree();
  const shown = shownStrings(tree);
  assert.ok(!shown.some(text => text.includes(SENTINEL)), JSON.stringify(shown));
  // Advanced options are open from the start, the summary says what to do, the mode select is in error.
  const mode = findAll(tree, el => el.props.testID === "team-mode")[0]!;
  assert.equal(mode.props.error, "modeChoiceRequired");
  assert.equal(mode.props.options[0].label, "chooseMode");
  assert.match(findAll(tree, el => el.props.testID === "team-ai-advanced")[0]!.props.hint, /modeChoiceRequired/);
});

test("proposal rows show a 'choose a mode' chip and the read-only details say it in words", () => {
  const { react, mount } = createReact();
  const { ProposalRole } = loadClient<Any>("client/team/proposal-overview.tsx", ["ProposalRole"], {
    react,
    modules: {
      "@getpaseo/plugin/client": { useTranslation: () => ({ t }) },
      "./ai-selection": selection, "./form": form, "./proposal-logic": proposalLogic,
      "../../shared/team/model": { DEFAULT_TEAM_LIMITS, ROLE_SUBWORK_LEVELS, roleSubwork, withRoleSubwork }, "./ai-select": { TeamAiSelect: "TeamAiSelect" },
      "@getpaseo/plugin/client/ui": { SettingsSwitch: "SettingsSwitch" },
    },
  });
  const card = mount(ProposalRole, { title: "Reviewer", ai: unchosen, instructions: "Review", catalog, p: {} });
  assert.ok(shownStrings(card.tree()).includes("chooseMode"));
  findAll(card.tree(), el => el.props.accessibilityRole === "button")[0]!.props.onPress();
  const shown = shownStrings(card.tree());
  assert.ok(!shown.some(text => text.includes(SENTINEL)), JSON.stringify(shown));
  assert.ok(shown.some(text => text.includes("mode · modeChoiceRequired")));
});

test("a mode chip appears only when the mode differs from the team default", () => {
  const provider = providers[0]!;
  assert.deepEqual(proposalLogic.modeChip(unchosen, provider), { kind: "choose" });
  assert.equal(proposalLogic.modeChip({ ...unchosen, modeId: "bypassPermissions" }, provider), null);
  assert.deepEqual(proposalLogic.modeChip({ ...unchosen, modeId: "default" }, provider), { kind: "differs", modeId: "default" });
  assert.deepEqual(proposalLogic.roleSummaryParts("Claude profile B (claude-profile-b)", "Sonnet", "High"), ["Claude profile B (claude-profile-b)", "Sonnet", "High"]);
  assert.deepEqual(proposalLogic.roleSummaryParts("profile", "model", null), ["profile", "model"]);
});

test("session details name the AI by the catalog's labels, never by stored IDs or the sentinel", () => {
  const words = { providerDefault: "providerDefault", modeChoiceRequired: "modeChoiceRequired" };
  const set: AiSelection = { providerId: "claude-profile-b", modelId: "sonnet", thinkingOptionId: "high", modeId: "bypassPermissions" };
  assert.deepEqual(proposalLogic.aiSummaryParts(set, providers, words), ["Claude profile B (claude-profile-b)", "Sonnet", "High", "Bypass"]);
  assert.deepEqual(proposalLogic.aiSummaryParts(unchosen, providers, words), ["Claude profile B (claude-profile-b)", "Sonnet", "High", "modeChoiceRequired"]);
  assert.deepEqual(proposalLogic.aiSummaryParts({ ...set, modelId: null, thinkingOptionId: null, modeId: null }, providers, words), ["Claude profile B (claude-profile-b)", "providerDefault"]);
  // No model chosen but an effort set: the default model's label for it, not the raw ID.
  assert.deepEqual(proposalLogic.aiSummaryParts({ ...set, modelId: null, modeId: null }, providers, words), ["Claude profile B (claude-profile-b)", "providerDefault", "High"]);
  // Before the catalog loads (or for a profile that is gone) the IDs are the only names there are,
  // but the sentinel still reads as what to do.
  assert.deepEqual(proposalLogic.aiSummaryParts(unchosen, null, words), ["claude-profile-b", "sonnet", "high", "modeChoiceRequired"]);
});

test("the dashboard's session and unassigned-role details never show the sentinel or raw mode IDs", () => {
  const { react, mount } = createReact();
  const { AiSummary } = loadClient<Any>("client/team/management-panel.tsx", ["AiSummary"], {
    react,
    modules: {
      "@getpaseo/plugin/client": { useTranslation: () => ({ t }) },
      "./proposal-logic": proposalLogic,
    },
  });
  const text = (ai: AiSelection, list?: unknown) => {
    const tree = mount(AiSummary, { ai, p: {}, providers: list }).tree();
    return shownStrings(tree).join(" ");
  };
  const unchosenText = text(unchosen, providers);
  assert.ok(!unchosenText.includes(SENTINEL), unchosenText);
  assert.match(unchosenText, /modeChoiceRequired/);
  // Even before the catalog loads, the sentinel reads as what to do.
  assert.ok(!text(unchosen, undefined).includes(SENTINEL));
  const named = text({ ...unchosen, modeId: "bypassPermissions" }, providers);
  assert.ok(!named.includes("bypassPermissions"), named);
  assert.match(named, /Bypass/);
});
