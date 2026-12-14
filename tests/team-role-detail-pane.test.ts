import assert from "node:assert/strict";
import { test } from "node:test";
import * as proposalLogic from "../client/team/proposal-logic.ts";
import * as aiSelection from "../client/team/ai-selection.ts";
import * as form from "../client/team/form.ts";
import { DEFAULT_TEAM_LIMITS, ROLE_SUBWORK_LEVELS, roleSubwork, withRoleSubwork, type AiSelection, type TeamComposition } from "../shared/team/model.ts";
import { createReact, findAll, loadClient, textOf, typeName } from "./helpers/client-sandbox.ts";
import type { Palette } from "../client/theme.ts";
import type { TeamProviderCatalog } from "../client/team/ai-select.tsx";

const { LEADER_SELECTION, ROLE_PANE_MIN_OVERVIEW, newUnnamedRole, resolveRoleSelection, roleDetailLayout } = proposalLogic;

const ai: AiSelection = { providerId: "claude-profile", modelId: "sonnet", thinkingOptionId: "high", modeId: "plan" };
const composition: TeamComposition = {
  name: "Build team", goal: "Add a local application feature", plannerAi: ai, leaderAi: ai,
  leaderInstructions: "Lead the work", limits: { ...DEFAULT_TEAM_LIMITS },
  roles: [
    { id: "review", name: "Reviewer", instructions: "Review the diff", ai, permissions: { canDelegate: false, canCreateWorktree: false } },
    { id: "build", name: "Builder", instructions: "Build the feature", ai, permissions: { canDelegate: true, canCreateWorktree: true } },
  ],
};
const catalog = {
  state: "ready",
  providers: aiSelection.teamProviders([
    { provider: "claude-profile", enabled: true, status: "ready", models: [{ provider: "claude-profile", id: "sonnet", label: "Sonnet", thinkingOptions: [{ id: "high", label: "High" }] }], modes: [{ id: "plan", label: "Plan" }] },
  ]),
  refresh() {},
} as TeamProviderCatalog;
const palette: Palette = {
  foreground: "#ffffff", background: "#111111", muted: "#888888", idle: "#777777", guide: "#555555", hover: "#222222", panel: "#1a1a1a",
  pressed: "#333333", selected: "#444444", running: "#00aaff", warning: "#ffaa00", danger: "#ff0000", success: "#00ff00", worktrees: [], projects: [],
};
const modules = {
  "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string) => key }) },
  "./ai-selection": aiSelection, "./form": form, "../../shared/team/model": { DEFAULT_TEAM_LIMITS, ROLE_SUBWORK_LEVELS, roleSubwork, withRoleSubwork },
  "./ai-select": { TeamAiSelect: "TeamAiSelect" }, "./proposal-logic": proposalLogic, "@getpaseo/plugin/client/ui": { SettingsSwitch: "SettingsSwitch" },
};

test("role details open beside the roster only where the pane and a roster as wide fit", () => {
  assert.equal(roleDetailLayout(0), "inline");
  assert.equal(roleDetailLayout(ROLE_PANE_MIN_OVERVIEW - 1), "inline");
  assert.equal(roleDetailLayout(ROLE_PANE_MIN_OVERVIEW), "pane");
});

test("a selection survives only while its role is on the roster; the lead's key is no role ID", () => {
  assert.equal(resolveRoleSelection(null, ["a"]), null);
  assert.equal(resolveRoleSelection("a", ["a", "b"]), "a");
  assert.equal(resolveRoleSelection("gone", ["a"]), null);
  assert.equal(resolveRoleSelection(LEADER_SELECTION, []), LEADER_SELECTION);
  assert.notEqual(LEADER_SELECTION, "leader");
});

test("only a role added since the last roster, with no name yet, opens for editing", () => {
  assert.equal(newUnnamedRole(["a"], [{ id: "a", name: "" }]), null);
  assert.equal(newUnnamedRole(["a"], [{ id: "a", name: "A" }, { id: "b", name: "Named" }]), null);
  assert.equal(newUnnamedRole(["a"], [{ id: "a", name: "A" }, { id: "b", name: " " }]), "b");
});

function overview(editor = false) {
  const { react, mount } = createReact({ runEffects: true });
  const mod = loadClient<typeof import("../client/team/proposal-overview.tsx")>("client/team/proposal-overview.tsx", [], { react, modules });
  const removed: string[] = [];
  const props = {
    composition, catalog, p: palette,
    ...(editor ? { editor: { form: form.editTeamForm(composition), disabled: false, onPatch() {}, onAddRole() {}, onRemoveRole: (id: string) => removed.push(id), onRolePatch() {} } } : {}),
  };
  const h = mount(mod.TeamProposalOverview, props);
  const root = () => findAll(h.tree(), el => el.props.testID === "team-proposal-overview")[0]!;
  const layout = (width: number) => root().props.onLayout({ nativeEvent: { layout: { width } } });
  const rows = () => findAll(h.tree(), el => typeName(el) === "ProposalRole");
  const pane = () => findAll(h.tree(), el => typeName(el) === "RoleDetailPane")[0];
  return { h, props, layout, rows, pane, removed };
}

test("a narrow overview keeps the rows expanding in place, with no pane", () => {
  const { layout, rows, pane } = overview();
  layout(ROLE_PANE_MIN_OVERVIEW - 1);
  assert.equal(rows().length, 3);
  assert.ok(rows().every(row => row.props.onSelect === undefined));
  assert.equal(pane(), undefined);
});

test("a wide overview selects a role into a pane beside the roster; the row again, or close, hides it", () => {
  const { layout, rows, pane } = overview();
  layout(ROLE_PANE_MIN_OVERVIEW + 100);
  assert.equal(pane(), undefined, "nothing is selected at first: the roster keeps its full width");
  assert.ok(rows().every(row => row.props.selected === false));
  rows()[2]!.props.onSelect();
  assert.equal(pane()?.props.role.title, "Builder");
  assert.deepEqual(rows().map(row => row.props.selected), [false, false, true]);
  // One pane at a time: another row replaces it.
  rows()[0]!.props.onSelect();
  assert.equal(pane()?.props.role.leader, true);
  rows()[0]!.props.onSelect();
  assert.equal(pane(), undefined);
  rows()[1]!.props.onSelect();
  pane()!.props.onClose();
  assert.equal(pane(), undefined);
});

test("a removed role closes its pane, and narrowing the overview returns the details under the rows", () => {
  const { h, props, layout, rows, pane } = overview(true);
  layout(900);
  rows()[1]!.props.onSelect();
  assert.equal(pane()?.props.role.title, "Reviewer");
  const without = { ...composition, roles: composition.roles.slice(1) };
  h.update({ ...props, composition: without, editor: { ...props.editor!, form: form.editTeamForm(without) } });
  assert.equal(pane(), undefined);
  rows()[1]!.props.onSelect();
  assert.equal(pane()?.props.role.title, "Builder");
  layout(500);
  assert.equal(pane(), undefined);
  assert.ok(rows().every(row => row.props.onSelect === undefined));
});

test("a role added with no name opens in the pane for editing", () => {
  const { h, props, layout, pane } = overview(true);
  layout(900);
  const added = { id: "new-role", name: "", instructions: "", ai, permissions: { canDelegate: false, canCreateWorktree: false } };
  h.update({ ...props, editor: { ...props.editor!, form: { ...props.editor!.form, roles: [...props.editor!.form.roles, form.editTeamForm({ ...composition, roles: [added] }).roles[0]!] } } });
  assert.equal(pane()?.props.role.title, "");
  assert.ok(pane()?.props.role.edit, "the pane edits, it does not only describe");
});

test("a row beside the pane selects instead of expanding, and says so", () => {
  const { react, mount } = createReact();
  const mod = loadClient<{ ProposalRole: (params: unknown) => unknown; RoleDetailPane: (params: unknown) => unknown }>("client/team/proposal-overview.tsx", ["ProposalRole", "RoleDetailPane"], { react, modules });
  const role = composition.roles[0]!;
  const selections: number[] = [];
  const base = { title: role.name, ai: role.ai, instructions: role.instructions, permissions: role.permissions, showProfile: false, catalog, p: palette };
  const row = mount(mod.ProposalRole, { ...base, selected: false, onSelect: () => selections.push(1) });
  const button = () => findAll(row.tree(), el => el.props.accessibilityRole === "button")[0]!.props;
  assert.deepEqual({ ...button().accessibilityState }, { selected: false, expanded: false });
  button().onPress();
  assert.equal(selections.length, 1);
  // The press did not expand the row: the instructions stay a two-line preview.
  assert.ok(findAll(row.tree(), el => el.props.numberOfLines === 2).length);
  assert.ok(!textOf(row.tree()).includes("subwork · "));
  row.update({ ...base, selected: true, onSelect: () => selections.push(1) });
  assert.ok(String(button().accessibilityLabel).endsWith("closeDetails"));

  // The pane says everything the row leaves out, and closes.
  let closed = false;
  const pane = mount(mod.RoleDetailPane, { role: base, onClose: () => { closed = true; } });
  const text = textOf(pane.tree());
  assert.ok(text.includes("Review the diff") && text.includes("claude-profile") && text.includes("subwork · subworkApp") && text.includes("reasoning · High"), text);
  findAll(pane.tree(), el => el.props.accessibilityLabel === "closeDetails")[0]!.props.onPress();
  assert.ok(closed);
});

test("a role added at a narrow width expands in place and leaves no selection to open the pane later", () => {
  const { h, props, layout, pane } = overview(true);
  layout(500);
  const added = form.editTeamForm({ ...composition, roles: [{ id: "new-role", name: "", instructions: "", ai, permissions: { canDelegate: false, canCreateWorktree: false } }] }).roles[0]!;
  h.update({ ...props, editor: { ...props.editor!, form: { ...props.editor!.form, roles: [...props.editor!.form.roles, added] } } });
  layout(900);
  assert.equal(pane(), undefined);
});

test("narrowing with a role in the pane moves its details under its row", () => {
  const { react, mount } = createReact({ runEffects: true });
  const mod = loadClient<{ ProposalRole: (params: unknown) => unknown }>("client/team/proposal-overview.tsx", ["ProposalRole"], { react, modules });
  const role = composition.roles[0]!;
  const base = { title: role.name, ai: role.ai, instructions: role.instructions, permissions: role.permissions, showProfile: false, catalog, p: palette };
  const row = mount<Record<string, unknown>>(mod.ProposalRole, { ...base, selected: true, onSelect() {} });
  const button = () => findAll(row.tree(), el => el.props.accessibilityRole === "button")[0]!.props;
  row.update(base);
  assert.equal(button().accessibilityState.expanded, true);
  assert.ok(textOf(row.tree()).includes("subwork · subworkApp"));
});

test("Escape closes the pane, but not from an input, a menu or a control that already used it", () => {
  const { react, mount } = createReact({ runEffects: true });
  const web = { Platform: { OS: "web" }, Pressable: "Pressable", Text: "Text", View: "View" };
  const mod = loadClient<typeof import("../client/team/proposal-overview.tsx")>("client/team/proposal-overview.tsx", [], { react, modules: { ...modules, "react-native": web } });
  const h = mount(mod.TeamProposalOverview, { composition, catalog, p: palette });
  const root = () => findAll(h.tree(), el => el.props.testID === "team-proposal-overview")[0]!;
  root().props.onLayout({ nativeEvent: { layout: { width: 900 } } });
  const rows = () => findAll(h.tree(), el => typeName(el) === "ProposalRole");
  const pane = () => findAll(h.tree(), el => typeName(el) === "RoleDetailPane")[0];
  rows()[1]!.props.onSelect();
  const key = (target: unknown, extra = {}) => root().props.onKeyDown({ key: "Escape", target, preventDefault() {}, stopPropagation() {}, ...extra });
  key({ closest: (selector: string) => selector.includes("textarea") ? {} : null });
  assert.ok(pane());
  key({ closest: () => null }, { defaultPrevented: true });
  assert.ok(pane());
  key({ closest: () => null }, { isComposing: true });
  assert.ok(pane());
  key({ closest: () => null });
  assert.equal(pane(), undefined);
});
