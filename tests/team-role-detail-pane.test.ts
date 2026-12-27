import assert from "node:assert/strict";
import { test } from "node:test";
import * as proposalLogic from "../client/team/proposal-logic.ts";
import * as aiSelection from "../client/team/ai-selection.ts";
import * as form from "../client/team/form.ts";
import { DEFAULT_TEAM_LIMITS, ROLE_SUBWORK_LEVELS, roleSubwork, withRoleSubwork, type AiSelection, type TeamComposition } from "../shared/team/model.ts";
import { createReact, findAll, loadClient, textOf, typeName } from "./helpers/client-sandbox.ts";
import type { Palette } from "../client/theme.ts";
import type { TeamProviderCatalog } from "../client/team/ai-select.tsx";

const { LEADER_SELECTION, ROLE_PANE_MIN_OVERVIEW, disclosureForLayout, disclosureForRoster, newUnnamedRole, openRoleDisclosure, roleDetailLayout, toggleRoleDisclosure } = proposalLogic;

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
  // A narrow touch layout gives the role a page of its own; a wide one keeps the pane.
  assert.equal(roleDetailLayout(ROLE_PANE_MIN_OVERVIEW - 1, true), "page");
  assert.equal(roleDetailLayout(ROLE_PANE_MIN_OVERVIEW, true), "pane");
});

test("open roles survive only while on the roster; the lead's key is no role ID", () => {
  const state = { pane: "gone", inline: ["a", "gone"] };
  assert.deepEqual(disclosureForRoster(state, ["a"]), { pane: null, inline: ["a"] });
  const kept = { pane: LEADER_SELECTION, inline: [] };
  assert.equal(disclosureForRoster(kept, []), kept, "unchanged state keeps its identity");
  assert.notEqual(LEADER_SELECTION, "leader");
});

test("the same roles stay open across a change of layout", () => {
  // Widening: the latest row expanded in place moves to the pane.
  assert.deepEqual(disclosureForLayout({ pane: null, inline: ["a", "b"] }, "pane"), { pane: "b", inline: [] });
  // Narrowing: the pane's role moves under its row, after the rows already open.
  assert.deepEqual(disclosureForLayout({ pane: "c", inline: [] }, "inline"), { pane: null, inline: ["c"] });
  const idle = { pane: null, inline: [] };
  assert.equal(disclosureForLayout(idle, "pane"), idle);
  assert.equal(disclosureForLayout(idle, "inline"), idle);
});

test("a press switches or closes the pane, and expands or collapses a row in place", () => {
  assert.deepEqual(toggleRoleDisclosure({ pane: "a", inline: [] }, "b", "pane"), { pane: "b", inline: [] });
  assert.deepEqual(toggleRoleDisclosure({ pane: "a", inline: [] }, "a", "pane"), { pane: null, inline: [] });
  assert.deepEqual(toggleRoleDisclosure({ pane: null, inline: ["a"] }, "b", "inline"), { pane: null, inline: ["a", "b"] });
  assert.deepEqual(toggleRoleDisclosure({ pane: null, inline: ["a", "b"] }, "a", "inline"), { pane: null, inline: ["b"] });
  // Opening never closes.
  assert.deepEqual(openRoleDisclosure({ pane: "a", inline: [] }, "a", "pane"), { pane: "a", inline: [] });
  const open = { pane: null, inline: ["a"] };
  assert.equal(openRoleDisclosure(open, "a", "inline"), open);
});

test("only a role added since the last roster, with no name yet, opens for editing", () => {
  assert.equal(newUnnamedRole(["a"], [{ id: "a", name: "" }]), null);
  assert.equal(newUnnamedRole(["a"], [{ id: "a", name: "A" }, { id: "b", name: "Named" }]), null);
  assert.equal(newUnnamedRole(["a"], [{ id: "a", name: "A" }, { id: "b", name: " " }]), "b");
});

type OverviewModule = typeof import("../client/team/proposal-overview.tsx");
/** The overview with the state its screen holds for it. */
const withDetails = (mod: OverviewModule) => (props: Omit<Parameters<OverviewModule["TeamProposalOverview"]>[0], "details">) =>
  mod.TeamProposalOverview({ ...props, details: mod.useRoleDetails((props.editor?.form ?? props.composition).roles, !!props.editor) });

function overview(editor = false) {
  const { react, mount } = createReact({ runEffects: true });
  const mod = loadClient<OverviewModule>("client/team/proposal-overview.tsx", [], { react, modules });
  const removed: string[] = [];
  const props = {
    composition, catalog, p: palette,
    ...(editor ? { editor: { form: form.editTeamForm(composition), disabled: false, onPatch() {}, onAddRole() {}, onRemoveRole: (id: string) => removed.push(id), onRolePatch() {} } } : {}),
  };
  const h = mount(withDetails(mod), props);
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

test("a removed role closes its pane and stays closed when the removal is discarded", () => {
  const { h, props, layout, rows, pane } = overview(true);
  layout(900);
  rows()[1]!.props.onSelect();
  assert.equal(pane()?.props.role.title, "Reviewer");
  const without = { ...composition, roles: composition.roles.slice(1) };
  h.update({ ...props, editor: { ...props.editor!, form: form.editTeamForm(without) } });
  assert.equal(pane(), undefined);
  // Discarding the changes brings the role back, not its pane.
  h.update(props);
  assert.equal(rows().length, 3);
  assert.equal(pane(), undefined);
});

test("narrowing moves the pane's role under its row, and widening moves it back", () => {
  const { layout, rows, pane } = overview(true);
  layout(900);
  rows()[2]!.props.onSelect();
  layout(500);
  assert.equal(pane(), undefined);
  assert.deepEqual(rows().map(row => row.props.open), [false, false, true]);
  assert.ok(rows().every(row => row.props.onSelect === undefined));
  // A row expanded in place at the narrow width is the one the pane shows when it widens.
  rows()[1]!.props.onToggle();
  layout(900);
  assert.equal(pane()?.props.role.title, "Reviewer");
  assert.ok(rows().every(row => row.props.open === undefined));
});

test("a role added with Add role opens for editing: in the pane when wide, under its row when narrow", () => {
  for (const width of [900, 500]) {
    const { h, props, layout, rows, pane } = overview(true);
    layout(width);
    findAll(h.tree(), el => el.props.accessibilityLabel === "addRole")[0]!.props.onPress();
    const added = form.editTeamForm({ ...composition, roles: [{ id: "new-role", name: "", instructions: "", ai, permissions: { canDelegate: false, canCreateWorktree: false } }] }).roles[0]!;
    h.update({ ...props, editor: { ...props.editor!, form: { ...props.editor!.form, roles: [...props.editor!.form.roles, added] } } });
    if (width === 900) {
      assert.equal(pane()?.props.role.title, "");
      assert.ok(pane()?.props.role.edit, "the pane edits, it does not only describe");
    } else {
      assert.equal(pane(), undefined);
      assert.equal(rows()[3]!.props.open, true);
    }
  }
});

test("an unnamed role that arrives without Add role (a refresh) opens nothing by itself", () => {
  const { h, props, layout, rows, pane } = overview(true);
  layout(900);
  rows()[1]!.props.onSelect();
  const added = form.editTeamForm({ ...composition, roles: [{ id: "new-role", name: "", instructions: "", ai, permissions: { canDelegate: false, canCreateWorktree: false } }] }).roles[0]!;
  h.update({ ...props, editor: { ...props.editor!, form: { ...props.editor!.form, roles: [...props.editor!.form.roles, added] } } });
  assert.equal(pane()?.props.role.title, "Reviewer");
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

test("Escape closes the pane, but not from an input, a menu or a control that already used it", () => {
  const { react, mount } = createReact({ runEffects: true });
  const web = { Platform: { OS: "web" }, Pressable: "Pressable", Text: "Text", View: "View" };
  const mod = loadClient<OverviewModule>("client/team/proposal-overview.tsx", [], { react, modules: { ...modules, "react-native": web } });
  const h = mount(withDetails(mod), { composition, catalog, p: palette });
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

test("an Add role press that added nothing does not open a role that arrives later", () => {
  const { h, props, layout, rows, pane } = overview(true);
  layout(900);
  rows()[1]!.props.onSelect();
  findAll(h.tree(), el => el.props.accessibilityLabel === "addRole")[0]!.props.onPress();
  // The press was refused: the roster re-renders unchanged.
  h.update({ ...props });
  const added = form.editTeamForm({ ...composition, roles: [{ id: "new-role", name: "", instructions: "", ai, permissions: { canDelegate: false, canCreateWorktree: false } }] }).roles[0]!;
  h.update({ ...props, editor: { ...props.editor!, form: { ...props.editor!.form, roles: [...props.editor!.form.roles, added] } } });
  assert.equal(pane()?.props.role.title, "Reviewer");
});
