// docs/agent-team-plan.md 9.3/9.5: same-role members under one parent fold into "Role ×N"; rows in
// the group are named by request ID with the task's first line; the approval screen shows staffing.
import assert from "node:assert/strict";
import test from "node:test";
import { createTeamDraft } from "../shared/team/lifecycle";
import { indexTeamViews, type TeamAgentView } from "../shared/team/view";
import * as viewModel from "../shared/team/view";
import type { TeamMember, TeamRecord } from "../shared/team/model";
import type { TreeNode } from "../shared/tree";
import { TEAM_SESSION_STATUS, TEAM_DISPLAY_STATUS } from "../client/team/status";
import * as sidebarLogic from "../client/team/sidebar-logic";
import * as aiSelection from "../client/team/ai-selection";
import * as form from "../client/team/form";
import * as proposalLogic from "../client/team/proposal-logic";
import { DEFAULT_TEAM_LIMITS, ROLE_SUBWORK_LEVELS, roleSubwork, withRoleSubwork } from "../shared/team/model";
import { createReact, findAll, loadClient, plain, textOf, typeName } from "./helpers/client-sandbox";

const { groupTeamRoleRows, teamRoleGroupCounts, teamRoleGroupFolded, teamSessionPresentation, taskSummary } = sidebarLogic;
const ai = { providerId: "fixture", modelId: null, thinkingOptionId: null, modeId: null };
const time = "2026-12-12T00:00:00.000Z";
const permissions = { canDelegate: false, canCreateWorktree: false };
const memberOf = (id: string, roleId: string, status: TeamMember["status"], task = "Check " + id, parentMemberId: string | null = null): TeamMember => ({
  id, agentId: "agent-" + id, workspaceId: "workspace", status, createdAt: time, ai, roleId, parentMemberId, task,
});
const team: TeamRecord = {
  ...createTeamDraft({
    id: "team-1", hostId: "host", projectId: "project", workspaceId: "workspace", createdAt: time,
    composition: {
      name: "Audit", goal: "Audit", plannerAi: ai, leaderAi: ai, leaderInstructions: "", limits: { ...DEFAULT_TEAM_LIMITS },
      roles: [
        { id: "verifier", name: "2-E Verifier", instructions: "", ai, permissions },
        { id: "auditor", name: "Code auditor", instructions: "", ai, permissions: { canDelegate: true, canCreateWorktree: false }, staffing: "single" },
      ],
    },
  }),
  status: "active",
  leader: { id: "leader", agentId: "agent-leader", workspaceId: "workspace", ai, status: "idle", createdAt: time },
  members: [
    memberOf("w4-verify-pr71", "verifier", "idle", "Verify PR 71 independently\nDetails follow"),
    memberOf("w4-verify-pr72", "verifier", "running", "  \nVerify PR 72"),
    memberOf("audit-1", "auditor", "idle"),
    memberOf("w4-verify-pr73", "verifier", "idle"),
    memberOf("sub-1", "verifier", "idle", "Sub check 1", "audit-1"),
  ],
};
const views = indexTeamViews([team]);
const node = (id: string, children: TreeNode[] = []): TreeNode => ({ kind: "agent", key: "key-" + id, ownsWorkspace: false, children });
const viewOf = (row: TreeNode): TeamAgentView | undefined => views.byAgent("host", row.key.replace(/^key-/, "agent-"));

test("same-role members under one parent fold into one presentation group at the first member's place", () => {
  const sub = node("sub-1");
  const plain = { kind: "agent", key: "ordinary", ownsWorkspace: false, children: [] } as TreeNode;
  const children = [node("w4-verify-pr71"), plain, node("audit-1", [sub]), node("w4-verify-pr72"), node("w4-verify-pr73")];
  const before = JSON.stringify(children);
  const rows = groupTeamRoleRows("leader-row", children, viewOf);
  assert.deepEqual(rows.map(row => row.kind === "row" ? row.node.key : row.kind + ":" + row.role.id + ":" + row.nodes.length),
    ["role-group:verifier:3", "ordinary", "key-audit-1"]);
  const group = rows[0];
  assert.ok(group.kind === "role-group");
  // Display only: the very same tree nodes, in order, with nothing rewritten.
  assert.equal(group.nodes[0], children[0]);
  assert.equal(group.nodes[1], children[3]);
  assert.deepEqual(group.members.map(entry => entry.id), ["w4-verify-pr71", "w4-verify-pr72", "w4-verify-pr73"]);
  assert.equal(JSON.stringify(children), before);
  const keyOf = (parent: string) => { const first = groupTeamRoleRows(parent, children, viewOf)[0]; return first.kind === "role-group" ? first.key : null; };
  assert.equal(group.key, keyOf("leader-row"));
  assert.notEqual(group.key, keyOf("other-parent"));
  // A single member, a different parent's member and a non-team row stay ordinary rows.
  assert.deepEqual(groupTeamRoleRows("audit-row", [sub], viewOf).map(row => row.kind), ["row"]);
  assert.deepEqual(groupTeamRoleRows("x", [node("w4-verify-pr71"), node("audit-1")], viewOf).map(row => row.kind), ["row", "row"]);
  assert.deepEqual(groupTeamRoleRows("x", [], viewOf), []);
});

test("group counts running and finished members and stays folded by default only while nothing runs", () => {
  const verifiers = team.members.filter(entry => entry.roleId === "verifier" && entry.parentMemberId === null);
  assert.deepEqual(teamRoleGroupCounts(verifiers), { running: 1, idle: 2 });
  assert.deepEqual(teamRoleGroupCounts(verifiers.map(entry => ({ ...entry, status: "idle" as const }))), { running: 0, idle: 3 });
  assert.deepEqual(teamRoleGroupCounts([{ ...verifiers[0], status: "blocked" }, { ...verifiers[1], status: "failed" }]), { running: 1, idle: 0 });
  const none = new Set<string>();
  assert.equal(teamRoleGroupFolded("g", { running: 0, idle: 3 }, none, none), true);
  assert.equal(teamRoleGroupFolded("g", { running: 1, idle: 2 }, none, none), false);
  // An explicit choice wins over the default either way.
  assert.equal(teamRoleGroupFolded("g", { running: 0, idle: 3 }, none, new Set(["g"])), false);
  assert.equal(teamRoleGroupFolded("g", { running: 2, idle: 0 }, new Set(["g"]), none), true);
});

test("a row inside a role group is titled by its request ID instead of repeating the role name", () => {
  const view = viewOf(node("w4-verify-pr71"))!;
  assert.deepEqual(teamSessionPresentation("2-E Verifier", view, "2-E Verifier", true, false, true), { title: "w4-verify-pr71", customName: undefined });
  assert.deepEqual(teamSessionPresentation("# Renamed", view, "2-E Verifier", true, false, true), { title: "w4-verify-pr71", customName: "# Renamed" });
  // Outside a group nothing changes.
  assert.deepEqual(teamSessionPresentation("2-E Verifier", view, "2-E Verifier", true), { title: "2-E Verifier", customName: undefined });
  assert.equal(taskSummary("Verify PR 71 independently\nDetails follow"), "Verify PR 71 independently");
  assert.equal(taskSummary("  \n  Verify PR 72  \n"), "Verify PR 72");
  assert.equal(taskSummary(""), "");
});

function sidebarClient() {
  const { react } = createReact();
  return loadClient<{
    TeamAnnotation: (props: { view: TeamAgentView; rowTitle?: string; customName?: string; inOwnTeam?: boolean; inRoleGroup?: boolean; p: typeof p }) => unknown;
    TeamRoleGroupHeading: (props: { role: { name: string }; count: number; counts: { running: number; idle: number }; open: boolean; p: typeof p }) => unknown;
  }>("client/team/sidebar.tsx", [], {
    react,
    modules: {
      "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string, params?: { n: number }) => params ? key + ":" + params.n : key }) },
      "@getpaseo/plugin/client/ui": { Icon: "Icon" },
      "../../shared/team/rpc": { teamSnapshots: {} },
      "../../shared/team/view": viewModel,
      "./strings": { teamText: {} },
      "./status": { TEAM_SESSION_STATUS, TEAM_DISPLAY_STATUS },
      "./sidebar-logic": sidebarLogic,
      "../look": { TITLE_LINE: 20, ROW: { gap: 2, lineGap: 4 } },
      "../provider-icons": { providerMark: () => null },
    },
  });
}
const p = { muted: "#777", danger: "#f00", running: "#00f", warning: "#fa0", pressed: "#333", foreground: "#fff" };

test("a grouped row's meta line is the task's first line; the group heading shows role ×N, a same-role line and counts", () => {
  const { TeamAnnotation, TeamRoleGroupHeading } = sidebarClient();
  const view = viewOf(node("w4-verify-pr71"))!;
  assert.equal(textOf(TeamAnnotation({ view, rowTitle: "w4-verify-pr71", inOwnTeam: true, inRoleGroup: true, p })), "Verify PR 71 independently");
  assert.equal(TeamAnnotation({ view, rowTitle: "2-E Verifier", inOwnTeam: true, p }), null);
  const heading = TeamRoleGroupHeading({ role: { name: "2-E Verifier" }, count: 3, counts: { running: 1, idle: 2 }, open: false, p });
  assert.match(textOf(heading), /2-E Verifier×3/);
  // The count and states have their own line, so a long role name cannot cut them off, and the
  // line names the group as sessions of one role rather than a parent session.
  assert.match(textOf(heading), /roleGroupSessions:3 · roleGroupRunning:1 · roleGroupIdle:2/);
  const idle = TeamRoleGroupHeading({ role: { name: "2-E Verifier" }, count: 3, counts: { running: 0, idle: 3 }, open: true, p });
  assert.doesNotMatch(textOf(idle), /roleGroupRunning/);
  assert.match(textOf(idle), /roleGroupIdle:3/);
});

const catalog = {
  state: "ready",
  providers: aiSelection.teamProviders([{ provider: "fixture", enabled: true, status: "ready", models: [{ provider: "fixture", id: "m", label: "Model", isDefault: true }] }]),
  refresh() {},
};
const palette = { foreground: "#fff", background: "#111", muted: "#888", idle: "#777", guide: "#555", hover: "#222", pressed: "#333", selected: "#444", running: "#0af", warning: "#fa0", danger: "#f00", success: "#0f0", worktrees: [], projects: [] };
function proposalRole() {
  const { react, mount } = createReact();
  const mod = loadClient<{ ProposalRole: (params: unknown) => unknown }>("client/team/proposal-overview.tsx", ["ProposalRole"], {
    react, modules: { "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string) => key }) }, "./ai-selection": aiSelection, "./form": form,
      "../../shared/team/model": { DEFAULT_TEAM_LIMITS, ROLE_SUBWORK_LEVELS, roleSubwork, withRoleSubwork }, "./ai-select": { TeamAiSelect: "TeamAiSelect" }, "./proposal-logic": proposalLogic,
      "@getpaseo/plugin/client/ui": { SettingsSwitch: "SettingsSwitch" } },
  });
  return { mount, ProposalRole: mod.ProposalRole };
}

test("the approval card shows each role's staffing and lets the user switch a role to one member", () => {
  const { mount, ProposalRole } = proposalRole();
  const shown = mount(ProposalRole, { title: "Auditor", ai, instructions: "Audit", permissions, staffing: "single", catalog, p: palette });
  findAll(shown.tree(), el => el.props.accessibilityRole === "button")[0]!.props.onPress();
  assert.ok(textOf(shown.tree()).includes("staffing · staffingSingle"));
  const legacy = mount(ProposalRole, { title: "Verifier", ai, instructions: "Verify", permissions, catalog, p: palette });
  findAll(legacy.tree(), el => el.props.accessibilityRole === "button")[0]!.props.onPress();
  assert.ok(textOf(legacy.tree()).includes("staffing · staffingPool"));

  const changes: unknown[] = [];
  const edited = mount(ProposalRole, { title: "Verifier", ai, instructions: "Verify", permissions, catalog, p: palette,
    edit: { disabled: false, onAiChange() {}, onInstructionsChange() {}, onPermissionsChange() {}, onStaffingChange: (value: unknown) => changes.push(value) } });
  findAll(edited.tree(), el => el.props.accessibilityRole === "button")[0]!.props.onPress();
  const toggle = findAll(edited.tree(), el => typeName(el) === "SettingsSwitch" && el.props.label === "staffingSingle")[0]!.props;
  assert.equal(toggle.value, false);
  toggle.onValueChange(true);
  toggle.onValueChange(false);
  assert.deepEqual(plain(changes), ["single", "pool"]);
});

test("a new role starts as one member (single) and a chosen staffing survives the saved composition", () => {
  const role = form.roleForm(ai);
  assert.equal(role.staffing, "single");
  // It may request team members when it needs them; worktrees stay a separate, deliberate choice.
  assert.deepEqual(plain(role.permissions), { canDelegate: true, canCreateWorktree: false });
  const base = form.blankTeamForm({ plannerAi: ai });
  const built = form.buildTeamComposition({ ...base, goal: "Audit", leaderAi: ai, leaderAiSource: "user", roles: [{ ...role, name: "Auditor", staffing: "single" }] })!;
  assert.equal(built.roles[0].staffing, "single");
  assert.equal(form.editTeamForm(built).roles[0].staffing, "single");
});
