// The sidebar's rows while only a session's background work starts and ends: no turn, no other change.
// Rows read their own session, a folded row the shared facts, and a folded project its workspaces.
import assert from "node:assert/strict";
import { test } from "node:test";
import * as projectOrder from "../shared/project-order.ts";
import { canDeleteSession } from "../client/delete-logic.ts";
import { hasTeamOwnershipHint } from "../shared/team/archive-rpc.ts";
import * as tree from "../shared/tree.ts";
import * as belowSummary from "../client/below-summary.ts";
import * as subagentRows from "../client/subagent-rows-logic.ts";
import { createReact, findAll, loadClient, popupStub, stubModule, typeName } from "./helpers/client-sandbox.ts";
import { sessionFactsModules } from "./helpers/session-facts.ts";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const ref = (id: string) => ({ hostId: "h", id, key: "h:" + id });
const project = ref("project");

function sidebar() {
  const agent = (id: string, workspace: string) => ({ ref: ref(id), id, hostId: "h", workspace: ref(workspace), workspaceId: workspace, provider: "claude", title: id, status: "idle", background: false,
    requiresAttention: false, attentionReason: null, labels: {}, backgroundWork: { count: 0 } });
  const agents: Any[] = [agent("parent", "w-parent"), agent("child", "w-child")];
  const workspaces: Any[] = ["w-parent", "w-child"].map(id => ({ ref: ref(id), id, hostId: "h", project, name: id, title: null, branch: "main", directory: "/repo", kind: "checkout", labels: {},
    indicator: "done", background: false, archivingAt: null, diffStat: null }));
  const { react, mount } = createReact();
  const facts = sessionFactsModules(react, { ownHost: "h", agents: () => agents, workspaces: () => workspaces });
  const find = (rows: Any[]) => (key: Any, select: (row: Any) => unknown) => { const row = rows.find(r => r.ref.key === (key?.key ?? key)); return row ? select(row) : undefined; };
  const marks = loadClient("client/marks.tsx", [], { modules: { "./subagent-rows-logic": subagentRows } });
  const { WorkspaceRow, AgentRow, ProjectRow } = loadClient<Any>("client/nested-sidebar.tsx", ["WorkspaceRow", "AgentRow", "ProjectRow"], { react, modules: {
    ...facts, "./marks": marks, "./subagent-rows-logic": subagentRows, "./below-summary": belowSummary, "../shared/tree": tree, "../shared/project-order": projectOrder,
    "../shared/team/archive-rpc": { hasTeamOwnershipHint }, "./delete-logic": { canDeleteSession }, "./popup-menu": popupStub(react as Any),
    "@getpaseo/plugin/client": stubModule({ useAgent: find(agents), useWorkspace: find(workspaces), useProject: () => ({ name: "Repo", root: "/repo" }), useTranslation: () => ({ t: (key: string) => key }) }),
    "./archive": stubModule({ useArchive: () => ({ confirming: false, queued: false, begin() {} }), ArchiveModal: "ArchiveModal" }),
    "./delete": stubModule({ useDelete: () => ({ confirming: false, begin() {} }), DeleteSessionModal: "DeleteSessionModal" }),
    "./rename": stubModule({ useRename: () => ({ editing: false, begin() {} }), useProjectRename: () => ({ editing: false, begin() {} }), RenameModal: "RenameModal", workspaceRowLabel: ({ name }: Any) => name }),
    "./hide-project": stubModule({ useHideProject: () => ({ begin() {} }), HideProjectModal: "HideProjectModal" }),
    "./team/sidebar-logic": stubModule({ useTeamRowPresentation: () => undefined, showTeamCheckout: () => false }),
  } });
  const child = { kind: "agent", key: ref("child").key, ownsWorkspace: true, children: [] };
  const top = { kind: "workspace", key: ref("w-parent").key, agentKey: ref("parent").key, sharedWorkspace: false, children: [child] };
  const context = () => {
    const activity = new Map<string, Any[]>();
    for (const a of agents) for (const key of subagentRows.soloActivityGroups(a, marks.isAgentTurnActive(a.status))) activity.set(key, [...(activity.get(key) ?? []), a.ref]);
    const solo = subagentRows.soloActivityByParent(agents.map(a => a.ref), [...activity].map(([key, items]) => ({ key, items })), () => null);
    return stubModule({
      p: { worktrees: ["#1", "#2"] }, solo, subagents: () => null, subagentRunning: (key: string) => subagentRows.soloRunning(solo.get(key)), hasPendingPermission: () => false, liveWorkspace: () => true,
      agentRefs: new Map(agents.map(a => [a.ref.key, a.ref])), workspaceRefs: new Map(workspaces.map(w => [w.ref.key, w.ref])), agentWorkspace: new Map(agents.map(a => [a.ref.key, a.workspace.key])),
      teams: { byAgent: () => undefined, inWorkspace: () => [] }, view: { active: {}, navigation: {}, layout: { compact: false } }, guard: (fn: Any) => fn, atriumHost: () => true, teamHost: "h",
      projectIndex: new Map(), compact: false, branchesBelow: () => null, rowCheckout: () => null, workspaceName: () => undefined, hostLabel: () => null, folderLabel: () => null, projectAlias: () => undefined,
      createTeam: () => undefined, projectGroupOf: () => null, reordering: false,
    });
  };
  const rowProps = { mergedLeader: false, inRoleGroup: false, depth: 0, lane: null, away: null, fixed: false };
  /** A row draws its inside in a function of whether it is hovered. */
  const drawn = (tree: Any): Any[] => [tree, ...findAll(tree, el => typeof el.props.children === "function").map(el => el.props.children(false))];
  const mark = (component: Any, props: Any, type: string) => {
    const el = findAll(drawn(mount(component, { ...props, ctx: context() }).tree()), item => typeName(item) === type)[0];
    return el ? [el.props.bucket, el.props.background ?? 0] : null;
  };
  const menu = () => {
    const el = findAll(mount(WorkspaceRow, { ...rowProps, node: top, foldNode: top, open: true, ctx: context() }).tree(), item => "onArchive" in item.props)[0]!;
    return [!!el.props.onArchive, !!el.props.onDelete];
  };
  return {
    agents, workspaces, menu,
    own: () => mark(AgentRow, { ...rowProps, node: child, foldNode: child, open: true }, "SessionMarks"),
    row: (open: boolean) => mark(WorkspaceRow, { ...rowProps, node: top, foldNode: top, open }, "SessionMarks"),
    project: () => mark(ProjectRow, { reference: project, open: false, hiddenSessions: 2, hasPendingPermission: false, subagentsRunning: false }, "StatusMark"),
  };
}

test("background work starting and ending shows at once on its row, a folded parent and a folded project", () => {
  const s = sidebar();
  const all = () => ({ own: s.own(), folded: s.row(false), open: s.row(true), project: s.project() });
  const quiet = { own: ["done", 0], folded: ["done", 0], open: ["done", 0], project: null };
  assert.deepEqual(all(), quiet);
  // Only these two values change, as Paseo sends them: the session's count and its workspace's state.
  s.agents[1].backgroundWork = { count: 1 }; s.workspaces[1].indicator = "waiting";
  assert.deepEqual(all(), { own: ["waiting", 1], folded: ["waiting", 0], open: ["done", 0], project: ["waiting", 0] });
  s.agents[1].backgroundWork = { count: 2 };
  assert.deepEqual(s.own(), ["waiting", 2]);
  s.agents[1].backgroundWork = { count: 0 }; s.workspaces[1].indicator = "done";
  assert.deepEqual(all(), quiet);
});

test("a session with only background work left is still not offered for archiving or deletion", () => {
  const s = sidebar();
  assert.deepEqual(s.menu(), [true, true]);
  s.agents[0].backgroundWork = { count: 1 }; s.workspaces[0].indicator = "waiting";
  assert.deepEqual(s.row(true), ["waiting", 1]);
  assert.deepEqual(s.menu(), [false, false]);
  s.agents[0].backgroundWork = { count: 0 }; s.workspaces[0].indicator = "done";
  assert.deepEqual(s.menu(), [true, true]);
});
