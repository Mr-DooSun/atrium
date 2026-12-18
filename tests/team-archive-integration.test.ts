import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentRef, ProjectRef, WorkspaceRef } from "@getpaseo/plugin/client";
import type { ArchiveState, ArchiveTarget } from "../client/archive";
import { previewTeamArchive, executeTeamArchive, hasTeamOwnershipHint, type TeamArchivePlan } from "../shared/team/archive-rpc";
import { createReact, loadClient, plain } from "./helpers/client-sandbox";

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
  rawAgents?: Array<{ id: string; workspaceId: string; status?: string; activeTurn?: unknown; pendingPermissions?: unknown[]; archivedAt?: string | null; labels?: Record<string, string>; metadata?: Record<string, unknown> }>;
  plan?: TeamArchivePlan;
  preview?: (input: { id: string }) => unknown | Promise<unknown>;
  execute?: (input: { id: string; plan: TeamArchivePlan }) => unknown | Promise<unknown>;
}
function harness(options: HarnessOptions = {}) {
  const { react, mount } = createReact();
  const calls: unknown[][] = [];
  const remote = loadClient<{ checkRemoteArchive: typeof import("../client/team/remote-archive").checkRemoteArchive }>("client/team/remote-archive.ts", [], {
    modules: {
      "../../shared/team/archive-rpc": { hasTeamOwnershipHint },
      "@getpaseo/plugin/client": { getPaseoClient: () => ({
        agents: { list: async () => ({ entries: (options.rawAgents ?? []).map(agent => ({ agent: { status: "idle", activeTurn: null, pendingPermissions: [], ...agent } })), pageInfo: { hasMore: false } }) },
        workspaces: { ref: (id: string) => ({ refresh: async () => {
          calls.push(["remote refresh", id]);
          return options.remoteWorkspace ? options.remoteWorkspace(id) : options.rawWorkspace ?? null;
        } }) },
      }) },
    },
  });
  const { useArchive } = loadClient<{ useArchive(target: ArchiveTarget, project: ProjectRef, openProject: (ref: ProjectRef) => void): ArchiveState }>("client/archive.tsx", [], {
    react,
    modules: {
      "../shared/team/archive-rpc": { previewTeamArchive, executeTeamArchive, hasTeamOwnershipHint },
      "./team/remote-archive": remote,
      "./own-host": { useOwnHost: () => options.ownHost === undefined ? hostId : options.ownHost },
      "@getpaseo/plugin/client": {
        useTranslation: () => ({ t: (key: string) => key }),
        useAgents: ({ where, groupBy }: { where: (a: NonNullable<HarnessOptions["agents"]>[number]) => boolean; groupBy?: unknown }) => groupBy ? [] : (options.agents ?? []).filter(where),
        useWorkspaces: ({ where }: { where: (w: NonNullable<HarnessOptions["workspaces"]>[number]) => boolean }) => (options.workspaces ?? []).filter(where),
        useRpc: (definition: unknown) => async (raw: { id: string; plan: TeamArchivePlan }) => {
          const input = plain(raw);
          if (definition === previewTeamArchive) {
            calls.push(["preview", input]);
            return options.preview ? options.preview(input) : { status: "ready", plan: options.plan ?? ordinary };
          }
          assert.equal(definition, executeTeamArchive);
          calls.push(["execute", input]);
          return options.execute ? options.execute(input) : { status: "ordinary" };
        },
        usePaseo: () => ({
          agents: { ref: (ref: AgentRef) => ({ archive: async () => { calls.push(["agent archive", ref.id]); } }) },
          workspaces: { ref: (ref: WorkspaceRef) => ({ refresh: async () => options.rawWorkspace ?? null, archive: async () => { calls.push(["workspace archive", ref.id]); return { error: null }; } }) },
        }),
      },
      "@getpaseo/plugin/client/ui": { useToast: () => ({ show: (message: string) => calls.push(["success", message]), error: (message: string) => calls.push(["error", message]) }) },
    },
  });
  const state = mount((current: ArchiveTarget) => useArchive(current, project, ref => calls.push(["open", ref.id])), options.target ?? target);
  return { calls, state, begin: async () => { await state.tree().begin(); }, confirm: async () => { await state.tree().confirm(); } };
}
const operations = (calls: unknown[][]) => calls.filter(call => ["agent archive", "workspace archive", "success", "open"].includes(String(call[0])));

test("ordinary workspace archive executes the approved preview before existing workspace/agent APIs", async () => {
  const h = harness();
  await h.begin();
  assert.equal(h.state.tree().confirmHidden, false);
  await h.confirm();
  assert.deepEqual(h.calls.slice(0, 2), [
    ["preview", { hostId, kind: "workspace", id: workspace.id }],
    ["execute", { hostId, kind: "workspace", id: workspace.id, plan: ordinary }],
  ]);
  assert.deepEqual(operations(h.calls), [["agent archive", agent.id], ["workspace archive", workspace.id], ["workspace archive", other.id], ["success", "archiveDone"], ["open", project.id]]);
});

test("team close archives through lifecycle only, including a detached member; dirty and emptied worktrees are retained", async () => {
  const h = harness({ plan: close, execute: () => ({ status: "completed", team: { id: "team", status: "closed" } }) });
  await h.begin();
  assert.deepEqual(plain(h.state.tree().plan), close);
  await h.confirm();
  assert.deepEqual(h.calls.slice(0, 2), [["preview", { hostId, kind: "workspace", id: workspace.id }], ["execute", { hostId, kind: "workspace", id: workspace.id, plan: close }]]);
  assert.deepEqual(operations(h.calls), [["success", "archiveTeamDone"], ["open", project.id]]);
  assert.equal(h.state.tree().confirming, false);
});

test("archiving one member requires its actual terminal state, without closing the team or archiving its worktree", async () => {
  const h = harness({ target: { kind: "agent", ref: { ...agent, id: "detached-member" }, emptied: target.emptied }, plan: member,
    execute: () => ({ status: "completed", team: { status: "active", members: [{ id: "member-session", status: "archived" }], previousLeaders: [], planner: null } }) });
  await h.begin(); await h.confirm();
  assert.deepEqual(operations(h.calls), [["success", "archiveMemberDone"], ["open", project.id]]);
});

test("partial closure is not successful and a retry starts with fresh preview rather than ordinary fallback", async () => {
  let plan = close;
  let attempts = 0;
  const h = harness({ preview: () => ({ status: "ready", plan }), execute: () => ++attempts === 1 ? { status: "pending", team: { status: "closing" } } : { status: "completed", team: { status: "closed" } } });
  await h.begin(); await h.confirm();
  assert.deepEqual(operations(h.calls), []);
  assert.equal(h.state.tree().confirming, true);
  assert.equal(h.state.tree().error, "archiveTeamPending");
  assert.equal(h.state.tree().confirmHidden, true);
  plan = { ...close, revision: 12, agentIds: [agent.id] };
  await h.begin(); await h.confirm();
  assert.deepEqual(h.calls.filter(c => c[0] === "execute").map(c => (c[1] as { plan: TeamArchivePlan }).plan.revision), [7, 12]);
  assert.deepEqual(operations(h.calls), [["success", "archiveTeamDone"], ["open", project.id]]);
});

test("unverified completion or changed operation kind never enters ordinary archive APIs", async () => {
  for (const result of [{ status: "ordinary" }, { status: "completed", team: { status: "closing" } }, { status: "error", code: "request-conflict" }]) {
    const h = harness({ plan: close, execute: () => result });
    await h.begin(); await h.confirm();
    assert.deepEqual(operations(h.calls), []);
    assert.equal(h.state.tree().confirming, true);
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
  assert.equal(h.state.tree().previewPending, true);
  await h.confirm();
  h.state.tree().cancel();
  release({ status: "ready", plan: close });
  await pending;
  assert.equal(h.state.tree().confirming, false);
  await h.confirm();
  assert.deepEqual(operations(h.calls), []);
});


test("ordinary archive retains an emptied workspace which is now team-owned", async () => {
  const h = harness({ preview: input => ({ status: "ready", plan: input.id === other.id ? close : ordinary }) });
  await h.begin(); await h.confirm();
  assert.deepEqual(operations(h.calls), [["agent archive", agent.id], ["workspace archive", workspace.id], ["open", project.id]]);
  assert.ok(h.calls.some(call => call[0] === "error" && call[1] === "archiveEmptiedFailed"));
  assert.equal(h.calls.filter(call => call[0] === "execute").length, 1);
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
  assert.deepEqual(h.calls.filter(call => call[0] === "remote refresh").map(call => call[1]), [workspace.id, workspace.id, other.id]);
  assert.deepEqual(operations(h.calls), [["agent archive", agent.id], ["workspace archive", workspace.id], ["workspace archive", other.id], ["success", "archiveDone"], ["open", project.id]]);
});

test("a remote emptied workspace which still has a live session or is busy is kept", async () => {
  for (const opts of [
    { rawAgents: [{ id: agent.id, workspaceId: workspace.id }, { id: "helper", workspaceId: other.id }], remoteWorkspace: (id: string) => ({ id, status: "done" }) },
    { rawAgents: [{ id: agent.id, workspaceId: workspace.id }], remoteWorkspace: (id: string) => ({ id, status: id === other.id ? "running" : "done" }) },
  ]) {
    const h = harness({ ownHost: "other-host", ...opts });
    await h.begin(); await h.confirm();
    assert.deepEqual(operations(h.calls), [["agent archive", agent.id], ["workspace archive", workspace.id], ["open", project.id]]);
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
  assert.deepEqual(operations(h.calls), [["agent archive", agent.id], ["workspace archive", workspace.id], ["workspace archive", other.id], ["success", "archiveDone"], ["open", project.id]]);
});

test("a busy remote team session is never archived", async () => {
  const h = harness({ ownHost: "other-host", rawAgents: [{ id: agent.id, workspaceId: workspace.id, status: "running", labels: { "atrium.team-id": "team" } }], remoteWorkspace: id => ({ id }) });
  await h.begin(); await h.confirm();
  assert.equal(h.state.tree().error, "archiveBlockedBusy");
  assert.equal(h.state.tree().confirmHidden, true);
  assert.deepEqual(operations(h.calls), []);
});

test("a whole team on another host is sent to that host's Atrium", async () => {
  const h = harness({ ownHost: "other-host", target: { kind: "team", ref: { hostId, id: "team" }, emptied: { refs: [], worktrees: 0 } } as unknown as ArchiveTarget });
  await h.begin(); await h.confirm();
  assert.equal(h.state.tree().error, "archiveRemoteTeamHost");
  assert.deepEqual(operations(h.calls), []);
});

test("remote team ownership discovered after confirmation is shown asks again before any archive", async () => {
  let reads = 0;
  const h = harness({ ownHost: "other-host", rawAgents: [{ id: agent.id, workspaceId: workspace.id }], remoteWorkspace: id => id === workspace.id && ++reads === 1 ? { id } : { id, metadata: { "atrium.team.workspace": {} } } });
  await h.begin(); assert.equal(h.state.tree().remoteTeam, false); await h.confirm();
  assert.deepEqual(operations(h.calls), []);
  assert.equal(h.state.tree().remoteTeam, true);
  assert.equal(h.state.tree().confirmHidden, false);
  await h.confirm();
  assert.deepEqual(operations(h.calls).slice(0, 2), [["agent archive", agent.id], ["workspace archive", workspace.id]]);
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
    assert.deepEqual(operations(h.calls), [["workspace archive", workspace.id], ["success", "archiveDone"], ["open", project.id]]);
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
  assert.deepEqual(operations(h.calls), [["workspace archive", workspace.id], ["success", "archiveDone"], ["open", project.id]]);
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

test("an empty remote worktree stays protected with specific guidance even if the diff is missing", async () => {
  const h = harness({ target: { ...standalone, worktree: true }, ownHost: "different" });
  await h.begin(); await h.confirm();
  assert.equal(h.state.tree().error, "workspaceBarRemoteWorktree");
  assert.deepEqual(operations(h.calls), []);
});
