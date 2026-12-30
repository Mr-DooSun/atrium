import assert from "node:assert/strict";
import * as proposalLogic from "../client/team/proposal-logic.ts";
import { test } from "node:test";
import { createTeamDraft } from "../shared/team/lifecycle.ts";
import { DEFAULT_TEAM_LIMITS, roleStaffing, roleSubwork, teamMemberCounts, type TeamRecord, type TeamMember, type TeamSession } from "../shared/team/model.ts";
import * as operations from "../shared/team/operations-rpc.ts";
import * as rpc from "../shared/team/rpc.ts";
import * as logic from "../client/team/management-logic.ts";
import * as teamView from "../shared/team/view.ts";
import * as graph from "../client/team/dashboard-logic.ts";
import * as status from "../client/team/status.ts";
import * as form from "../client/team/form.ts";
import * as panelBus from "../client/team/panel-bus.ts";
import * as openBus from "../client/team/open-bus.ts";
import { createReact, findAll, loadClient, plain, typeName } from "./helpers/client-sandbox.ts";
import type { Palette } from "../client/theme.ts";

const ai = { providerId: "profile", modelId: "model", thinkingOptionId: null, modeId: null };
const now = "2026-12-09T00:00:00.000Z";
const role = { id: "review", name: "Reviewer", instructions: "Review the change", ai, permissions: { canDelegate: false, canCreateWorktree: false } };
const session = (id: string, workspaceId = "workspace-a"): TeamSession => ({
  id, workspaceId, agentId: "agent-" + id, status: "idle", ai, createdAt: now,
});
const member = (id = "member"): TeamMember => ({
  ...session(id, "workspace-b"), roleId: role.id, task: "Review application changes", parentMemberId: null,
});
function team(id = "team-a", hostId = "host-a"): TeamRecord {
  return { ...createTeamDraft({
    id, hostId, workspaceId: "workspace-a", projectId: "project-a", createdAt: now,
    composition: { name: "Same name", goal: "Build an application", plannerAi: ai, leaderAi: ai, leaderInstructions: "Coordinate review", limits: { ...DEFAULT_TEAM_LIMITS }, roles: [role] },
  }), status: "active", leader: session("lead-" + id), members: [member("member-" + id)] };
}
const queued = (): TeamMember => ({ ...member("queued"), status: "queued", agentId: null, workspaceId: null });
const p: Palette = {
  foreground: "#fff", background: "#111", muted: "#888", idle: "#777", guide: "#555", hover: "#222", panel: "#1a1a1a", pressed: "#333",
  selected: "#444", running: "#0af", warning: "#fa0", danger: "#f00", success: "#0f0", worktrees: [], projects: [],
};
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

test("management identity requires the exact host, real workspace and agent session; shared names and workspaces won't create membership", () => {
  const first = team();
  const second = team("team-b");
  const foreign = team("team-a", "host-b");
  const list = [first, second, foreign];
  assert.equal(logic.findManagementTeam(list, "host-a", "workspace-a", "agent-lead-team-a"), first);
  assert.equal(logic.findManagementTeam(list, "host-a", "workspace-a", "agent-lead-team-b"), second);
  assert.equal(logic.findManagementTeam(list, "host-b", "workspace-a", "agent-lead-team-a"), foreign);
  assert.equal(logic.findManagementTeam(list, "host-a", "workspace-a", "agent-member-team-a"), null);
  assert.equal(logic.findManagementTeam(list, "host-a", "workspace-b", "agent-member-team-a"), first);
  assert.equal(logic.findManagementTeam(list, "host-a", "workspace-a", "ordinary-agent"), null);
  assert.equal(logic.findManagementTeam([first, { ...second, leader: first.leader }], "host-a", "workspace-a", "agent-lead-team-a"), null);
});

test("team and session action availability distinguishes queueing, closing, completed and terminal sessions", () => {
  const active = team();
  assert.deepEqual(logic.teamControlAvailability(active), { pause: true, resume: false, replace: true, close: true, edit: true });
  const paused = { ...active, status: "paused" as const };
  assert.equal(logic.teamControlAvailability(paused).resume, true);
  assert.equal(logic.teamControlAvailability(paused).pause, false);
  assert.equal(logic.teamControlAvailability({ ...paused, leader: { ...paused.leader!, status: "missing" } }).resume, false);
  // A reported team goes back to work by a message to its lead or an approved change: no resume.
  assert.equal(logic.teamControlAvailability({ ...active, status: "completion-pending" }).edit, true);
  assert.equal(logic.teamControlAvailability({ ...active, status: "completion-pending" }).resume, false);
  assert.equal(logic.sessionControlAvailability({ ...active, status: "completion-pending" }, { kind: "leader", session: active.leader! }).send, true);
  assert.equal(logic.teamControlAvailability({ ...active, status: "completion-pending", leader: { ...active.leader!, status: "running" } }).close, false);
  assert.equal(logic.teamControlAvailability({ ...active, status: "closing" }).close, true);
  assert.deepEqual(logic.teamControlAvailability({ ...active, status: "closed" }), { pause: false, resume: false, replace: false, close: false, edit: false });

  const queuedEntry: logic.TeamSessionEntry = { kind: "member", session: queued() };
  assert.equal(logic.sessionControlAvailability(active, queuedEntry).cancelQueued, true);
  assert.equal(logic.sessionControlAvailability(active, queuedEntry).send, false);
  assert.equal(logic.sessionControlAvailability(active, queuedEntry).retry, true);
  const entry: logic.TeamSessionEntry = { kind: "member", session: member() };
  assert.equal(logic.sessionControlAvailability(active, entry).send, true);
  assert.equal(logic.sessionControlAvailability(paused, entry).send, false);
  const archived: logic.TeamSessionEntry = { kind: "member", session: { ...entry.session, status: "archived" } };
  assert.deepEqual(logic.sessionControlAvailability(active, archived), { open: false, send: false, stop: false, archive: false, cancelQueued: false, retry: false });
  // The cleanup branch adds this terminal state to the schema when merged.
  const removed = { kind: "member", session: { ...entry.session, status: "removed" } } as unknown as logic.TeamSessionEntry;
  assert.deepEqual(logic.sessionControlAvailability(active, removed), { open: false, send: false, stop: false, archive: false, cancelQueued: false, retry: false });
  assert.equal(status.TEAM_SESSION_STATUS.removed, "sessionRemoved");
  assert.equal(logic.sessionControlAvailability(active, { kind: "leader", session: active.leader! }).archive, false);
  assert.equal(logic.sessionControlAvailability(active, { kind: "previous-leader", session: session("old") }).send, false);
});

test("opening the separate panel verifies RPC host and exact membership, and ignores stale requests/cleanup", async () => {
  const calls: unknown[] = [];
  const pending: { resolve(value: rpc.TeamListResult): void }[] = [];
  const { registerTeam } = loadClient<typeof import("../client/team/index.tsx")>("client/team/index.tsx", [], {
    modules: {
      "./open-bus": openBus, "./panel-bus": panelBus, "./screen": { TeamScreen: () => null, TeamWorkspacePanel: () => null },
      "./directory": { TeamDirectoryScreen: () => null },
      "./management-panel": { TeamManagementPanel: () => null },
      "./strings": { teamText: { message: (key: string) => key } },
      "../keyboard": { avoidKeyboard: (component: unknown) => component },
      "../dev-label": { devLabel: undefined },
      "../../shared/team/rpc": rpc, "./management-logic": logic,
    },
  });
  const cleanup = registerTeam({
    addScreen: () => () => undefined,
    addSidebarHeaderItem: (item: { id: string; title: string; Component: unknown }) => { assert.equal(item.id, "agent-team"); assert.equal(item.title, "agentTeam"); assert.equal(typeof item.Component, "function"); return () => undefined; },
    addWorkspacePanel: (panel: { id: string; locations: readonly string[]; title: string; Component: unknown }) => { assert.equal(panel.id, "agent-team"); assert.deepEqual(plain(panel.locations), ["workspace"]); assert.equal(panel.title, "agentTeam"); assert.equal(typeof panel.Component, "function"); return () => undefined; },
    addAgentPanel: (panel: { id: string }) => { assert.equal(panel.id, "team-management"); return () => undefined; },
    rpc: (_contract: unknown, input: unknown) => {
      calls.push(plain(input));
      return new Promise<rpc.TeamListResult>((resolve) => pending.push({ resolve }));
    },
    openPanel: (id: string, options: unknown) => calls.push([id, plain(options)]),
    openScreen: (value: unknown) => calls.push({ screen: plain(value) }),
  } as unknown as Parameters<typeof registerTeam>[0]);
  const ready = (hostId = "host-a") => ({ status: "ready" as const, collection: { version: 2 as const, hostId, teams: [team("team-a", hostId)] } });
  panelBus.openTeamPanel("host-a", "workspace-a", "agent-lead-team-a");
  pending[0].resolve(ready("host-b"));
  await flush();
  assert.equal(calls.length, 1);

  panelBus.openTeamPanel("host-a", "workspace-a", "ordinary-agent");
  pending[1].resolve(ready());
  await flush();
  assert.equal(calls.length, 2);

  panelBus.openTeamPanel("host-a", "workspace-a", "agent-lead-team-a");
  panelBus.openTeamPanel("host-a", "workspace-b", "agent-member-team-a");
  pending[2].resolve(ready());
  pending[3].resolve(ready());
  await flush();
  assert.deepEqual(calls.at(-1), ["team-management", { workspaceId: "workspace-b", agentId: "agent-member-team-a", location: "workspace" }]);
  assert.equal(calls.filter(Array.isArray).length, 1);

  panelBus.openTeamPanel("host-a", "workspace-a", "missing-agent", { projectId: "project-a", workspaceId: "workspace-a", teamId: "team-a" });
  pending[4].resolve(ready());
  await flush();
  assert.deepEqual(calls.at(-1), { screen: { screenId: "team-create", params: { hostId: "host-a", projectId: "project-a", teamId: "team-a", workspaceId: "workspace-a" } } });

  panelBus.openTeamPanel("host-a", "workspace-a", "agent-lead-team-a");
  cleanup();
  pending[5].resolve(ready());
  await flush();
  panelBus.openTeamPanel("host-a", "workspace-a", "agent-lead-team-a");
  assert.equal(calls.filter(Array.isArray).length, 1);
  assert.equal(pending.length, 6);
});

type ManagementModule = typeof import("../client/team/management-panel.tsx") & {
  SessionCard: (props: any) => unknown;
  ActualWorkspace: (props: any) => unknown;
  TeamPanelBody: (props: any) => unknown;
};
function setup(teamData = team()) {
  const { react, mount } = createReact();
  let response: unknown = { status: "error", code: "sdk-failed" };
  const calls: { name: string; input: any }[] = [];
  const saved: TeamRecord[] = [];
  const opened: unknown[] = [];
  const mod = loadClient<ManagementModule>("client/team/management-panel.tsx", ["SessionCard", "ActualWorkspace", "TeamPanelBody"], {
    react,
    modules: {
      "@getpaseo/plugin/client": {
        useTranslation: () => ({ t: (key: string, values?: object) => values ? key + JSON.stringify(values) : key }),
        useRpc: (contract: { name: string }) => async (input: unknown) => { calls.push({ name: contract.name, input: plain(input) }); return response; },
        useWorkspaces: ({ where }: { where: (snapshot: unknown) => boolean }) => where({ ref: { hostId: "host-a" }, id: "workspace-b", projectId: "project-a" }) ? [{ kind: "workspace", id: "workspace-b", key: "workspace-key", hostId: "host-a" }] : [],
        useWorkspace: (ref: { id?: string; hostId?: string } | string) => typeof ref === "object" && ref.id === "workspace-b" ? { id: "workspace-b", hostId: "host-a", projectId: "project-a", name: "Actual member workspace", branch: "feature/review" } : null,
      },
      "@getpaseo/plugin/client/ui": { Modal: Object.assign("Modal", { Content: "ModalContent" }), SettingsCard: "SettingsCard", SettingsSection: "SettingsSection", ScrollView: "ScrollView" },
      "../../shared/team/operations-rpc": operations,
      "../../shared/team/model": { roleStaffing, roleSubwork, teamMemberCounts },
      "../../shared/team/view": teamView,
      "../theme": { palette: () => p }, "./form": form, "./management-logic": logic, "./status": status,
      "./dashboard-logic": graph, "./dashboard": { TeamMap: "TeamMap", SessionStatus: "SessionStatus", SessionAi: "SessionAi" }, "./proposal-logic": proposalLogic,
      "./open-bus": openBus, "./strings": {}, "./use-team-subagents": { useTeamSubagents: () => ({ feed: null, subagents: () => null }) }, "./use-team-records": { useTeamRecords: () => ({ status: "ready", records: [teamData], stream: "live", applyRecord() {}, refresh() {} }) },
    },
  });
  const props = { team: teamData, p, navigation: { openAgent: (value: unknown) => opened.push(plain(value)), openWorkspace() {} }, onRecord: (value: TeamRecord) => saved.push(value) };
  const view = mount(mod.TeamManagementView, props);
  const actions = (label: string) => findAll(view.tree(), (el) => typeName(el) === "Action" && el.props.label === label);
  const action = (label: string) => actions(label)[0]!.props;
  const confirm = (label: string) => actions(label).at(-1)!.props;
  const map = () => findAll(view.tree(), (el) => typeName(el) === "TeamMap")[0]!.props;
  const disclosure = (label: string) => findAll(view.tree(), el => typeName(el) === "Disclosure" && el.props.label === label)[0]!.props;
  // Team actions other than the primary one live in the ⋯ menu (standards §3).
  const menu = () => (findAll(view.tree(), el => typeName(el) === "ActionMenu" && el.props.label === "teamActions")[0]!.props.items as any[]).filter(Boolean);
  const menuItem = (label: string) => menu().find(entry => entry.label === label)!;
  return { mod, mount, props, view, actions, action, confirm, calls, saved, opened, map, disclosure, menu, menuItem, setResponse: (next: unknown) => { response = next; } };
}

test("team controls use the exact record revision, and completion requires explicit current approval", async () => {
  const active = team();
  const h = setup(active);
  assert.equal(h.actions("pauseTeam").length, 0);
  h.menuItem("pauseTeam").onPress();
  await flush();
  assert.deepEqual(h.calls[0], { name: "team.command", input: { hostId: active.hostId, id: active.id, expectedRevision: 0, command: "pause" } });
  h.view.update({ ...h.props, team: { ...active, status: "paused", revision: 1 } });
  h.action("resumeTeam").onPress();
  await flush();
  assert.equal(h.calls[1].input.expectedRevision, 1);
  assert.equal(h.calls[1].input.command, "resume");

  const completed: TeamRecord = { ...active, status: "completion-pending", completionReport: "Reviewed and ready", revision: 2 };
  h.view.update({ ...h.props, team: completed });
  h.action("confirmCompletion").onPress();
  assert.equal(h.calls.length, 2);
  h.view.update({ ...h.props, team: { ...completed, revision: 3 } });
  assert.equal(h.confirm("confirmCompletion").disabled, true);
  h.confirm("confirmCompletion").onPress();
  await flush();
  assert.equal(h.calls.length, 2);
  h.action("confirmCompletion").onPress();
  h.confirm("confirmCompletion").onPress();
  await flush();
  assert.deepEqual(h.calls[2], { name: "team.command", input: { hostId: active.hostId, id: active.id, expectedRevision: 3, command: "close" } });
  h.view.update({ ...h.props, team: { ...completed, status: "closing", revision: 4 } });
  h.action("retryClosing").onPress();
  await flush();
  assert.equal(h.calls[3].input.expectedRevision, 4);
  assert.equal(h.calls[3].input.command, "close");
});

test("replacement and abort are separate explicit confirmations; a queued cancel targets its exact session ID", async () => {
  const active = { ...team(), members: [queued()] };
  const h = setup(active);
  assert.equal(h.actions("replaceLeader").length, 0);
  // Abort is the menu's one dangerous entry.
  assert.equal(h.menu().filter(entry => entry.danger).map(entry => entry.label).join(), "abortTeam");
  h.menuItem("replaceLeader").onPress();
  assert.equal(h.calls.length, 0);
  h.confirm("replaceLeader").onPress();
  await flush();
  assert.equal(h.calls[0].input.command, "replace-leader");

  h.map().onSelect({ kind: "session", id: "queued" });
  const card = findAll(h.view.tree(), (el) => typeName(el) === "SessionCard" && el.props.entry.session.id === "queued")[0]!;
  card.props.onArchive(card.props.entry);
  h.confirm("cancelQueued").onPress();
  await flush();
  assert.deepEqual(h.calls[1], { name: "team.session.command", input: { hostId: active.hostId, id: active.id, expectedRevision: active.revision, sessionId: "queued", command: "archive" } });

  h.menuItem("abortTeam").onPress();
  assert.equal(h.calls.length, 2);
  h.confirm("abortTeam").onPress();
  await flush();
  assert.equal(h.calls[2].input.command, "close");
});

test("individual session messaging preserves its retry ID and native navigation uses the selected host", async () => {
  const active = team();
  const h = setup(active);
  const cardEntry: logic.TeamSessionEntry = { kind: "member", session: active.members[0] };
  // A separate hook runtime mounts the card with the run action that delegates to the fake RPC.
  const card = h.mount(h.mod.SessionCard, {
    team: active, entry: cardEntry, p, navigation: h.props.navigation, disabled: false,
    run: async (action: () => Promise<unknown>) => { await action(); }, onArchive() {},
  });
  const action = (label: string) => findAll(card.tree(), (el) => typeName(el) === "Action" && el.props.label === label)[0]!.props;
  assert.equal(findAll(card.tree(), (el) => typeName(el) === "ActualWorkspace").length, 0);
  assert.equal(findAll(card.tree(), (el) => typeName(el) === "Field").length, 1);
  const message = findAll(card.tree(), (el) => typeName(el) === "Field" && el.props.label === "sessionMessage")[0]!;
  action("openConversation").onPress();
  assert.deepEqual(h.opened, [{ agentId: cardEntry.session.agentId, serverId: active.hostId }]);
  message.props.onChange("Please review the local diff.");
  action("sendMessage").onPress();
  await flush();
  action("sendMessage").onPress();
  await flush();
  assert.equal(h.calls[0].name, "team.message.send");
  assert.deepEqual(h.calls[0], h.calls[1]);
  assert.equal(h.calls[0].input.sessionId, cardEntry.session.id);
  const next = findAll(card.tree(), (el) => typeName(el) === "Field" && el.props.label === "sessionMessage")[0]!;
  next.props.onChange("Review again.");
  action("sendMessage").onPress();
  await flush();
  assert.notEqual(h.calls[0].input.messageId, h.calls[2].input.messageId);
});

test("workspace presentation uses the actual member workspace/branch and ordinary sessions render no team controls", () => {
  const active = team();
  const h = setup(active);
  const details = h.mount(h.mod.ActualWorkspace, { team: active, workspaceId: "workspace-b", p });
  assert.deepEqual(plain(findAll(details.tree(), (el) => typeName(el) === "Detail").map((el) => [el.props.label, el.props.value])), [
    ["workspace", "Actual member workspace"], ["branch", "feature/review"],
  ]);
  const panel = h.mount(h.mod.TeamPanelBody, { props: { host: { id: active.hostId }, workspaceId: "workspace-a", params: { agentId: "ordinary-agent" }, theme: { colors: {} } } });
  assert.equal(findAll(panel.tree(), (el) => typeName(el) === "TeamManagementView").length, 0);
  assert.equal(findAll(panel.tree(), (el) => typeName(el) === "Note")[0]!.props.children, "noTeamForSession");
});

test("closing progress reads scoped diagnostics and only retries transient failures a bounded number of times", async () => {
  const active = team();
  const closing: TeamRecord = { ...active, status: "closing", leader: { ...active.leader!, status: "archived" } };
  const { react, mount } = createReact({ runEffects: true });
  const calls: string[] = [];
  const timers = new Map<number, () => Promise<void>>();
  let sequence = 0;
  let issues: operations.TeamClosureIssue[] = [{ sessionId: closing.members[0].id, reason: "lookup" }];
  const mod = loadClient<{ TeamClosureProgress: (props: any) => unknown }>("client/team/management-panel.tsx", ["TeamClosureProgress"], {
    react,
    globals: {
      setTimeout: (fn: () => Promise<void>) => { const id = ++sequence; timers.set(id, fn); return id; },
      clearTimeout: (id: number) => timers.delete(id),
    },
    modules: {
      "@getpaseo/plugin/client": {
        useTranslation: () => ({ t: (key: string, values?: object) => values ? key + JSON.stringify(values) : key }),
        useRpc: (contract: { name: string }) => async (input: unknown) => {
          calls.push(contract.name);
          assert.deepEqual(plain(input), { hostId: closing.hostId, id: closing.id });
          return contract.name === "team.closure.inspect"
            ? { status: "ready", hostId: closing.hostId, id: closing.id, revision: closing.revision, issues }
            : { status: "saved", team: closing };
        },
      },
      "../../shared/team/operations-rpc": operations,
      "./management-logic": logic,
      "./strings": {},
    },
  });
  const props = { team: closing, p, disabled: false, onRecord: () => {} };
  const view = mount(mod.TeamClosureProgress, props);
  await flush();
  const notes = () => findAll(view.tree(), el => typeName(el) === "Note").map(el => el.props.children);
  assert.ok(notes().some(value => value === 'closingProgress{"done":1,"total":2}'));
  assert.ok(notes().some(value => value === closing.members[0].id + ": closingLookup"));
  assert.equal(timers.size, 1);
  for (let i = 0; i < 3; i++) {
    const [id, fn] = [...timers][0];
    timers.delete(id);
    await fn();
  }
  assert.equal(calls.filter(name => name === "team.refresh").length, 3);
  assert.equal(timers.size, 0);
  issues = [{ sessionId: closing.members[0].id, reason: "ownership" }];
  view.update({ ...props, disabled: true });
  view.update(props);
  await flush();
  assert.ok(notes().some(value => value === closing.members[0].id + ": closingOwnership"));
  assert.equal(timers.size, 0);
});

test("operating overview distinguishes unassigned roles from real sessions and hides technical configuration initially", () => {
  const active = team();
  active.composition.roles.push({ ...role, id: "design", name: "UX designer", staffing: "single" });
  const h = setup(active);
  const first = h.view.tree();
  assert.equal(findAll(first, el => typeName(el) === "SessionCard").length, 0);
  assert.deepEqual(h.map().model.nodes.map((node: graph.GraphNode) => node.id), [active.leader!.id, active.members[0].id]);
  assert.deepEqual(h.map().model.waiting.map((item: typeof role) => item.id), ["design"]);
  assert.equal(findAll(first, el => typeName(el) === "TeamConfigurationSummary").length, 0);
  h.map().onSelect({ kind: "role", id: "design" });
  assert.equal(findAll(h.view.tree(), el => typeName(el) === "Note" && el.props.children === "waitingRole").length, 1);
  // The role's staffing is shown with its other approved settings.
  assert.equal(findAll(h.view.tree(), el => typeName(el) === "Detail" && el.props.label === "staffing")[0]?.props.value, "staffingSingle");
  assert.equal(findAll(h.view.tree(), el => typeName(el) === "SessionCard").length, 0);
  // A role group card opens a role that already has sessions: its settings, without "not started".
  h.map().onSelect({ kind: "role", id: active.members[0].roleId });
  assert.equal(findAll(h.view.tree(), el => typeName(el) === "Note" && el.props.children === "waitingRole").length, 0);
  assert.equal(findAll(h.view.tree(), el => typeName(el) === "Detail" && el.props.label === "staffing")[0]?.props.value, "staffingPool");
  h.map().onSelect({ kind: "session", id: active.members[0].id });
  assert.equal(findAll(h.view.tree(), el => typeName(el) === "SessionCard")[0]!.props.entry.session.id, active.members[0].id);
  h.disclosure("teamConfiguration").onPress();
  assert.equal(findAll(h.view.tree(), el => typeName(el) === "TeamConfigurationSummary").length, 1);
  h.disclosure("teamConfiguration").onPress();
  assert.equal(findAll(h.view.tree(), el => typeName(el) === "TeamConfigurationSummary").length, 0);
});

test("archived planner history is folded outside the live delegation map", () => {
  const active = { ...team(), planner: { ...session("planner"), status: "archived" as const } };
  const h = setup(active);
  assert.equal(h.map().model.nodes.length, 2);
  assert.equal(h.map().model.history.length, 1);
  assert.equal(h.map().model.statusEntries.length, 2);
  const history = () => h.disclosure("sessionHistory (1)");
  assert.equal(history().expanded, false);
  history().onPress();
  assert.equal(history().expanded, true);
  const row = findAll(h.view.tree(), el => typeName(el) === "Pressable" && el.props.accessibilityLabel === "planner · sessionArchived")[0]!;
  row.props.onPress();
  assert.equal(findAll(h.view.tree(), el => typeName(el) === "SessionCard")[0]!.props.entry.session.id, "planner");
  history().onPress();
  assert.equal(history().expanded, false);
});

test("a single selected session opens its inspector; destructive actions are absent from the graph itself", () => {
  const active = team();
  const h = setup(active);
  assert.equal(h.actions("archiveSession").length, 0);
  h.map().onSelect({ kind: "session", id: active.members[0].id });
  const selected = findAll(h.view.tree(), el => typeName(el) === "SessionCard")[0]!;
  const card = h.mount(h.mod.SessionCard, selected.props);
  assert.equal(findAll(card.tree(), el => typeName(el) === "Action" && el.props.label === "archiveSession").length, 0);
  const details = findAll(card.tree(), el => typeName(el) === "Disclosure" && el.props.label === "directoryDetails")[0]!;
  details.props.onPress();
  assert.equal(findAll(card.tree(), el => typeName(el) === "Action" && el.props.label === "archiveSession").length, 1);
});

test("the header is one status line with no number cards, and a wide layout shows the inspector beside the map", () => {
  const active = team();
  const h = setup(active);
  const tree = () => h.view.tree();
  // No big number cards; the counts are in the status line's accessible text.
  assert.equal(findAll(tree(), el => el.props.accessibilityLabel === "executionState").length, 0);
  assert.ok(findAll(tree(), el => String(el.props.accessibilityLabel ?? "").startsWith("executionState · ")).length === 1);
  h.map().onSelect({ kind: "session", id: active.members[0].id });
  // The sheet is titled with what it shows: the session's role.
  const modalOpen = () => findAll(tree(), el => el.props.title === role.name && "open" in el.props)[0]!.props.open;
  assert.equal(modalOpen(), true);
  assert.equal(findAll(tree(), el => el.props.testID === "team-session-inspector").length, 0);
  tree().props.onLayout({ nativeEvent: { layout: { width: 959 } } });
  assert.equal(modalOpen(), true);
  // At 960px the same card moves into a side panel and the modal closes.
  tree().props.onLayout({ nativeEvent: { layout: { width: 960 } } });
  assert.equal(modalOpen(), false);
  const panel = findAll(tree(), el => el.props.testID === "team-session-inspector")[0]!;
  assert.equal(findAll(panel, el => typeName(el) === "SessionCard").length, 1);
  findAll(panel, el => el.props.accessibilityLabel === "closeDetails")[0]!.props.onPress();
  assert.equal(findAll(tree(), el => el.props.testID === "team-session-inspector").length, 0);
});

test("wide details share the map row above background work and history, keeping the map's arrangement and selection", () => {
  const active = team();
  active.members = [active.members[0]!, { ...active.members[0]!, id: "member-2", agentId: "agent-member-2", task: "Second review" }];
  const h = setup(active);
  const tree = () => h.view.tree();
  tree().props.onLayout({ nativeEvent: { layout: { width: 1200 } } });
  // Closed: the map picks its arrangement as if the panel were open; nothing is marked.
  assert.equal(h.map().modeReserve, graph.DETAILS_PANEL_WIDTH + graph.DETAILS_PANEL_GAP);
  assert.equal(h.map().selected, null);
  h.map().onSelect({ kind: "role", id: role.id });
  assert.equal(h.map().modeReserve, 0);
  assert.deepEqual(plain(h.map().selected), { kind: "role", id: role.id });
  // The map row comes before full-width background work and the lower disclosures.
  const panel = findAll(tree(), el => el.props.testID === "team-session-inspector")[0]!;
  const row = findAll(tree(), el => Array.isArray(el.props.children) && el.props.children.includes(panel))[0]!;
  assert.equal(findAll(row, el => typeName(el) === "TeamMap").length, 1);
  const sections = tree().props.children;
  const background = findAll(tree(), el => typeName(el) === "TeamBackgroundWork")[0]!;
  const disclosures = sections.find((section: unknown) => findAll(section, el => el.props.label === "limits").length > 0);
  assert.equal(sections.indexOf(background), sections.indexOf(row) + 1);
  assert.equal(sections.indexOf(disclosures), sections.indexOf(background) + 1);
  // The panel is titled with the role, lists its sessions, and opens one with a way back.
  assert.ok(findAll(panel, el => el.props.accessibilityRole === "header" && el.props.children === role.name).length === 1);
  const sessions = findAll(panel, el => el.props.testID === "team-role-sessions")[0]!;
  const rows = findAll(sessions, el => el.props.accessibilityRole === "button");
  assert.equal(rows.length, 2);
  rows[1]!.props.onPress();
  assert.deepEqual(plain(h.map().selected), { kind: "session", id: "member-2", via: role.id });
  const back = findAll(tree(), el => el.props.testID === "team-details-back-to-role")[0]!;
  assert.equal(back.props.accessibilityLabel, 'backToRole{"role":"Reviewer"}');
  back.props.onPress();
  assert.deepEqual(plain(h.map().selected), { kind: "role", id: role.id });
  // A session opened from the map has no way back to a role.
  h.map().onSelect({ kind: "session", id: "member-2" });
  assert.equal(findAll(tree(), el => el.props.testID === "team-details-back-to-role").length, 0);
  const leaderTitle = () => { h.map().onSelect({ kind: "session", id: active.leader!.id }); return findAll(tree(), el => el.props.testID === "team-session-inspector")[0]!; };
  assert.ok(findAll(leaderTitle(), el => el.props.accessibilityRole === "header" && el.props.children === "leader").length === 1);
});

test("native wide screens scroll the details panel's top into view only when it is above the view", () => {
  // Scrolled past the panel's top: scroll back to just above it.
  assert.equal(logic.detailsPanelScrollTarget(900, 400, 16), 384);
  // The panel's top is already in view: leave the page where it is.
  assert.equal(logic.detailsPanelScrollTarget(200, 400, 16), null);
  assert.equal(logic.detailsPanelScrollTarget(384, 400, 16), null);
  // Never scroll above the start of the page.
  assert.equal(logic.detailsPanelScrollTarget(50, 10, 16), 0);
});

test("a start whose lead failed is shown as failed and offers retry and ending the team", () => {
  const starting = { ...team(), status: "starting" as const, members: [] };
  for (const leaderStatus of ["failed", "creation-failed", "missing"] as const) {
    const failed = { ...starting, leader: { ...starting.leader!, status: leaderStatus } };
    assert.equal(logic.teamStartFailed(failed), true, leaderStatus);
    assert.equal(status.teamStatusLabel(failed), "statusStartFailed");
    assert.equal(logic.teamControlAvailability(failed).close, true);
    assert.equal(logic.sessionControlAvailability(failed, { kind: "leader", session: failed.leader }).retry, true);
  }
  for (const leaderStatus of ["creating", "running", "idle"] as const) {
    const pending = { ...starting, leader: { ...starting.leader!, status: leaderStatus } };
    assert.equal(logic.teamStartFailed(pending), false, leaderStatus);
    assert.equal(status.teamStatusLabel(pending), "statusStarting");
  }
  assert.equal(logic.teamStartFailed({ ...team(), leader: { ...team().leader!, status: "failed" } }), false);
});

test("a completion report held up by an unconfirmed message shows the notice, not work in progress", () => {
  const base = team();
  const stuck: TeamRecord = { ...base, status: "completion-pending", completionReport: "Done", leader: { ...base.leader!, pendingMessage: { id: "lost", digest: "a".repeat(64), acknowledged: false } } };
  const h = setup(stuck);
  const notes = () => findAll(h.view.tree(), el => typeName(el) === "Note").map(el => el.props.children);
  assert.equal(findAll(h.view.tree(), el => typeName(el) === "UnconfirmedMessages")[0]!.props.team, stuck);
  assert.ok(notes().includes("completionUnconfirmed"));
  assert.ok(!notes().includes("completionStillWorking"));
  assert.equal(h.actions("confirmCompletion").length, 0);
  h.view.update({ ...h.props, team: { ...stuck, leader: base.leader } });
  assert.equal(h.actions("confirmCompletion").length > 0, true);
});
