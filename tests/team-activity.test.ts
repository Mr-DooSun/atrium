import assert from "node:assert/strict";
import { test } from "node:test";
import { createTeamDraft } from "../shared/team/lifecycle";
import { DEFAULT_TEAM_LIMITS, type TeamRecord, type TeamSession } from "../shared/team/model";
import { indexProjectTeamCreations, sidebarMemberFailures } from "../client/team/sidebar-logic";
import * as status from "../client/team/status";
import { createReact, findAll, loadClient, plain, typeName } from "./helpers/client-sandbox";

const ai = { providerId: "profile", modelId: "model", thinkingOptionId: null, modeId: null };
const now = "2026-12-11T00:00:00.000Z";
const draft = createTeamDraft({ id: "team", hostId: "host", projectId: "project", workspaceId: null, createdAt: now,
  composition: { name: "Team", goal: "Build", plannerAi: ai, leaderAi: ai, leaderInstructions: "", limits: DEFAULT_TEAM_LIMITS, roles: [] } });
function session(state: TeamSession["status"]): TeamSession {
  return { id: "session", agentId: "agent", workspaceId: "workspace", ai, status: state, createdAt: now };
}
const planning = (state: TeamSession["status"]): TeamRecord => ({ ...draft, planner: session(state) });
const active = (state: TeamSession["status"]): TeamRecord => ({ ...draft, status: "active", leader: session(state) });

test("team activity distinguishes generation, working, genuine input requests, and idle", () => {
  assert.equal(status.teamActivity(draft), null);
  assert.equal(status.teamActivity(planning("creating")), "generating");
  assert.equal(status.teamActivity(planning("running")), "generating");
  assert.equal(status.teamActivity(planning("blocked")), "reply");
  assert.equal(status.teamActivity(planning("failed")), "error");
  assert.equal(status.teamActivity({ ...planning("idle"), composition: { ...draft.composition, leaderInstructions: "Lead" } }), "approval");
  assert.equal(status.teamActivity({ ...active("idle"), status: "starting" }), "generating");
  assert.equal(status.teamActivity(active("running")), "working");
  assert.equal(status.teamActivity(active("blocked")), "reply");
  assert.equal(status.teamActivity(active("idle")), "idle");
  assert.equal(status.teamActivity({ ...active("running"), status: "completion-pending" }), "working");
  assert.equal(status.teamActivity({ ...active("blocked"), status: "completion-pending" }), "reply");
  // A finished report is news, not a choice the user must make: not "awaiting approval".
  assert.equal(status.teamActivity({ ...active("idle"), status: "completion-pending" }), "done");
  assert.equal(status.teamStatusLabel({ ...active("running"), status: "completion-pending" }), "statusWorking");
  assert.equal(status.teamActivity({ ...active("running"), status: "closed" }), null);
  assert.equal(status.teamActivity({ ...active("running"), status: "cancelled" }), null);
  const member = { ...session("running"), id: "member", roleId: "role", task: "task", parentMemberId: null };
  assert.equal(status.teamActivity({ ...active("idle"), members: [member] }), "working");
  assert.equal(status.teamActivity({ ...active("running"), members: [{ ...member, status: "blocked" }] }), "reply");
});

test("project creation rows follow durable progress and stay within their host and project", () => {
  const project = { hostId: "host", id: "project" };
  const approvedDraft = {
    ...planning("idle"),
    composition: { ...draft.composition, leaderInstructions: "Lead" },
  };
  const launching = { ...active("creating"), status: "starting" as const };
  const states: [TeamRecord, string | undefined, string | null | undefined][] = [
    [draft, undefined, undefined],
    [planning("creating"), "statusGenerating", "generating"],
    [planning("running"), "statusGenerating", "generating"],
    [planning("blocked"), "statusAwaitingReply", "reply"],
    [planning("creation-failed"), "sessionCreationFailed", "error"],
    [planning("creating"), "statusGenerating", "generating"],
    [approvedDraft, "statusAwaitingApproval", "approval"],
    [launching, "statusStarting", "generating"],
    [{ ...launching, leader: session("creation-failed") }, "sessionCreationFailed", "error"],
    [{ ...launching, leader: session("blocked") }, "statusAwaitingReply", "reply"],
    [launching, "statusStarting", "generating"],
    [active("running"), undefined, undefined],
    [{ ...approvedDraft, status: "cancelled" }, undefined, undefined],
  ];
  for (const [team, label, activity] of states) {
    const getCreations = indexProjectTeamCreations([
      team,
      { ...planning("running"), id: "second" },
      { ...planning("running"), hostId: "other" },
      { ...planning("running"), projectId: "another" },
    ]);
    const entries = getCreations(project);
    assert.deepEqual(entries.map(entry => entry.team.id), label ? [draft.id, "second"] : ["second"]);
    const current = entries.find(entry => entry.team.id === draft.id)?.status;
    assert.equal(current?.label, label);
    assert.equal(current?.activity, activity);
    assert.equal(getCreations({ hostId: "other", id: "project" }).length, 1);
    assert.equal(getCreations({ hostId: "host", id: "another" }).length, 1);
  }
});

function loadSidebarItem(state: { records: TeamRecord[]; stream: string; autos: { teams: unknown[]; agents: { status: string }[] };
    others?: { hostId: string; status: string; records: TeamRecord[] }[] }) {
  const { react, mount } = createReact();
  const { TeamDirectorySidebarItem } = loadClient<{ TeamDirectorySidebarItem(props: unknown): any }>("client/team/index.tsx", [], {
    react, modules: {
      "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string, params?: { n: number }) => params ? key + ":" + params.n : key }) },
      "@getpaseo/plugin/client/ui": { SidebarRow: "SidebarRow", Icon: "Icon" },
      "./host-routes": { useTeamHosts: () => [{ hostId: "host", status: state.stream === "live" ? "ready" : "error", records: state.records }, ...(state.others ?? [])] },
      "./use-auto-teams": { useDirectoryAutoTeams: () => state.autos },
      "./directory-logic": { summarizeAutoCard: (team: { activity: string }) => ({ activity: team.activity }) },
      "./count-ring": { CountRing: "CountRing" },
      "./sidebar-logic": { sidebarMemberFailures },
      "./status": status, "../theme": { palette: () => ({ running: "#0000ff", warning: "#ffaa00", danger: "#ff0000", success: "#00ff00", muted: "gray" }) },
    },
  });
  return { mount, TeamDirectorySidebarItem };
}

test("the sidebar row shows each count with its own mark: failures, answers owed, then a ring with the teams at work", () => {
  const state = { records: [planning("running"), { ...active("running"), id: "working" }, { ...active("blocked"), id: "blocked" }] as TeamRecord[],
    stream: "live", autos: { teams: [] as unknown[], agents: [] as { hostId: string; status: string }[] } };
  const { mount, TeamDirectorySidebarItem } = loadSidebarItem(state);
  const opens: unknown[] = [];
  const props = { host: { id: "host" }, theme: { colors: {} }, currentScreen: null, openScreen: (value: unknown) => opens.push(plain(value)) };
  const h = mount(TeamDirectorySidebarItem, props);
  const label = () => h.tree().props.trailing?.props.accessibilityLabel;
  const shown = () => findAll(h.tree().props.trailing, el => typeof el.props.testID === "string" && el.props.testID !== "team-sidebar-activity").map(el => el.props.testID);
  // A team being designed counts as working; the blocked lead is one answer owed.
  assert.equal(label(), "waitingCount:1, teamsWorking:2");
  assert.deepEqual(shown(), ["team-sidebar-waiting", "team-sidebar-working"]);
  const ring = findAll(h.tree().props.trailing, el => typeName(el) === "CountRing")[0]!;
  assert.deepEqual([ring.props.count, ring.props.color], [2, "#0000ff"]);
  // Automatic teams at work count too, and every session outside a team that waits for an answer.
  state.autos = { teams: ["working", "working", "reply", "idle"].map(activity => ({ activity, leader: { hostId: "host" } })),
    agents: ["blocked", "running", "blocked"].map(status => ({ status, hostId: "host" })) };
  h.update(props);
  assert.equal(label(), "waitingCount:3, teamsWorking:4");
  // Failures lead; a failed member counts with failed teams.
  const failed = { ...session("failed"), roleId: "reviewer", task: "review", parentMemberId: null };
  state.records = [{ ...active("running"), members: [failed] }, { ...active("failed"), id: "broken" }];
  state.autos = { teams: [], agents: [] };
  h.update(props);
  assert.deepEqual(shown(), ["team-sidebar-failures", "team-sidebar-working"]);
  assert.equal(label(), "teamsFailed:2, teamsWorking:1");
  // A lead's report stays visible alongside requests and ongoing work.
  state.records = [{ ...active("idle"), status: "completion-pending" }];
  h.update(props);
  assert.deepEqual(shown(), ["team-sidebar-done"]);
  state.records.push({ ...active("blocked"), id: "waiting" }, { ...active("running"), id: "working" });
  h.update(props);
  assert.deepEqual(shown(), ["team-sidebar-waiting", "team-sidebar-working", "team-sidebar-done"]);
  assert.equal(label(), "waitingCount:1, teamsWorking:1, statusCompletionPending 1");
  // Idle teams need nothing from the user, so the row stays quiet.
  state.records = [active("idle")]; h.update(props);
  assert.equal(h.tree().props.trailing, undefined);
  state.stream = "error"; h.update(props);
  assert.equal(label(), "updatesUnavailable");
  state.stream = "live"; h.update({ ...props, host: { id: "other" } });
  assert.equal(h.tree().props.trailing, undefined);
  h.tree().props.onPress();
  assert.deepEqual(opens, [{ screenId: "team-directory" }]);
});

test("one menu counts identical team IDs once per ready host and keeps healthy marks on partial failure", () => {
  const second = { hostId: "remote", status: "ready", records: [{ ...active("running"), hostId: "remote" }] };
  const state = { records: [active("failed")], stream: "live", others: [second],
    autos: { teams: [{ activity: "working", leader: { hostId: "remote" } }], agents: [{ status: "blocked", hostId: "remote" }] } };
  const { mount, TeamDirectorySidebarItem } = loadSidebarItem(state);
  const props = { host: { id: "host" }, theme: { colors: {} }, currentScreen: null };
  const h = mount(TeamDirectorySidebarItem, props);
  const label = () => h.tree().props.trailing.props.accessibilityLabel;
  assert.equal(label(), "teamsFailed:1, waitingCount:1, teamsWorking:2");
  for (const [status, notice] of Object.entries({ offline: "hostOffline", error: "updatesUnavailable",
    "not-installed": "hostNotInstalled", unavailable: "hostUnavailable", loading: "loadingTeams" })) {
    second.status = status;
    h.update(props);
    assert.equal(label(), "teamsFailed:1, remote · " + notice);
  }
  second.status = "ready";
  h.update(props);
  assert.equal(label(), "teamsFailed:1, waitingCount:1, teamsWorking:2");
});

test("generation indicator uses an animated native spinner rather than a static status dot", () => {
  const { TeamGeneratingIndicator } = loadClient<{ TeamGeneratingIndicator(props: { color: string; animate?: boolean }): unknown }>("client/team/activity-indicator.tsx");
  const tree = TeamGeneratingIndicator({ color: "blue" });
  assert.equal(findAll(tree, el => typeName(el) === "ActivityIndicator")[0]?.props.color, "blue");
  const staticMark = TeamGeneratingIndicator({ color: "blue", animate: false });
  assert.equal(findAll(staticMark, el => typeName(el) === "ActivityIndicator").length, 0);
});

test("sidebar counts: each team once, each waiting session once, ended teams and other hosts left out", () => {
  const member = { ...session("blocked"), id: "m", roleId: "role", task: "task", parentMemberId: null };
  const records = [planning("running"), active("running"), { ...active("running"), members: [member, { ...member, id: "m2" }] },
    { ...planning("idle"), composition: { ...draft.composition, leaderInstructions: "Lead" } },
    { ...active("idle"), status: "completion-pending" as const }, { ...active("blocked"), status: "closed" as const },
    { ...active("blocked"), hostId: "other" }].map((record, i) => ({ ...record, id: `team-${i}` }));
  // Two members wait, one plan waits for a go-ahead, one lone session waits.
  assert.deepEqual(status.sidebarTeamCounts(records, "host", [{ activity: "working" }, { activity: "error" }, { activity: "idle" }],
    [{ status: "blocked" }, { status: "running" }], 1),
  { working: 3, waiting: 4, failures: 2, done: 1 });
  assert.deepEqual(status.sidebarTeamCounts([], "host", [], []), { working: 0, waiting: 0, failures: 0, done: 0 });
});

test("a lead's finished report is news in the success color, not a request", () => {
  assert.equal(status.TEAM_ACTIVITY.done.label, "statusCompletionPending");
  assert.equal(status.TEAM_ACTIVITY.done.tone, "success");
});
