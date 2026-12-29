import assert from "node:assert/strict";
import test from "node:test";
import { createTeamDraft } from "../shared/team/lifecycle";
import { indexTeamViews, type TeamAgentView } from "../shared/team/view";
import { TEAM_SESSION_STATUS, TEAM_DISPLAY_STATUS } from "../client/team/status";
import { activeTeamMembers, showTeamCheckout, excludedTeamRows, hideTeamWorktreeFolder, teamSessionTitle, teamSessionPresentation, projectTeamLeaderRoot, mergedTeamFoldNode } from "../client/team/sidebar-logic";
import { ancestorRows, parentRowKeys } from "../client/collapse-logic";
import type { TreeNode } from "../shared/tree";
import * as viewModel from "../shared/team/view";
import { createReact, findAll, loadClient, textOf, typeName } from "./helpers/client-sandbox";

const ai = { providerId: "fixture", modelId: null, thinkingOptionId: null, modeId: null };
const time = "2026-12-09T00:00:00.000Z";
const team = {
  ...createTeamDraft({
    id: "team-1", hostId: "host", projectId: "project", workspaceId: "workspace", createdAt: time,
    composition: {
      name: "Independent team", goal: "Work", plannerAi: ai, leaderAi: ai, leaderInstructions: "",
      limits: { concurrentMembers: 5, totalMembers: 20, delegationDepth: 3 },
      roles: [{ id: "review", name: "Reviewer", instructions: "", ai, permissions: { canDelegate: false, canCreateWorktree: false } }],
    },
  }),
  status: "active" as const,
  leader: { id: "leader", agentId: "lead-agent", workspaceId: "workspace", ai, status: "idle" as const, createdAt: time },
};
const p = { muted: "#777", danger: "#f00", running: "#00f", warning: "#fa0", pressed: "#333" };

function client() {
  const { react } = createReact();
  return loadClient<{
    TeamAgentMark: (props: { view: TeamAgentView; provider?: string; p: typeof p }) => unknown;
    TeamAnnotation: (props: { view: TeamAgentView; rowTitle?: string; customName?: string; inOwnTeam?: boolean; p: typeof p }) => unknown;
    TeamLeaderDetails: (props: { team: typeof team; customName?: string; checkout: unknown; p: typeof p }) => unknown;
    TeamWaitingRows: (props: { team: typeof team; indent: number; compact?: boolean; guides?: number[]; laneColor?: string | null; p: typeof p }) => unknown;
    TeamProjectHeading: (props: { team: typeof team; open: boolean; foldable: boolean; toggleLabel: string; onToggle(): void; p: typeof p }) => unknown;
    TeamSidebarButton: (props: { action: "create" | "manage"; onPress(): void; p: typeof p }) => unknown;
  }>("client/team/sidebar.tsx", [], {
    react,
    modules: {
      "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string, params?: { n: number }) => params ? key + ":" + params.n : key }) },
      "@getpaseo/plugin/client/ui": { Icon: "Icon" },
      "../../shared/team/rpc": { teamSnapshots: {} },
      "../../shared/team/view": viewModel,
      "./strings": { teamText: {} },
      "./status": { TEAM_SESSION_STATUS, TEAM_DISPLAY_STATUS },
      "./sidebar-logic": { activeTeamMembers, teamSessionPresentation },
      "../look": { TITLE_LINE: 20, ROW: { gap: 2 } },
      "../provider-icons": { providerMark: (id: string) => id === "claude" ? { svg: "<svg/>", color: null } : null },
    },
  });
}

test("Start chat is an empty project hint, including when all sessions belong to a team", () => {
  const { react } = createReact();
  const { ProjectBlock } = loadClient("client/nested-sidebar.tsx", ["ProjectBlock"], {
    react, modules: { "../shared/team/view": viewModel },
  });
  const ref = { hostId: team.hostId, id: team.projectId };
  const leader: TreeNode = { kind: "agent", key: "leader", ownsWorkspace: false, children: [] };
  const agents = new Map([[leader.key, { hostId: team.hostId, id: team.leader.agentId }]]);
  function rows(roots: TreeNode[], teams: typeof team[], grouped = 0, creating = false) {
    const partition = viewModel.partitionProjectTeams(ref, roots, indexTeamViews(teams), agents, new Map());
    const tree = ProjectBlock({
      project: { projectKey: ref.id, roots, grouped },
      ctx: {
        p, collapsed: new Set(), projectRefs: new Map([[ref.id, ref]]), projectTeams: new Map([[ref.id, partition]]),
        projectTeamCreations: () => creating ? [{ team, status: {} }] : [],
        hideTeamRow: () => false, subagentRunning: () => false, projectsGroup: () => "projects", rootGroup: () => "roots",
      },
    });
    return findAll(tree, el => ["StartChatRow", "Node", "ProjectTeamBlock", "ProjectTeamCreationRow"].includes(typeName(el))).map(typeName);
  }
  assert.deepEqual(rows([leader], [team]), ["ProjectTeamBlock"]);
  assert.deepEqual(rows([leader], []), ["Node"]);
  assert.deepEqual(rows([], [], 1), []);
  assert.deepEqual(rows([], [], 0, true), ["ProjectTeamCreationRow"]);
  assert.deepEqual(rows([], []), ["StartChatRow"]);
});

test("both project heading and merged leader show partial failures", () => {
  const { TeamProjectHeading, TeamLeaderDetails } = client();
  const partial = { ...team, members: [
    { ...team.leader, id: "bad", agentId: "bad", roleId: "review", status: "failed" as const, task: "review", parentMemberId: null },
  ] };
  assert.equal(textOf(TeamLeaderDetails({ team: partial, checkout: null, p })), "memberFailures:1");
  const heading = TeamProjectHeading({ team: partial, open: false, foldable: false, toggleLabel: "", onToggle() {}, p });
  assert.match(textOf(heading), /sessionIdlememberFailures:1/);
});

test("leader annotation displays explicit team, role and session state", () => {
  const { TeamAnnotation, TeamAgentMark } = client();
  const membership = indexTeamViews([team]).byAgent("host", "lead-agent")!;
  const rendered = TeamAnnotation({ view: membership, p });
  // Idle and running are left to the status orb; only states that need attention are spelled out.
  assert.equal(textOf(rendered), "Independent team · leader");
  assert.equal(textOf(TeamAnnotation({view: membership, rowTitle: "Independent team", p})), "leader");
  assert.equal(TeamAnnotation({view: membership, rowTitle: "leader", inOwnTeam: true, p}), null);
  assert.equal(textOf(TeamAnnotation({view: membership, rowTitle: "leader", customName: "# My name", inOwnTeam: true, p})), "# My name");
  for (const status of ["running", "idle"] as const) {
    assert.equal(TeamAnnotation({view: { ...membership, session: { ...membership.session, status } }, rowTitle: "leader", inOwnTeam: true, p}), null, status);
  }
  assert.equal(textOf(TeamAnnotation({view: { ...membership, session: { ...membership.session, status: "blocked" } }, rowTitle: "leader", inOwnTeam: true, p})), "sessionBlocked");
  assert.equal(findAll(TeamAgentMark({ view: membership, p }), el => typeName(el) === "Icon")[0]?.props.name, "Crown");
  const branded = findAll(TeamAgentMark({ view: membership, provider: "claude", p }), el => typeName(el) === "Icon");
  assert.equal(branded[0]?.props.icon?.svg, "<svg/>", "the model logo leads");
  assert.equal(branded[1]?.props.name, "Crown", "the team role stays as a corner badge");
});

test("planned roles are plain decoration rows with no press or drag targets", () => {
  const rendered = client().TeamWaitingRows({ team, indent: 24, p });
  assert.equal(textOf(rendered), "Reviewer · waitingRole");
  assert.equal(findAll(rendered, el => typeName(el) === "Pressable").length, 0);
  assert.equal(findAll(rendered, el => el.props.onPress !== undefined).length, 0);
  // Between real child rows, a planned role carries the tree guides and checkout bar through.
  const joined = client().TeamWaitingRows({ team, indent: 24, guides: [16, 40], laneColor: "#0af", p });
  assert.equal(findAll(joined, el => el.props.style?.width === 1).length, 2);
  assert.equal(findAll(joined, el => el.props.style?.backgroundColor === "#0af").length, 1);
});

test("create and manage buttons have independent accessible actions", () => {
  const model = client();
  const calls: string[] = [];
  for (const action of ["create", "manage"] as const) {
    const rendered = model.TeamSidebarButton({ action, p, onPress: () => calls.push(action) });
    const button = findAll(rendered, el => el.props.accessibilityRole === "button")[0];
    assert.equal(button.props.accessibilityLabel, action === "create" ? "createTeam" : "manageTeam");
    let stopped = false;
    button.props.onPress({ stopPropagation() { stopped = true; } });
    assert.equal(stopped, true);
  }
  assert.deepEqual(calls, ["create", "manage"]);
});


test("project team heading displays its own name and state and folds without navigation", () => {
  let calls = 0;
  const rendered = client().TeamProjectHeading({ team, open: true, foldable: true, toggleLabel: "Collapse", onToggle: () => calls++, p });
  assert.equal(textOf(rendered), "Independent teamwaitingRole");
  const button = findAll(rendered, el => el.props.accessibilityRole === "button")[0];
  assert.equal(button.props.accessibilityLabel, "Collapse");
  assert.equal(button.props.accessibilityState.expanded, true);
  let stopped = false;
  button.props.onPress({ stopPropagation: () => { stopped = true; } });
  assert.equal(calls, 1);
  assert.equal(stopped, true);
});

test("the ordinary session menu can create a team and team rows expose management instead", () => {
  const { react } = createReact();
  const { SessionMenu } = loadClient<typeof import("../client/project-order")>("client/project-order.tsx", [], {
    react,
    modules: {
      "react-native": {
        Modal: "Modal", Pressable: "Pressable", Text: "Text", View: "View",
        useWindowDimensions: () => ({ width: 800, height: 600 }),
      },
      "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string) => key }) },
      "@getpaseo/plugin/client/ui": { Icon: "Icon" },
      "./project-add-position": { projectAddPosition: () => ({}) },
      "./sidebar-strings": { sidebarText: {} },
      "./team/strings": { teamText: {} },
    },
  });
  const calls: string[] = [];
  const common = { anchor: null, open: true, onClose: () => calls.push("closed"), p: p as never };
  const plain = SessionMenu({ ...common, changes: "+3587 -437", onCreateTeam: () => calls.push("created") });
  assert.match(textOf(plain), /\+3587 -437/);
  const create = findAll(plain, el => el.props.accessibilityLabel === "createTeam");
  assert.equal(create.length, 1);
  assert.equal(findAll(plain, el => el.props.accessibilityLabel === "manageTeam").length, 0);
  create[0].props.onPress();
  assert.deepEqual(calls, ["closed", "created"]);
  const waiting = SessionMenu({ ...common, archiveBlocked: "a task runs", archiveTeamKind: "close" });
  const archive = findAll(waiting, el => el.props.accessibilityLabel === "archiveTeam. a task runs");
  assert.deepEqual([archive.length, archive[0].props.accessibilityState.disabled, archive[0].props.onPress], [1, true, undefined]);
  assert.match(textOf(waiting), /archiveTeam.*a task runs/);
  const existing = SessionMenu({ ...common, onManageTeam: () => calls.push("managed") });
  assert.equal(findAll(existing, el => el.props.accessibilityLabel === "manageTeam").length, 1);
  assert.equal(findAll(existing, el => el.props.accessibilityLabel === "createTeam").length, 0);
});

test("excluded team rows require explicit host-scoped ownership and preserve mixed descendants", () => {
  const planner = { ...team.leader, id: "planner", agentId: "planner-agent" };
  const configuring = { ...team, id: "draft", workspaceId: "draft-workspace", status: "draft" as const, leader: null, planner };
  const ended = { ...team, status: "closed" as const, workspaceOwnership: "dedicated" as const };
  const records = [configuring, ended];
  const hide = excludedTeamRows(records, viewModel.indexSidebarTeamViews(records));
  const refs = new Map([
    ["planner", { hostId: "host", id: "planner-agent" }],
    ["ended", { hostId: "host", id: "lead-agent" }],
    ["remote", { hostId: "remote", id: "lead-agent" }],
    ["ordinary", { hostId: "host", id: "ordinary-agent" }],
  ]);
  const workspaces = new Map([["workspace", { hostId: "host", id: "workspace" }]]);
  const row = (key: string, children: TreeNode[] = []): TreeNode => ({ kind: "agent", key, ownsWorkspace: false, children });
  assert.equal(hide(row("planner"), refs, workspaces), true);
  assert.equal(hide(row("ended"), refs, workspaces), true);
  assert.equal(hide(row("remote"), refs, workspaces), false);
  assert.equal(hide(row("planner", [row("ordinary")]), refs, workspaces), false);
  assert.equal(hide(row("planner", [row("ended")]), refs, workspaces), false);
  assert.equal(hide(row("ended", [row("unknown")]), refs, workspaces), false);
  assert.equal(hide({kind: "workspace", key: "workspace", agentKey: null, children: []}, refs, workspaces), true);
  assert.equal(hide({kind: "workspace", key: "workspace", agentKey: "ordinary", children: []}, refs, workspaces), false);
  assert.equal(excludedTeamRows([ended, team], viewModel.indexSidebarTeamViews([ended, team]))(row("ended"), refs, workspaces), false);
});

test("session label removes only a matching launch marker and retains original/user names", () => {
  const membership = indexTeamViews([{ ...team, leader: { ...team.leader, launchTitle: "Original" }}]).byAgent("host", "lead-agent")!;
  assert.equal(teamSessionTitle("# Original", membership), "Original");
  assert.equal(teamSessionTitle("# My own title", membership), "# My own title");
  assert.equal(teamSessionTitle(null, membership), "Original");
  assert.equal(membership.session.launchTitle, "Original");
  const named = { ...membership, session: { ...membership.session, launchTitle: "# My team" } };
  assert.equal(teamSessionTitle("# My team", named), "# My team");
  assert.equal(teamSessionTitle("# # My team", named), "# My team");
});

test("official team subtree uses role titles and custom subtitle; mixed tree keeps affiliations", () => {
  const leader = indexTeamViews([{ ...team, leader: { ...team.leader, launchTitle: team.composition.name }}]).byAgent("host", "lead-agent")!;
  assert.deepEqual(teamSessionPresentation(team.composition.name, leader, "Team lead", true), { title: "Team lead", customName: undefined });
  assert.deepEqual(teamSessionPresentation("# " + team.composition.name, leader, "Team lead", true), { title: "Team lead", customName: undefined });
  assert.deepEqual(teamSessionPresentation("# Custom name", leader, "Team lead", true), { title: "Team lead", customName: "# Custom name" });
  assert.deepEqual(teamSessionPresentation("Different name", leader, "Team lead", false), { title: "Different name", customName: undefined });
  const member = { ...leader, kind: "member" as const, role: team.composition.roles[0], session: { ...leader.session, launchTitle: "Reviewer" } };
  assert.deepEqual(teamSessionPresentation("Reviewer", member, "Reviewer", true), { title: "Reviewer", customName: undefined });
  assert.deepEqual(teamSessionPresentation("# Review renamed", member, "Reviewer", true), { title: "Reviewer", customName: "# Review renamed" });
});

test("merged leader uses the team title and retains a custom session name", () => {
  const leader = indexTeamViews([team]).byAgent("host", "lead-agent")!;
  assert.deepEqual(teamSessionPresentation(team.composition.name, leader, "Team lead", true, true), { title: team.composition.name, customName: undefined });
  assert.deepEqual(teamSessionPresentation("Custom", leader, "Team lead", true, true), { title: team.composition.name, customName: "Custom" });
  const { TeamLeaderDetails, TeamWaitingRows } = client();
  assert.equal(textOf(TeamLeaderDetails({ team, checkout: "main", p })), "waitingRolemain");
  assert.equal(textOf(TeamLeaderDetails({ team, checkout: null, p })), "waitingRole");
  const waiting = TeamWaitingRows({ team, indent: 24, compact: true, p });
  assert.equal(textOf(waiting), "Reviewer");
  assert.equal(findAll(waiting, el => el.props.accessibilityLabel === "Reviewer · waitingRole").length, 1);
});

test("merged team fold tree shows independent roots exactly once, without changing real parentage", () => {
  const child: TreeNode = { kind: "agent", key: "child", ownsWorkspace: false, children: [] };
  const leader: TreeNode = { kind: "workspace", key: "leader-row", agentKey: "lead-key", children: [child] };
  const peer: TreeNode = { kind: "agent", key: "peer", ownsWorkspace: false, children: [] };
  const refs = new Map([["lead-key", { hostId: "host", id: "lead-agent" }]]);
  const group = { team, roots: [peer, leader] };
  assert.equal(projectTeamLeaderRoot(group, refs, () => false), leader);
  assert.equal(projectTeamLeaderRoot(group, refs, node => node === leader), undefined);
  assert.equal(projectTeamLeaderRoot(group, new Map([["lead-key", { hostId: "other", id: "lead-agent" }]]), () => false), undefined);
  assert.equal(projectTeamLeaderRoot({ ...group, team: { ...team, leader: { ...team.leader, status: "missing" } } }, refs, () => false), undefined);
  assert.equal(projectTeamLeaderRoot({ ...group, roots: [peer] }, refs, () => false), undefined);
  const fold = mergedTeamFoldNode(leader, [peer]);
  assert.deepEqual(fold.children, [child, peer]);
  assert.deepEqual(leader.children, [child]);
  assert.deepEqual(ancestorRows([fold], "peer"), ["leader-row"]);
  assert.deepEqual(parentRowKeys([fold], () => false), ["leader-row"]);
  assert.equal(mergedTeamFoldNode(leader, []), leader);
});

test("additional owned worktrees do not become ordinary empty workspace rows after archive", () => {
  const owned = { id: "member-tree", workspaceId: "member-workspace", path: "/fixture/member", branch: "fixture/member", baseRef: "main", status: "retained" as const };
  const records = (["active", "draft", "starting", "closed", "cancelled"] as const).map(status => ({ ...team, status, worktrees: [owned] }));
  const refs = new Map([
    ["ordinary", { hostId: "host", id: "ordinary-agent" }],
    ["foreign-member", { hostId: "host", id: "other-team-agent" }],
  ]);
  const workspaces = new Map([
    ["local", { hostId: "host", id: "member-workspace" }],
    ["remote", { hostId: "remote", id: "member-workspace" }],
    ["unowned", { hostId: "host", id: "unowned-workspace" }],
  ]);
  const empty = (key: string): TreeNode => ({ kind: "workspace", key, agentKey: null, children: [] });
  const ordinary = (key: string): TreeNode => ({ kind: "agent", key, ownsWorkspace: false, children: [] });
  for (const record of records) {
    const hide = excludedTeamRows([record], viewModel.indexSidebarTeamViews([record]));
    assert.equal(hide(empty("local"), refs, workspaces), true, record.status);
    assert.equal(hide(empty("remote"), refs, workspaces), false, record.status);
    assert.equal(hide(empty("unowned"), refs, workspaces), false, record.status);
    assert.equal(hide({ kind: "workspace", key: "local", agentKey: "ordinary", children: [] }, refs, workspaces), false);
    assert.equal(hide({ kind: "workspace", key: "local", agentKey: "foreign-member", children: [] }, refs, workspaces), false);
    assert.equal(hide({ kind: "workspace", key: "local", agentKey: null, children: [ordinary("ordinary")] }, refs, workspaces), false);
  }
  const ended = records[3];
  const conflicting = { ...team, id: "other", worktrees: [owned] };
  const hideConflict = excludedTeamRows([ended, conflicting], viewModel.indexSidebarTeamViews([ended, conflicting]));
  assert.equal(hideConflict(empty("local"), refs, workspaces), false, "ambiguous worktree ownership remains visible");
  const legacy = { ...team, id: "legacy", workspaceId: "member-workspace" };
  const hideLegacy = excludedTeamRows([ended, legacy], viewModel.indexSidebarTeamViews([ended, legacy]));
  assert.equal(hideLegacy(empty("local"), refs, workspaces), false, "another team's primary binding remains visible");
});

test("only explicitly owned Paseo-generated workspace folder names are hidden for team rows", () => {
  const primary = { hostId: "host", id: "wks_c694c8dd5ea50c83" };
  const memberWorkspace = { hostId: "host", id: "wks_123abc" };
  const owned = { ...team, workspaceOwnership: "dedicated" as const, workspaceId: primary.id, worktrees: [{
    id: "member-tree", workspaceId: memberWorkspace.id, path: "/worktrees/wks-123abc", branch: "fixture/member", baseRef: "main", status: "created" as const,
  }] };
  assert.equal(hideTeamWorktreeFolder(owned, primary, "wks-c694c8dd5ea50c83"), true);
  assert.equal(hideTeamWorktreeFolder(owned, memberWorkspace, "wks-123abc"), true);
  assert.equal(hideTeamWorktreeFolder(owned, primary, "my-feature-folder"), false);
  assert.equal(hideTeamWorktreeFolder(owned, primary, "wks-789"), false);
  assert.equal(hideTeamWorktreeFolder(owned, { ...primary, hostId: "other" }, "wks-c694c8dd5ea50c83"), false);
  assert.equal(hideTeamWorktreeFolder(undefined, primary, "wks-c694c8dd5ea50c83"), false);
  assert.equal(hideTeamWorktreeFolder({ ...owned, workspaceOwnership: undefined }, primary, "wks-c694c8dd5ea50c83"), false);
});

test("hidden team folder chip does not change branch or accessible full path", () => {
  const { react } = createReact();
  const { WorktreeBadge } = loadClient<typeof import("../client/marks")>("client/marks.tsx", [], {
    react,
    modules: {
      "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string, values: unknown) => key + JSON.stringify(values) }) },
      "@getpaseo/plugin/client/ui": { Icon: "Icon" },
      "./look": { showsFolderChip: () => true, worktreeColor: () => "#aaa" },
      "./sidebar-strings": { sidebarText: {} },
    },
  });
  const info = { kind: "git" as const, worktreePath: "/worktrees/wks-123abc", mainWorktreePath: "/repo", isMain: false, branch: "fixture/member", defaultBranch: "main", detached: false, head: "abc1234" };
  const spec = { tone: "linked" as const, label: "fixture/member", folder: "wks-123abc", detached: false };
  const normal = WorktreeBadge({ info, spec, p: p as never });
  const hidden = WorktreeBadge({ info, spec, p: p as never, hideFolder: true });
  assert.ok(textOf(normal).includes("wks-123abc"));
  assert.equal(textOf(hidden), "fixture/member");
  assert.equal(findAll(normal, row => !!row.props.accessibilityLabel)[0].props.accessibilityLabel, findAll(hidden, row => !!row.props.accessibilityLabel)[0].props.accessibilityLabel);
  assert.ok(findAll(hidden, row => !!row.props.accessibilityLabel)[0].props.accessibilityLabel.includes(info.worktreePath));
});

test("team member summary excludes ended, missing and queued members while counting running members", () => {
  const member = (id: string, status: "running" | "idle" | "archived" | "missing" | "queued") => ({
    id, roleId: "review", task: "Review", parentMemberId: null, workspaceId: "workspace",
    agentId: status === "queued" ? null : "agent-" + id, ai, status, createdAt: time,
  });
  assert.deepEqual(activeTeamMembers({ members: [
    member("active", "running"), member("idle", "idle"), member("historical", "archived"),
    member("missing", "missing"), member("queued", "queued"),
  ] }), { n: 2, running: 1 });
});

test("team sidebar hides only a checkout inherited from its explicit logical parent", () => {
  const member = { ...team.leader, id: "member", agentId: "member-agent", roleId: "review", parentMemberId: null, task: "Review" };
  const child = { ...member, id: "child", agentId: "child-agent", parentMemberId: member.id };
  const own = { ...team, members: [member, child] };
  const index = indexTeamViews([own]);
  const memberView = index.byAgent("host", "member-agent")!;
  const childView = index.byAgent("host", "child-agent")!;
  assert.equal(showTeamCheckout(memberView, "workspace", true), false);
  assert.equal(showTeamCheckout(memberView, "different", true), true);
  assert.equal(showTeamCheckout(memberView, "workspace", false), true);
  assert.equal(showTeamCheckout(childView, "workspace", true), false);
  assert.equal(showTeamCheckout(index.byAgent("host", "lead-agent"), "workspace", true), true);
  assert.equal(showTeamCheckout(undefined, "workspace", false), true);
});
