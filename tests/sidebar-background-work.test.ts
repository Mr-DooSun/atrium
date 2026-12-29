// The sidebar's rows while only a session's background work starts and ends: no turn, no other change.
// Rows read their own session, a folded row the shared facts, and a folded project its workspaces.
import assert from "node:assert/strict";
import { test } from "node:test";
import * as folder from "../shared/chat/folder.ts";
import * as settings from "../shared/chat/settings.ts";
import * as projectOrder from "../shared/project-order.ts";
import * as deleteLogic from "../client/delete-logic.ts";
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
    "../shared/team/archive-rpc": { hasTeamOwnershipHint }, "./delete-logic": deleteLogic, "./popup-menu": popupStub(react as Any),
    "@getpaseo/plugin/client": stubModule({ useAgent: find(agents), useWorkspace: find(workspaces), useProject: () => ({ name: "Repo", root: "/repo" }), useTranslation: () => ({ t: (key: string) => key }) }),
    "./archive": stubModule({ useArchive: () => ({ confirming: false, queued: false, begin() {} }), ArchiveModal: "ArchiveModal" }),
    "./delete": stubModule({ useDelete: () => ({ confirming: false, begin() {} }), DeleteSessionModal: "DeleteSessionModal" }),
    "./rename": stubModule({ useRename: () => ({ editing: false, begin() {} }), useProjectRename: () => ({ editing: false, begin() {} }), RenameModal: "RenameModal", workspaceRowLabel: ({ name }: Any) => name }),
    "./hide-project": stubModule({ useHideProject: () => ({ begin() {} }), HideProjectModal: "HideProjectModal" }),
    "./team/sidebar": stubModule({ useTeamAnnotationParts: () => [], useTeamRowPresentation: () => undefined }),
    "./team/sidebar-logic": stubModule({ useTeamRowPresentation: () => undefined, showTeamCheckout: () => false }),
  } });
  const child = { kind: "agent", key: ref("child").key, ownsWorkspace: true, children: [] };
  const top = { kind: "workspace", key: ref("w-parent").key, agentKey: ref("parent").key, sharedWorkspace: false, children: [child] };
  let team: string | null = null;
  const context = () => {
    const activity = new Map<string, Any[]>();
    for (const a of agents) for (const key of subagentRows.soloActivityGroups(a, marks.isAgentTurnActive(a.status))) activity.set(key, [...(activity.get(key) ?? []), a.ref]);
    const solo = subagentRows.soloActivityByParent(agents.map(a => a.ref), [...activity].map(([key, items]) => ({ key, items })), () => null);
    return stubModule({
      p: { worktrees: ["#1", "#2"] }, solo, subagents: () => null, subagentRunning: (key: string) => subagentRows.soloRunning(solo.get(key)), hasPendingPermission: () => false, liveWorkspace: () => true,
      agentRefs: new Map(agents.map(a => [a.ref.key, a.ref])), workspaceRefs: new Map(workspaces.map(w => [w.ref.key, w.ref])), agentWorkspace: new Map(agents.map(a => [a.ref.key, a.workspace.key])),
      managedHost: () => true, openTeam: () => undefined,
      teams: { byAgent: (_host: string, id: string) => team && id === "parent" ? { kind: team, team: { id: "t", hostId: "h", composition: { name: "Team" } }, session: { status: "idle" } } : undefined, inWorkspace: () => [] }, view: { active: {}, navigation: {}, layout: { compact: false } }, guard: (fn: Any) => fn, atriumHost: () => true, teamHost: "h",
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
  /** Whether a row's menu offers to archive and to delete it. */
  const offers = (component: Any, node: Any) => {
    const el = findAll(mount(component, { ...rowProps, node, foldNode: node, open: true, ctx: context() }).tree(), item => "onArchive" in item.props)[0]!;
    return [!!el.props.onArchive, !!el.props.onDelete];
  };
  /** What the menu says instead when the archive has to wait. */
  const blocked = (component: Any, node: Any) =>
    findAll(mount(component, { ...rowProps, node, foldNode: node, open: true, ctx: context() }).tree(), item => "onArchive" in item.props)[0]!.props.archiveBlocked;
  return {
    agents, workspaces, lead: (kind: string | null) => { team = kind; },
    blocked: () => [blocked(WorkspaceRow, top), blocked(AgentRow, child)],
    menu: () => offers(WorkspaceRow, top),
    /** The same row when other sessions share its workspace, so the workspace's state says nothing about it. */
    sharedMenu: () => offers(WorkspaceRow, { ...top, sharedWorkspace: true }),
    childMenu: () => offers(AgentRow, child),
    /** A session opened under another, with a session of its own below it. */
    nestedMenu: () => offers(AgentRow, { kind: "agent", key: ref("parent").key, ownsWorkspace: true, children: [child] }),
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

test("an archive that has to wait stays in the menu and says why", () => {
  const s = sidebar();
  assert.deepEqual(s.blocked(), [undefined, undefined]);
  s.agents[0].backgroundWork = { count: 1 };
  assert.deepEqual(s.blocked(), ["archiveWaitBackground", undefined]);
  s.agents[0].backgroundWork = { count: 0 }; s.workspaces[0].indicator = "waiting";
  assert.deepEqual(s.blocked(), ["archiveWaitWorkspace", undefined], "another session of the workspace has work left");
  s.agents[1].status = "running";
  assert.deepEqual(s.blocked(), ["archiveWaitTurn", "archiveWaitTurn"]);
});

test("a team can be archived from its lead's row while background work is left, but not during a turn", () => {
  const s = sidebar();
  s.lead("leader");
  s.agents[0].backgroundWork = { count: 1 }; s.agents[1].backgroundWork = { count: 1 }; s.workspaces[0].indicator = "waiting";
  assert.deepEqual([s.menu()[0], s.blocked()[0]], [true, undefined]);
  s.agents[1].status = "running";
  assert.deepEqual([s.menu()[0], s.blocked()[0]], [false, "archiveWaitTurn"]);
  s.agents[1].status = "idle"; s.lead("member");
  assert.deepEqual([s.menu()[0], s.blocked()[0]], [false, "archiveWaitBackground"], "a member's session alone still waits");
});

/** How a session with background work left can look: its bucket names the first two before the work. */
const LEFT = {
  "idle": {},
  "an unread finish": { requiresAttention: true, attentionReason: "finished" },
  "a permission request": { requiresAttention: true, attentionReason: "permission" },
};

for (const [name, state] of Object.entries(LEFT)) {
  test(`no row offers to archive or delete a session with background work left (${name})`, () => {
    const s = sidebar();
    // The workspace stays "done" here: each row has to see the work on the session itself.
    const own = () => [s.childMenu(), s.menu(), s.sharedMenu(), s.nestedMenu()];
    Object.assign(s.agents[0], state); Object.assign(s.agents[1], state);
    assert.deepEqual(own(), Array(4).fill([true, true]), "nothing is left to run");
    s.agents[0].backgroundWork = { count: 1 };
    assert.deepEqual(own(), [[true, true], ...Array(3).fill([false, false])], "its own work, which the row below it does not have");
    s.agents[0].backgroundWork = { count: 0 }; s.agents[1].backgroundWork = { count: 2 };
    assert.deepEqual(own(), [[false, false], ...Array(3).fill([true, true])], "of the sessions below a row, only a running turn counts");
    s.agents[1].backgroundWork = { count: 0 };
    assert.deepEqual(own(), Array(4).fill([true, true]), "offered again once the work ends");
  });
}

test("a turn still hides both, on the row and on those above it", () => {
  const s = sidebar();
  s.agents[1].status = "running";
  assert.deepEqual([s.childMenu(), s.menu(), s.sharedMenu(), s.nestedMenu()], Array(4).fill([false, false]));
});

/** The General section with one chat and a session it opened in a project's workspace. */
function general() {
  const rows: Any[] = [["chat", "w-chat", null], ["below", "w-project", ref("chat")]].map(([id, workspace, parentAgent]: Any) => ({ ref: ref(id), id, hostId: "h", workspace: ref(workspace), parentAgent, provider: "claude", title: id,
    status: "idle", background: false, requiresAttention: false, attentionReason: null, labels: {}, backgroundWork: { count: 0 } }));
  const workspaces: Any[] = [["w-chat", "/chats"], ["w-project", "/repo"]].map(([id, root]: Any) => ({ ref: ref(id), id, hostId: "h", projectId: root, projectRootPath: root, project: null, background: false, archivingAt: null, indicator: "done" }));
  const query = (all: Any[]) => ({ where = () => true, groupBy }: Any = {}) => {
    const found = all.filter(where);
    return groupBy ? [...new Set(found.map(groupBy))].map(key => ({ key, items: found.filter(row => groupBy(row) === key).map(row => row.ref) })) : found.map(row => row.ref);
  };
  const { react, mount } = createReact();
  const marks = loadClient("client/marks.tsx", [], { modules: { "./subagent-rows-logic": subagentRows } });
  const { ChatSection, ChatRow } = loadClient<Any>("client/chat.tsx", ["ChatRow"], { react, modules: {
    "./marks": marks, "./subagent-rows-logic": subagentRows, "./popup-menu": popupStub(react as Any), "./delete-logic": deleteLogic, "../shared/team/archive-rpc": { hasTeamOwnershipHint },
    "../shared/chat/folder": folder, "../shared/chat/settings": settings, "./own-host": { useOwnHost: () => "h" }, "./collapsed-store": { useCollapsed: () => [new Set<string>(), () => {}] },
    "./sidebar-directory": { useSidebarDirectory: () => ({ hasAgent: () => true, hasWorkspace: () => true }) }, "./look": stubModule({ ROW: { minHeight: 28, paddingVertical: 4, gap: 0 }, TITLE_LINE: 20 }),
    "./archive": stubModule({ useArchive: () => ({ begin() {} }), NO_EMPTIED: { refs: [], worktrees: 0 } }), "./delete": stubModule({ useDelete: () => ({ begin() {} }) }),
    "@getpaseo/plugin/client": stubModule({ useAgents: query(rows), useWorkspaces: query(workspaces), useAgent: (key: Any, select: Any) => select(rows.find(row => row.ref.key === key.key)), useWorkspace: () => null,
      useHosts: () => [{ serverId: "h", label: "H", status: "online" }], useSettings: () => ({ status: "loading" }), useTranslation: () => ({ t: (key: string) => key }) }),
  } });
  const view = { active: {}, layout: { compact: false }, navigation: { openProject() {} } };
  const menu = () => {
    const [row, ...others] = findAll(mount(ChatSection, { view, p: {}, chatDir: "/chats", launcher: { start: async () => {} }, showPanes: true }).tree(), el => typeName(el) === "ChatRow");
    assert.deepEqual([row!.props.reference.key, others.length], [ref("chat").key, 0]);
    const el = findAll(mount(ChatRow, row!.props).tree(), item => "onArchive" in item.props)[0]!;
    return [!!el.props.onArchive, !!el.props.onDelete];
  };
  return { chat: rows[0], below: rows[1], menu };
}

for (const [name, state] of Object.entries(LEFT)) {
  test(`General does not offer to archive or delete a chat with background work left (${name})`, () => {
    const g = general();
    Object.assign(g.chat, state); Object.assign(g.below, state);
    assert.deepEqual(g.menu(), [true, true]);
    g.chat.backgroundWork = { count: 1 };
    assert.deepEqual(g.menu(), [false, false]);
    g.chat.backgroundWork = { count: 0 }; g.chat.status = "running";
    assert.deepEqual(g.menu(), [false, false], "in a turn");
    g.chat.status = "idle";
    assert.deepEqual(g.menu(), [true, true], "offered again once both end");
    // A session it opened: its background work does not count, and its turn holds back only the deletion.
    g.below.backgroundWork = { count: 1 };
    assert.deepEqual(g.menu(), [true, true]);
    g.below.status = "running";
    assert.deepEqual(g.menu(), [true, false]);
  });
}
