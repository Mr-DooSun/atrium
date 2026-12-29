import { agentFamily } from "../shared/agent-family";
import { hasRunningBackgroundWork } from "../shared/background-work";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentRef, ProjectRef, WorkspaceRef } from "@getpaseo/plugin/client";
import type { ArchiveState, ArchiveTarget } from "../client/archive";
import { previewTeamArchive, executeTeamArchive, hasTeamOwnershipHint, type TeamArchivePlan } from "../shared/team/archive-rpc";
import { createReact, loadClient, plain } from "./helpers/client-sandbox";
import { sessionFactsModules } from "./helpers/session-facts";

const hostId = "fixture-host";
const agent: AgentRef = { kind: "agent", key: "leader", id: "leader", hostId };
const workspace: WorkspaceRef = { kind: "workspace", key: "workspace", id: "workspace", hostId };
const other: WorkspaceRef = { kind: "workspace", key: "other-tree", id: "other-tree", hostId };
const project: ProjectRef = { kind: "project", key: "project", id: "project", hostId };
const target: ArchiveTarget = { kind: "workspace", ref: workspace, rootAgent: agent, worktree: true, hasChanges: true, emptied: { refs: [other], worktrees: 1 } };
const ordinary: TeamArchivePlan = { kind: "ordinary", teamId: null, revision: null, sessionId: null, agentIds: [agent.id], extraAgentIds: [], blockedReason: null };
const close: TeamArchivePlan = { kind: "close", teamId: "team", revision: 7, sessionId: null, agentIds: [agent.id, "detached-member"], extraAgentIds: [], blockedReason: null };
const member: TeamArchivePlan = { kind: "member", teamId: "team", revision: 7, sessionId: "member-session", agentIds: ["detached-member"], extraAgentIds: [], blockedReason: null };

interface HarnessOptions {
  target?: ArchiveTarget;
  ownHost?: string | null;
  agents?: Array<{ id: string; hostId: string; workspaceId: string; ref: { key: string }; labels?: Record<string, string>; metadata?: Record<string, unknown> }>;
  workspaces?: Array<{ id: string; hostId: string; ref: { key: string }; labels?: string[]; metadata?: Record<string, unknown> }>;
  rawWorkspace?: { id: string; metadata?: Record<string, unknown> } | null;
  remoteWorkspace?: (id: string) => unknown | Promise<unknown>;
  rawAgents?: Array<{ id: string; workspaceId: string; status?: string; activeTurn?: unknown; pendingPermissions?: unknown[]; backgroundWork?: { count: number; runningCount?: number }; archivedAt?: string | null; labels?: Record<string, string>; metadata?: Record<string, unknown> }>;
  plan?: TeamArchivePlan;
  preview?: (input: { id: string }) => unknown | Promise<unknown>;
  execute?: (input: { id: string; plan: TeamArchivePlan }) => unknown | Promise<unknown>;
  /** The target host's own Atrium, ready in this window (another installation). */
  route?: boolean;
  /** Workspaces the host's Atrium already archived after their last session went. */
  swept?: string[];
  /** What Paseo answers to a workspace archive. */
  workspaceArchive?: Record<string, unknown>;
}
function harness(options: HarnessOptions = {}) {
  const { react, mount } = createReact();
  const calls: unknown[][] = [];
  const hides: { ids: string[]; settled: boolean | null }[] = [];
  const refreshed: string[] = [];
  const archived = new Set<string>();
  const archivedWorkspaces = new Set<string>(options.swept ?? []);
  const remote = loadClient<{ checkRemoteArchive: typeof import("../client/team/remote-archive").checkRemoteArchive }>("client/team/remote-archive.ts", [], {
    modules: {
      "../../shared/agent-family": { agentFamily },
      "../../shared/background-work": { hasRunningBackgroundWork },
      "../../shared/team/archive-rpc": { hasTeamOwnershipHint },
      "@getpaseo/plugin/client": { getPaseoClient: () => ({
        agents: { list: async () => ({ entries: (options.rawAgents ?? []).map(agent => ({ agent: { status: "idle", activeTurn: null, pendingPermissions: [], ...agent, ...(archived.has(agent.id) ? { archivedAt: "2026-12-01" } : {}) } })), pageInfo: { hasMore: false } }),
          ref: (id: string) => ({ archive: async () => { calls.push(["agent archive", id]); archived.add(id); } }) },
        workspaces: { ref: (id: string) => ({ refresh: async () => {
          calls.push(["remote refresh", id]);
          return options.remoteWorkspace ? options.remoteWorkspace(id) : options.rawWorkspace ?? null;
        } }) },
      }) },
    },
  });
  // Calls the route makes run on the target host's Atrium, recorded apart from this one's.
  const rpc = (definition: unknown, via: string) => async (raw: { id: string; plan: TeamArchivePlan }) => {
    const input = plain(raw);
    if (definition === previewTeamArchive) {
      calls.push([via + "preview", input]);
      if (options.preview) return options.preview(input);
      const ids = input.id === other.id || archived.has(agent.id) ? [] : [agent.id];
      return { status: "ready", plan: options.plan ?? { ...ordinary, agentIds: ids } };
    }
    assert.equal(definition, executeTeamArchive);
    calls.push([via + "execute", input]);
    return options.execute ? options.execute(input) : { status: "ordinary" };
  };
  const route = { archivePreview: rpc(previewTeamArchive, "route "), archiveExecute: rpc(executeTeamArchive, "route ") };
  const { useArchive } = loadClient<{ useArchive(target: ArchiveTarget, project: ProjectRef, openProject: (ref: ProjectRef) => void): ArchiveState }>("client/archive.tsx", [], {
    react,
    modules: {
      "../shared/team/archive-rpc": { previewTeamArchive, executeTeamArchive, hasTeamOwnershipHint },
      "./team/remote-archive": remote,
      "./archiving-store": { ARCHIVED_HIDE_MS: 1, ORDINARY_HIDE_MS: 1, hideArchiving: (_host: string, ids: string[]) => {
        const hide: (typeof hides)[number] = { ids: [...ids], settled: null };
        hides.push(hide);
        return (done: boolean) => { hide.settled ??= done; };
      } },
      "./sidebar-directory": { refreshSidebarDirectory: (id: string) => refreshed.push(id) },
      ...sessionFactsModules(react, { ownHost: options.ownHost === undefined ? hostId : options.ownHost, agents: () => options.agents ?? [], workspaces: () => options.workspaces ?? [] }),
      "./team/host-routes": { getReadyTeamRoute: (id: string) => options.route && id === hostId ? route : null },
      "@getpaseo/plugin/client": {
        useTranslation: () => ({ t: (key: string) => key }),
        useRpc: (definition: unknown) => rpc(definition, ""),
        usePaseo: () => ({
          agents: { ref: (ref: AgentRef) => ({ archive: async () => { calls.push(["agent archive", ref.id]); archived.add(ref.id); } }) },
          workspaces: { ref: (ref: WorkspaceRef) => ({ refresh: async () => options.rawWorkspace ?? (archivedWorkspaces.has(ref.id) ? null : { id: ref.id, archivingAt: null }), archive: async () => { calls.push(["workspace archive", ref.id]); return options.workspaceArchive ?? { error: null }; } }) },
        }),
      },
      "@getpaseo/plugin/client/ui": { useToast: () => ({ show: (message: string) => calls.push(["success", message]), error: (message: string) => calls.push(["error", message]) }) },
    },
  });
  const state = mount((current: ArchiveTarget) => useArchive(current, project, ref => calls.push(["open", ref.id])), options.target ?? target);
  return { calls, hides, state, refreshed, begin: async () => { await state.tree().begin(); }, confirm: async () => { await state.tree().confirm(); } };
}
const operations = (calls: unknown[][]) => calls.filter(call => ["agent archive", "workspace archive", "success", "open"].includes(String(call[0])));

test("ordinary workspace archive executes the approved preview before existing workspace/agent APIs", async () => {
  const h = harness();
  await h.begin();
  assert.equal(h.state.tree().confirmHidden, false);
  await h.confirm();
  assert.deepEqual(h.calls[2], ["execute", { hostId, kind: "workspace", id: workspace.id, plan: ordinary }]);
  assert.deepEqual(h.calls.slice(0, 2), [
    ["preview", { hostId, kind: "workspace", id: workspace.id }],
    ["open", project.id],
  ]);
  assert.deepEqual(operations(h.calls), [["open", project.id], ["agent archive", agent.id], ["workspace archive", workspace.id], ["workspace archive", other.id], ["success", "archiveDone"]]);
});

test("team close archives through lifecycle only, including a detached member; dirty and emptied worktrees are retained", async () => {
  const h = harness({ plan: close, execute: () => ({ status: "completed", team: { id: "team", status: "closed" } }) });
  await h.begin();
  assert.deepEqual(plain(h.state.tree().plan), close);
  await h.confirm();
  assert.deepEqual([h.calls[0], h.calls[2]], [["preview", { hostId, kind: "workspace", id: workspace.id }], ["execute", { hostId, kind: "workspace", id: workspace.id, plan: close }]]);
  assert.deepEqual(operations(h.calls), [["open", project.id], ["success", "archiveTeamDone"]]);
  assert.equal(h.state.tree().confirming, false);
});

test("the team dialog names the sessions whose background work ends, and only those", async () => {
  const row = (id: string, title: string | null, count: number) => ({ ref: { hostId, id, key: `${hostId}:${id}` }, id, hostId, workspaceId: workspace.id, title, status: "idle", labels: {}, backgroundWork: { count } });
  const agents = [row(agent.id, "Lead", 0), row("ci", "CI", 2), row("elsewhere", "Not in the team", 1)];
  const h = harness({ plan: { ...close, agentIds: [agent.id, "ci"] }, agents });
  await h.begin();
  assert.deepEqual(plain(h.state.tree().backgroundLeft), ["CI · archiveWaitBackground"]);
  assert.equal(h.state.tree().confirmHidden, false, "it does not hold the archive back");
  const single = harness({ agents });
  await single.begin();
  assert.deepEqual(plain(single.state.tree().backgroundLeft), [], "an ordinary archive is refused by the host instead");
});

test("archiving one member requires its actual terminal state, without closing the team or archiving its worktree", async () => {
  const h = harness({ target: { kind: "agent", ref: { ...agent, id: "detached-member" }, emptied: target.emptied }, plan: member,
    execute: () => ({ status: "completed", team: { status: "active", members: [{ id: "member-session", status: "archived" }], previousLeaders: [], planner: null } }) });
  await h.begin(); await h.confirm();
  assert.deepEqual(operations(h.calls), [["open", project.id], ["success", "archiveMemberDone"]]);
});

test("partial closure is not successful and a retry starts with fresh preview rather than ordinary fallback", async () => {
  let plan = close;
  let attempts = 0;
  const h = harness({ preview: () => ({ status: "ready", plan }), execute: () => ++attempts === 1 ? { status: "pending", team: { status: "closing" } } : { status: "completed", team: { status: "closed" } } });
  await h.begin(); await h.confirm();
  assert.deepEqual(operations(h.calls), [["open", project.id]]);
  assert.deepEqual(h.calls.filter(c => c[0] === "error"), [["error", "archiveTeamPending"]]);
  assert.deepEqual(h.hides.map(hide => hide.settled), [false]);
  assert.equal(h.state.tree().confirming, false);
  assert.deepEqual(h.refreshed, [hostId]);
  plan = { ...close, revision: 12, agentIds: [agent.id] };
  await h.begin(); await h.confirm();
  assert.deepEqual(h.calls.filter(c => c[0] === "execute").map(c => (c[1] as { plan: TeamArchivePlan }).plan.revision), [7, 12]);
  assert.deepEqual(operations(h.calls), [["open", project.id], ["open", project.id], ["success", "archiveTeamDone"]]);
});

test("unverified completion or changed operation kind never enters ordinary archive APIs", async () => {
  for (const result of [{ status: "ordinary" }, { status: "completed", team: { status: "closing" } }, { status: "error", code: "request-conflict" }]) {
    const h = harness({ plan: close, execute: () => result });
    await h.begin(); await h.confirm();
    assert.deepEqual(operations(h.calls), [["open", project.id]]);
    assert.deepEqual(h.calls.filter(c => c[0] === "error"), [["error", "archiveUnavailable"]]);
    assert.deepEqual(h.hides.map(hide => hide.settled), [false], "the rows come back");
  }
});

test("busy, permission, foreign descendants, shared or historical targets cannot be confirmed", async () => {
  for (const reason of ["busy", "foreign-descendants", "shared-workspace", "historical-session", "ambiguous", "unavailable"] as const) {
    const h = harness({ plan: { ...close, blockedReason: reason } });
    await h.begin();
    assert.equal(h.state.tree().confirmHidden, true);
    await h.confirm();
    assert.equal(h.calls.length, 1);
  }
});

test("sessions opened under the team can be archived along only after the user agrees", async () => {
  const asking = { ...close, extraAgentIds: ["helper"], blockedReason: "foreign-descendants" as const };
  const agreed = { ...close, extraAgentIds: ["helper"] };
  const h = harness({
    preview: input => ({ status: "ready", plan: (input as { includeDescendants?: boolean }).includeDescendants ? agreed : asking }),
    execute: () => ({ status: "completed", team: { status: "closed", members: [], previousLeaders: [], planner: null } }),
  });
  await h.begin();
  const state = h.state.tree();
  assert.equal(state.consent, true);
  assert.equal(state.confirmHidden, false, "the one resolvable block offers its action");
  assert.deepEqual(state.extraTitles, ["archiveUntitledSession"], "an untitled session is named as such, never by its ID");
  await h.confirm();
  const previews = h.calls.filter(call => call[0] === "preview").map(call => call[1]);
  assert.deepEqual(previews.at(-1), { hostId, kind: "workspace", id: workspace.id, includeDescendants: true });
  const executed = h.calls.find(call => call[0] === "execute")?.[1] as { includeDescendants?: boolean; plan: TeamArchivePlan };
  assert.equal(executed.includeDescendants, true);
  assert.deepEqual(executed.plan, agreed);

  // If the sessions changed after the dialog opened, nothing runs and the new plan is shown.
  const changed = harness({ preview: input => ({ status: "ready", plan: (input as { includeDescendants?: boolean }).includeDescendants ? { ...agreed, extraAgentIds: ["helper", "new"] } : asking }) });
  await changed.begin(); await changed.confirm();
  assert.equal(changed.calls.some(call => call[0] === "execute"), false);
});

test("unavailable RPC, unknown host and a remote read with no live session fail closed", async () => {
  for (const opts of [
    { preview: () => { throw Error("RPC unsupported"); } },
    { ownHost: null },
    { ownHost: "other-host", agents: [{ id: agent.id, hostId, workspaceId: workspace.id, ref: agent, labels: { "atrium.team-id": "team" } }] },
  ]) {
    const h = harness(opts);
    await h.begin(); await h.confirm();
    assert.deepEqual(operations(h.calls), []);
    assert.equal(h.state.tree().confirmHidden, true);
  }
});

test("cancel while preview is in flight cannot apply the old plan", async () => {
  let release!: (response: unknown) => void;
  const response = new Promise(resolve => { release = resolve; });
  const h = harness({ preview: () => response });
  const pending = h.begin();
  assert.equal(h.state.tree().confirmHidden, false, "the question does not wait for the check");
  h.state.tree().cancel();
  release({ status: "ready", plan: close });
  await pending;
  assert.equal(h.state.tree().confirming, false);
  await h.confirm();
  assert.deepEqual(operations(h.calls), []);
});


test("ordinary archive retains an emptied workspace which is now team-owned", async () => {
  let primary = 0;
  const h = harness({ preview: input => ({ status: "ready", plan: input.id === other.id ? close : ++primary === 1 ? ordinary : { ...ordinary, agentIds: [] } }) });
  await h.begin(); await h.confirm();
  assert.deepEqual(operations(h.calls), [["open", project.id], ["agent archive", agent.id], ["workspace archive", workspace.id]]);
  assert.ok(h.calls.some(call => call[0] === "error" && call[1] === "archiveEmptiedFailed"));
  assert.equal(h.calls.some(call => call[0] === "execute" && (call[1] as {id: string}).id === other.id), false);
});

test("remote workspace ownership hint blocks ordinary fallback even with no visible member", async () => {
  const h = harness({ ownHost: "other-host", workspaces: [{ id: workspace.id, hostId, ref: workspace, metadata: { "atrium.team.workspace": {} } }] });
  await h.begin(); await h.confirm();
  assert.deepEqual(operations(h.calls), []);
  assert.equal(h.state.tree().confirmHidden, true);
});

test("a stale preview cannot be applied after the target changes", async () => {
  let release!: (response: unknown) => void;
  const response = new Promise(resolve => { release = resolve; });
  const h = harness({ preview: () => response });
  const pending = h.begin();
  h.state.update({ kind: "agent", ref: agent, emptied: { refs: [], worktrees: 0 } });
  release({ status: "ready", plan: close });
  await pending; await h.confirm();
  assert.deepEqual(operations(h.calls), []);
  assert.equal(h.calls.length, 1);
});


test("remote ordinary workspace needs fresh raw evidence both at preview and confirmation, and archives what it emptied", async () => {
  const h = harness({ ownHost: "other-host", rawAgents: [{ id: agent.id, workspaceId: workspace.id }], remoteWorkspace: id => ({ id, status: "done" }) });
  await h.begin(); assert.equal(h.state.tree().confirmHidden, false); await h.confirm();
  assert.deepEqual(h.calls.filter(call => call[0] === "remote refresh").map(call => call[1]), [workspace.id, workspace.id, workspace.id, other.id]);
  assert.deepEqual(operations(h.calls), [["open", project.id], ["agent archive", agent.id], ["workspace archive", workspace.id], ["workspace archive", other.id], ["success", "archiveDone"]]);
});

test("a remote emptied workspace which still has a live session or is busy is kept", async () => {
  for (const opts of [
    { rawAgents: [{ id: agent.id, workspaceId: workspace.id }, { id: "helper", workspaceId: other.id }], remoteWorkspace: (id: string) => ({ id, status: "done" }) },
    { rawAgents: [{ id: agent.id, workspaceId: workspace.id }], remoteWorkspace: (id: string) => ({ id, status: id === other.id ? "running" : "done" }) },
  ]) {
    const h = harness({ ownHost: "other-host", ...opts });
    await h.begin(); await h.confirm();
    assert.deepEqual(operations(h.calls), [["open", project.id], ["agent archive", agent.id], ["workspace archive", workspace.id]]);
    assert.ok(h.calls.some(call => call[0] === "error" && call[1] === "archiveEmptiedFailed"));
  }
});

test("an idle remote team session can be archived once the dialog has said it is a team session", async () => {
  const teamAgent = { id: agent.id, workspaceId: workspace.id, labels: { "atrium.team-id": "team" } };
  const h = harness({ ownHost: "other-host", rawAgents: [teamAgent], remoteWorkspace: id => ({ id, status: "done" }),
    agents: [{ ...teamAgent, hostId, ref: agent }] });
  await h.begin();
  assert.equal(h.state.tree().remoteTeam, true);
  assert.equal(h.state.tree().confirmHidden, false);
  await h.confirm();
  assert.deepEqual(operations(h.calls), [["open", project.id], ["agent archive", agent.id], ["workspace archive", workspace.id], ["workspace archive", other.id], ["success", "archiveDone"]]);
});

test("a busy remote team session is never archived", async () => {
  const h = harness({ ownHost: "other-host", rawAgents: [{ id: agent.id, workspaceId: workspace.id, status: "running", labels: { "atrium.team-id": "team" } }], remoteWorkspace: id => ({ id }) });
  await h.begin(); await h.confirm();
  assert.equal(h.state.tree().error, "archiveBlockedBusy");
  assert.equal(h.state.tree().confirmHidden, true);
  assert.deepEqual(operations(h.calls), []);
});

test("a remote session with background work left, its own or a sub-session's, is never archived", async () => {
  const child = { id: "child", workspaceId: other.id, labels: { "paseo.parent-agent-id": agent.id } };
  const root = { id: agent.id, workspaceId: workspace.id };
  for (const rawAgents of [[{ ...root, backgroundWork: { count: 1 } }], [root, { ...child, backgroundWork: { count: 1 } }]]) {
    const h = harness({ ownHost: "other-host", rawAgents, remoteWorkspace: id => ({ id, status: "waiting" }) });
    await h.begin(); await h.confirm();
    assert.equal(h.state.tree().error, "archiveBlockedBusy");
    assert.deepEqual(operations(h.calls), []);
  }
  const done = harness({ ownHost: "other-host", rawAgents: [{ ...root, backgroundWork: { count: 1, runningCount: 0 } }], remoteWorkspace: id => ({ id, status: "done" }) });
  await done.begin();
  assert.equal(done.state.tree().confirmHidden, false);
});

test("a whole team on another host is sent to that host's Atrium", async () => {
  const h = harness({ ownHost: "other-host", target: { kind: "team", ref: { hostId, id: "team" }, emptied: { refs: [], worktrees: 0 } } as unknown as ArchiveTarget });
  await h.begin(); await h.confirm();
  assert.equal(h.state.tree().error, "archiveRemoteTeamHost");
  assert.deepEqual(operations(h.calls), []);
});

test("remote team ownership discovered at confirmation requires consent and preserves the managed checkout", async () => {
  let reads = 0;
  const h = harness({ ownHost: "other-host", rawAgents: [{ id: agent.id, workspaceId: workspace.id }], remoteWorkspace: id => id === workspace.id && ++reads === 1 ? { id } : { id, metadata: { "atrium.team.workspace": {} } } });
  await h.begin(); assert.equal(h.state.tree().remoteTeam, false); await h.confirm();
  assert.deepEqual(operations(h.calls), []);
  assert.equal(h.state.tree().remoteTeam, true);
  assert.equal(h.state.tree().confirmHidden, false);
  await h.confirm();
  assert.deepEqual(operations(h.calls), [["open", project.id], ["agent archive", agent.id]]);
  assert.deepEqual(h.refreshed, [hostId, hostId]);
});

test("remote workspace with no current occupants or failed raw lookup cannot fall through", async () => {
  for (const opts of [ { rawAgents: [] }, { rawAgents: [{ id: agent.id, workspaceId: workspace.id }], rawWorkspace: null } ]) {
    const h = harness({ ownHost: "other-host", ...opts });
    await h.begin(); await h.confirm();
    assert.deepEqual(operations(h.calls), []);
    assert.equal(h.state.tree().confirmHidden, true);
  }
});

const standalone: ArchiveTarget = {
  kind: "workspace", ref: workspace, rootAgent: null, worktree: false, hasChanges: false,
  emptied: { refs: [], worktrees: 0 },
};
const rawLocal = {
  id: workspace.id, title: "Aiur", workspaceKind: "local_checkout", workspaceDirectory: "/tmp/tool-aiur",
  projectRootPath: "/tmp/tool-aiur", metadata: {}, status: "done",
};

test("an existing standalone checkout archives only the workspace after two host-specific checks", async () => {
  for (const kind of ["directory", "local_checkout"]) {
    const h = harness({ target: standalone, ownHost: "different", remoteWorkspace: () => ({ ...rawLocal, workspaceKind: kind }) });
    await h.begin();
    assert.equal(h.state.tree().confirmHidden, false);
    await h.confirm();
    assert.deepEqual(h.calls.filter(c => c[0] === "remote refresh"), [["remote refresh", workspace.id], ["remote refresh", workspace.id]]);
    assert.deepEqual(operations(h.calls), [["open", project.id], ["workspace archive", workspace.id], ["success", "archiveDone"]]);
  }
});

test("an empty workspace preview never authorizes archiving a session that appeared afterwards", async () => {
  const rawAgents: NonNullable<HarnessOptions["rawAgents"]> = [];
  const h = harness({ target: standalone, ownHost: "different", rawAgents, remoteWorkspace: () => rawLocal });
  await h.begin();
  assert.equal(h.state.tree().confirmHidden, false);
  rawAgents.push({ id: agent.id, workspaceId: workspace.id });
  await h.confirm();
  assert.equal(h.state.tree().error, "workspaceBarCheckFailed");
  assert.deepEqual(operations(h.calls), []);

  const changed = harness({ target: standalone, ownHost: "different", remoteWorkspace: () => rawLocal });
  await changed.begin();
  changed.state.update({ ...standalone, rootAgent: agent });
  await changed.confirm();
  assert.deepEqual(operations(changed.calls), []);
});

test("only a verified local root qualifies; archived team sessions make the empty fallback a team archive", async () => {
  for (const change of [
    { id: "different" }, { workspaceKind: "worktree", diffStat: { additions: 1 } },
    { project: { checkout: { isPaseoOwnedWorktree: true } } }, { gitRuntime: { isPaseoOwnedWorktree: true } },
    { background: true }, { workspaceDirectory: "/tmp/elsewhere" }, { status: "running" }, { status: "needs_input" },
    { metadata: undefined },
  ]) {
    const h = harness({ target: standalone, ownHost: "different", remoteWorkspace: () => ({ ...rawLocal, ...change }) });
    await h.begin(); await h.confirm();
    assert.equal(h.state.tree().confirmHidden, true);
    assert.deepEqual(operations(h.calls), []);
  }
  const h = harness({ target: standalone, ownHost: "different", remoteWorkspace: () => rawLocal,
    rawAgents: [{ id: agent.id, workspaceId: workspace.id, labels: { "atrium.team-id": "owner" }, archivedAt: "2026-12-01" }] });
  await h.begin();
  assert.equal(h.state.tree().remoteTeam, true);
  await h.confirm();
  assert.deepEqual(operations(h.calls), [["open", project.id], ["workspace archive", workspace.id], ["success", "archiveDone"]]);
});

test("unknown host and owner RPC failure do not misdirect a standalone row to team management", async () => {
  for (const options of [{ ownHost: null }, { preview: () => { throw Error("RPC unavailable"); } },
    { ownHost: "different", remoteWorkspace: () => null }]) {
    const h = harness({ ...options, target: standalone });
    await h.begin(); await h.confirm();
    assert.equal(h.state.tree().error, "workspaceBarCheckFailed");
    assert.deepEqual(operations(h.calls), []);
  }
});

const emptyTree: ArchiveTarget = { ...standalone, worktree: true };
const rawTree = { ...rawLocal, workspaceKind: "worktree", workspaceDirectory: "/tmp/wt/aiur-1",
  gitRuntime: { isDirty: false, aheadOfOrigin: 0, aheadBehind: { ahead: 0, behind: 3 } } };

test("an empty remote worktree with missing data is never archived", async () => {
  const h = harness({ target: emptyTree, ownHost: "different" });
  await h.begin(); await h.confirm();
  assert.equal(h.state.tree().error, "workspaceBarCheckFailed");
  assert.deepEqual(operations(h.calls), []);
});

test("an empty remote worktree with changes, unpushed commits or unknown state points to its host", async () => {
  for (const gitRuntime of [
    { isDirty: true, aheadOfOrigin: 0 },
    { isDirty: false, aheadOfOrigin: 2 },
    { isDirty: false, aheadOfOrigin: null, aheadBehind: { ahead: 1, behind: 0 } },
    { isDirty: null, aheadOfOrigin: 0 },
    null,
  ]) {
    const h = harness({ target: emptyTree, ownHost: "different", remoteWorkspace: () => ({ ...rawTree, gitRuntime }) });
    await h.begin(); await h.confirm();
    assert.equal(h.state.tree().error, "workspaceBarRemoteWorktreeChanges", JSON.stringify(gitRuntime));
    assert.deepEqual(operations(h.calls), []);
  }
});

test("a clean, pushed empty worktree on a host without Atrium archives after two checks there", async () => {
  for (const gitRuntime of [rawTree.gitRuntime, { isDirty: false, aheadOfOrigin: null, aheadBehind: { ahead: 0, behind: 0 } }]) {
    const h = harness({ target: emptyTree, ownHost: "different", remoteWorkspace: () => ({ ...rawTree, gitRuntime }) });
    await h.begin();
    assert.equal(h.state.tree().confirmHidden, false);
    await h.confirm();
    assert.deepEqual(h.calls.filter(c => c[0] === "remote refresh"), [["remote refresh", workspace.id], ["remote refresh", workspace.id]]);
    assert.deepEqual(operations(h.calls), [["open", project.id], ["workspace archive", workspace.id], ["success", "archiveDone"]]);
  }
});

test("an empty remote worktree that is team-owned, busy, or got a session is kept", async () => {
  const cases: HarnessOptions[] = [
    { remoteWorkspace: () => ({ ...rawTree, metadata: { "atrium.team.id": "t" } }) },
    { remoteWorkspace: () => ({ ...rawTree, status: "running" }) },
    { remoteWorkspace: () => rawTree, rawAgents: [{ id: "new", workspaceId: workspace.id }] },
  ];
  for (const opts of cases) {
    const h = harness({ target: emptyTree, ownHost: "different", ...opts });
    await h.begin(); await h.confirm();
    assert.notEqual(h.state.tree().error, null);
    assert.deepEqual(operations(h.calls), []);
  }
});

test("a workspace archive Paseo blocked with warnings is reported, not shown as done", async () => {
  const h = harness({ target: emptyTree, ownHost: "different", remoteWorkspace: () => rawTree,
    rawWorkspace: undefined, workspaceArchive: { error: null, archivedAt: null, warnings: [{ kind: "dirty" }] } });
  await h.begin(); await h.confirm();
  assert.deepEqual(h.calls.filter(c => c[0] === "error"), [["error", "workspaceBarArchiveWarned"]]);
  assert.equal(h.calls.some(c => c[0] === "success"), false);
});

test("a mixed-host root or cleanup list cannot authorize an archive, even for matching IDs", async () => {
  for (const mixed of [
    { ...target, rootAgent: { ...agent, hostId: "other-host" } },
    { ...target, emptied: { refs: [{ ...other, hostId: "other-host" }], worktrees: 1 } },
  ] as ArchiveTarget[]) {
    const h = harness({ target: mixed });
    await h.begin(); await h.confirm();
    assert.deepEqual(operations(h.calls), []);
    assert.equal(h.state.tree().confirmHidden, true);
  }
});

test("changing which workspaces will be emptied invalidates an open confirmation", async () => {
  const h = harness();
  await h.begin();
  h.state.update({ ...target, emptied: { refs: [{ ...other, id: "replacement" }], worktrees: 1 } });
  await h.confirm();
  assert.deepEqual(operations(h.calls), []);
});

test("a new idle session in a local cleanup workspace is kept and the host reconciles", async () => {
  let primary = 0;
  const h = harness({ preview: input => ({ status: "ready", plan: input.id === other.id
    ? { ...ordinary, agentIds: ["new"] } : ++primary === 1 ? ordinary : { ...ordinary, agentIds: [] } }) });
  await h.begin(); await h.confirm();
  assert.deepEqual(operations(h.calls), [["open", project.id], ["agent archive", agent.id], ["workspace archive", workspace.id]]);
  assert.ok(h.calls.some(c => c[0] === "error" && c[1] === "archiveEmptiedFailed"));
  assert.deepEqual(h.refreshed, [hostId]);
});

test("the remote root must still occupy this workspace and have no unrelated siblings", async () => {
  for (const mode of ["replace", "add"]) {
    const rawAgents = [{ id: agent.id, workspaceId: workspace.id }];
    const h = harness({ ownHost: "other-host", rawAgents, remoteWorkspace: id => ({ id, status: "done" }) });
    await h.begin();
    if (mode === "replace") rawAgents.length = 0;
    rawAgents.push({ id: "replacement", workspaceId: workspace.id });
    await h.confirm();
    assert.deepEqual(operations(h.calls), []);
    assert.deepEqual(h.refreshed, [hostId]);
  }
});

test("remote emptied team worktrees remain available to the team", async () => {
  const h = harness({ ownHost: "other-host",
    rawAgents: [{ id: agent.id, workspaceId: workspace.id }],
    remoteWorkspace: id => id === other.id ? { id, workspaceKind: "worktree", status: "done", metadata: { "atrium.team.workspace": {} } } : { id, status: "done" },
  });
  await h.begin(); await h.confirm();
  assert.deepEqual(operations(h.calls), [["open", project.id], ["agent archive", agent.id], ["workspace archive", workspace.id]]);
  assert.deepEqual(h.refreshed, [hostId]);
});

test("an idle descendant added on the remote host after preview needs a new confirmation", async () => {
  const rawAgents: NonNullable<HarnessOptions["rawAgents"]> = [{ id: agent.id, workspaceId: workspace.id }];
  const h = harness({ ownHost: "other-host", rawAgents, remoteWorkspace: id => ({ id, status: "done" }) });
  await h.begin();
  rawAgents.push({ id: "new", workspaceId: other.id, labels: { "paseo.parent-agent-id": agent.id } });
  await h.confirm();
  assert.deepEqual(operations(h.calls), []);
  assert.equal(h.state.tree().confirmHidden, true);
  assert.deepEqual(h.refreshed, [hostId]);
});

test("a replacement occupant after the session archive keeps the primary workspace", async () => {
  let reads = 0;
  const h = harness({ preview: () => ({ status: "ready", plan: ++reads === 1 ? ordinary : { ...ordinary, agentIds: ["new"] } }) });
  await h.begin(); await h.confirm();
  assert.deepEqual(operations(h.calls), [["open", project.id], ["agent archive", agent.id]]);
  assert.ok(h.calls.some(c => c[0] === "error"));
  assert.deepEqual(h.refreshed, [hostId]);
});

test("a consent check cannot switch the team version behind the same extra IDs", async () => {
  const asking = { ...close, extraAgentIds: ["helper"], blockedReason: "foreign-descendants" as const };
  const h = harness({ preview: input => ({ status: "ready", plan: "includeDescendants" in input
    ? { ...asking, revision: close.revision! + 1, blockedReason: null } : asking }) });
  await h.begin(); await h.confirm();
  assert.equal(h.calls.some(c => c[0] === "execute"), false);
  assert.deepEqual(operations(h.calls), []);
});

test("a queued confirm cannot reuse a cancelled or completed preview", async () => {
  const h = harness();
  await h.begin();
  const cancelled = h.state.tree().confirm;
  h.state.tree().cancel();
  await cancelled();
  assert.deepEqual(operations(h.calls), []);
  await h.begin();
  const accepted = h.state.tree().confirm;
  await Promise.all([accepted(), accepted()]);
  await accepted();
  assert.equal(h.calls.filter(c => c[0] === "agent archive").length, 1);
  assert.deepEqual(h.refreshed, [hostId]);
});

test("remote cascade checks the actual target host and blocks foreign collisions even at confirmation", async () => {
  const rawAgents: NonNullable<HarnessOptions["rawAgents"]> = [
    { id: agent.id, workspaceId: workspace.id },
    { id: "local", workspaceId: other.id, labels: { "paseo.parent-agent-id": agent.id, "paseo.parent-server-id": hostId } },
  ];
  const h = harness({ ownHost: "other-host", rawAgents, remoteWorkspace: id => ({ id, status: "done" }) });
  await h.begin();
  assert.equal(h.state.tree().confirmHidden, false);
  rawAgents[1].labels!["paseo.parent-server-id"] = "other-host";
  await h.confirm();
  assert.deepEqual(operations(h.calls), []);
  assert.equal(h.state.tree().confirmHidden, true);
});

test("a team on another host closes through that host's ready Atrium, not as a lone session", async () => {
  const closed = { status: "closed", members: [], previousLeaders: [], planner: null };
  const h = harness({ ownHost: "other-host", route: true, plan: close, execute: () => ({ status: "completed", team: closed }),
    target: { kind: "agent", ref: agent, emptied: { refs: [], worktrees: 0 } } });
  await h.begin();
  assert.deepEqual(h.state.tree().plan, close);
  await h.confirm();
  assert.deepEqual(h.calls.filter(call => String(call[0]).includes("preview") || String(call[0]).includes("execute")).map(call => call[0]),
    ["route preview", "route execute"]);
  // The team lifecycle archives its sessions; this sidebar archives nothing itself.
  assert.deepEqual(operations(h.calls), [["open", project.id], ["success", "archiveTeamDone"]]);
});

test("sub-sessions in other workspaces are archived before their parent instead of being detached", async () => {
  const child = { id: "child", workspaceId: other.id, labels: { "paseo.parent-agent-id": agent.id } };
  const grandchild = { id: "grandchild", workspaceId: other.id, labels: { "paseo.parent-agent-id": "child" } };
  const late = { id: "late", workspaceId: other.id, labels: { "paseo.parent-agent-id": agent.id } };
  const h = harness({ plan: { ...ordinary, agentIds: [agent.id, "child", "grandchild"] },
    rawAgents: [{ id: agent.id, workspaceId: workspace.id }, child, grandchild, late], remoteWorkspace: id => ({ id, status: "done" }),
    target: { kind: "agent", ref: agent, emptied: { refs: [], worktrees: 0 } } });
  await h.begin(); await h.confirm();
  // Leaf first, root last; a session that joined after the dialog was confirmed is left alone.
  assert.deepEqual(operations(h.calls), [["open", project.id], ["agent archive", "grandchild"], ["agent archive", "child"], ["agent archive", agent.id], ["success", "archiveDone"]]);
});

test("a workspace the host's Atrium already archived counts as archived, not as a failure", async () => {
  let h: ReturnType<typeof harness>;
  h = harness({ swept: [other.id], preview: input => input.id === other.id
    ? { status: "ready", plan: { ...ordinary, agentIds: [], blockedReason: "unavailable" } }
    : { status: "ready", plan: { ...ordinary, agentIds: h.calls.some(call => call[0] === "agent archive") ? [] : [agent.id] } } });
  await h.begin(); await h.confirm();
  assert.deepEqual(operations(h.calls), [["open", project.id], ["agent archive", agent.id], ["workspace archive", workspace.id], ["success", "archiveDone"]]);
  assert.equal(h.calls.some(call => call[0] === "error"), false);
});

test("a workspace that is still there but cannot be emptied is still reported", async () => {
  let h: ReturnType<typeof harness>;
  h = harness({ preview: input => input.id === other.id
    ? { status: "ready", plan: { ...ordinary, agentIds: [], blockedReason: "busy" } }
    : { status: "ready", plan: { ...ordinary, agentIds: h.calls.some(call => call[0] === "agent archive") ? [] : [agent.id] } } });
  await h.begin(); await h.confirm();
  assert.deepEqual(h.calls.filter(call => call[0] === "error"), [["error", "archiveEmptiedFailed"]]);
});

const deferred = () => { let release!: (response: unknown) => void; return { promise: new Promise(resolve => { release = resolve; }), release }; };

test("confirming during the check closes the dialog and archives once the check agrees", async () => {
  const check = deferred();
  let first = true;
  const h = harness({ preview: () => {
    if (first) { first = false; return check.promise; }
    return { status: "ready", plan: { ...ordinary, agentIds: [] } };
  } });
  const begun = h.begin();
  await h.confirm();
  assert.equal(h.state.tree().confirming, false);
  assert.equal(h.state.tree().queued, true);
  assert.deepEqual(operations(h.calls), [], "nothing is archived before the check");
  // Pressing again or cancelling cannot start a second archive or drop this one.
  await h.confirm(); h.state.tree().cancel(); await h.state.tree().begin();
  check.release({ status: "ready", plan: ordinary });
  await begun;
  assert.equal(h.state.tree().queued, false);
  assert.deepEqual(operations(h.calls), [["open", project.id], ["agent archive", agent.id], ["workspace archive", workspace.id], ["workspace archive", other.id], ["success", "archiveDone"]]);
  assert.deepEqual(h.hides, [{ ids: [agent.id, agent.id, workspace.id, other.id], settled: true }]);
});

test("a check that finds more than the dialog said brings the dialog back and archives nothing", async () => {
  for (const plan of [
    { ...ordinary, agentIds: [agent.id, "unseen"] },
    { ...ordinary, blockedReason: "busy" as const },
    close,
  ]) {
    const check = deferred();
    const h = harness({ preview: () => check.promise });
    const begun = h.begin();
    await h.confirm();
    check.release({ status: "ready", plan });
    await begun;
    assert.equal(h.state.tree().confirming, true);
    assert.equal(h.state.tree().queued, false);
    assert.deepEqual(plain(h.state.tree().plan), plan);
    assert.deepEqual(operations(h.calls), []);
    assert.deepEqual(h.hides, []);
  }
});

test("an early confirm whose check fails, or whose row changed meanwhile, returns with the reason", async () => {
  for (const change of [false, true]) {
    const check = deferred();
    const h = harness({ preview: () => check.promise });
    const begun = h.begin();
    await h.confirm();
    if (change) h.state.update({ ...target, hasChanges: false } as ArchiveTarget);
    check.release(change ? { status: "ready", plan: ordinary } : { status: "error", code: "x" });
    await begun;
    assert.equal(h.state.tree().confirming, true);
    assert.equal(h.state.tree().error, "workspaceBarCheckFailed");
    assert.equal(h.state.tree().confirmHidden, true);
    assert.deepEqual(operations(h.calls), []);
  }
});

test("a session with team ownership still waits for the check", async () => {
  const check = deferred();
  const h = harness({ preview: () => check.promise, agents: [{ id: agent.id, hostId, workspaceId: workspace.id, ref: agent, labels: { "atrium.team-id": "team" } }] });
  const begun = h.begin();
  assert.equal(h.state.tree().previewPending, true);
  assert.equal(h.state.tree().confirmHidden, true);
  await h.confirm();
  check.release({ status: "ready", plan: close });
  await begun;
  assert.deepEqual(operations(h.calls), []);
  assert.equal(h.state.tree().confirming, true);
});

test("a remote early confirm whose second check differs comes back instead of vanishing", async () => {
  let reads = 0;
  const first = deferred();
  const h = harness({ ownHost: "other-host", rawAgents: [{ id: agent.id, workspaceId: workspace.id }],
    remoteWorkspace: id => ++reads === 1 ? first.promise : { id, metadata: { "atrium.team.workspace": {} } } });
  const begun = h.begin();
  await h.confirm();
  first.release({ id: workspace.id });
  await begun;
  assert.equal(h.state.tree().confirming, true);
  assert.equal(h.state.tree().remoteTeam, true);
  assert.deepEqual(operations(h.calls), []);
});
