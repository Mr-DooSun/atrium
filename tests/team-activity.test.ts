import assert from "node:assert/strict";
import { test } from "node:test";
import { createTeamDraft } from "../shared/team/lifecycle";
import { DEFAULT_TEAM_LIMITS, type TeamRecord, type TeamSession } from "../shared/team/model";
import { sidebarMemberFailures } from "../client/team/sidebar-logic";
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

test("sidebar counts every activity once for the selected host and omits ended teams", () => {
  const records = [planning("running"), active("running"), active("running"), active("blocked"),
    { ...active("idle"), status: "completion-pending" as const }, { ...active("running"), status: "closed" as const },
    { ...active("blocked"), hostId: "other" }, draft].map((record, i) => ({ ...record, id: `team-${i}` }));
  assert.deepEqual(status.summarizeTeamActivity(records, "host"), [
    { activity: "reply", count: 1 }, { activity: "generating", count: 1 },
    { activity: "working", count: 2 }, { activity: "done", count: 1 },
  ]);
  assert.deepEqual(status.summarizeTeamActivity(records, "other"), [{ activity: "reply", count: 1 }]);
});

test("sidebar renders counts and spinner from live records, clears stale state and preserves navigation", () => {
  const { react, mount } = createReact();
  let records: TeamRecord[] = [planning("running"), { ...active("running"), id: "working" }, { ...active("blocked"), id: "blocked" }];
  let stream = "live";
  const { TeamDirectorySidebarItem } = loadClient<{ TeamDirectorySidebarItem(props: unknown): any }>("client/team/index.tsx", [], {
    react, modules: {
      "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string) => key }) },
      "@getpaseo/plugin/client/ui": { SidebarRow: "SidebarRow", Icon: "Icon" },
      "./use-team-records": { useTeamRecords: () => ({ status: "ready", stream, records }) },
      "./sidebar-logic": { sidebarMemberFailures },
      "./status": status, "../theme": { palette: () => ({ running: "blue", warning: "amber", muted: "gray" }) },
    },
  });
  const opens: unknown[] = [];
  const props = { host: { id: "host" }, theme: { colors: {} }, currentScreen: null, openScreen: (value: unknown) => opens.push(plain(value)) };
  const h = mount(TeamDirectorySidebarItem, props);
  const badges = () => findAll(h.tree().props.trailing, el => el.props.accessibilityLabel != null).map(el => el.props.accessibilityLabel);
  // One badge: the most urgent activity and its count; the full breakdown is only read out.
  assert.deepEqual(badges(), ["statusAwaitingReply 1, statusGenerating 1, statusWorking 1"]);
  const shown = () => findAll(h.tree().props.trailing, el => typeof el.props.testID === "string" && el.props.testID !== "team-sidebar-activity").map(el => el.props.testID);
  assert.deepEqual(shown(), ["team-sidebar-reply"]);
  assert.equal(findAll(h.tree().props.trailing, el => typeName(el) === "TeamGeneratingIndicator").length, 0);
  records = [planning("running"), { ...active("running"), id: "working" }]; h.update(props);
  assert.deepEqual(shown(), ["team-sidebar-generating"]);
  assert.equal(findAll(h.tree().props.trailing, el => typeName(el) === "TeamGeneratingIndicator").length, 1);
  records = [{ ...active("running"), id: "working" }]; h.update(props);
  const working = findAll(h.tree().props.trailing, el => typeName(el) === "StatusRing");
  assert.equal(working.length, 1);
  assert.equal(working[0]?.props.color, "blue");
  const failed = { ...session("failed"), roleId: "reviewer", task: "review", parentMemberId: null };
  const partial = { ...active("running"), members: [failed] };
  records = [partial, { ...partial, hostId: "other" }, { ...partial, status: "closed" }];
  h.update(props);
  assert.deepEqual(status.summarizeTeamActivity(records, "host"), [{ activity: "working", count: 1 }]);
  assert.equal(sidebarMemberFailures(records, "host"), 1);
  assert.deepEqual(shown(), ["team-sidebar-memberFailures"]);
  assert.deepEqual(badges(), ["statusWorking 1, memberFailures"]);
  assert.deepEqual(status.topTeamActivity([{ activity: "idle", count: 1 }], 2), { activity: "memberFailures", count: 2 });
  for (const activity of ["reply", "approval", "error"] as const) {
    assert.equal(status.topTeamActivity([{ activity, count: 1 }], 2)?.activity, activity);
  }
  // Idle teams need nothing from the user, so the row stays quiet.
  records = [active("idle")]; h.update(props);
  assert.equal(h.tree().props.trailing, undefined);
  stream = "error"; h.update(props);
  assert.deepEqual(badges(), ["updatesUnavailable"]);
  stream = "live"; h.update({ ...props, host: { id: "other" } });
  assert.equal(h.tree().props.trailing, undefined);
  h.tree().props.onPress();
  assert.deepEqual(opens, [{ screenId: "team-directory" }]);
});

test("the sidebar badge follows the standards' priority and never shows idle alone", () => {
  assert.equal(status.topTeamActivity([]), null);
  assert.equal(status.topTeamActivity([{ activity: "idle", count: 3 }]), null);
  assert.deepEqual(status.topTeamActivity([{ activity: "reply", count: 1 }, { activity: "error", count: 2 }, { activity: "idle", count: 4 }]), { activity: "error", count: 2 });
  assert.deepEqual(status.topTeamActivity([{ activity: "approval", count: 1 }, { activity: "working", count: 5 }]), { activity: "approval", count: 1 });
  assert.deepEqual(status.topTeamActivity([{ activity: "paused", count: 1 }, { activity: "idle", count: 1 }]), { activity: "paused", count: 1 });
});

test("generation indicator uses an animated native spinner rather than a static status dot", () => {
  const { TeamGeneratingIndicator } = loadClient<{ TeamGeneratingIndicator(props: { color: string }): unknown }>("client/team/activity-indicator.tsx");
  const tree = TeamGeneratingIndicator({ color: "blue" });
  assert.equal(findAll(tree, el => typeName(el) === "ActivityIndicator")[0]?.props.color, "blue");
});

test("sidebar badge and member failures read only persisted records, even when auto teams are active", () => {
  const { react, mount } = createReact();
  const records = [active("running")];
  const { TeamDirectorySidebarItem } = loadClient<{ TeamDirectorySidebarItem(props: unknown): any }>("client/team/index.tsx", [], {
    react, modules: {
      "@getpaseo/plugin/client": {
        useTranslation: () => ({ t: (key: string) => key }),
        useAgents: () => assert.fail("the sidebar badge must not project automatic teams"),
      },
      "@getpaseo/plugin/client/ui": { SidebarRow: "SidebarRow" },
      "./use-team-records": { useTeamRecords: () => ({ status: "ready", stream: "live", records }) },
      "./sidebar-logic": { sidebarMemberFailures }, "./status": status, "../theme": { palette: () => ({}) },
    },
  });
  const props = { host: { id: "host" }, theme: { colors: {} } };
  const h = mount(TeamDirectorySidebarItem, props);
  assert.equal(h.tree().props.trailing.props.accessibilityLabel, "statusWorking 1");
  records.pop();
  h.update(props);
  assert.equal(h.tree().props.trailing, undefined);
});

test("a finished team never takes the badge from a real request, and a plan waiting for a go-ahead is the only approval", () => {
  assert.deepEqual(status.topTeamActivity([{ activity: "done", count: 1 }, { activity: "approval", count: 1 }]), { activity: "approval", count: 1 });
  assert.deepEqual(status.topTeamActivity([{ activity: "done", count: 2 }, { activity: "working", count: 1 }]), { activity: "working", count: 1 });
  assert.deepEqual(status.topTeamActivity([{ activity: "done", count: 2 }]), { activity: "done", count: 2 });
  assert.equal(status.TEAM_ACTIVITY.done.label, "statusCompletionPending");
  assert.equal(status.TEAM_ACTIVITY.done.tone, "success");
});
