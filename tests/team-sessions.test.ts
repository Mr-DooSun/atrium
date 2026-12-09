import assert from "node:assert/strict";
import { test } from "node:test";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type { ExecResult } from "../server/core/exec";
import {
  createTeamSessionAdapter, plannedAgentId, plannedWorktreeWorkspaceId, teamSessionStatus, TeamSdkError,
  type TeamSessionCreate, type TeamWorktreeCreate,
} from "../server/team/sessions";

type Paseo = PluginHandlerContext["paseo"];
type Agent = NonNullable<ReturnType<ReturnType<Paseo["agents"]["ref"]>["current"]>>;
type Workspace = NonNullable<ReturnType<ReturnType<Paseo["workspaces"]["ref"]>["current"]>>;
type AgentOptions = Parameters<ReturnType<Paseo["workspaces"]["ref"]>["agents"]["create"]>[0];
type WorkspaceOptions = Parameters<Paseo["workspaces"]["create"]>[0];

const hostId = "host-A";
const leader: TeamSessionCreate = {
  teamId: "team-A", projectId: "project-A", sessionId: "lead-1", workspaceId: "workspace-A",
  kind: "leader", title: "Team leader", prompt: "Plan the implementation",
  ai: { providerId: "claude-work", modelId: "sonnet", modeId: "plan", thinkingOptionId: "high" },
};
const member: TeamSessionCreate = {
  ...leader, sessionId: "member-1", kind: "member", roleId: "reviewer",
  parentAgentId: plannedAgentId(hostId, leader.teamId, leader.sessionId),
  ai: { providerId: "codex-work", modelId: "gpt/model", modeId: null, thinkingOptionId: null },
};
const worktree: TeamWorktreeCreate = {
  teamId: "team-A", projectId: "project-A", worktreeId: "worktree-A", branch: "feat/task-A",
  baseRef: "origin/main", sourceWorkspaceId: "workspace-A", title: "Parallel work",
  callerAgentId: plannedAgentId(hostId, leader.teamId, leader.sessionId),
};

const agent = (fields: Partial<Agent>) => ({
  id: "", workspaceId: "workspace-A", status: "idle", labels: {}, pendingPermissions: [], ...fields,
}) as Agent;
const workspace = (fields: Partial<Workspace>) => ({
  id: "workspace-A", projectId: "project-A", workspaceDirectory: "/test/project",
  workspaceKind: "checkout", projectKind: "git", ...fields,
}) as Workspace;
const ok = (stdout = ""): ExecResult => ({
  code: 0, stdout, stderr: "", timedOut: false, spawnError: null, truncated: false,
});

function fake(actualHost = hostId) {
  const agents = new Map<string, Agent>();
  const workspaces = new Map<string, Workspace>([["workspace-A", workspace({})]]);
  const agentCreates: { workspaceId: string; options: AgentOptions }[] = [];
  const workspaceCreates: WorkspaceOptions[] = [];
  const sends: unknown[] = [];
  const archived: string[] = [];
  const commands: { command: string; args: readonly string[] }[] = [];
  let homeArgs = ["--home", "/test/fake-daemon"];
  let failAfterAgentCreate = false;
  let failAfterWorkspaceCreate = false;
  let inspectId: string | null = null;
  let models = [{ provider: "claude-work", id: "default-model", isDefault: true }];
  const refAgent = (id: string) => ({
    id,
    current: () => agents.get(id) ?? null,
    refresh: async () => agents.has(id) ? { agent: agents.get(id)!, project: null } : null,
    archive: async () => {
      archived.push(id);
      agents.set(id, { ...agents.get(id)!, archivedAt: "2026-12-09T00:00:00Z" });
      return { archivedAt: "2026-12-09T00:00:00Z" };
    },
    send: async (text: string, options: unknown) => { sends.push({ id, text, options }); },
  });
  const refWorkspace = (id: string) => ({
    id,
    current: () => workspaces.get(id) ?? null,
    refresh: async () => workspaces.get(id) ?? null,
    agents: {
      create: async (options: AgentOptions) => {
        agentCreates.push({ workspaceId: id, options });
        if (!options.agentId) throw new Error("missing test id");
        agents.set(options.agentId, agent({
          id: options.agentId, workspaceId: id, metadata: options.metadata,
          labels: { ...options.labels, ...(typeof options.parent === "string" ? { "paseo.parent-agent-id": options.parent } : {}) },
          status: "running",
        }));
        if (failAfterAgentCreate) throw new Error("private provider details");
        return refAgent(options.agentId);
      },
    },
  });
  const paseo = {
    agents: {
      ref: refAgent,
      list: async () => ({ entries: [...agents.values()].map((agent) => ({ agent })), pageInfo: { hasMore: false } }),
    },
    workspaces: {
      ref: refWorkspace,
      create: async (options: WorkspaceOptions) => {
        workspaceCreates.push(options);
        if (!options.workspaceId || options.source.kind !== "worktree") throw new Error("bad test source");
        workspaces.set(options.workspaceId, workspace({
          id: options.workspaceId, workspaceDirectory: "/test/other-tree", metadata: options.metadata,
          projectId: options.source.projectId, workspaceKind: "worktree",
        }));
        if (failAfterWorkspaceCreate) throw new Error("private checkout details");
        return refWorkspace(options.workspaceId);
      },
    },
    providers: {
      listModels: async (provider: string) => ({ provider, models }),
    },
  } as unknown as Paseo;
  const adapter = createTeamSessionAdapter(paseo, hostId, {
    getOwnHostId: async () => actualHost,
    resolveCommand: async () => "/test/paseo",
    homeArgs: () => homeArgs,
    runCommand: async (command, args) => {
      commands.push({ command, args });
      const id = args[3];
      if (args[2] === "inspect") return ok(JSON.stringify({ Id: inspectId ?? id }));
      if (args[2] === "stop") agents.set(id, { ...agents.get(id)!, status: "idle" });
      return ok();
    },
  });
  return {
    adapter, agents, workspaces, agentCreates, workspaceCreates, sends, archived, commands,
    failAgent: () => { failAfterAgentCreate = true; },
    failWorkspace: () => { failAfterWorkspaceCreate = true; },
    clearHome: () => { homeArgs = []; },
    setInspectId: (id: string) => { inspectId = id; },
    clearModels: () => { models = []; },
  };
}

const errorCode = (code: string) => (error: unknown) => error instanceof TeamSdkError && error.code === code;

test("planned resource identities satisfy the wire schemas and scope reservations by host and team", () => {
  const id = plannedAgentId(hostId, leader.teamId, leader.sessionId);
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(id, plannedAgentId(hostId, leader.teamId, leader.sessionId));
  assert.notEqual(id, plannedAgentId("host-B", leader.teamId, leader.sessionId));
  assert.notEqual(id, plannedAgentId(hostId, "team-B", leader.sessionId));
  const worktreeId = plannedWorktreeWorkspaceId(hostId, "team-A", "worktree-A");
  assert.match(worktreeId, /^wks_[0-9a-f]{16}$/);
  assert.notEqual(worktreeId, plannedWorktreeWorkspaceId(hostId, "team-B", "worktree-A"));
});

test("creates in the exact workspace with full provider/model selection and independent team identity", async () => {
  const f = fake();
  const observation = await f.adapter.createSession(leader);
  assert.equal(observation.agentId, plannedAgentId(hostId, leader.teamId, leader.sessionId));
  assert.equal(observation.status, "running");
  assert.equal(f.agentCreates[0].workspaceId, "workspace-A");
  const leaderOptions = f.agentCreates[0].options;
  assert.deepEqual(leaderOptions.config, { provider: "claude-work/sonnet", modeId: "plan", thinkingOptionId: "high" });
  assert.equal(leaderOptions.parent, undefined);
  assert.equal(leaderOptions.prompt, leader.prompt);
  assert.equal(leaderOptions.clientMessageId, observation.agentId);
  assert.equal(leaderOptions.labels?.["atrium.team-id"], "team-A");
  assert.deepEqual(leaderOptions.metadata?.["atrium.team.session"], {
    version: 1, hostId, teamId: "team-A", projectId: "project-A", sessionId: "lead-1", kind: "leader", roleId: null,
  });
  assert.match(leaderOptions.idempotencyKey!, /^atrium-team-session-[0-9a-f]{64}$/);
  await f.adapter.createSession(member);
  const memberOptions = f.agentCreates[1].options;
  assert.equal(memberOptions.parent, observation.agentId);
  assert.deepEqual(memberOptions.config, { provider: "codex-work/gpt/model" });
  assert.equal(memberOptions.labels?.["atrium.team-role-id"], "reviewer");
  const other = await f.adapter.createSession({ ...leader, teamId: "team-B" });
  assert.notEqual(other.agentId, observation.agentId);
});

test("reconciles acknowledged and ambiguous creations without creating or sending again", async () => {
  const f = fake();
  f.failAgent();
  await assert.rejects(f.adapter.createSession(leader), errorCode("sdk-failed"));
  const existing = await f.adapter.reconcileSession(leader);
  assert.ok(existing);
  assert.deepEqual(await f.adapter.createSession(leader), existing);
  assert.equal(f.agentCreates.length, 1);
  f.failWorkspace();
  await assert.rejects(f.adapter.createWorktree(worktree), errorCode("sdk-failed"));
  const existingTree = await f.adapter.reconcileWorktree(worktree);
  assert.ok(existingTree);
  assert.deepEqual(await f.adapter.createWorktree(worktree), existingTree);
  assert.equal(f.workspaceCreates.length, 1);
});

test("default model comes only from the exact provider profile; unavailable/defaultless models fail", async () => {
  const f = fake();
  await f.adapter.createSession({ ...leader, ai: { ...leader.ai, modelId: null } });
  assert.equal(f.agentCreates[0].options.config.provider, "claude-work/default-model");
  f.clearModels();
  await assert.rejects(f.adapter.createSession({
    ...leader, sessionId: "other", ai: { ...leader.ai, modelId: null },
  }), errorCode("invalid-model"));
  assert.equal(f.agentCreates.length, 1);
});

test("worktree creation retains exact project, base and new branch, caller and ownership metadata", async () => {
  const f = fake();
  await f.adapter.createSession(leader);
  const result = await f.adapter.createWorktree(worktree);
  const options = f.workspaceCreates[0];
  assert.equal(result.workspaceId, plannedWorktreeWorkspaceId(hostId, "team-A", "worktree-A"));
  assert.equal(result.path, "/test/other-tree");
  assert.equal(options.callerAgentId, worktree.callerAgentId);
  assert.deepEqual(options.source, {
    kind: "worktree", action: "branch-off", projectId: "project-A", cwd: "/test/project",
    refName: "origin/main", baseBranch: "origin/main", branchName: "feat/task-A", worktreeSlug: result.workspaceId,
  });
  assert.deepEqual(options.metadata?.["atrium.team.worktree"], {
    version: 1, hostId, teamId: "team-A", projectId: "project-A", worktreeId: "worktree-A",
    baseRef: "origin/main", branch: "feat/task-A",
  });
  assert.match(options.idempotencyKey!, /^atrium-team-worktree-[0-9a-f]{64}$/);
  await f.adapter.createSession({ ...member, workspaceId: result.workspaceId });
  assert.equal(f.agentCreates[1].workspaceId, result.workspaceId);
});

test("wrong host, project, parent or mismatched resource metadata cannot trigger mutations", async () => {
  const foreign = fake("host-B");
  await assert.rejects(foreign.adapter.createSession(leader), errorCode("other-host"));
  await assert.rejects(foreign.adapter.createWorktree(worktree), errorCode("other-host"));
  assert.equal(foreign.agentCreates.length + foreign.workspaceCreates.length, 0);
  const f = fake();
  await assert.rejects(f.adapter.createSession({ ...leader, projectId: "project-B" }), errorCode("workspace-unavailable"));
  await assert.rejects(f.adapter.createSession(member), errorCode("invalid-parent"));
  const collidingId = plannedAgentId(hostId, leader.teamId, leader.sessionId);
  f.agents.set(collidingId, agent({ id: collidingId }));
  await assert.rejects(f.adapter.createSession(leader), errorCode("ownership-mismatch"));
  await assert.rejects(f.adapter.send(leader, "hello", { messageId: "m-1" }), errorCode("ownership-mismatch"));
  f.workspaces.set(plannedWorktreeWorkspaceId(hostId, worktree.teamId, worktree.worktreeId),
    workspace({ id: plannedWorktreeWorkspaceId(hostId, worktree.teamId, worktree.worktreeId), workspaceKind: "worktree" }));
  await assert.rejects(f.adapter.createWorktree(worktree), errorCode("ownership-mismatch"));
  assert.equal(f.agentCreates.length + f.workspaceCreates.length + f.sends.length, 0);
});

test("messages steer an existing session, stop verifies the exact CLI id and daemon home", async () => {
  const f = fake();
  const target = await f.adapter.createSession(leader);
  await f.adapter.createSession(member);
  await f.adapter.send(member, "Review the diff", { messageId: "message-1", sourceAgentId: target.agentId });
  assert.deepEqual(f.sends, [{
    id: plannedAgentId(hostId, member.teamId, member.sessionId), text: "Review the diff",
    options: { activeTurnBehavior: "steer", messageId: "message-1", sourceAgentId: target.agentId, sourceAgentServerId: hostId },
  }]);
  f.setInspectId("not-the-target");
  await assert.rejects(f.adapter.stop(leader), errorCode("ownership-mismatch"));
  assert.equal(f.commands.length, 1);
  f.setInspectId(target.agentId);
  assert.equal((await f.adapter.stop(leader)).status, "idle");
  assert.deepEqual(f.commands.at(-1), {
    command: "/test/paseo", args: ["--home", "/test/fake-daemon", "stop", target.agentId, "--json"],
  });
  f.clearHome();
  await assert.rejects(f.adapter.stop(member), errorCode("cli-failed"));
  assert.equal(f.commands.length, 3);
});

test("archive does not cascade on an active descendant; verified leaf can be archived", async () => {
  const f = fake();
  const leaderId = (await f.adapter.createSession(leader)).agentId;
  const memberId = (await f.adapter.createSession(member)).agentId;
  await assert.rejects(f.adapter.archive(leader), errorCode("has-descendants"));
  f.agents.set("foreign", agent({ id: "foreign", labels: { "paseo.parent-agent-id": leaderId } }));
  assert.equal((await f.adapter.archive(member)).status, "archived");
  assert.deepEqual(f.archived, [memberId]);
  await assert.rejects(f.adapter.archive(leader), errorCode("has-descendants"));
  f.agents.delete("foreign");
  assert.equal((await f.adapter.archive(leader)).status, "archived");
  assert.equal((await f.adapter.archive(leader)).status, "archived");
  assert.deepEqual(f.archived, [memberId, leaderId]);
});

test("agent observation maps initialization, permissions, errors, closed and archived status", () => {
  const sample = agent({});
  assert.equal(teamSessionStatus({ ...sample, status: "initializing" }), "running");
  assert.equal(teamSessionStatus({ ...sample, status: "running", attentionReason: "permission" }), "blocked");
  assert.equal(teamSessionStatus({ ...sample, status: "idle", providerUnavailable: true }), "failed");
  assert.equal(teamSessionStatus({ ...sample, status: "error" }), "failed");
  assert.equal(teamSessionStatus({ ...sample, status: "closed" }), "idle");
  assert.equal(teamSessionStatus({ ...sample, archivedAt: "2026-12-09T00:00:00Z" }), "archived");
});
