import assert from "node:assert/strict";
import * as proposalLogic from "../client/team/proposal-logic.ts";
import * as providerIcons from "../client/provider-icons.ts";
import { test } from "node:test";
import { createTeamDraft } from "../shared/team/lifecycle.ts";
import { DEFAULT_TEAM_LIMITS, MAX_TEAM_ORIGIN_CONTEXT, ROLE_SUBWORK_LEVELS, roleSubwork, withRoleSubwork, type AiSelection, type TeamComposition, type TeamRecord } from "../shared/team/model.ts";
import * as rpc from "../shared/team/rpc.ts";
import * as operations from "../shared/team/operations-rpc.ts";
import * as planning from "../shared/team/planning.ts";
import * as planningRpc from "../shared/team/planning-rpc.ts";
import * as aiSelection from "../client/team/ai-selection.ts";
import * as form from "../client/team/form.ts";
import * as openBus from "../client/team/open-bus.ts";
import * as status from "../client/team/status.ts";
import * as managementLogic from "../client/team/management-logic.ts";
import * as panelBus from "../client/team/panel-bus.ts";
import { createReact, findAll, loadClient, plain, textOf, typeName } from "./helpers/client-sandbox.ts";
import type { Palette } from "../client/theme.ts";

const ai: AiSelection = { providerId: "claude-profile", modelId: "sonnet", thinkingOptionId: "high", modeId: "plan" };
const codex: AiSelection = { providerId: "codex-profile", modelId: null, thinkingOptionId: null, modeId: null };
const now = "2026-12-09T00:00:00.000Z";
const composition: TeamComposition = {
  name: "Build team", goal: "Add a local application feature", plannerAi: ai, leaderAi: codex,
  leaderInstructions: "", limits: { ...DEFAULT_TEAM_LIMITS },
  roles: [{ id: "review", name: "Reviewer", instructions: "Review the diff", ai, permissions: { canDelegate: false, canCreateWorktree: false } }],
};
function draft(id = "team-1", hostId = "host-1", projectId = "project-1", workspaceId: string | null = "workspace-1"): TeamRecord {
  return createTeamDraft({ id, hostId, projectId, workspaceId, composition, createdAt: now });
}
const workspace = { id: "workspace-1", ref: { kind: "workspace" as const, id: "workspace-1", key: "workspace-key", hostId: "host-1" }, label: "main" };
const scope = { hostId: "host-1", projectId: "project-1", workspaceId: null, teamId: null };

test("draft form requires goal and profile, supports optional name and independent lead selection", () => {
  const blank = form.blankTeamForm();
  assert.equal(form.buildTeamComposition(blank), null);
  const filled = { ...blank, name: "  Team  ", goal: "  Goal  ", plannerAi: ai };
  const parsed = form.buildTeamComposition(filled)!;
  assert.equal(parsed.name, "Team");
  assert.equal(parsed.goal, "Goal");
  assert.deepEqual(parsed.plannerAi, ai);
  assert.deepEqual(parsed.leaderAi, ai);
  assert.equal(parsed.leaderAiSource, "inherited");
  const chosen = form.buildTeamComposition({ ...filled, leaderAi: codex, leaderAiSource: "user" })!;
  assert.deepEqual(chosen.leaderAi, codex);
  assert.equal(chosen.leaderAiSource, "user");
  // A lead remembered from an earlier team must not reach a new planner as an apparent choice.
  const remembered = form.blankTeamForm({ plannerAi: ai });
  assert.deepEqual(remembered.plannerAi, ai);
  assert.equal(remembered.leaderAi, null);
  assert.equal(form.buildTeamComposition({ ...remembered, goal: "Goal" })?.leaderAiSource, "inherited");
});

test("form supports unlimited per-limit, rejects malformed numbers and preserves independent role choices", () => {
  const initial = form.editTeamForm(composition);
  assert.deepEqual(form.buildTeamComposition(initial), composition);
  for (const value of ["", "-1", "1.5", "1e3", "9007199254740992", "Infinity"]) {
    assert.equal(form.buildTeamComposition({ ...initial, limits: { ...initial.limits, concurrentMembers: value } }), null, value);
  }
  const unlimited = form.buildTeamComposition({
    ...initial, limits: { concurrentMembers: null, totalMembers: "0", delegationDepth: "100" },
    roles: [initial.roles[0], { ...form.roleForm(codex), name: "Reviewer" }],
  })!;
  assert.deepEqual(unlimited.limits, { concurrentMembers: null, totalMembers: 0, delegationDepth: 100 });
  assert.deepEqual(unlimited.roles[1].ai, codex);
  assert.notEqual(unlimited.roles[0].id, unlimited.roles[1].id);
  assert.equal(form.buildTeamComposition({ ...initial, roles: [...initial.roles, initial.roles[0]] }), null);
});

test("snapshot merge retains newer revisions and scopes same-named teams by explicit host/project regardless of execution workspace", () => {
  const a = draft();
  const newer = { ...a, revision: 5, composition: { ...a.composition, name: "Proposal" } };
  const sameWorkspace = draft("team-2");
  const otherWorkspace = draft("team-3", "host-1", "project-1", "workspace-2");
  const foreign = draft("team-1", "host-2");
  const otherProject = draft("team-4", "host-1", "project-2");
  const merged = form.mergeTeamRecords([newer], [a, sameWorkspace, otherWorkspace, foreign, otherProject], "host-1");
  assert.equal(merged.length, 4);
  assert.equal(merged.find((team) => team.id === a.id)?.revision, 5);
  assert.deepEqual(form.teamsInScope(merged, "host-1", "project-1").map((team) => team.id).sort(), ["team-1", "team-2", "team-3"]);
});

test("screen registration passes correct scope and optional source session ID to navigation and cleans up", () => {
  const received: unknown[] = [];
  let disposed = 0;
  const { registerTeam } = loadClient<typeof import("../client/team/index.tsx")>("client/team/index.tsx", [], {
    modules: {
      "./open-bus": openBus,
      "./panel-bus": panelBus,
      "./management-panel": { TeamManagementPanel: () => null },
      "./screen": { TeamScreen: () => null, TeamWorkspacePanel: () => null },
      "./strings": { teamText: { message: (key: string) => key } },
      "../keyboard": { avoidKeyboard: (component: unknown) => component },
    },
  });
  const cleanup = registerTeam({
    addScreen: (value: unknown) => { assert.ok(["team-create", "team-directory"].includes((value as { id: string }).id)); return () => { disposed++; }; },
    openScreen: (value: unknown) => received.push(plain(value)),
    addWorkspacePanel: (panel: { id: string; locations: readonly string[]; title: string; Component: unknown }) => { assert.equal(panel.id, "agent-team"); assert.deepEqual(plain(panel.locations), ["workspace"]); assert.equal(panel.title, "agentTeam"); assert.equal(typeof panel.Component, "function"); return () => { disposed++; }; },
    addAgentPanel: () => () => { disposed++; },
    addSidebarHeaderItem: () => () => { disposed++; },
  } as unknown as Parameters<typeof registerTeam>[0]);
  openBus.openTeamScreen("host-1", "project-1", "workspace-1", "team-2");
  openBus.openTeamScreen("host-1", "project-1");
  openBus.openTeamScreen("host-1", "project-1", undefined, undefined, undefined, "origin-agent");
  // Creating carries this press's own request; opening a team never does.
  const requests = (received as { params: Record<string, string> }[]).map(({ params }) => { const { request } = params; delete params.request; return request; });
  assert.equal(requests[0], undefined);
  assert.ok(requests[1] && requests[2] && requests[1] !== requests[2]);
  assert.deepEqual(received, [
    { screenId: "team-create", params: { hostId: "host-1", projectId: "project-1", workspaceId: "workspace-1", teamId: "team-2" } },
    { screenId: "team-create", params: { hostId: "host-1", projectId: "project-1" } },
    { screenId: "team-create", params: { hostId: "host-1", projectId: "project-1", originAgentId: "origin-agent" } },
  ]);
  cleanup();
  openBus.openTeamScreen("host-1", "project-1", "workspace-1", "team-1");
  assert.equal(received.length, 3);
  assert.equal(disposed, 5);
});

const availableCatalog = {
  state: "ready",
  providers: aiSelection.teamProviders([
    { provider: "claude-profile", enabled: true, status: "ready", models: [{ provider: "claude-profile", id: "sonnet", label: "Sonnet", thinkingOptions: [{ id: "high", label: "High" }] }], modes: [{ id: "plan", label: "Plan" }] },
    { provider: "codex-profile", enabled: true, status: "ready", models: [{ provider: "codex-profile", id: "codex-model", label: "Codex model", isDefault: true }] },
  ]),
  refresh() {},
};
const palette: Palette = {
  foreground: "#ffffff", background: "#111111", muted: "#888888", idle: "#777777", guide: "#555555", hover: "#222222", panel: "#1a1a1a",
  pressed: "#333333", selected: "#444444", running: "#00aaff", warning: "#ffaa00", danger: "#ff0000", success: "#00ff00", worktrees: [], projects: [],
};

type ScreenModule = typeof import("../client/team/screen.tsx") & { TeamEditor: (props: unknown) => unknown };
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const plannerQuestions = loadClient<typeof import("../client/team/planner-questions.tsx")>("client/team/planner-questions.tsx", [], { modules: { "../../shared/team/planning": planning } });
const refinement = loadClient<typeof import("../client/team/refinement.tsx")>("client/team/refinement.tsx");
function setup(record: TeamRecord | null, runEffects = false, options: { originAgentId?: string; preview?: unknown; noWorkspaces?: boolean; t?: (key: string, params?: Record<string, string>) => string; navigation?: unknown; touch?: boolean; askFirst?: boolean; planningStatus?: string; roleDetails?: unknown } = {}) {
  const { react, mount } = createReact({ runEffects });
  const calls: { name: string; input: any }[] = []; // Generic transport payload inspected below.
  const saved: TeamRecord[] = [];
  const remembered: TeamComposition[] = [];
  const askFirstSaved: boolean[] = [];
  const rolePages: boolean[] = [];
  let result: unknown = { status: "error", code: "sdk-failed" };
  const mod = loadClient<ScreenModule>("client/team/screen.tsx", ["TeamEditor"], {
    react,
    modules: {
      "@getpaseo/plugin/client": {
        useTranslation: () => ({ t: options.t ?? ((key: string) => key) }),
        useRpc: (contract: { name: string }) => async (input: unknown) => { calls.push({ name: contract.name, input: plain(input) }); return contract.name === "team.origin.preview" ? options.preview : Array.isArray(result) ? result.shift() : result; },
        useWorkspace: (ref: { id?: string; hostId?: string } | string) => typeof ref === "object" && ref.id === workspace.id && ref.hostId === scope.hostId ? { directory: "/example/root", id: workspace.id, hostId: scope.hostId, projectId: scope.projectId } : null,
      },
      "@getpaseo/plugin/client/ui": { Modal: Object.assign("Modal", { Content: "ModalContent" }), SettingsSelect: "SettingsSelect", SettingsSwitch: "SettingsSwitch" },
      "../../shared/team/rpc": rpc, "../../shared/team/operations-rpc": operations,
      "../../shared/team/planning-rpc": planningRpc, "../../shared/team/planning": planning, "./planner-questions": plannerQuestions,
      "../../shared/team/model": { DEFAULT_TEAM_LIMITS, MAX_TEAM_ORIGIN_CONTEXT, ROLE_SUBWORK_LEVELS, roleSubwork, withRoleSubwork },
      "../theme": { palette: () => palette }, "./status": status,
      "./ai-selection": aiSelection, "./ai-select": { TeamAiSelect: "TeamAiSelect", useTeamProviderCatalog: () => availableCatalog },
      "./form": form, "./settings": {}, "./strings": { teamText: {} }, "./use-team-records": {}, "./refinement": refinement,
      "./management-logic": managementLogic, "./management-panel": { TeamManagementView: () => null }, "./panel-bus": panelBus,
      "./proposal-logic": proposalLogic,
      "./proposal-overview": { TeamProposalOverview: "TeamProposalOverview", TeamRolePage: "TeamRolePage", useRoleDetails: () => options.roleDetails ?? { layout: "inline", shown: { pane: null, inline: [] } } },
      ...(options.touch === undefined ? {} : { "./menu": { useTeamTouch: () => options.touch, ActionMenu: () => null } }),
    },
  });
  const props = {
    record, draftId: "stable-draft", scope: { ...scope, ...(options.originAgentId ? { originAgentId: options.originAgentId } : {}) }, rootPath: "/example/root", workspaces: options.noWorkspaces ? [] : [workspace],
    defaults: null, askFirstDefault: options.askFirst ?? true, planningStatus: options.planningStatus ?? "ready", onAskFirst: (value: boolean) => askFirstSaved.push(value), p: palette, disabled: false, fillable: false, onDirty() {}, onBusy() {}, onRolePage: (open: boolean) => rolePages.push(open),
    navigation: options.navigation, onRecord: (team: TeamRecord) => saved.push(team), onRemember: (value: TeamComposition) => remembered.push(value),
  };
  const component = mount(mod.TeamEditor, props);
  const el = (name: string, filter: (props: Record<string, any>) => boolean) =>
    findAll(component.tree(), (item) => typeName(item) === name && filter(item.props))[0]?.props;
  const action = (label: string) => el("Action", (params) => params.label === label)!;
  const field = (label: string) => el("Field", (params) => params.label === label)!;
  const confirm = (label: string) => {
    const choices = findAll(component.tree(), (item) => typeName(item) === "Action" && item.props.label === label);
    assert.ok(choices.length >= 2);
    choices.at(-1)!.props.onPress();
  };
  const disclose = (testID: string) => {
    const row = el("Pressable", params => params.testID === testID)!;
    row.onPress();
  };
  return { calls, saved, remembered, askFirstSaved, rolePages, action, field, el, disclose, component, props, confirm, setResult: (value: unknown) => { result = value; } };
}

function planned(team = draft()): TeamRecord {
  return { ...team, workspaceId: "workspace-1", planner: { id: "planner-1", agentId: "agent-1", workspaceId: "workspace-1", ai, status: "idle", createdAt: now } };
}

test("creating the draft is separate from starting any session; first creation retains its retry ID", async () => {
  const h = setup(null);
  assert.equal(h.action("saveDraft").disabled, true);
  assert.equal(h.field("teamName"), undefined);
  h.disclose("team-creation-advanced");
  h.field("teamName").onChange("Draft");
  h.field("goal").onChange("Implement a feature");
  h.el("TeamAiSelect", () => true)!.onChange(ai);
  assert.equal(h.action("saveDraft").disabled, false);
  h.action("saveDraft").onPress();
  await flush();
  h.action("saveDraft").onPress();
  await flush();
  assert.deepEqual(h.calls.map((call) => call.name), ["team.create", "team.create"]);
  assert.equal(h.calls[0].input.id, "stable-draft");
  assert.equal("workspaceId" in h.calls[0].input, false);
  assert.equal(h.el("WorkspaceSelect", () => true), undefined);
  assert.deepEqual(h.calls[0], h.calls[1]);
  assert.equal(h.calls[0].input.composition.leaderAi.providerId, "claude-profile");
  assert.deepEqual(h.calls[0].input.composition.roles, []);
});

test("feature description can create a draft and request a proposal with one action", async () => {
  const h = setup(null, false, { noWorkspaces: true });
  h.field("goal").onChange("Implement a search feature");
  h.el("TeamAiSelect", () => true)!.onChange(ai);
  assert.equal(h.action("startPlanner").disabled, false);
  const values = form.buildTeamComposition({ ...form.blankTeamForm(), goal: "Implement a search feature", plannerAi: ai })!;
  const created = { ...draft("stable-draft", "host-1", "project-1", null), composition: values };
  h.setResult([{ status: "saved", team: created }, { status: "saved", team: planned(created) }]);
  h.action("startPlanner").onPress();
  await flush();
  assert.deepEqual(h.calls.map(call => call.name), ["team.create", "team.planner.start"]);
  assert.equal(h.calls[0].input.composition.name, "Implement a search feature");
  assert.equal(h.calls[1].input.expectedRevision, created.revision);
  assert.equal("workspaceId" in h.calls[1].input, false);
  assert.equal(h.saved.at(-1)?.planner?.agentId, "agent-1");
});

test("a new team's form can be filled in while the team list loads; its actions wait", async () => {
  const h = setup(null, false, { noWorkspaces: true });
  h.component.update({ ...h.props, disabled: true, fillable: true });
  assert.equal(h.field("goal").disabled, false);
  assert.equal(h.el("TeamAiSelect", () => true)!.disabled, false);
  h.field("goal").onChange("Implement a search feature");
  h.el("TeamAiSelect", () => true)!.onChange(ai);
  assert.equal(h.action("startPlanner").disabled, true);
  assert.equal(h.action("saveDraft").disabled, true);
  h.action("startPlanner").onPress();
  await flush();
  assert.deepEqual(h.calls, []);
  h.component.update({ ...h.props, disabled: false, fillable: true });
  assert.equal(h.field("goal").value, "Implement a search feature");
  assert.equal(h.action("startPlanner").disabled, false);
  // A saved draft belongs to the host: it stays locked with its actions.
  const saved = setup(draft());
  saved.component.update({ ...saved.props, disabled: true, fillable: true });
  assert.equal(saved.field("goal").disabled, true);
});

test("a requested proposal goes on when the screen loses its host connection for a moment", async () => {
  const h = setup(null, true, { noWorkspaces: true });
  h.field("goal").onChange("Implement a search feature");
  h.el("TeamAiSelect", () => true)!.onChange(ai);
  const values = form.buildTeamComposition({ ...form.blankTeamForm(), goal: "Implement a search feature", plannerAi: ai })!;
  h.setResult({ status: "saved", team: { ...draft("stable-draft", "host-1", "project-1", null), composition: values } });
  h.action("startPlanner").onPress();
  h.component.update({ ...h.props, disabled: true });
  await flush();
  h.component.update({ ...h.props, disabled: false });
  await flush();
  assert.deepEqual(h.calls.map(call => call.name), ["team.create", "team.planner.start"]);
});

test("the planner has a separate start action; only a confirmed start action approves the team", async () => {
  const h = setup(draft());
  assert.equal(h.action("startTeam"), undefined, "team start isn't shown before a proposal");
  assert.equal(h.action("startPlanner").disabled, false);
  h.action("startPlanner").onPress();
  await flush();
  assert.deepEqual(h.calls[0], { name: "team.planner.start", input: { hostId: "host-1", id: "team-1", expectedRevision: 0 } });

  const plan = planned();
  h.component.update({ ...h.props, record: plan });
  assert.equal(h.action("startTeam").disabled, false);
  h.action("startTeam").onPress();
  assert.equal(h.calls.length, 1, "opening confirmation alone must not start anything");
  h.confirm("startTeam");
  await flush();
  assert.deepEqual(h.calls[1], { name: "team.approve", input: { hostId: "host-1", id: "team-1", expectedRevision: 0 } });
});

test("planner conversations use the explicit planner session ID and keep the same message ID for retry", async () => {
  const h = setup(planned());
  const chat = () => h.el("TeamRefinement", () => true)!;
  assert.equal(h.field("plannerMessage"), undefined, "don't duplicate the hidden form input");
  assert.equal(chat(), undefined);
  h.action("creationRefine").onPress();
  chat().onMessageChange("Add a separate reviewer role.");
  chat().onSend();
  assert.equal(chat().revising, true);
  assert.equal(h.action("startTeam").disabled, true);
  await flush();
  chat().onSend();
  await flush();
  assert.equal(h.calls[0].name, "team.message.send");
  assert.deepEqual(h.calls[0], h.calls[1]);
  assert.equal(h.calls[0].input.sessionId, "planner-1");
  assert.equal(h.calls[0].input.id, "team-1");
  h.setResult({ status: "saved", team: planned() });
  assert.equal(h.calls[0].input.expectedRevision, 0);
  assert.match(h.calls[0].input.message, /Add a separate reviewer role\./);
  assert.match(h.calls[0].input.message, /team_propose/);
  chat().onSend();
  await flush();
  assert.equal(chat(), undefined);
  h.action("creationRefine").onPress();
  assert.equal(chat().message, "");
  chat().onMessageChange("Review the limits.");
  chat().onSend();
  await flush();
  assert.notEqual(h.calls[0].input.messageId, h.calls.at(-1)!.input.messageId);
});

test("unsaved role and limit edits prevent approval and remote proposals require explicit review", async () => {
  const plan = planned();
  const h = setup(plan);
  assert.equal(h.el("TeamProposalOverview", () => true)?.composition.name, plan.composition.name);
  assert.equal(h.el("TeamAiSelect", () => true), undefined);
  const overview = () => h.el("TeamProposalOverview", () => true)!;
  overview().editor.onPatch({ limits: { ...overview().editor.form.limits, concurrentMembers: null } });
  assert.equal(overview().editor.form.limits.concurrentMembers, null);
  assert.equal(h.action("startTeam"), undefined);
  // Asking the planner waits until local edits are saved; the footer note says why.
  assert.equal(h.action("creationRefine"), undefined);
  assert.equal(h.action("manualEdit"), undefined, "one unified roster, not a duplicate form");
  assert.equal(h.action("saveDraft").disabled, false);
  const remote = { ...plan, revision: 2, composition: { ...plan.composition, leaderInstructions: "New proposal" } };
  h.component.update({ ...h.props, record: remote });
  assert.equal(h.action("saveDraft").disabled, true);
  h.action("keepMyEdits").onPress();
  assert.equal(h.action("saveDraft").disabled, false);
  h.action("saveDraft").onPress();
  await flush();
  assert.equal(h.calls[0].name, "team.draft.save");
  assert.equal(h.calls[0].input.expectedRevision, 2);
  assert.equal(h.calls[0].input.composition.limits.concurrentMembers, null);
});

test("a later configuration revision invalidates the open approval confirmation", async () => {
  const plan = planned();
  const h = setup(plan);
  h.action("startTeam").onPress();
  const updated = { ...plan, revision: 1, composition: { ...plan.composition, goal: "A changed goal" } };
  h.component.update({ ...h.props, record: updated });
  const confirm = findAll(h.component.tree(), (el) => typeName(el) === "Action" && el.props.label === "startTeam").at(-1)!;
  assert.equal(confirm.props.disabled, true);
  confirm.props.onPress();
  await flush();
  assert.equal(h.calls.length, 0);
});

test("a reserved planner cannot be silently changed; a failed start can be retried against the same team", async () => {
  const plan = planned();
  const reserved = { ...plan, planner: { ...plan.planner!, status: "creation-failed" as const, agentId: null } };
  const h = setup(reserved);
  assert.equal(h.el("TeamAiSelect", () => true)!.disabled, true);
  assert.equal(h.action("startPlanner").disabled, false);
  h.action("startPlanner").onPress();
  await flush();
  assert.equal(h.calls[0].name, "team.planner.start");
  assert.equal(h.calls[0].input.id, "team-1");
});

test("workspace screen refuses a host mismatch before constructing the project-scoped screen", () => {
  const { mount, react } = createReact();
  const { TeamScreen } = loadClient<typeof import("../client/team/screen.tsx")>("client/team/screen.tsx", [], {
    react,
    modules: {
      "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string) => key }) },
      "../../shared/team/model": { DEFAULT_TEAM_LIMITS, ROLE_SUBWORK_LEVELS, roleSubwork, withRoleSubwork, TeamIdSchema: { safeParse: () => ({ success: true }) } },
      "../theme": { palette: () => palette }, "./strings": { teamText: {} }, "./status": status,
    },
  });
  const props = { host: { id: "host-1", label: "Example host" }, theme: { colors: {} }, params: { hostId: "host-2", projectId: "project-1", workspaceId: "workspace-1", teamId: "team-1" } } as unknown as Parameters<typeof TeamScreen>[0];
  const screen = mount(TeamScreen, props);
  assert.equal(findAll(screen.tree(), (el) => typeName(el) === "TeamProjectGate").length, 0);
  assert.equal(findAll(screen.tree(), (el) => typeName(el) === "Note")[0]!.props.children, "scopeUnavailable");
  screen.update({ ...props, params: { ...props.params, hostId: "host-1" } });
  assert.deepEqual(plain(findAll(screen.tree(), (el) => typeName(el) === "TeamProjectGate")[0]!.props.scope), {
    hostId: "host-1", projectId: "project-1", workspaceId: "workspace-1", teamId: "team-1",
  });
});

test("detail and creation require one online host and an unambiguous project on that host", () => {
  const { react, mount } = createReact();
  const a = { serverId: "host-1", label: "Same", status: "online" };
  const b = { ...a, serverId: "host-2" };
  let hosts = [a, b];
  const local = { ref: { hostId: a.serverId, id: scope.projectId } };
  const foreign = { ref: { hostId: b.serverId, id: scope.projectId } };
  let projects = [local, foreign];
  const mod = loadClient<{ TeamProjectGate(props: unknown): unknown }>("client/team/screen.tsx", ["TeamProjectGate"], {
    react, modules: {
      "@getpaseo/plugin/client": {
        useTranslation: () => ({ t: (key: string) => key }),
        useHosts: () => hosts,
        useProjects: ({ where }: { where: (p: typeof local) => boolean }) => projects.filter(where).map(p => p.ref),
      },
    },
  });
  const props = { scope, props: { params: {} }, p: palette };
  const gate = mount(mod.TeamProjectGate, props);
  const target = () => findAll(gate.tree(), el => typeName(el) === "TeamProjectScreen")[0]?.props;
  assert.equal(target().projectRef, local.ref);
  assert.equal(target().hostLabel, "Same · host-1");
  // An open screen stays while its host reconnects, locked (see the reconnect test below).
  hosts = [{ ...a, status: "offline" }, b];
  gate.update(props);
  assert.equal(target().hostAway, "hostOffline");
  hosts = [a, b];
  gate.update(props);
  assert.equal(target().hostAway, undefined);
  hosts = [a, a, b];
  gate.update(props);
  assert.equal(target(), undefined);
  hosts = [a, b];
  projects = [foreign];
  gate.update(props);
  assert.equal(target(), undefined);
  projects = [local, foreign];
  gate.update(props);
  assert.equal(target().projectRef, local.ref);
});

test("native workspace panel scopes the team tab to the exact current host and workspace", () => {
  const { mount, react } = createReact();
  const local = { ref: workspace.ref, id: workspace.id, projectId: "project-1", background: false, archivingAt: null };
  const foreign = { ...local, ref: { ...local.ref, hostId: "host-2", key: "foreign-key" } };
  let snapshots = [foreign, local];
  let actual: typeof local | typeof foreign = local;
  const { TeamWorkspacePanel } = loadClient<typeof import("../client/team/screen.tsx")>("client/team/screen.tsx", [], {
    react,
    modules: {
      "@getpaseo/plugin/client": {
        useTranslation: () => ({ t: (key: string) => key }),
        useWorkspaces: ({ where }: { where: (w: typeof local) => boolean }) => snapshots.filter(where).map((w) => w.ref),
        useWorkspace: (ref: typeof local.ref, select: (w: typeof local) => unknown) => {
          assert.equal(ref, local.ref);
          return select(actual);
        },
      },
      "../theme": { palette: () => palette }, "./strings": { teamText: {} }, "./status": status,
    },
  });
  const tab = { setModified() {}, setState() {}, state: undefined };
  const props = { host: { id: "host-1", label: "Example" }, theme: { colors: {} }, workspaceId: "workspace-1", tab } as unknown as Parameters<typeof TeamWorkspacePanel>[0];
  const panel = mount(TeamWorkspacePanel, props);
  const gate = findAll(panel.tree(), (el) => typeName(el) === "WorkspaceTeamGate")[0]!;
  assert.ok(gate);
  assert.equal(gate.props.workspaceRef, local.ref);
  const content = mount(gate.type as (props: typeof gate.props) => unknown, gate.props);
  const teamScreen = findAll(content.tree(), (el) => typeName(el) === "TeamScreen")[0]!;
  assert.deepEqual(plain(teamScreen.props.params), { hostId: "host-1", projectId: "project-1", workspaceId: "workspace-1" });
  assert.equal(teamScreen.props.tab, tab);
  actual = { ...local, projectId: "" };
  content.update(gate.props);
  assert.equal(findAll(content.tree(), (el) => typeName(el) === "TeamScreen").length, 0);
  actual = foreign;
  content.update(gate.props);
  assert.equal(findAll(content.tree(), (el) => typeName(el) === "TeamScreen").length, 0);
  snapshots = [foreign];
  panel.update(props);
  assert.equal(findAll(panel.tree(), (el) => typeName(el) === "WorkspaceTeamGate").length, 0);
});

/** Records only: the planner-questions feed has its own tests (team-planner-questions). */
const planningFeedStub = { usePlanningFeed: () => ({ status: "ready", teams: new Map() }), withPlanning: (records: unknown) => records };

test("the live record hook refuses foreign snapshots and never exposes old-host teams after a route change", () => {
  const { mount, react } = createReact();
  let callback: (result: rpc.TeamListResult) => void = () => { throw new Error("no subscription"); };
  const mod = loadClient<typeof import("../client/team/use-team-records.ts")>("client/team/use-team-records.ts", [], {
    react,
    modules: {
      "@getpaseo/plugin/client": {
        useRpc: () => async () => ({ status: "error" }),
        useSubscription: (_contract: unknown, _input: unknown, receive: typeof callback) => {
          callback = receive;
          return { status: "live" };
        },
      },
      "../../shared/team/rpc": rpc, "./form": form, "./planning-feed": planningFeedStub,
    },
  });
  const view = mount<string>(mod.useTeamRecords, "host-1");
  callback({ status: "ready", collection: { version: 2, hostId: "host-1", teams: [draft()] } });
  assert.equal(view.tree().records.length, 1);
  callback({ status: "ready", collection: { version: 2, hostId: "host-2", teams: [draft("team-x", "host-2")] } });
  assert.equal(view.tree().status, "error");
  assert.equal(view.tree().records[0].hostId, "host-1");
  const oldCallback = callback;
  view.update("host-2");
  assert.equal(view.tree().records.length, 0);
  oldCallback({ status: "ready", collection: { version: 2, hostId: "host-1", teams: [draft()] } });
  assert.equal(view.tree().records.length, 0);
  callback({ status: "ready", collection: { version: 2, hostId: "host-2", teams: [draft("team-x", "host-2")] } });
  assert.equal(view.tree().records.length, 1);
  assert.equal(view.tree().records[0].hostId, "host-2");
  callback({ status: "ready", collection: { version: 2, hostId: "host-2", teams: [] } });
  assert.equal(view.tree().records.length, 0);
});

test("active configuration changes require explicit approval and referenced roles cannot be removed", async () => {
  const plan = planned();
  const runningTeam: TeamRecord = { ...plan, status: "active", leader: { ...plan.planner!, id: "leader-1", agentId: "agent-lead" },
    members: [{ id: "member-1", roleId: "review", parentMemberId: null, agentId: "agent-member", workspaceId: "workspace-1", ai, status: "idle", task: "Review", createdAt: now }] };
  const h = setup(runningTeam);
  const overview = () => h.el("TeamProposalOverview", () => true)!;
  assert.equal(overview().editor.canRemoveRole("review"), false);
  overview().editor.onRemoveRole("review");
  assert.equal(overview().editor.form.roles.length, 1);
  overview().editor.onPatch({ limits: { ...overview().editor.form.limits, concurrentMembers: null } });
  assert.equal(h.action("approveChanges").disabled, false);
  h.action("approveChanges").onPress();
  assert.equal(h.calls.length, 0);
  h.confirm("approveChanges");
  await flush();
  assert.equal(h.calls[0].name, "team.composition.update");
  assert.equal(h.calls[0].input.expectedRevision, runningTeam.revision);
  assert.equal(h.calls[0].input.composition.limits.concurrentMembers, null);
  assert.equal(h.calls[0].input.composition.roles.length, 1);
});

test("active configuration confirmation is invalidated by a newer revision or edits after opening the dialog", async () => {
  const plan = planned();
  const runningTeam: TeamRecord = { ...plan, status: "active", leader: { ...plan.planner!, id: "leader-1", agentId: "agent-lead" } };
  const h = setup(runningTeam);
  h.field("goal").onChange("Revised goal");
  h.action("approveChanges").onPress();
  h.field("goal").onChange("Further revision");
  h.confirm("approveChanges");
  await flush();
  assert.equal(h.calls.length, 0);
  h.action("approveChanges").onPress();
  h.component.update({ ...h.props, record: { ...runningTeam, revision: 1 } });
  h.confirm("approveChanges");
  await flush();
  assert.equal(h.calls.length, 0);
});

test("a reported team's configuration can be changed without resuming it first", async () => {
  const plan = planned();
  const review: TeamRecord = { ...plan, status: "completion-pending", completionReport: "Ready to review", leader: { ...plan.planner!, id: "leader-1", agentId: "agent-lead" } };
  const h = setup(review);
  assert.equal(h.field("goal").disabled, false);
  h.field("goal").onChange("Follow-up goal");
  h.action("approveChanges").onPress();
  h.confirm("approveChanges");
  await flush();
  assert.equal(h.calls[0].name, "team.composition.update");
  assert.equal(h.calls[0].input.expectedRevision, review.revision);
  assert.equal(h.calls[0].input.composition.goal, "Follow-up goal");
});

test("a remote completion report keeps unsaved local edits for the user to approve or discard", () => {
  const plan = planned();
  const running: TeamRecord = { ...plan, status: "active", leader: { ...plan.planner!, id: "leader-1", agentId: "agent-lead" } };
  const h = setup(running);
  h.field("goal").onChange("Unapproved local goal");
  h.component.update({ ...h.props, record: { ...running, status: "completion-pending", completionReport: "Completed saved goal", revision: 1 } });
  assert.equal(h.field("goal").value, "Unapproved local goal");
  assert.ok(h.action("discardChanges"));
});

test("new team shows ordered creation guidance and advances only as required inputs are completed", () => {
  const h = setup(null);
  const note = (key: string) => !!h.el("Note", (props) => props.children === key);
  assert.equal(h.field("goal").requiredMessage, "goalRequired");
  assert.equal(h.action("startPlanner").disabled, true);
  assert.equal(note("invalidForm"), false);
  assert.equal(h.action("startPlanner").primary, true);
  assert.equal(h.field("teamName"), undefined);
  h.disclose("team-creation-advanced");
  h.field("teamName").onChange("Fixture");
  h.disclose("team-creation-advanced");
  assert.equal(h.field("teamName"), undefined);
  assert.equal(h.action("startPlanner").disabled, true);
  h.field("goal").onChange("Review the fixture");
  assert.ok(note("plannerRequired"));
  h.el("TeamAiSelect", () => true)!.onChange(ai);
  assert.ok(note("workspaceAutoCreated"));
  assert.equal(h.action("saveDraft").disabled, false);
});

test("team fields show required errors after blur and clear them when corrected", () => {
  const { react, mount } = createReact();
  const mod = loadClient<typeof import("../client/team/controls.tsx")>("client/team/controls.tsx", [], {
    react, modules: { "@getpaseo/plugin/client/ui": { TextInput: "TextInput" } },
  });
  const props = { label: "Name", value: "", onChange() {}, p: palette, requiredMessage: "Enter a name" };
  const field = mount(mod.Field, props);
  const input = () => findAll(field.tree(), (el) => typeName(el) === "TextInput")[0]!.props;
  const error = () => findAll(field.tree(), (el) => typeName(el) === "Note" && el.props.error).length;
  assert.equal(error(), 0);
  input().onFocus();
  assert.equal(input().style.borderColor, palette.running);
  input().onBlur();
  assert.equal(error(), 1);
  assert.equal(input().style.borderColor, palette.danger);
  field.update({ ...props, value: "Fixture" });
  assert.equal(error(), 0);
});

test("operating teams separate management and configuration while preserving editor state", () => {
  const { react, mount } = createReact();
  let stream = "live";
  const record: TeamRecord = { ...planned(), status: "active" };
  const mod = loadClient<{ TeamProjectScreen(props: unknown): unknown }>("client/team/screen.tsx", ["TeamProjectScreen"], {
    react,
    modules: {
      "@getpaseo/plugin/client": {
        useTranslation: () => ({ t: (key: string) => key }),
        useProject: () => ({ displayName: "Fixture", rootPath: "/fixture" }),
        useRpc: () => async () => ({}),
        useWorkspaces: () => [{ key: "Main", items: [workspace.ref] }],
        useSettings: () => ({ status: "ready", values: {} }),
      },
      "@getpaseo/plugin/client/ui": { Modal: Object.assign("Modal", { Content: "ModalContent" }) },
      "./form": form, "./status": status, "./management-logic": managementLogic,
      "./use-team-records": { useTeamRecords: () => ({ records: [record], status: "ready", stream }) },
      "./management-panel": { TeamManagementView: "TeamManagementView" },
    },
  });
  const props = { scope: { ...scope, teamId: record.id }, props: { params: {}, navigation: { openAgent() {} } }, p: palette, projectRef: {} };
  const screen = mount(mod.TeamProjectScreen, props);
  const tab = (key: string) => findAll(screen.tree(), el => el.props.accessibilityRole === "tab" && findAll(el.props.children, child => child.props.children === key).length > 0)[0]!.props;
  const visible = (childName: string) => findAll(screen.tree(), el => el.props.style?.display !== undefined && findAll(el.props.children, child => typeName(child) === childName).length > 0)[0]!.props.style.display;
  assert.equal(tab("operateTab").accessibilityState.selected, true);
  assert.equal(visible("TeamManagementView"), "flex");
  assert.equal(visible("TeamEditor"), "none");
  tab("configureTab").onPress();
  assert.equal(visible("TeamManagementView"), "none");
  assert.equal(visible("TeamEditor"), "flex");
  tab("operateTab").onPress();
  assert.equal(visible("TeamEditor"), "none");
  assert.equal(findAll(screen.tree(), el => typeName(el) === "TeamEditor").length, 1);
  stream = "closed";
  screen.update(props);
  for (const name of ["TeamManagementView", "TeamEditor"]) {
    const surface = findAll(screen.tree(), el => typeName(el) === name)[0]!.props;
    assert.equal(surface.disabled, true);
    assert.equal(surface.navigation, undefined);
  }
  assert.match(textOf(screen.tree()), /updatesUnavailable/);
});

test("explicit draft detail delegates cancellation and refresh to the editor without duplicate bottom actions", async () => {
  const { react, mount } = createReact();
  const record = draft();
  const cancelled = { ...draft("deleted"), status: "cancelled" as const };
  let records = [record, cancelled];
  const calls: unknown[] = [];
  const mod = loadClient<{ TeamProjectScreen(props: unknown): unknown }>("client/team/screen.tsx", ["TeamProjectScreen"], {
    react, modules: {
      "@getpaseo/plugin/client": {
        useTranslation: () => ({ t: (key: string) => key }),
        useProject: () => ({ displayName: "Fixture", rootPath: "/fixture" }),
        useRpc: () => async (input: unknown) => { calls.push(plain(input)); return { status: "saved", team: { ...record, status: "cancelled", revision: 1 } }; },
        useWorkspaces: () => [{ key: "Main", items: [workspace.ref] }],
        useSettings: () => ({ status: "ready", values: {} }),
      },
      "@getpaseo/plugin/client/ui": { Modal: Object.assign("Modal", { Content: "ModalContent" }) },
      "./form": form, "./status": status, "./management-logic": managementLogic,
      "./use-team-records": { useTeamRecords: () => ({ records, status: "ready", applyRecord: (team: TeamRecord) => { records = records.map(item => item.id === team.id ? team : item); } }) },
      "./management-panel": { TeamManagementView: "TeamManagementView" },
    },
  });
  const screen = mount(mod.TeamProjectScreen, { scope: { ...scope, teamId: record.id }, props: { params: {} }, p: palette, projectRef: {} });
  const action = (label: string) => findAll(screen.tree(), el => typeName(el) === "Action" && el.props.label === label);
  assert.equal(findAll(screen.tree(), el => el.props.testID === "team-record-deleted").length, 0);
  assert.equal(findAll(screen.tree(), el => typeName(el) === "TeamEditor")[0]!.props.record.id, record.id);
  assert.equal(action("cancelDraft").length, 0);
  assert.equal(action("refreshTeams").length, 0);
  assert.equal(calls.length, 0);
  const h = setup(record);
  // Delete is not a footer button beside the primary; it is the danger entry of the footer's ⋯ menu.
  assert.equal(h.action("cancelDraft"), undefined);
  const menu = h.el("ActionMenu", params => params.testID === "team-draft-menu")!;
  const entry = (menu.items as any[]).find(item => item?.label === "cancelDraft");
  assert.equal(entry.danger, true);
  entry.onPress();
  assert.equal(h.calls.length, 0);
  h.setResult({ status: "saved", team: { ...record, status: "cancelled", revision: 1 } });
  h.action("cancelDraft").onPress();
  await flush();
  assert.deepEqual(h.calls, [{ name: "team.command", input: { hostId: scope.hostId, id: record.id, expectedRevision: record.revision, command: "cancel" } }]);
  assert.equal(h.saved.at(-1)?.status, "cancelled");
});

test("proposal progress follows persisted planner status and exposes retry when no proposal arrived", async () => {
  const empty = { ...draft(), composition: { ...composition, roles: [], leaderInstructions: "" } };
  const pending = planned(empty);
  const running = { ...pending, planner: { ...pending.planner!, status: "running" as const } };
  assert.equal(form.proposalState(running), "proposalAnalyzing");
  assert.equal(form.proposalState(pending), "proposalMissing");
  assert.equal(form.proposalState(planned()), "proposalReady");
  const h = setup(running);
  assert.equal(h.action("startTeam"), undefined);
  assert.equal(h.action("startPlanner"), undefined);
  assert.ok(h.el("Note", props => props.children === "proposalProgressHint"));
  assert.equal(h.field("goal"), undefined);
  assert.equal(h.el("TeamProposalOverview", () => true), undefined);
  assert.equal(h.action("creationRefine"), undefined);
  assert.equal(h.el("TeamRefinement", () => true), undefined);
  const idle = { ...pending, revision: 1 };
  h.component.update({ ...h.props, record: idle });
  assert.ok(h.action("retry"));
  h.action("retry").onPress();
  await flush();
  assert.equal(h.calls[0].name, "team.message.send");
  assert.match(h.calls[0].input.message, /team_propose/);
});

test("a planner message whose delivery is unconfirmed shows the notice and holds the start", () => {
  const pendingMessage = { id: "lost", digest: "a".repeat(64), acknowledged: false };
  const empty = planned({ ...draft(), composition: { ...composition, roles: [], leaderInstructions: "" } });
  const h = setup({ ...empty, planner: { ...empty.planner!, pendingMessage } });
  assert.ok(h.el("UnconfirmedMessages", () => true));
  assert.ok(h.el("Note", props => props.children === "proposalUnconfirmedHint"));
  const proposed = planned();
  assert.equal(setup(proposed).action("startTeam").disabled, false);
  const held = setup({ ...proposed, planner: { ...proposed.planner!, pendingMessage } });
  assert.equal(held.action("startTeam").disabled, true);
});

test("live proposal fills the editor and enables review without a manual refresh", () => {
  const empty = { ...draft(), composition: { ...composition, roles: [], leaderInstructions: "" } };
  const pending = planned(empty);
  const running = { ...pending, planner: { ...pending.planner!, status: "running" as const } };
  const h = setup(running, true);
  const completed = { ...planned(), revision: 3 };
  h.component.update({ ...h.props, record: completed });
  const overview = h.el("TeamProposalOverview", () => true)!;
  assert.equal(overview.composition.roles[0].name, composition.roles[0].name);
  assert.equal(h.field("roleName"), undefined);
  assert.equal(h.action("startTeam").disabled, false);
  assert.equal(h.el("TeamRefinement", () => true), undefined);
  assert.ok(h.action("creationRefine"));
  h.action("creationRefine").onPress();
  assert.ok(h.el("TeamRefinement", () => true));
  h.el("TeamRefinement", () => true)?.onClose();
  assert.equal(h.el("TeamRefinement", () => true), undefined);
  assert.equal(h.action("startTeam").disabled, false);
  assert.equal(h.el("TeamProposalOverview", () => true)?.editor.form.roles[0].name, composition.roles[0].name);
  assert.ok(h.el("Note", props => props.children === "creationReviewIntro"));
});

test("session creation previews recent conversation without sharing it unless explicitly included", async () => {
  const h = setup(null, true, { originAgentId: "origin-agent", preview: { status: "ready", context: "User: private draft" } });
  await flush();
  assert.deepEqual(h.calls[0], { name: "team.origin.preview", input: { hostId: "host-1", projectId: "project-1", agentId: "origin-agent" } });
  assert.equal(h.field("originContext"), undefined);
  assert.ok(h.el("Note", params => params.children === "originContextExcluded"));
  h.disclose("team-origin-disclosure");
  assert.equal(h.field("originContext").value, "User: private draft");
  assert.equal(h.el("SettingsSwitch", params => params.label === "includeOriginContext")!.value, false);
  h.field("goal").onChange("Build a local feature");
  h.el("TeamAiSelect", () => true)!.onChange(ai);
  h.field("originContext").onChange("Reviewed context");
  h.action("saveDraft").onPress();
  await flush();
  assert.deepEqual(h.calls.at(-1)!.input.origin, { agentId: "origin-agent", context: "" });
  h.el("SettingsSwitch", params => params.label === "includeOriginContext")!.onValueChange(true);
  h.action("saveDraft").onPress();
  await flush();
  assert.deepEqual(h.calls.at(-1)!.input.origin, { agentId: "origin-agent", context: "Reviewed context" });
  assert.equal("workspaceId" in h.calls.at(-1)!.input, false);
});

test("an unavailable source session does not prevent creating an independent team", async () => {
  const h = setup(null, true, { originAgentId: "missing-agent", noWorkspaces: true, preview: { status: "error", code: "scope-unavailable" } });
  await flush();
  assert.ok(h.el("Note", params => params.children === "originPreviewFailed"));
  h.field("goal").onChange("Build a local feature");
  h.el("TeamAiSelect", () => true)!.onChange(ai);
  assert.equal(h.action("saveDraft").disabled, false);
  h.action("saveDraft").onPress();
  await flush();
  assert.equal("origin" in h.calls.at(-1)!.input, false);
});

test("a session workspace panel has no saved team list; explicit detail cloning keeps only its configuration", async () => {
  const { react, mount } = createReact({ runEffects: true });
  const source = { ...draft(), origin: { agentId: "source-agent", context: "Approved context" } };
  const otherTeam = draft("team-2", "host-1", "project-1", "workspace-2");
  let records = [source, otherTeam, draft("foreign", "host-2"), draft("other-project", "host-1", "project-2")];
  const calls: any[] = [];
  const mod = loadClient<{ TeamProjectScreen(props: unknown): unknown }>("client/team/screen.tsx", ["TeamProjectScreen"], {
    react, modules: {
      "@getpaseo/plugin/client": {
        useTranslation: () => ({ t: (key: string) => key }),
        useProject: () => ({ displayName: "Fixture", rootPath: "/fixture" }),
        useRpc: (contract: { name: string }) => async (input: any) => {
          calls.push({ name: contract.name, input: plain(input) });
          return { status: "saved", team: draft(input.id, "host-1", "project-1", null) };
        },
        useWorkspaces: () => [{ key: "Main", items: [workspace.ref] }],
        useSettings: () => ({ status: "ready", values: {} }),
      },
      "@getpaseo/plugin/client/ui": { Modal: Object.assign("Modal", { Content: "ModalContent" }) },
      "../../shared/team/rpc": rpc, "../../shared/team/operations-rpc": operations,
      "../../shared/team/planning-rpc": planningRpc, "../../shared/team/planning": planning, "./planner-questions": plannerQuestions,
      "./form": form, "./status": status, "./management-logic": managementLogic,
      "./use-team-records": { useTeamRecords: () => ({ records, status: "ready", applyRecord: (team: TeamRecord) => { records = [...records, team]; } }) },
      "./management-panel": { TeamManagementView: "TeamManagementView" },
    },
  });
  const screen = mount(mod.TeamProjectScreen, { scope: { ...scope, workspaceId: "workspace-1", teamId: source.id }, props: { params: { clone: "true" } }, p: palette, projectRef: {} });
  const teamItem = (id: string) => findAll(screen.tree(), el => el.props.testID === "team-record-" + id).length;
  assert.equal(teamItem("team-1"), 0);
  assert.equal(teamItem("team-2"), 0);
  assert.equal(teamItem("foreign"), 0);
  assert.equal(teamItem("other-project"), 0);
  const cloneActions = () => findAll(screen.tree(), el => typeName(el) === "Action" && el.props.label === "cloneTeam");
  assert.equal(cloneActions().length, 1, "explicit directory clone route opens the dialog, no redundant screen action");
  assert.equal(calls.length, 0);
  assert.equal(findAll(screen.tree(), el => typeName(el) === "WorkspaceSelect").length, 0);
  cloneActions().at(-1)!.props.onPress();
  await flush();
  assert.equal(calls[0].name, "team.clone");
  assert.deepEqual(Object.keys(calls[0].input).sort(), ["expectedRevision", "hostId", "id", "projectId", "sourceId"]);
  assert.equal(calls[0].input.sourceId, source.id);
  const cloned = findAll(screen.tree(), el => typeName(el) === "TeamEditor")[0]!.props.record;
  assert.equal(cloned.workspaceId, null);
  assert.equal(cloned.origin, undefined);
  assert.deepEqual(plain(cloned.composition), composition);
});

test("a missing selected team never renders a new draft and shows explicit loading/error/not-found guidance", () => {
  const { react, mount } = createReact();
  let status = "loading";
  const mod = loadClient<{ TeamProjectScreen(props: unknown): unknown }>("client/team/screen.tsx", ["TeamProjectScreen"], {
    react, modules: {
      "@getpaseo/plugin/client": {
        useTranslation: () => ({ t: (key: string) => key }),
        useProject: () => ({ displayName: "Fixture", rootPath: "/fixture" }),
        useRpc: () => async () => { throw Error("Unexpected action"); },
        useWorkspaces: () => [{ key: "Main", items: [workspace.ref] }],
        useSettings: () => ({ status: "ready", values: {} }),
      },
      "@getpaseo/plugin/client/ui": { Modal: Object.assign("Modal", { Content: "ModalContent" }) },
      "./form": form, "./status": {}, "./management-logic": managementLogic,
      "./use-team-records": { useTeamRecords: () => ({ records: [], status, refresh: () => {} }) },
    },
  });
  const props = { scope: { ...scope, teamId: "deleted" }, props: { params: {} }, p: palette, projectRef: {} };
  const screen = mount(mod.TeamProjectScreen, props);
  for (const [state, message] of [["loading", "loadingTeams"], ["error", "teamsLoadFailed"], ["ready", "teamMissing"]]) {
    status = state;
    screen.update(props);
    assert.equal(findAll(screen.tree(), el => typeName(el) === "TeamEditor").length, 0);
    assert.ok(findAll(screen.tree(), el => typeName(el) === "Note" && el.props.children === message).length);
    assert.ok(findAll(screen.tree(), el => el.props.accessibilityRole === "header" && el.props.children === "manageTeam").length);
  }
});


test("proposal overview makes each model/profile selection and role count visible before manual editing", () => {
  const { react, mount } = createReact();
  const mod = loadClient<typeof import("../client/team/proposal-overview.tsx")>("client/team/proposal-overview.tsx", [], {
    react, modules: { "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string) => key }) }, "./ai-selection": aiSelection, "./form": form, "../../shared/team/model": { DEFAULT_TEAM_LIMITS, ROLE_SUBWORK_LEVELS, roleSubwork, withRoleSubwork }, "./ai-select": { TeamAiSelect: "TeamAiSelect" }, "./proposal-logic": proposalLogic, "../provider-icons": providerIcons, "@getpaseo/plugin/client/ui": { SettingsSwitch: "SettingsSwitch" } },
  });
  const overview = mount((props: Omit<Parameters<typeof mod.TeamProposalOverview>[0], "details">) => mod.TeamProposalOverview({ ...props, details: mod.useRoleDetails(props.composition.roles, false) }), { composition, catalog: availableCatalog as import("../client/team/ai-select.tsx").TeamProviderCatalog, p: palette });
  const roles = findAll(overview.tree(), el => typeName(el) === "ProposalRole");
  assert.equal(roles.length, 2);
  assert.equal(roles[0].props.leader, true);
  assert.equal(roles[0].props.ai.providerId, codex.providerId);
  assert.equal(roles[1].props.ai.providerId, ai.providerId);
  // AI families sit in the roster heading as marks with counts, not under the goal; the profiles stay in their labels.
  const families = findAll(overview.tree(), el => el.props.testID === "team-roster-family").map(el => String(el.props.accessibilityLabel));
  assert.equal(families.length, 2);
  assert.ok(families.some(label => label.includes("claude-profile")));
  assert.ok(families.some(label => label.includes("codex-profile")));
  // One profile per family: the rows name the model, not the account (§11.5).
  assert.deepEqual(roles.map(role => role.props.showProfile), [false, false]);
  const goal = () => findAll(overview.tree(), el => el.props.accessibilityRole === "button")[0]!.props;
  assert.equal(goal().accessibilityState.expanded, false);
  goal().onPress();
  assert.equal(goal().accessibilityState.expanded, true);
});

test("proposal member card truncates instructions until expanded and then discloses permissions", () => {
  const { react, mount } = createReact();
  const mod = loadClient<{ ProposalRole: (params: unknown) => unknown }>("client/team/proposal-overview.tsx", ["ProposalRole"], {
    react, modules: { "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string) => key }) }, "./ai-selection": aiSelection, "./form": form, "../../shared/team/model": { DEFAULT_TEAM_LIMITS, ROLE_SUBWORK_LEVELS, roleSubwork, withRoleSubwork }, "./ai-select": { TeamAiSelect: "TeamAiSelect" }, "./proposal-logic": proposalLogic, "@getpaseo/plugin/client/ui": { SettingsSwitch: "SettingsSwitch" } },
  });
  const role = composition.roles[0];
  const card = mount(mod.ProposalRole, { title: role.name, ai: role.ai, instructions: role.instructions, permissions: role.permissions,
    catalog: availableCatalog, p: palette });
  const header = () => findAll(card.tree(), el => el.props.accessibilityRole === "button")[0]!.props;
  assert.equal(header().accessibilityState.expanded, false);
  assert.ok(textOf(card.tree()).includes("Sonnet"));
  // The only profile of its family: the mark says the family, the row does not repeat the account.
  assert.ok(!textOf(card.tree()).includes("claude-profile"));
  assert.ok(String(header().accessibilityLabel).includes("claude-profile"));
  assert.ok(findAll(card.tree(), el => el.props.numberOfLines === 2).length);
  header().onPress();
  assert.equal(header().accessibilityState.expanded, true);
  assert.equal(findAll(card.tree(), el => el.props.numberOfLines === 2).length, 0);
  assert.ok(textOf(card.tree()).includes("claude-profile"));
  assert.ok(textOf(card.tree()).includes("subwork · subworkApp"));
  assert.ok(textOf(card.tree()).includes("reasoning · High"));
});

test("the subwork picker is a radio group with one checked step; choosing a step writes its permissions", () => {
  const { react, mount } = createReact();
  const mod = loadClient<{ ProposalRole: (params: unknown) => unknown; SubworkPicker: (params: unknown) => unknown }>("client/team/proposal-overview.tsx", ["ProposalRole", "SubworkPicker"], {
    react, modules: { "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string) => key }) }, "./ai-selection": aiSelection, "./form": form, "../../shared/team/model": { DEFAULT_TEAM_LIMITS, ROLE_SUBWORK_LEVELS, roleSubwork, withRoleSubwork }, "./ai-select": { TeamAiSelect: "TeamAiSelect" }, "./proposal-logic": proposalLogic, "@getpaseo/plugin/client/ui": { SettingsSwitch: "SettingsSwitch" } },
  });
  const role = composition.roles[0];
  const changes: unknown[] = [];
  const card = mount(mod.ProposalRole, { title: role.name, ai: role.ai, instructions: role.instructions, permissions: { canDelegate: false, canCreateWorktree: true },
    catalog: availableCatalog, p: palette, edit: { disabled: false, onAiChange() {}, onInstructionsChange() {}, onPermissionsChange: (next: unknown) => changes.push(next) } });
  findAll(card.tree(), el => el.props.accessibilityRole === "button")[0]!.props.onPress();
  // The editor sits below the row at the card's full width, not in the tree's indented text column:
  // the host's settings rows need that width to show the selected profile and model in full.
  const [row, editor] = (card.tree().props.children as unknown[]).filter(Boolean) as ReturnType<typeof card.tree>[];
  assert.equal(findAll(row, el => typeName(el) === "TeamAiSelect").length, 0);
  assert.equal(findAll(editor, el => typeName(el) === "TeamAiSelect").length, 1);
  const picker = findAll(card.tree(), el => typeName(el) === "SubworkPicker")[0]!;
  assert.equal(picker.props.value, "app");
  picker.props.onChange("solo");
  picker.props.onChange("team");
  assert.deepEqual(changes, [
    { canDelegate: false, canCreateWorktree: true, appSubagents: false },
    { canDelegate: true, canCreateWorktree: true },
  ]);
  const chosen: string[] = [];
  const steps = mount(mod.SubworkPicker, { value: "app", disabled: false, p: palette, onChange: (level: string) => chosen.push(level) });
  // Desktop pointer: compact steps. Touch or compact layouts: 44pt (standards §8.3).
  const heights = (mounted: { tree(): ReturnType<typeof steps.tree> }) => findAll(mounted.tree(), el => el.props.accessibilityRole === "radio")
    .map(el => (el.props.style as (state: { pressed: boolean }) => { minHeight: number })({ pressed: false }).minHeight);
  assert.deepEqual(heights(steps), [32, 32, 32]);
  const touchMod = loadClient<{ SubworkPicker: (params: unknown) => unknown }>("client/team/proposal-overview.tsx", ["SubworkPicker"], {
    react, modules: { "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string) => key }) }, "./menu": { useTeamTouch: () => true }, "../../shared/team/model": { DEFAULT_TEAM_LIMITS, ROLE_SUBWORK_LEVELS, roleSubwork, withRoleSubwork } },
  });
  assert.deepEqual(heights(mount(touchMod.SubworkPicker, { value: "app", disabled: false, p: palette, onChange() {} })), [44, 44, 44]);
  const radios = findAll(steps.tree(), el => el.props.accessibilityRole === "radio");
  assert.deepEqual(radios.map(el => el.props.accessibilityLabel), ["subworkSolo", "subworkApp", "subworkTeam"]);
  // A radio says "checked", not "selected", so screen readers announce the chosen step.
  assert.deepEqual(radios.map(el => el.props.accessibilityState.checked), [false, true, false]);
  radios[0].props.onPress();
  assert.deepEqual(chosen, ["solo"]);
});

test("inline role edits retain the proposal overview, persist the selected profile and lock revision or approval until saved", async () => {
  const plan = planned();
  const h = setup(plan);
  const overview = () => h.el("TeamProposalOverview", () => true)!;
  overview().editor.onRolePatch("review", { ai: codex, instructions: "Run manual checks" });
  assert.equal(overview().editor.form.roles[0].ai.providerId, codex.providerId);
  assert.equal(overview().editor.form.roles[0].instructions, "Run manual checks");
  assert.equal(h.action("startTeam"), undefined);
  assert.equal(h.action("cancelDraft"), undefined);
  const footer = findAll(h.component.tree(), el => el.props.testID === "team-creation-footer")[0]!;
  assert.deepEqual(findAll(footer, el => typeName(el) === "Action").map(el => el.props.label), ["saveDraft", "discardChanges"]);
  assert.equal(h.action("creationRefine"), undefined);
  assert.equal(h.action("saveDraft").disabled, false);
  h.action("saveDraft").onPress();
  await flush();
  assert.equal(h.calls[0].name, "team.draft.save");
  assert.equal(h.calls[0].input.expectedRevision, plan.revision);
  assert.deepEqual(h.calls[0].input.composition.roles[0].ai, codex);
  assert.equal(h.calls[0].input.composition.roles[0].instructions, "Run manual checks");
  assert.equal(h.calls.length, 1);
});

test("expanded proposal role exposes editable AI, role, instructions and permission controls directly on the card", () => {
  const { react, mount } = createReact();
  const mod = loadClient<{ ProposalRole: (params: unknown) => unknown }>("client/team/proposal-overview.tsx", ["ProposalRole"], {
    react, modules: { "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string) => key }) },
      "./ai-selection": aiSelection, "./form": form, "../../shared/team/model": { DEFAULT_TEAM_LIMITS, ROLE_SUBWORK_LEVELS, roleSubwork, withRoleSubwork },
      "./ai-select": { TeamAiSelect: "TeamAiSelect" }, "./proposal-logic": proposalLogic, "@getpaseo/plugin/client/ui": { SettingsSwitch: "SettingsSwitch" } },
  });
  const role = composition.roles[0];
  const changes: unknown[] = [];
  const card = mount(mod.ProposalRole, { title: role.name, ai: role.ai, instructions: role.instructions, permissions: role.permissions,
    catalog: availableCatalog, p: palette, edit: { disabled: false,
      onAiChange: (v: unknown) => changes.push(v), onNameChange: (v: unknown) => changes.push(v),
      onInstructionsChange: (v: unknown) => changes.push(v), onPermissionsChange: (v: unknown) => changes.push(v) } });
  const header = () => findAll(card.tree(), el => el.props.accessibilityRole === "button")[0]!.props;
  assert.match(String(header().accessibilityLabel), /^Reviewer · .*claude-profile.* · manualEdit$/);
  header().onPress();
  const props = (name: string, label?: string) => findAll(card.tree(), el => typeName(el) === name && (!label || el.props.label === label))[0]!.props;
  props("TeamAiSelect").onChange(codex);
  props("Field", "roleName").onChange("Verifier");
  props("Field", "instructions").onChange("Test locally");
  const picker = () => findAll(card.tree(), el => typeName(el) === "SubworkPicker")[0]!.props;
  assert.equal(picker().value, "app");
  picker().onChange("team");
  picker().onChange("solo");
  assert.deepEqual(plain(changes), [codex, "Verifier", "Test locally", { canDelegate: true, canCreateWorktree: false },
    { canDelegate: false, canCreateWorktree: false, appSubagents: false }]);
});

test("creation rail derives stage from persisted planner and proposals, not editor toggles", () => {
  const empty = { ...draft(), composition: { ...composition, roles: [], leaderInstructions: "" } };
  assert.equal(form.creationPhase(null), "goal");
  assert.equal(form.creationPhase(null, true), "composition");
  assert.equal(form.creationPhase(draft()), "goal");
  assert.equal(form.creationPhase(planned(empty)), "composition");
  assert.equal(form.creationPhase(planned()), "review");
  assert.equal(form.creationPhase({ ...planned(), planner: { ...planned().planner!, status: "running" } }), "review");
});

test("creation stage exposes a single primary action; a blocked planner has no actionable start or refinement", () => {
  const primary = (h: ReturnType<typeof setup>) => findAll(h.component.tree(), el => typeName(el) === "Action" && el.props.primary).map(el => el.props.label);
  const fresh = setup(null);
  assert.deepEqual(primary(fresh), ["startPlanner"]);
  const plannedDraft = planned();
  const ready = setup(plannedDraft);
  assert.deepEqual(primary(ready), ["startTeam"]);
  assert.equal(ready.action("startTeam").disabled, false);
  // Starting a team should not accidentally discard an unsent revision request.
  ready.action("creationRefine").onPress();
  ready.el("TeamRefinement", () => true)?.onMessageChange("Add a verifier");
  assert.equal(ready.action("startTeam").disabled, true);
  ready.el("TeamRefinement", () => true)?.onClose();
  assert.equal(ready.action("startTeam").disabled, false);
  const blocked = setup({ ...plannedDraft, planner: { ...plannedDraft.planner!, status: "blocked" } });
  assert.equal(blocked.action("startTeam").disabled, true);
  assert.equal(blocked.action("creationRefine"), undefined);
  assert.ok(blocked.el("Note", props => props.children === "proposalBlockedHint"));
  const pendingMessage = { id: "pending", digest: "a".repeat(64), acknowledged: true };
  const pending = setup({ ...plannedDraft, planner: { ...plannedDraft.planner!, pendingMessage } });
  assert.equal(pending.action("startTeam").disabled, true);
  assert.equal(pending.action("creationRefine"), undefined);
});

test("unavailable proposed role settings block the start action without dropping the saved configuration", () => {
  const plan = planned();
  const h = setup({ ...plan, composition: { ...plan.composition, roles: plan.composition.roles.map(role => ({
    ...role, ai: { ...role.ai, providerId: "unavailable-profile" },
  })) } });
  assert.equal(h.action("startTeam").disabled, true);
  assert.equal(h.el("TeamProposalOverview", () => true)?.editor.form.roles[0].ai.providerId, "unavailable-profile");
  assert.ok(h.el("Note", props => props.children === "selectedUnavailable"));
  h.el("TeamProposalOverview", () => true)?.editor.onRolePatch("review", { ai: codex });
  assert.equal(h.action("startTeam"), undefined, "corrected local selection must be saved");
  assert.equal(h.action("saveDraft").primary, true);
});

test("proposal overview hides limit controls initially and allows disclosing them without resetting values", () => {
  const { react, mount } = createReact();
  const mod = loadClient<typeof import("../client/team/proposal-overview.tsx")>("client/team/proposal-overview.tsx", [], {
    react, modules: { "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string) => key }) },
      "./ai-selection": aiSelection, "./form": form, "../../shared/team/model": { DEFAULT_TEAM_LIMITS, ROLE_SUBWORK_LEVELS, roleSubwork, withRoleSubwork },
      "./ai-select": { TeamAiSelect: "TeamAiSelect" }, "./proposal-logic": proposalLogic, "@getpaseo/plugin/client/ui": { SettingsSwitch: "SettingsSwitch" } },
  });
  const initial = form.editTeamForm(composition);
  const patches: Partial<form.TeamForm>[] = [];
  const h = mount((props: Omit<Parameters<typeof mod.TeamProposalOverview>[0], "details">) => mod.TeamProposalOverview({ ...props, details: mod.useRoleDetails(props.composition.roles, true) }), {
    composition, catalog: availableCatalog as import("../client/team/ai-select.tsx").TeamProviderCatalog, p: palette,
    editor: { form: initial, disabled: false, onPatch: value => patches.push(value), onAddRole() {}, onRemoveRole() {}, onRolePatch() {} },
  });
  const fields = () => findAll(h.tree(), el => typeName(el) === "Field" && ["maxConcurrent", "maxTotal", "maxDepth"].includes(el.props.label));
  const toggle = () => findAll(h.tree(), el => el.props.testID === "team-limits-disclosure")[0]!.props.onPress();
  assert.equal(fields().length, 0);
  toggle();
  assert.equal(fields().length, 3);
  const input = fields()[0]!.props;
  assert.equal(input.value, String(initial.limits.concurrentMembers));
  assert.equal(input.placeholder, "unlimited");
  input.onChange("7");
  input.onChange(" ");
  assert.deepEqual(plain(patches[0]?.limits), { ...initial.limits, concurrentMembers: "7" });
  assert.deepEqual(plain(patches[1]?.limits), { ...initial.limits, concurrentMembers: null });
  toggle();
  assert.equal(fields().length, 0);
});

test("proposal transition action stays in one anchored footer outside the scrolling roster", () => {
  const plan = planned();
  const roles = Array.from({ length: 12 }, (_, index) => ({
    ...plan.composition.roles[0]!, id: `role-${index}`, name: `Specialist ${index}`,
  }));
  const h = setup({ ...plan, composition: { ...plan.composition, roles } });
  const tree = h.component.tree();
  const footer = findAll(tree, el => el.props.testID === "team-creation-footer");
  const content = findAll(tree, el => el.props.testID === "team-creation-content");
  assert.equal(footer.length, 1);
  assert.equal(content.length, 1);
  assert.equal(findAll(content[0]!, el => el.props.testID === "team-creation-footer").length, 0);
  assert.equal(findAll(content[0]!, el => typeName(el) === "TeamProposalOverview")[0]!.props.editor.form.roles.length, 12);
  assert.equal(findAll(footer[0]!, el => typeName(el) === "Action" && el.props.label === "startTeam").length, 1);
  assert.equal(findAll(content[0]!, el => typeName(el) === "Action" && el.props.label === "startTeam").length, 0);
});

test("a planner that returns no proposal still offers a manual recovery path with explicit save and approval", async () => {
  for (const status of ["idle", "failed"] as const) {
    const empty = { ...draft(), composition: { ...composition, roles: [], leaderInstructions: "" } };
    const plan = { ...planned(empty), planner: { ...planned(empty).planner!, status } };
    const h = setup(plan);
    assert.equal(h.el("TeamProposalOverview", () => true), undefined);
    assert.equal(h.action("startTeam"), undefined);
    h.action("manualEdit").onPress();
    const overview = () => h.el("TeamProposalOverview", () => true)!;
    assert.ok(overview());
    assert.equal(h.action("retry").primary, false, "manual recovery gets the next save transition");
    overview().editor.onPatch({ leaderInstructions: "Coordinate manual plan", goal: "Recover the team proposal" });
    overview().editor.onAddRole();
    const roleId = overview().editor.form.roles[0].id;
    overview().editor.onRolePatch(roleId, { name: "Reviewer", instructions: "Check the work" });
    assert.equal(h.action("saveDraft").primary, true);
    assert.equal(h.action("saveDraft").disabled, false);
    assert.equal(h.action("startTeam"), undefined, "unsaved manual plan cannot start");
    const manual = form.buildTeamComposition(overview().editor.form)!;
    const saved = { ...plan, revision: 1, composition: manual };
    h.setResult({ status: "saved", team: saved });
    h.action("saveDraft").onPress();
    await flush();
    assert.equal(h.calls[0]?.name, "team.draft.save");
    assert.equal(h.calls[0]?.input.composition.roles[0].id, roleId);
    h.component.update({ ...h.props, record: saved });
    assert.equal(h.action("startTeam").disabled, false);
    h.action("startTeam").onPress();
    assert.equal(h.calls.length, 1, "review requires a confirmation");
    h.confirm("startTeam");
    await flush();
    assert.deepEqual(h.calls[1], { name: "team.approve", input: { hostId: saved.hostId, id: saved.id, expectedRevision: 1 } });
  }
});

test("retrying a start that is already under way takes the same lock while a mode must be chosen again", async () => {
  const unchosen = { ...ai, modeId: aiSelection.MODE_UNSELECTED };
  const starting: TeamRecord = { ...planned(), status: "starting",
    composition: { ...composition, roles: [{ ...composition.roles[0]!, ai: unchosen }] } };
  const h = setup(starting);
  const retry = h.action("retry");
  assert.equal(retry.disabled, true);
  retry.onPress();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(h.calls.length, 0);
  assert.ok(h.el("Note", props => props.children === "modeChoiceRequired" && props.error));
  // With the mode chosen, the same retry is available again.
  const chosen: TeamRecord = { ...starting, composition };
  const ready = setup(chosen);
  assert.equal(ready.action("retry").disabled, false);
});

test("launch facts count the approved roles, the roles that may request helpers and place them in new worktrees, and keep the limits", () => {
  const roles = [
    { ...composition.roles[0], id: "a", permissions: { canDelegate: false, canCreateWorktree: false } },
    { ...composition.roles[0], id: "b", permissions: { canDelegate: true, canCreateWorktree: true } },
    { ...composition.roles[0], id: "c", permissions: { canDelegate: false, canCreateWorktree: true, appSubagents: false } },
  ];
  const limits = { concurrentMembers: 4, totalMembers: null, delegationDepth: 2 };
  // A role's worktree permission counts only with team helpers: the lead may always use a new worktree.
  assert.deepEqual(proposalLogic.launchFacts({ roles, limits }), { roles: 3, worktreeRoles: 1, helperRoles: 1, limits });
  assert.deepEqual(proposalLogic.launchFacts({ roles: [], limits }), { roles: 0, worktreeRoles: 0, helperRoles: 0, limits });
});

test("model labels are the catalog's display names; without one a status stands in and no ID shows", () => {
  const words = { providerDefault: "default", selectProvider: "choose", loading: "loading", unknown: "unknown" };
  const claude = availableCatalog.providers.find(entry => entry.id === "claude-profile");
  const codexProvider = availableCatalog.providers.find(entry => entry.id === "codex-profile");
  assert.deepEqual(proposalLogic.aiModelLabels(ai, claude, words), { model: "Sonnet", reasoning: "High" });
  // No model chosen: the profile's default model, by its name.
  assert.deepEqual(proposalLogic.aiModelLabels(codex, codexProvider, words), { model: "Codex model", reasoning: null });
  // A model the catalog no longer lists: a status, and the stored reasoning ID is left out.
  assert.deepEqual(proposalLogic.aiModelLabels({ ...ai, modelId: "retired-model" }, claude, words), { model: "unknown", reasoning: null });
  // The catalog is still loading.
  assert.deepEqual(proposalLogic.aiModelLabels(ai, undefined, words, false), { model: "loading", reasoning: null });
  // A listed model without a display name, and a reasoning level without one.
  const [unnamed] = aiSelection.teamProviders([{ provider: "claude-profile", enabled: true, status: "ready",
    models: [{ provider: "claude-profile", id: "sonnet", label: "", thinkingOptions: [{ id: "high", label: "" }] }] }] as never);
  assert.deepEqual(proposalLogic.aiModelLabels(ai, unnamed, words), { model: "unknown", reasoning: null });
  assert.deepEqual(proposalLogic.aiModelLabels(null, undefined, words), { model: "choose", reasoning: null });
});

test("a review row never shows or speaks a stored model ID; profiles go by their host names", () => {
  const { react, mount } = createReact();
  const mod = loadClient<{ ProposalRole: (params: unknown) => unknown; profileName: (catalog: unknown, id: string) => string }>("client/team/proposal-overview.tsx", ["ProposalRole"], {
    react, modules: { "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string) => key }) }, "./ai-selection": aiSelection, "./form": form, "../../shared/team/model": { DEFAULT_TEAM_LIMITS, ROLE_SUBWORK_LEVELS, roleSubwork, withRoleSubwork }, "./ai-select": { TeamAiSelect: "TeamAiSelect" }, "./proposal-logic": proposalLogic, "@getpaseo/plugin/client/ui": { SettingsSwitch: "SettingsSwitch" } },
  });
  const row = (selection: AiSelection, catalog: unknown) => {
    const card = mount(mod.ProposalRole, { title: "Reviewer", ai: selection, instructions: "", catalog, p: palette, showProfile: false });
    const header = findAll(card.tree(), el => el.props.accessibilityRole === "button")[0]!.props;
    return { text: textOf(card.tree()), spoken: String(header.accessibilityLabel) };
  };
  const retired = row({ ...ai, modelId: "retired-model", thinkingOptionId: "deep" }, availableCatalog);
  for (const shown of [retired.text, retired.spoken]) {
    assert.ok(shown.includes("modelUnknown"), shown);
    assert.ok(!shown.includes("retired-model") && !shown.includes("deep"), shown);
  }
  const loading = row(ai, { state: "loading", providers: [], refresh() {} });
  assert.ok(loading.text.includes("modelLoading") && !loading.text.includes("sonnet") && !loading.spoken.includes("sonnet"));
  // A host name for the profile; its ID only where two profiles share that name.
  const named = { providers: aiSelection.teamProviders([
    { provider: "work-claude", label: "Work Claude", enabled: true, status: "ready", models: [] },
    { provider: "team-a", label: "Shared", enabled: true, status: "ready", models: [] },
    { provider: "team-b", label: "Shared", enabled: true, status: "ready", models: [] },
    { provider: "mail-profile", label: "someone@example.com", enabled: true, status: "ready", models: [] },
  ] as never) };
  assert.equal(mod.profileName(named, "work-claude"), "Work Claude");
  assert.equal(mod.profileName(named, "team-a"), "Shared (team-a)");
  // An account email is never shown; with no other name the profile keeps its ID.
  assert.equal(mod.profileName(named, "mail-profile"), "mail-profile");
  const spoken = row({ ...ai, providerId: "work-claude", modelId: null }, { state: "ready", ...named, refresh() {} }).spoken;
  assert.ok(spoken.startsWith("Reviewer · Work Claude · ") && !spoken.includes("work-claude"), spoken);
});

test("a review row names a mode the catalog does not list by a status, never its stored ID", () => {
  const { react, mount } = createReact();
  const mod = loadClient<{ ProposalRole: (params: unknown) => unknown }>("client/team/proposal-overview.tsx", ["ProposalRole"], {
    react, modules: { "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string) => key }) }, "./ai-selection": aiSelection, "./form": form, "../../shared/team/model": { DEFAULT_TEAM_LIMITS, ROLE_SUBWORK_LEVELS, roleSubwork, withRoleSubwork }, "./ai-select": { TeamAiSelect: "TeamAiSelect" }, "./proposal-logic": proposalLogic, "@getpaseo/plugin/client/ui": { SettingsSwitch: "SettingsSwitch" } },
  });
  const catalog = { state: "ready", refresh() {}, providers: aiSelection.teamProviders([{ provider: "claude-profile", enabled: true, status: "ready",
    models: [{ provider: "claude-profile", id: "sonnet", label: "Sonnet" }], modes: [{ id: "bypassPermissions", label: "Bypass" }, { id: "plan", label: "" }] }] as never) };
  for (const modeId of ["retired-mode", "plan"]) {
    const card = mount(mod.ProposalRole, { title: "Reviewer", ai: { ...ai, modeId }, instructions: "", staffing: "single", catalog, p: palette, showProfile: false });
    // The chip next to the row, then the expanded details.
    assert.deepEqual(findAll(card.tree(), el => typeName(el) === "Chip").map(el => el.props.label), ["modeUnknown"]);
    findAll(card.tree(), el => el.props.accessibilityRole === "button")[0]!.props.onPress();
    const expanded = textOf(card.tree());
    assert.ok(expanded.includes("mode · modeUnknown") && !expanded.includes(modeId), expanded);
  }
});

test("the start confirmation says what starting does, from the reviewed values, with the start button last", async () => {
  const roles = [
    { ...composition.roles[0], id: "review", name: "Reviewer" },
    { ...composition.roles[0], id: "build", name: "Builder", permissions: { canDelegate: true, canCreateWorktree: true } },
    { ...composition.roles[0], id: "solo", name: "Solo writer", permissions: { canDelegate: false, canCreateWorktree: true, appSubagents: false } },
  ];
  const plan = planned({ ...draft(), composition: { ...composition, leaderAi: ai, roles, limits: { concurrentMembers: 4, totalMembers: null, delegationDepth: 2 } } });
  const t = (key: string, params?: Record<string, string>) => params ? `${key}(${Object.entries(params).map(([name, value]) => `${name}=${value}`).join(",")})` : key;
  const h = setup(plan, false, { t, touch: false });
  h.action("startTeam").onPress();
  const summary = findAll(h.component.tree(), el => el.props.testID === "team-launch-summary")[0]!;
  const text = textOf(summary);
  assert.ok(text.includes("Build team"), "the target name");
  assert.ok(text.includes("launchLead(ai=Sonnet · High)"), text);
  assert.ok(text.includes("launchMembers(n=3)"));
  assert.ok(text.includes("launchPlanner"));
  assert.ok(text.includes("launchLimits(limits=limitConcurrentShort(n=4) · limitTotalShort(n=unlimited) · limitDepthShort(n=2))"), text);
  assert.ok(text.includes("launchWorktreeRoles(n=1,total=3)"));
  assert.ok(text.includes("launchHelperRoles(n=1,total=3)"));
  assert.ok(text.includes("launchReversible"));
  // No role list again, and no stored IDs.
  for (const hidden of ["Reviewer", "Builder", "Solo writer", "sonnet", "claude-profile", "high)"]) assert.ok(!text.includes(hidden), hidden);
  assert.ok(!textOf(h.component.tree()).includes("launchLead(ai=sonnet"));
  // Buttons on the right; keep editing is quiet, Start team is the one filled button, at the far end.
  const row = findAll(h.component.tree(), el => el.props.testID === "team-confirm-actions")[0]!;
  assert.equal(row.props.style.justifyContent, "flex-end");
  // The text and the buttons are apart: the buttons never sit inside the text's scroll.
  const body = findAll(h.component.tree(), el => typeName(el) === "ConfirmBody")[0]!;
  assert.equal(findAll(body, el => el.props.testID === "team-confirm-actions").length, 0);
  assert.equal(findAll(body, el => el.props.testID === "team-launch-summary").length, 1);
  // A desktop dialog sizes and scrolls itself.
  assert.equal(body.props.sheet, false);
  assert.equal(findAll(h.component.tree(), el => el.props.scrollable === true).length, 1);
  const buttons = findAll(row, el => typeName(el) === "Action").map(el => el.props);
  assert.deepEqual(buttons.map(button => button.label), ["keepEditing", "startTeam"]);
  assert.deepEqual(buttons.map(button => !!button.primary), [false, true]);
  assert.equal(buttons[0].quiet, true);
  h.confirm("startTeam");
  await flush();
  assert.equal(h.calls.at(-1)?.name, "team.approve");
});

test("in a sheet the confirmation text scrolls on its own and the buttons stay at the bottom", () => {
  const h = setup(planned(), false, { touch: true });
  h.action("startTeam").onPress();
  const body = findAll(h.component.tree(), el => typeName(el) === "ConfirmBody")[0]!;
  assert.equal(body.props.sheet, true);
  const content = findAll(h.component.tree(), el => el.props.scrollable === false)[0]!;
  const children = (content.props.children as { props?: Record<string, unknown> }[]).filter(Boolean);
  // The body (its own scroll) first, then the buttons, both direct children of a bounded sheet body.
  assert.equal(typeName(children[0] as never), "ConfirmBody");
  assert.equal(children.at(-1)?.props?.testID, "team-confirm-actions");
});

test("the review footer has one filled button; changes are secondary and the planner conversation is a link", () => {
  const opened: unknown[] = [];
  const h = setup(planned(), false, { navigation: { openAgent: (target: unknown) => opened.push(target) } });
  const footer = findAll(h.component.tree(), el => el.props.testID === "team-creation-footer")[0]!;
  const buttons = findAll(footer, el => typeName(el) === "Action").map(el => el.props);
  assert.deepEqual(buttons.map(button => button.label), ["startTeam", "creationRefine", "refinementConversation"]);
  assert.deepEqual(buttons.map(button => !!button.primary), [true, false, false]);
  assert.equal(buttons[1].quiet ?? false, false, "secondary: outlined");
  assert.equal(buttons[2].link, true);
  // Nothing of this is left in the scrolled content.
  const content = findAll(h.component.tree(), el => el.props.testID === "team-creation-content")[0]!;
  assert.equal(findAll(content, el => typeName(el) === "Action" && ["creationRefine", "refinementConversation", "startTeam"].includes(el.props.label)).length, 0);
  buttons[2].onPress();
  assert.deepEqual(plain(opened), [{ agentId: "agent-1", serverId: "host-1" }]);
  // Asking for changes opens the request in the page; the footer keeps Start team only.
  const scrolls: unknown[] = [];
  content.props.ref.current = { scrollToEnd: (options: unknown) => scrolls.push(plain(options)) };
  buttons[1].onPress();
  const after = findAll(findAll(h.component.tree(), el => el.props.testID === "team-creation-footer")[0]!, el => typeName(el) === "Action").map(el => el.props.label);
  assert.deepEqual(after, ["startTeam"]);
  assert.deepEqual(scrolls, []);
  const request = () => h.el("TeamRefinement", () => true)!;
  request().onLayout();
  request().onMessageChange("Add a reviewer");
  request().onLayout();
  assert.deepEqual(scrolls, [{ animated: true }]);
  request().onClose();
  h.action("creationRefine").onPress();
  request().onLayout();
  assert.equal(scrolls.length, 2);
});

test("unsaved edits hide the change request but keep the planner conversation link; opening it keeps the edits", () => {
  const opened: unknown[] = [];
  const h = setup(planned(), false, { navigation: { openAgent: (target: unknown) => opened.push(target) } });
  const overview = () => h.el("TeamProposalOverview", () => true)!;
  overview().editor.onRolePatch("review", { instructions: "Edited locally" });
  const footer = () => findAll(findAll(h.component.tree(), el => el.props.testID === "team-creation-footer")[0]!, el => typeName(el) === "Action").map(el => el.props);
  assert.deepEqual(footer().map(button => button.label), ["saveDraft", "discardChanges", "refinementConversation"]);
  footer().at(-1)!.onPress();
  assert.deepEqual(plain(opened), [{ agentId: "agent-1", serverId: "host-1" }]);
  assert.equal(overview().editor.form.roles[0].instructions, "Edited locally");
  assert.equal(h.action("saveDraft").disabled, false);
});

test("the page title scrolls with the editor content: one scroll region, the footer outside it", () => {
  const h = setup(planned());
  h.component.update({ ...h.props, header: "PageHeader" } as typeof h.props);
  const content = findAll(h.component.tree(), el => el.props.testID === "team-creation-content")[0]!;
  assert.equal((content.props.children as unknown[])[0], "PageHeader");
  assert.equal(findAll(content, el => el.props.testID === "team-creation-footer").length, 0);
});

test("a role card marks pool staffing with a chip; single, the default for new roles, has none", () => {
  const { react, mount } = createReact();
  const mod = loadClient<{ ProposalRole: (params: unknown) => unknown }>("client/team/proposal-overview.tsx", ["ProposalRole"], {
    react, modules: { "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string) => key }) }, "./ai-selection": aiSelection, "./form": form, "../../shared/team/model": { DEFAULT_TEAM_LIMITS, ROLE_SUBWORK_LEVELS, roleSubwork, withRoleSubwork }, "./ai-select": { TeamAiSelect: "TeamAiSelect" }, "./proposal-logic": proposalLogic, "@getpaseo/plugin/client/ui": { SettingsSwitch: "SettingsSwitch" } },
  });
  const role = composition.roles[0];
  const chips = (staffing?: "single" | "pool", permissions: object = { canDelegate: true, canCreateWorktree: false }) => findAll(mount(mod.ProposalRole, { title: role.name, ai: role.ai, instructions: role.instructions,
    permissions, staffing, catalog: availableCatalog, p: palette }).tree(), el => typeName(el) === "Chip").map(el => el.props.label);
  assert.deepEqual(chips("single"), []);
  // "pool" is stored as no value; both read as pool.
  assert.deepEqual(chips(), ["staffingPoolChip"]);
  assert.deepEqual(chips("pool"), ["staffingPoolChip"]);
  // Requesting helpers is the default; only a level the role was lowered to has a chip.
  assert.deepEqual(chips("single", { canDelegate: false, canCreateWorktree: false }), ["subworkApp"]);
  assert.deepEqual(chips("single", { canDelegate: false, canCreateWorktree: false, appSubagents: false }), ["subworkSolo"]);
  // The lead is always one person, so its card says nothing about staffing.
  assert.deepEqual(findAll(mount(mod.ProposalRole, { title: "leader", leader: true, ai: role.ai, instructions: "", catalog: availableCatalog, p: palette }).tree(), el => typeName(el) === "Chip"), []);
});

test("the text-link action is still a native button, so Enter opens it from the keyboard", () => {
  const { react, mount } = createReact();
  const { Action } = loadClient<{ Action: (params: unknown) => unknown }>("client/team/controls.tsx", ["Action"], {
    react, modules: { "@getpaseo/plugin/client/ui": { TextInput: "TextInput" } },
  });
  for (const link of [true, false]) {
    const view = mount(Action, { label: "refinementConversation", onPress() {}, p: palette, link });
    const pressable = findAll(view.tree(), el => typeName(el) === "Pressable")[0]!;
    assert.equal(pressable.props.accessibilityRole, "button", `link=${link}`);
  }
});

test("goal images travel with team.create, and a refused list says so", async () => {
  const h = setup(null, false, { noWorkspaces: true });
  h.field("goal").onChange("Match the attached mockup");
  h.el("TeamAiSelect", () => true)!.onChange(ai);
  const picker = h.el("GoalImagePicker", () => true)!;
  assert.equal(picker.disabled, false);
  picker.onUpdate((current: ReturnType<typeof form.blankGoalImages>) => form.addGoalImages(current, [{ name: "mockup.png", mimeType: "image/png", data: "AAAA" }]));
  h.setResult({ status: "error", code: "invalid-attachment" });
  h.action("startPlanner").onPress();
  await flush();
  assert.equal(h.calls[0].name, "team.create");
  assert.deepEqual(h.calls[0].input.images, [{ name: "mockup.png", mimeType: "image/png", data: "AAAA" }]);
  assert.equal(rpc.createTeam.input.safeParse(h.calls[0].input).success, true);
  assert.ok(findAll(h.component.tree(), item => typeName(item) === "Note" && item.props.children === "invalidAttachment").length);

  // Without images the field is left out entirely.
  const plain = setup(null, false, { noWorkspaces: true });
  plain.field("goal").onChange("No images");
  plain.el("TeamAiSelect", () => true)!.onChange(ai);
  plain.action("saveDraft").onPress();
  await flush();
  assert.equal("images" in plain.calls[0].input, false);
});

test("after creation the editor shows the saved images instead of the picker", () => {
  const record = { ...planned(), goalImages: [{ name: "mockup.png", mimeType: "image/png" as const, path: "/host/team/mockup.png", bytes: 1200 }] };
  const h = setup(record);
  assert.equal(h.el("GoalImagePicker", () => true), undefined);
  const saved = h.el("SavedGoalImages", () => true)!;
  assert.deepEqual(saved.items.map((item: { name: string }) => item.name), ["mockup.png"]);
});

test("an open draft screen survives a host reconnect instead of being rebuilt at the top", () => {
  const { react, mount } = createReact();
  const projectRef = { kind: "project", id: scope.projectId, hostId: scope.hostId, key: "project-key" };
  let host = { serverId: scope.hostId, label: "Phone host", status: "online" };
  let hosts = [host];
  let projects = [projectRef];
  const mod = loadClient<ScreenModule & { TeamProjectGate: (props: unknown) => any }>("client/team/screen.tsx", ["TeamProjectGate"], {
    react,
    modules: {
      "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string) => key }), useHosts: () => hosts, useProjects: () => projects },
      "./strings": { teamText: {} }, "./settings": {},
    },
  });
  const view = mount(mod.TeamProjectGate, { scope, props: { params: {} }, p: palette });
  const screen = () => { const tree = view.tree(); return typeName(tree) === "TeamProjectScreen" ? tree.props : null; };
  const go = (status: string, listed: typeof projects) => { host = { ...host, status }; hosts = [host]; projects = listed; view.update({ scope, props: { params: {} }, p: palette }); };
  assert.equal(screen()?.hostAway, undefined);
  // The same component stays mounted (with the draft's local edits and scroll position), locked.
  for (const [status, listed] of [["offline", []], ["connecting", [projectRef]], ["error", []], ["online", []]] as const) {
    go(status, [...listed]);
    assert.equal(screen()?.projectRef, projectRef, status);
    assert.equal(screen()?.hostAway, status === "online" ? "scopeUnavailable" : "hostOffline", status);
  }
  go("online", [projectRef]);
  assert.equal(screen()?.hostAway, undefined);
  // A project removed while the host stayed connected still closes the screen.
  go("online", []);
  assert.equal(screen(), null);
  // So does a host that is no longer listed.
  go("online", [projectRef]);
  hosts = []; view.update({ scope, props: { params: {} }, p: palette });
  assert.equal(screen(), null);
});

test("a screen opened on a disconnected host still says so", () => {
  const { react, mount } = createReact();
  const mod = loadClient<ScreenModule & { TeamProjectGate: (props: unknown) => any }>("client/team/screen.tsx", ["TeamProjectGate"], {
    react,
    modules: {
      "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string) => key }), useHosts: () => [{ serverId: scope.hostId, label: "Phone host", status: "offline" }], useProjects: () => [] },
      "./strings": { teamText: {} }, "./settings": {},
    },
  });
  const view = mount(mod.TeamProjectGate, { scope, props: { params: {} }, p: palette });
  assert.notEqual(typeName(view.tree()), "TeamProjectScreen");
  assert.match(textOf(view.tree()) + JSON.stringify(view.tree()), /hostOffline/);
});

/** Opens "create team" screens the way Paseo does: each set of params is a URL, a new or rebuilt
 * screen mounts from it, and a change of the project screen's key replaces what is mounted. */
function createScreens() {
  let records: TeamRecord[] = [];
  const stored = new Map<string, string>();
  const sessionStorage = { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => { stored.set(key, value); } };
  const kept = new Map<string, string>();
  const localStorage = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value); } };
  const load = () => {
    const runtime = createReact({ runEffects: true });
    const mod = loadClient<ScreenModule & { TeamProjectScreen(props: unknown): unknown }>("client/team/screen.tsx", ["TeamProjectScreen"], {
      react: runtime.react, globals: { sessionStorage, localStorage },
      modules: {
        "@getpaseo/plugin/client": {
          useTranslation: () => ({ t: (key: string) => key }),
          useProject: () => ({ displayName: "Fixture", rootPath: "/fixture" }),
          useRpc: () => async () => { throw Error("Unexpected action"); },
          useWorkspaces: () => [], useSettings: () => ({ status: "ready", values: {} }),
        },
        "../../shared/team/model": { DEFAULT_TEAM_LIMITS, TeamIdSchema: { safeParse: () => ({ success: true }) } },
        "../theme": { palette: () => palette }, "./form": form, "./status": status, "./management-logic": managementLogic,
        // A host with no Atrium of its own, whose teams this installation runs.
        "./host-routes": { useManagedTeamHost: (hostId: string) => hostId === "host-2" },
        "./use-team-records": { useTeamRecords: () => ({ records, status: "ready", stream: "live", applyRecord: (team: TeamRecord) => { records = [...records.filter(item => item.id !== team.id), team]; } }) },
      },
    });
    return { mod, mount: runtime.mount };
  };
  let bundle = load();
  const gateOf = (params: Record<string, string>) => {
    const screen = bundle.mount(bundle.mod.TeamScreen, { host: { id: "host-1" }, theme: { colors: {} }, params } as unknown as Parameters<ScreenModule["TeamScreen"]>[0]);
    return findAll(screen.tree(), el => typeName(el) === "TeamProjectGate")[0] as unknown as { props: { scope: typeof scope } };
  };
  return {
    /** What tells React to replace the mounted screen when an open one gets new params. The test JSX runtime drops keys, and the key is the scope. */
    identity: (params: Record<string, string>) => JSON.stringify(gateOf(params).props.scope),
    open(params: Record<string, string>) {
      const { scope: opened } = gateOf(params).props;
      const screen = bundle.mount(bundle.mod.TeamProjectScreen, { scope: opened, props: { params }, p: palette, projectRef: {} });
      const editor = () => findAll(screen.tree(), el => typeName(el) === "TeamEditor")[0]!.props;
      return {
        shown: (): string | null => editor().record?.id ?? null,
        reserved: (): string => editor().draftId,
        origin: (): string | undefined => editor().scope.originAgentId,
        /** The editor's own create answered: it reports the draft it made under its reserved ID. */
        create(): string {
          const { draftId, onRecord } = editor();
          onRecord(draft(draftId, opened.hostId, opened.projectId, null));
          return draftId;
        },
      };
    },
    /** The app or the plugin reloaded: only the browser's storage is left. */
    reload() { bundle = load(); },
    records: () => records,
  };
}

/** The params each press of "create team" sends, through the real screen registration. */
function pressCreate(open: () => void): Record<string, string> {
  const received: Record<string, string>[] = [];
  const { registerTeam } = loadClient<typeof import("../client/team/index.tsx")>("client/team/index.tsx", [], {
    modules: { "./open-bus": openBus, "./panel-bus": panelBus, "./strings": { teamText: { message: (key: string) => key } }, "../keyboard": { avoidKeyboard: (component: unknown) => component } },
  });
  const none = () => () => {};
  const cleanup = registerTeam({ addScreen: none, addWorkspacePanel: none, addAgentPanel: none, addSidebarHeaderItem: none,
    openScreen: (value: { params: Record<string, string> }) => { received.push(plain(value.params)); } } as unknown as Parameters<typeof registerTeam>[0]);
  try { open(); } finally { cleanup(); }
  assert.equal(received.length, 1);
  return received[0]!;
}

for (const [name, open] of [
  ["project menu", () => openBus.openTeamScreen("host-1", "project-1")],
  ["session menu", () => openBus.openTeamScreen("host-1", "project-1", undefined, undefined, undefined, "origin-agent")],
  ["managed host", () => openBus.openTeamScreen("host-2", "project-1")],
] as const) {
  test(`create team opens an empty form while drafts exist, and each screen finds its own again: ${name}`, () => {
    const app = createScreens();
    const firstParams = pressCreate(open);
    const first = app.open(firstParams);
    assert.equal(first.shown(), null);
    const firstDraft = first.create();
    assert.equal(first.shown(), firstDraft);

    // Pressed again: another screen, or new params for the open one. Either way it starts empty,
    // with an ID of its own so a create cannot be answered with the first draft.
    const secondParams = pressCreate(open);
    const replaced = app.identity(secondParams) !== app.identity(firstParams);
    const second = app.open(secondParams);
    assert.equal(second.shown(), null, "a second press shows an empty form, not the first draft");
    assert.ok(replaced, "an open screen that only gets new params is replaced");
    assert.notEqual(second.reserved(), firstDraft);
    assert.equal(second.origin(), name === "session menu" ? "origin-agent" : undefined);
    const secondDraft = second.create();
    assert.notEqual(secondDraft, firstDraft);

    // Rebuilt from the same params after a reconnect, or after a reload: each its own draft.
    for (const rebuild of [() => {}, app.reload]) {
      rebuild();
      assert.equal(app.open(firstParams).shown(), firstDraft);
      assert.equal(app.open(secondParams).shown(), secondDraft);
      assert.equal(app.open(pressCreate(open)).shown(), null);
    }
    assert.deepEqual(app.records().map(team => [team.id, team.status]), [[firstDraft, "draft"], [secondDraft, "draft"]]);
    // The list and the sidebar open a draft by its team ID.
    const { hostId, projectId } = firstParams as { hostId: string; projectId: string };
    assert.equal(app.open({ hostId, projectId, teamId: firstDraft }).shown(), firstDraft);
  });
}

test("a workspace tab, which has no request, still shows the draft it made", () => {
  const app = createScreens();
  const params = { hostId: "host-1", projectId: "project-1", workspaceId: "workspace-1" };
  const made = app.open(params).create();
  assert.equal(app.open(params).shown(), made);
  app.reload();
  assert.equal(app.open(params).shown(), made);
  assert.equal(app.open(pressCreate(() => openBus.openTeamScreen("host-1", "project-1"))).shown(), null);
});

test("asking for changes focuses the request field and keeps Send in view while the keyboard opens", () => {
  const h = setup(planned());
  const content = () => h.el("KeyboardScrollView", () => true)!;
  const request = () => h.el("TeamRefinement", () => true)!;
  const scrolls: unknown[] = [];
  content().ref.current = { scrollToEnd: (options: unknown) => scrolls.push(plain(options)) };
  let focused = false, focusCalls = 0;
  const open = () => {
    h.action("creationRefine").onPress();
    request().inputRef.current = { focus: () => { focused = true; focusCalls++; }, isFocused: () => focused };
    request().onLayout();
  };
  open();
  assert.equal(focusCalls, 1);
  assert.deepEqual(scrolls, [{ animated: true }]);
  // The keyboard takes its room: the form's end (field and Send) is brought back into view at once.
  content().onLayout();
  assert.deepEqual(scrolls, [{ animated: true }, { animated: false }]);
  // Once the user types, nothing moves the page for them.
  request().onMessageChange("A");
  content().onLayout();
  request().onLayout();
  assert.equal(scrolls.length, 2);
  // Closing and opening again works the same way; so does scrolling away by hand.
  request().onClose();
  open();
  assert.equal(focusCalls, 2);
  content().onScrollBeginDrag();
  content().onLayout();
  assert.equal(scrolls.length, 3);
  // Nor while another field has the focus.
  request().onClose();
  open();
  focused = false;
  content().onLayout();
  assert.equal(scrolls.length, 4);
});

/** The goal filled in and a planner chosen: everything but the question setting is ready. */
function goalForm(options: Parameters<typeof setup>[2] = {}) {
  const h = setup(null, false, options);
  h.field("goal").onChange("Implement a feature");
  h.el("TeamAiSelect", () => true)!.onChange(ai);
  const toggle = () => h.el("PlannerQuestionsSwitch", () => true)!;
  const notes = () => findAll(h.component.tree(), item => typeName(item) === "Note").map(item => textOf(item.props.children));
  return { ...h, toggle, notes };
}
const asking = { id: "round-1", askedAt: now, questions: [{ question: "Which?", options: [{ label: "A" }, { label: "B" }] }] };

test("questions first is on by default and sent only when turned off, which is remembered", async () => {
  const on = goalForm();
  assert.equal(on.toggle().value, true);
  on.action("saveDraft").onPress();
  await flush();
  assert.equal("plannerQuestions" in on.calls[0].input, false);
  const off = goalForm();
  off.toggle().onChange(false);
  assert.deepEqual(off.askFirstSaved, [false]);
  off.action("saveDraft").onPress();
  await flush();
  assert.equal(off.calls[0].input.plannerQuestions, "off");
  // The device's last choice is where a new team starts.
  assert.equal(goalForm({ askFirst: false }).toggle().value, false);
});

test("a host that cannot confirm the setting blocks an off choice visibly; one without it needs nothing sent", async () => {
  for (const planningStatus of ["loading", "error"]) {
    const h = goalForm({ planningStatus, askFirst: false });
    assert.equal(h.action("startPlanner").disabled, true);
    assert.equal(h.action("saveDraft").disabled, true);
    assert.ok(h.notes().includes("askFirstChecking"));
    h.toggle().onChange(true);
    assert.equal(h.action("startPlanner").disabled, false);
    assert.ok(!h.notes().includes("askFirstChecking"));
  }
  const old = goalForm({ planningStatus: "unsupported", askFirst: false });
  old.action("saveDraft").onPress();
  await flush();
  assert.equal("plannerQuestions" in old.calls[0].input, false);
});

test("a choice changed after a create whose answer was lost corrects the draft that was made", async () => {
  const h = goalForm();
  h.action("startPlanner").onPress();
  await flush();
  h.toggle().onChange(false);
  const made = { ...draft("stable-draft"), composition: form.buildTeamComposition({ ...form.blankTeamForm(), goal: "Implement a feature", plannerAi: ai })! };
  const corrected = { ...made, revision: 1 };
  h.setResult([{ status: "conflict", team: made }, { status: "saved", team: corrected }, { status: "saved", team: { ...corrected, revision: 2 } }]);
  h.action("startPlanner").onPress();
  await flush(); await flush();
  assert.deepEqual(h.calls.map(call => call.name), ["team.create", "team.create", "team.draft.save", "team.planner.start"]);
  assert.equal(h.calls[2].input.plannerQuestions, "off");
  assert.equal(h.calls[3].input.expectedRevision, 1);
});

test("a saved draft shows its own choice, saves a change, and an active team is never left unsaved by it", async () => {
  const h = setup({ ...draft(), planning: { questions: "off" } }, false, { askFirst: true });
  const toggle = () => h.el("PlannerQuestionsSwitch", () => true)!;
  assert.equal(toggle().value, false);
  assert.equal(h.action("saveDraft"), undefined);
  toggle().onChange(true);
  h.action("saveDraft").onPress();
  await flush();
  assert.equal(h.calls[0].input.plannerQuestions, "on");
  assert.equal(setup(draft(), false, { planningStatus: "error" }).el("PlannerQuestionsSwitch", () => true)!.disabled, true);

  const live = setup({ ...draft(), planning: { questions: "off" } });
  live.el("PlannerQuestionsSwitch", () => true)!.onChange(false);
  live.component.update({ ...live.props, record: { ...planned(), status: "active", leader: { ...planned().planner!, id: "lead", agentId: "lead-agent" } } });
  assert.equal(live.action("discardChanges"), undefined);
});

test("questions replace the planner status and the refinement; the reply goes to that round", async () => {
  const empty = planned({ ...draft(), composition: { ...composition, roles: [], leaderInstructions: "" } });
  const h = setup({ ...empty, planning: { rounds: [asking] } }, false, { navigation: {} });
  assert.ok(h.el("PlannerQuestionCard", () => true));
  assert.equal(h.el("View", props => props.testID === "team-planner-status"), undefined);
  assert.equal(h.action("creationRefine"), undefined);
  const actions = () => h.el("PlannerQuestionActions", () => true)!;
  h.setResult({ status: "error", code: "already-answered" });
  actions().onReply({ kind: "answer", answers: [{ choices: [0], text: "" }] });
  await flush();
  assert.equal(h.calls[0].name, "team.planner.answer");
  assert.deepEqual(h.calls[0].input, { hostId: "host-1", id: "team-1", roundId: "round-1", reply: { kind: "answer", answers: [{ choices: [0], text: "" }] } });
  assert.ok(findAll(h.component.tree(), item => typeName(item) === "Note").some(item => textOf(item.props.children) === "questionsAlreadyAnswered"));
  assert.equal(h.el("PlannerQuestionCard", () => true)!.failed, false);
  h.component.update({ ...h.props, record: { ...empty, planner: { ...empty.planner!, status: "failed" }, planning: { rounds: [asking] } } });
  assert.equal(h.el("PlannerQuestionCard", () => true)!.failed, true);
});

test("while the questions cannot be read the draft says so and offers no retry", () => {
  const empty = planned({ ...draft(), composition: { ...composition, roles: [], leaderInstructions: "" } });
  const h = setup({ ...empty, planningUnknown: true } as TeamRecord, false, { planningStatus: "error" });
  const card = h.el("View", props => props.testID === "team-planner-status")!;
  assert.match(textOf(card.children), /proposalChecking/);
  assert.equal(h.action("retry"), undefined);
});

test("while the host is away the questions stay, locked, with the answers typed so far", () => {
  const empty = planned({ ...draft(), composition: { ...composition, roles: [], leaderInstructions: "" } });
  const record = { ...empty, planning: { rounds: [{ ...asking, id: "round-away" }] } };
  const h = setup(record, false, { navigation: {} });
  const card = () => h.el("PlannerQuestionCard", () => true)!;
  const actions = () => h.el("PlannerQuestionActions", () => true)!;
  assert.equal(card().disabled, false);
  card().onChange(0, { choices: [1], text: "Because" });
  // What the editor gets while its screen waits for the host: locked, no navigation, feed unread.
  h.component.update({ ...h.props, record, disabled: true, navigation: undefined, planningStatus: "error" });
  assert.equal(card().disabled, true);
  assert.equal(actions().disabled, true);
  assert.deepEqual(plain(card().answers), [{ choices: [1], text: "Because" }]);
  actions().onReply({ kind: "skip" });
  assert.deepEqual(h.calls, []);
  h.component.update({ ...h.props, record });
  assert.equal(actions().disabled, false);
  assert.deepEqual(plain(actions().answers), [{ choices: [1], text: "Because" }]);
});

test("an open role covers the review on a narrow touch layout: the review stays mounted under it, and the bar only saves", () => {
  const over = { layout: "page", shown: { pane: "review", inline: [] } };
  const h = setup(planned(), true, { roleDetails: over });
  assert.equal(h.rolePages.at(-1), true, "the title and tabs above make way");
  const covered = () => findAll(h.component.tree(), el => el.props.testID === "team-creation-page")[0]!;
  const footer = () => findAll(h.component.tree(), el => el.props.testID === "team-creation-footer")[0];
  assert.ok(h.el("TeamRolePage", () => true));
  assert.equal(findAll(covered(), el => typeName(el) === "TeamProposalOverview").length, 1, "its scroll position and typed values stay");
  assert.equal(covered().props.importantForAccessibility, "no-hide-descendants");
  assert.equal(footer(), undefined, "nothing to save yet, and starting waits for the review");
  h.el("TeamRolePage", () => true)!.editor.onRolePatch("review", { instructions: "Changed" });
  assert.deepEqual(findAll(footer()!, el => typeName(el) === "Action").map(el => el.props.label), ["saveDraft", "discardChanges"]);
  assert.equal(h.el("TeamRolePage", () => true)!.editor.form.roles[0].instructions, "Changed");

  // The side pane and rows expanded in place leave the screen as it was.
  for (const layout of ["pane", "inline"]) {
    const plain = setup(planned(), true, { roleDetails: { ...over, layout } });
    assert.equal(plain.rolePages.at(-1), false);
    assert.equal(plain.el("TeamRolePage", () => true), undefined);
    assert.ok(plain.action("startTeam"));
  }
});

test("a running team's title and tabs leave the screen while a role is open, and come back after", () => {
  const { react, mount } = createReact();
  const record = { ...draft(), status: "active" as const };
  const mod = loadClient<{ TeamProjectScreen(props: unknown): unknown }>("client/team/screen.tsx", ["TeamProjectScreen"], {
    react, modules: {
      "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string) => key }), useProject: () => ({ displayName: "Fixture", rootPath: "/fixture" }),
        useRpc: () => async () => ({}), useWorkspaces: () => [{ key: "Main", items: [workspace.ref] }], useSettings: () => ({ status: "ready", values: {} }) },
      "@getpaseo/plugin/client/ui": { Modal: Object.assign("Modal", { Content: "ModalContent" }) },
      "./form": form, "./status": status, "./management-logic": managementLogic,
      "./use-team-records": { useTeamRecords: () => ({ records: [record], status: "ready", applyRecord() {} }) },
      "./management-panel": { TeamManagementView: "TeamManagementView" },
    },
  });
  const screen = mount(mod.TeamProjectScreen, { scope: { ...scope, teamId: record.id }, props: { params: { view: "configuration" } }, p: palette, projectRef: {} });
  const tabs = () => findAll(screen.tree(), el => el.props.accessibilityRole === "tab").length;
  const editor = () => findAll(screen.tree(), el => typeName(el) === "TeamEditor")[0]!.props;
  assert.equal(tabs(), 2);
  editor().onRolePage(true);
  assert.equal(tabs(), 0);
  editor().onRolePage(false);
  assert.equal(tabs(), 2);
});
