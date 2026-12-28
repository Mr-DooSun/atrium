// A role's own page on a narrow touch layout (client/team/proposal-overview.tsx TeamRolePage) and the
// team screen around it: what is typed survives closing, a change of width and a newer draft.
import assert from "node:assert/strict";
import { test } from "node:test";
import * as aiSelection from "../client/team/ai-selection.ts";
import * as form from "../client/team/form.ts";
import * as proposalLogic from "../client/team/proposal-logic.ts";
import { DEFAULT_TEAM_LIMITS, ROLE_SUBWORK_LEVELS, roleSubwork, withRoleSubwork, type AiSelection, type TeamComposition } from "../shared/team/model.ts";
import { createReact, findAll, loadClient, plain, textOf, typeName, type El } from "./helpers/client-sandbox.ts";
import type { Palette } from "../client/theme.ts";
import type { TeamProviderCatalog } from "../client/team/ai-select.tsx";

type OverviewModule = typeof import("../client/team/proposal-overview.tsx");
const NARROW = 366;
const WIDE = 900;
const ai: AiSelection = { providerId: "claude-profile", modelId: "sonnet", thinkingOptionId: "high", modeId: "bypassPermissions" };
const composition: TeamComposition = {
  name: "Build team", goal: "Add a feature", plannerAi: ai, leaderAi: ai, leaderInstructions: "Lead the work", limits: { ...DEFAULT_TEAM_LIMITS },
  roles: [
    { id: "review", name: "Reviewer (no code)", instructions: "Review the diff", ai, permissions: { canDelegate: false, canCreateWorktree: false }, staffing: "single" },
    { id: "build", name: "Builder", instructions: "Build it", ai: { ...ai, modeId: aiSelection.MODE_UNSELECTED }, permissions: { canDelegate: true, canCreateWorktree: true } },
  ],
};
const catalog = { state: "ready", refresh() {}, providers: aiSelection.teamProviders([{ provider: "claude-profile", enabled: true, status: "ready",
  models: [{ provider: "claude-profile", id: "sonnet", label: "Sonnet", thinkingOptions: [{ id: "high", label: "High" }] }], modes: [{ id: "bypassPermissions", label: "Bypass" }, { id: "plan", label: "Plan" }] }]) } as TeamProviderCatalog;
const p = { foreground: "#fff", background: "#111", muted: "#888", guide: "#555", hover: "#222", pressed: "#333", selected: "#444", running: "#0af", danger: "#f00" } as Palette;

/** The screen's part: it holds the form and the role details, and puts the page over the overview. */
function screen({ os = "ios", editable = true, inUse = [] as string[] } = {}) {
  // The screen and the page are two components with hooks of their own; each render uses its own.
  const outer = createReact({ runEffects: true });
  let active: object = outer.react;
  const react = new Proxy({}, { get: (_target, key) => Reflect.get(active, key) });
  const back: (() => boolean)[] = [];
  const mod = loadClient<OverviewModule & { RolePage(props: unknown): unknown }>("client/team/proposal-overview.tsx", ["RolePage"], { react, modules: {
    "react-native": { Platform: { OS: os }, Pressable: "Pressable", Text: "Text", View: "View",
      BackHandler: { addEventListener: (_name: string, handler: () => boolean) => { back.push(handler); return { remove: () => { back.splice(back.indexOf(handler), 1); } }; } } },
    "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string) => key }) },
    "./ai-selection": aiSelection, "./form": form, "./proposal-logic": proposalLogic, "../keyboard": { KeyboardScrollView: "KeyboardScrollView" }, "./menu": { useTeamTouch: () => true },
    "../../shared/team/model": { DEFAULT_TEAM_LIMITS, ROLE_SUBWORK_LEVELS, roleSubwork, withRoleSubwork },
    "./ai-select": { TeamAiSelect: "TeamAiSelect" }, "@getpaseo/plugin/client/ui": { SettingsSwitch: "SettingsSwitch" },
  } });
  let current = form.editTeamForm(composition);
  const props = (extra = {}) => ({ composition, catalog, p, ...(editable ? { editor: {
    form: current, disabled: false, busy: false, onPatch: (values: Partial<form.TeamForm>) => { current = { ...current, ...values }; h.update(props(extra)); },
    onRolePatch: (id: string, values: Partial<form.RoleForm>) => { current = { ...current, roles: current.roles.map(role => role.id === id ? { ...role, ...values } : role) }; h.update(props(extra)); },
    onAddRole: () => { current = { ...current, roles: [...current.roles, { ...form.roleForm(ai), id: "added" }] }; h.update(props(extra)); },
    onRemoveRole: (id: string) => { current = { ...current, roles: current.roles.filter(role => role.id !== id) }; h.update(props(extra)); },
    canRemoveRole: (id: string) => !inUse.includes(id), ...extra } } : {}) });
  type Props = Omit<Parameters<OverviewModule["TeamProposalOverview"]>[0], "details">;
  let details!: ReturnType<OverviewModule["useRoleDetails"]>;
  const h = outer.mount((next: Props) => {
    active = outer.react;
    details = mod.useRoleDetails((next.editor?.form ?? next.composition).roles, !!next.editor);
    return { type: "View", props: { children: [mod.TeamProposalOverview({ ...next, details }),
      details.layout === "page" && details.shown.pane !== null ? { type: "Page", props: mod.TeamRolePage({ ...next, details, inset: 12 }) as never } : null] } };
  }, props() as Props);
  const all = (test: (el: El) => boolean) => findAll(h.tree(), test);
  const rows = () => all(el => typeName(el) === "ProposalRole");
  const layout = (width: number) => all(el => el.props.testID === "team-proposal-overview")[0]!.props.onLayout({ nativeEvent: { layout: { width } } });
  layout(NARROW);
  /** The page as shown for the open role, mounted on its own; `null` with no role open. */
  const page = () => {
    const el = all(item => item.type === "Page")[0]?.props as unknown as El | undefined;
    if (!el) return null;
    const own = createReact({ runEffects: true });
    const view = own.mount((props: unknown) => { active = own.react; return mod.RolePage(props); }, el.props as unknown);
    const find = (name: string, label?: string) => findAll(view.tree(), item => typeName(item) === name && (!label || item.props.label === label))[0]?.props;
    const byRole = (role: string) => findAll(view.tree(), item => item.props.accessibilityRole === role);
    return { ...view, find, tabs: () => byRole("tab").map(item => item.props), tab: (index: number) => byRole("tab")[index]!.props.onPress(), text: () => textOf(view.tree()),
      button: (label: string) => findAll(view.tree(), item => item.props.accessibilityLabel === label)[0]!.props, props: el.props };
  };
  return { h, rows, layout, page, back, details: () => details, form: () => current, update: (extra = {}) => h.update(props(extra) as Props), all };
}
const press = (s: ReturnType<typeof screen>, index: number) => { const run = s.rows()[index]!.props.onSelect; run(); };

test("on a narrow touch layout a role opens on its own page, and nothing expands in the list", () => {
  const s = screen();
  assert.equal(s.details().layout, "page");
  assert.equal(s.details().shown.pane, null);
  press(s, 1);
  assert.equal(s.details().shown.pane, "review");
  assert.ok(s.rows().every(row => row.props.open === undefined));
  assert.equal(s.all(el => typeName(el) === "RoleDetailPane").length, 0);
  const page = s.page()!;
  // Name, current AI and permissions, and close are outside what scrolls.
  const scroll = findAll(page.tree(), el => typeName(el) === "KeyboardScrollView")[0]!;
  assert.ok(!textOf(scroll).includes("Sonnet") && page.text().includes("Sonnet · High · claude-profile · Bypass") && page.text().includes("subworkApp"));
  assert.equal(findAll(scroll, el => el.props.accessibilityLabel === "closeDetails").length, 0);
  const box = (page.button("closeDetails").style as (state: { pressed: boolean }) => { width: number; height: number })({ pressed: false });
  assert.deepEqual([box.width, box.height], [44, 44]);
});

test("every part of a role can be changed on the page, and is there after closing and opening it again", () => {
  const s = screen();
  press(s, 1);
  const page = s.page()!;
  assert.deepEqual(page.tabs().map(tab => tab.accessibilityState.selected), [true, false, false]);
  page.find("Field", "instructions")!.onChange("Rewritten");
  page.find("Field", "roleName")!.onChange("Checker");
  page.tab(1);
  assert.equal(page.find("TeamAiSelect")!.expanded, true, "reasoning and mode need no unfolding");
  page.find("TeamAiSelect")!.onChange({ ...ai, thinkingOptionId: null, modeId: "plan" });
  page.tab(2);
  page.find("SubworkPicker")!.onChange("solo");
  page.find("SettingsSwitch", "staffingSingle")!.onValueChange(false);
  s.details().close();
  assert.equal(s.page(), null);
  press(s, 1);
  const again = s.page()!;
  assert.equal(again.find("Field", "instructions")!.value, "Rewritten");
  assert.equal(again.find("Field", "roleName")!.value, "Checker");
  assert.ok(again.text().includes("Sonnet · claude-profile · Plan") && again.text().includes("subworkSolo · staffingPoolChip"), again.text());
  const saved = form.buildTeamComposition(s.form())!.roles[0]!;
  assert.deepEqual(plain({ ...saved, id: "" }), plain({ id: "", name: "Checker", instructions: "Rewritten", ai: { ...ai, thinkingOptionId: null, modeId: "plan" }, permissions: { canDelegate: false, canCreateWorktree: false, appSubagents: false } }));
});

test("the instructions fill the page, and keep a usable height when the keyboard takes most of it", () => {
  const s = screen();
  press(s, 1);
  const page = s.page()!;
  const height = () => page.find("Field", "instructions")!.height as number;
  const room = (value: number) => findAll(page.tree(), el => typeName(el) === "KeyboardScrollView")[0]!.props.onLayout({ nativeEvent: { layout: { height: value } } });
  const name = findAll(page.tree(), el => typeName(el) === "View" && !!el.props.onLayout)[0]!;
  name.props.onLayout({ nativeEvent: { layout: { height: 72 } } });
  room(652);
  assert.equal(height(), 652 - 72 - 16 - 32 - 26);
  room(250);
  assert.equal(height(), 200);
  room(190);
  assert.equal(height(), 158, "never taller than what is left of the page");
});

test("widening moves the open role to the side pane and narrowing brings its page back, with the same text", () => {
  const s = screen();
  press(s, 1);
  s.page()!.find("Field", "instructions")!.onChange("Half typed");
  s.layout(WIDE);
  assert.equal(s.page(), null);
  assert.equal(s.all(el => typeName(el) === "RoleDetailPane")[0]!.props.role.instructions, "Half typed");
  s.layout(NARROW);
  assert.equal(s.page()!.find("Field", "instructions")!.value, "Half typed");
});

test("a short save keeps the field; a draft that cannot be edited is laid out in full to read", () => {
  const s = screen();
  press(s, 1);
  s.page()!.find("Field", "instructions")!.onChange("Half typed");
  s.update({ disabled: true, busy: true });
  assert.equal(s.page()!.find("Field", "instructions")!.value, "Half typed");
  s.update({ disabled: true, busy: false });
  const held = s.page()!;
  assert.equal(held.find("Field"), undefined);
  assert.ok(held.text().includes("Half typed") && held.find("Fact", "roleName")!.value === "Reviewer (no code)");
  s.update();
  assert.equal(s.page()!.find("Field", "instructions")!.value, "Half typed");

  const saved = screen({ editable: false });
  press(saved, 1);
  const page = saved.page()!;
  assert.ok(page.text().includes("Review the diff") && page.find("Fact", "roleName")!.value === "Reviewer (no code)");
  page.tab(1);
  assert.deepEqual(findAll(page.tree(), el => typeName(el) === "Fact").map(el => el.props.value), ["claude-profile", "Sonnet", "High", "Bypass"]);
  page.tab(2);
  assert.deepEqual(findAll(page.tree(), el => typeName(el) === "Fact").map(el => el.props.value), ["subworkApp", "permissionDenied", "staffingSingle"]);
  assert.equal(page.find("Action", "removeRole"), undefined);
});

test("a role whose mode must be chosen again opens on its AI, marked, without the stored value", () => {
  const s = screen();
  press(s, 2);
  const page = s.page()!;
  assert.equal(page.tabs()[1]!.accessibilityState.selected, true);
  assert.equal(page.tabs()[1]!.accessibilityLabel, "roleTabAi · chooseMode");
  assert.ok(page.text().includes("chooseMode") && !page.text().includes(aiSelection.MODE_UNSELECTED));
});

test("the lead has no name or permissions to edit; its instructions and AI save to the team", () => {
  const s = screen();
  press(s, 0);
  const page = s.page()!;
  assert.equal(page.tabs().length, 2);
  assert.equal(page.find("Field", "roleName"), undefined);
  page.find("Field", "instructions")!.onChange("Lead differently");
  assert.equal(s.form().leaderInstructions, "Lead differently");
});

test("a new role opens on its name; removing it closes the page; a role in use says why it stays", () => {
  const s = screen({ inUse: ["review"] });
  s.all(el => el.props.accessibilityLabel === "addRole")[0]!.props.onPress();
  assert.equal(s.details().shown.pane, "added");
  const page = s.page()!;
  assert.equal(page.tabs()[0]!.accessibilityState.selected, true);
  assert.equal(page.find("Field", "roleName")!.value, "");
  page.tab(2);
  assert.equal(page.find("Action", "removeRole")!.disabled, false);
  page.find("Action", "removeRole")!.onPress();
  assert.equal(s.details().shown.pane, null);
  assert.equal(s.page(), null);
  press(s, 1);
  const used = s.page()!;
  used.tab(2);
  assert.equal(used.find("Action", "removeRole")!.disabled, true);
  assert.ok(findAll(used.tree(), el => typeName(el) === "Note" && el.props.children === "roleInUse").length);
});

test("Android's back and Escape on the web close the page only", () => {
  const android = screen({ os: "android" });
  press(android, 1);
  const page = android.page()!;
  assert.equal(android.back.length, 1);
  assert.equal(android.back[0]!(), true, "the press goes no further");
  assert.equal(android.details().shown.pane, null);
  page.unmount();
  assert.equal(android.back.length, 0);

  const web = screen({ os: "web" });
  press(web, 1);
  const root = findAll(web.page()!.tree(), el => el.props.testID === "team-role-page")[0]!;
  const key = (target: unknown) => root.props.onKeyDown({ key: "Escape", target, preventDefault() {}, stopPropagation() {} });
  key({ closest: (selector: string) => selector.includes("textarea") ? {} : null });
  assert.equal(web.details().shown.pane, "review", "a field keeps its own Escape");
  key({ closest: () => null });
  assert.equal(web.details().shown.pane, null);
  assert.equal(web.back.length, 0);
});
