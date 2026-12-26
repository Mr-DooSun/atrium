import assert from "node:assert/strict";
import { test } from "node:test";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type { ExecResult } from "../server/core/exec";
import {
  createTeamSessionAdapter, plannedAgentId, plannedTeamWorkspaceId, plannedTeamBranch, plannedTeamWorktreeSlug, plannedWorktreeWorkspaceId, plannedWorktreeSlug, teamSessionStatus, TeamSdkError,
  type TeamSessionCreate, type TeamWorktreeCreate,
} from "../server/team/sessions";
import { formatTeamLaunchPrompt, splitTeamLaunchPrompt } from "../shared/team/launch-prompt";

type Paseo = PluginHandlerContext["paseo"];
type Agent = NonNullable<ReturnType<ReturnType<Paseo["agents"]["ref"]>["current"]>>;
type Workspace = NonNullable<ReturnType<ReturnType<Paseo["workspaces"]["ref"]>["current"]>>;
type AgentOptions = Parameters<ReturnType<Paseo["workspaces"]["ref"]>["agents"]["create"]>[0];
type WorkspaceOptions = Parameters<Paseo["workspaces"]["create"]>[0];

const hostId = "host-A";
const rootCommit = "a".repeat(40);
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
  id: "workspace-A", projectId: "project-A", projectRootPath: "/test/project", workspaceDirectory: "/test/project",
  workspaceKind: "checkout", projectKind: "git", ...fields,
}) as Workspace;
const ok = (stdout = ""): ExecResult => ({
  code: 0, stdout, stderr: "", timedOut: false, spawnError: null, truncated: false,
});

function fake(actualHost = hostId, tempFolder?: () => Promise<string | null>) {
  const agents = new Map<string, Agent>();
  const workspaces = new Map<string, Workspace>([["workspace-A", workspace({})]]);
  const agentCreates: { workspaceId: string; options: AgentOptions }[] = [];
  const workspaceCreates: WorkspaceOptions[] = [];
  const sends: unknown[] = [];
  const archived: string[] = [];
  const commands: { command: string; args: readonly string[] }[] = [];
  let homeArgs = ["--home", "/test/fake-daemon"];
  let failAfterAgentCreate = false;
  let failHead = false;
  let existingBranches: string[] = [];
  let worktreeCommit = rootCommit;
  let failAfterWorkspaceCreate = false;
  let createdWorkspaceFields: Partial<Workspace> = {};
  let inspectId: string | null = null;
  let models = [
    { provider: "claude-work", id: "default-model", isDefault: true },
    { provider: "claude-work", id: "sonnet", isDefault: false },
    { provider: "codex-work", id: "gpt/model", isDefault: true },
  ];
  let providerError: string | undefined;
  const refAgent = (id: string) => ({
    id,
    current: () => agents.get(id) ?? null,
    refresh: async () => agents.has(id) ? { agent: agents.get(id)!, project: null } : null,
    archive: async () => {
      archived.push(id);
      const current = agents.get(id)!;
      const { "paseo.parent-agent-id": _parent, ...labels } = current.labels;
      agents.set(id, { ...current, labels, status: "closed", archivedAt: "2026-12-09T00:00:00Z" });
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
          provider: options.config.provider.split("/", 1)[0],
          model: options.config.provider.slice(options.config.provider.indexOf("/") + 1),
          labels: { ...options.labels, ...(typeof options.parent === "string" ? { "paseo.parent-agent-id": options.parent } : {}) },
          status: "running",
        }));
        if (failAfterAgentCreate) throw new Error("private provider details");
        return refAgent(options.agentId);
      },
    },
  });
  const paseo = {
    projects: { list: async () => ({ projects: [
      { projectId: "project-A", projectRootPath: "/test/project", projectKind: "git" },
      { projectId: "directory-A", projectRootPath: "/test/directory", projectKind: "directory" },
    ] }) },
    agents: {
      ref: refAgent,
      list: async () => ({ entries: [...agents.values()].map((agent) => ({ agent })), pageInfo: { hasMore: false } }),
    },
    workspaces: {
      ref: refWorkspace,
      create: async (options: WorkspaceOptions) => {
        workspaceCreates.push(options);
        if (!options.workspaceId) throw new Error("bad test source");
        if (options.source.kind === "directory") {
          workspaces.set(options.workspaceId, workspace({
            id: options.workspaceId, workspaceDirectory: options.source.path, projectId: options.source.projectId,
            workspaceKind: options.source.projectId === "directory-A" ? "directory" : "local_checkout",
            projectKind: options.source.projectId === "directory-A" ? "directory" : "git",
            metadata: options.metadata, ...createdWorkspaceFields,
          }));
        } else if (options.source.kind === "worktree") workspaces.set(options.workspaceId, workspace({
          id: options.workspaceId, workspaceDirectory: options.metadata?.["atrium.team.workspace"] ? "/test/teams/" + options.source.worktreeSlug : "/test/other-tree", metadata: options.metadata,
          projectId: options.source.projectId, workspaceKind: "worktree",
          worktreeSlug: options.source.worktreeSlug?.replaceAll("_", "-"),
          gitRuntime: { currentBranch: options.source.branchName, isPaseoOwnedWorktree: true },
          ...createdWorkspaceFields,
        }));
        if (failAfterWorkspaceCreate) throw new Error("private checkout details");
        return refWorkspace(options.workspaceId);
      },
    },
    providers: {
      listModels: async (provider: string) => ({ provider, models: models.filter((model) => model.provider === provider), error: providerError }),
    },
  } as unknown as Paseo;
  const adapter = createTeamSessionAdapter(paseo, hostId, {
    getOwnHostId: async () => actualHost,
    resolveCommand: async () => "/test/paseo",
    homeArgs: () => homeArgs,
    ...(tempFolder ? { tempFolder } : {}),
    runCommand: async (command, args) => {
      commands.push({ command, args });
      if (command === "git" && args[2] === "rev-parse") {
        assert.deepEqual(args.slice(2), ["rev-parse", "--verify", "HEAD^{commit}"]);
        if (failHead) return { ...ok(), code: 128 };
        return ok((args[1].startsWith("/test/teams/") ? worktreeCommit : rootCommit) + "\n");
      }
      if (command === "git" && args[2] === "for-each-ref") return ok(existingBranches.map(branch => "refs/heads/" + branch + "\n").join(""));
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
    failHead: () => { failHead = true; },
    setExistingBranches: (branches: string[]) => { existingBranches = branches; },
    setWorktreeCommit: (commit: string) => { worktreeCommit = commit; },
    setCreatedWorkspaceFields: (fields: Partial<Workspace>) => { createdWorkspaceFields = fields; },
    clearHome: () => { homeArgs = []; },
    setInspectId: (id: string) => { inspectId = id; },
    clearModels: () => { models = []; },
    duplicateDefaultModel: () => { models.push({ provider: "claude-work", id: "default-model", isDefault: false }); },
    setProviderError: () => { providerError = "provider unavailable"; },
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

test("planner creation forwards goal images to the workspace SDK without persisting them in metadata", async () => {
  const f = fake();
  const images = [{ data: "iVBORw0KGgo=", mimeType: "image/png" }];
  await f.adapter.createSession({ ...leader, kind: "planner", images });
  const { options } = f.agentCreates[0];
  assert.deepEqual(options.images, images);
  assert.ok(!JSON.stringify(options.metadata).includes(images[0].data));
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
    ai: leader.ai, resolvedModelId: "sonnet", parentAgentId: null,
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

test("ambiguous default model identity fails before agent creation", async () => {
  const f = fake();
  f.duplicateDefaultModel();
  await assert.rejects(f.adapter.createSession({ ...leader, ai: { ...leader.ai, modelId: null } }), errorCode("invalid-model"));
  assert.equal(f.agentCreates.length, 0);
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
    refName: "origin/main", baseBranch: "origin/main", branchName: "feat/task-A", worktreeSlug: plannedWorktreeSlug(hostId, "team-A", "worktree-A"),
  });
  assert.deepEqual(options.metadata?.["atrium.team.worktree"], {
    version: 1, hostId, teamId: "team-A", projectId: "project-A", worktreeId: "worktree-A",
    baseRef: "origin/main", branch: "feat/task-A",
  });
  assert.match(options.idempotencyKey!, /^atrium-team-worktree-[0-9a-f]{64}-[0-9a-f]{16}$/);
  // Paseo rejects a reused key with other inputs: a retry with a corrected base gets its own key.
  await f.adapter.createWorktree({ ...worktree, worktreeId: "worktree-B", baseRef: "main" }).catch(() => undefined);
  const retried = f.workspaceCreates.at(-1)!.idempotencyKey!;
  assert.notEqual(retried.split("-").at(-1), options.idempotencyKey!.split("-").at(-1));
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

test("worktree ownership and exact branch/slug are verified against actual SDK Git runtime", async () => {
  const f = fake();
  await f.adapter.createSession(leader);
  const result = await f.adapter.createWorktree(worktree);
  const original = f.workspaces.get(result.workspaceId)!;
  const invalid: Partial<Workspace>[] = [
    { gitRuntime: { isPaseoOwnedWorktree: false, currentBranch: worktree.branch } },
    { gitRuntime: { isPaseoOwnedWorktree: true, currentBranch: "feat/other-branch" } },
    { gitRuntime: { isPaseoOwnedWorktree: true, currentBranch: null } },
    { gitRuntime: null },
    { gitRuntime: { currentBranch: worktree.branch } },
    { worktreeSlug: "other-slug" },
    { worktreeSlug: undefined },
  ];
  for (const fields of invalid) {
    f.workspaces.set(result.workspaceId, { ...original, ...fields });
    await assert.rejects(f.adapter.reconcileWorktree(worktree), errorCode("ownership-mismatch"));
    await assert.rejects(f.adapter.createWorktree(worktree), errorCode("ownership-mismatch"));
  }
  // A daemon returning a different branch from the requested one must not become a successful
  // reservation, even after an ambiguous create and retry.
  const wrong = fake();
  await wrong.adapter.createSession(leader);
  wrong.setCreatedWorkspaceFields({ gitRuntime: { isPaseoOwnedWorktree: true, currentBranch: "feat/renamed" } });
  await assert.rejects(wrong.adapter.createWorktree(worktree), errorCode("ownership-mismatch"));
  assert.equal(wrong.workspaceCreates.length, 1);
  await assert.rejects(wrong.adapter.createWorktree(worktree), errorCode("ownership-mismatch"));
  assert.equal(wrong.workspaceCreates.length, 1);
});

test("worktree requests reject malformed Git branch/base refs before SDK creation", async () => {
  const f = fake();
  const invalidRefs = [
    "bad..branch", "refs/heads//x", "/leading", "trailing/", "end.", ".hidden",
    "topic/.hidden", "topic.lock/child", "topic.lock", "@", "topic@{1}",
    "topic~1", "topic^1", "topic:name", "topic?name", "topic*name", "topic[name",
    "topic\\name", "with space", "-option",
  ];
  for (const value of invalidRefs) {
    await assert.rejects(f.adapter.createWorktree({ ...worktree, branch: value }), errorCode("invalid-target"));
    await assert.rejects(f.adapter.createWorktree({ ...worktree, baseRef: value }), errorCode("invalid-target"));
  }
  await assert.rejects(f.adapter.createWorktree({ ...worktree, branch: "HEAD" }), errorCode("invalid-target"));
  assert.equal(f.workspaceCreates.length, 0);
  await f.adapter.createSession(leader);
  await f.adapter.createWorktree({ ...worktree, baseRef: "HEAD" });
  assert.equal(f.workspaceCreates.length, 1);
});

test("session reconciliation verifies the real parent against immutable metadata", async () => {
  const f = fake();
  const leaderId = (await f.adapter.createSession(leader)).agentId;
  const memberId = (await f.adapter.createSession(member)).agentId;
  const original = f.agents.get(memberId)!;
  f.agents.set(memberId, { ...original, labels: { ...original.labels, "paseo.parent-server-id": hostId } });
  assert.equal((await f.adapter.reconcileSession(member))?.agentId, memberId);
  f.agents.set(memberId, { ...original, labels: { ...original.labels, "paseo.parent-server-id": "host-B" } });
  await assert.rejects(f.adapter.archive(member), errorCode("ownership-mismatch"));
  await assert.rejects(f.adapter.archive(leader), errorCode("has-descendants"));
  assert.deepEqual(f.archived, []);
  const invalid: Partial<Agent>[] = [
    { labels: { ...original.labels, "paseo.parent-server-id": "host-B" } },
    { labels: { ...original.labels, "paseo.parent-agent-id": "unrelated-parent" } },
    { labels: {} },
  ];
  for (const fields of invalid) {
    f.agents.set(memberId, { ...original, ...fields });
    await assert.rejects(f.adapter.reconcileSession(member), errorCode("ownership-mismatch"));
    await assert.rejects(f.adapter.send(member, "hello", { messageId: "invalid" }), errorCode("ownership-mismatch"));
  }
  f.agents.set(memberId, original);
  await assert.rejects(f.adapter.reconcileSession({ ...member, parentAgentId: "replacement-leader" }), errorCode("ownership-mismatch"));
  await assert.rejects(f.adapter.reconcileSession({ ...member, ai: { ...member.ai, modelId: "different" } }), errorCode("ownership-mismatch"));
  // Existing members keep their real parent after logical leader replacement. The persisted
  // metadata still verifies the original parent even without the caller's expected parent ID.
  const { parentAgentId: _, ...withoutExpectedParent } = member;
  assert.equal((await f.adapter.reconcileSession(withoutExpectedParent))?.agentId, memberId);
  assert.equal(f.sends.length, 0);
  const originalLeader = f.agents.get(leaderId)!;
  f.agents.set(leaderId, { ...originalLeader, labels: { "paseo.parent-agent-id": "foreign" } });
  await assert.rejects(f.adapter.reconcileSession(leader), errorCode("ownership-mismatch"));
});

test("a user switch of a team session's provider account or model keeps its team ownership", async () => {
  // Paseo lets the user move a running session to another provider profile or model (for example
  // when one account hits its usage limit). Team membership is identified by the deterministic
  // session ID and immutable team metadata, not by the AI the session currently runs on.
  const f = fake();
  const leaderId = (await f.adapter.createSession(leader)).agentId;
  const memberId = (await f.adapter.createSession(member)).agentId;
  // Each session moves to an AI different from the one it was created with.
  assert.notEqual(f.agents.get(leaderId)!.provider, "codex-work");
  assert.notEqual(f.agents.get(memberId)!.provider, "claude-work");
  f.agents.set(leaderId, { ...f.agents.get(leaderId)!, provider: "codex-work", model: "gpt/model" });
  f.agents.set(memberId, { ...f.agents.get(memberId)!, provider: "claude-work", model: "sonnet" });
  assert.equal((await f.adapter.reconcileSession(leader))?.agentId, leaderId);
  assert.equal((await f.adapter.reconcileSession(member))?.agentId, memberId);
  await f.adapter.send(member, "after switch", { messageId: "after-switch" });
  assert.equal(f.sends.length, 1);
  // A switched lead can still delegate: its sub-member's parent check uses the same identity rule.
  const second = { ...member, sessionId: "member-2" };
  assert.equal((await f.adapter.createSession(second)).agentId !== undefined, true);
  // The switch does not loosen identity: a foreign parent or missing metadata is still refused.
  f.agents.set(memberId, { ...f.agents.get(memberId)!, labels: { "paseo.parent-agent-id": "unrelated-parent" } });
  await assert.rejects(f.adapter.reconcileSession(member), errorCode("ownership-mismatch"));
  f.agents.set(leaderId, { ...f.agents.get(leaderId)!, metadata: {} });
  await assert.rejects(f.adapter.reconcileSession(leader), errorCode("ownership-mismatch"));
});

test("the AI a team session actually runs on is read from its verified live snapshot, never stored", async () => {
  const f = fake();
  await f.adapter.createSession(leader);
  const memberId = (await f.adapter.createSession(member)).agentId;
  const created = f.agents.get(memberId)!;
  assert.deepEqual(await f.adapter.readSessionAi(member), { providerId: created.provider, modelId: created.model });
  f.agents.set(memberId, { ...created, provider: "claude-work", model: "sonnet" });
  assert.deepEqual(await f.adapter.readSessionAi(member), { providerId: "claude-work", modelId: "sonnet" });
  // The observation used for the stored record does not carry it.
  assert.deepEqual(Object.keys((await f.adapter.reconcileSession(member))!).sort(), ["agentId", "status", "workspaceId"]);
  // A session already archived in Paseo runs on nothing any more, even though its snapshot keeps the last AI.
  f.agents.set(memberId, { ...created, provider: "claude-work", model: "sonnet", archivedAt: "2026-12-12T00:00:00.000Z" });
  assert.equal((await f.adapter.reconcileSession(member))?.status, "archived");
  assert.equal(await f.adapter.readSessionAi(member), null);
  f.agents.set(memberId, created);
  // No session yet: nothing to read. A session that is not this team's is refused, as for any read.
  assert.equal(await f.adapter.readSessionAi({ ...member, sessionId: "never-created" }), null);
  f.agents.set(memberId, { ...created, metadata: {} });
  await assert.rejects(f.adapter.readSessionAi(member), errorCode("ownership-mismatch"));
});

test("explicit models are checked against the selected profile and missing choices fail before creation", async () => {
  const f = fake();
  await assert.rejects(f.adapter.createSession({ ...leader, ai: { ...leader.ai, modelId: "gpt/model" } }), errorCode("invalid-model"));
  assert.equal(f.agentCreates.length, 0);
  f.setProviderError();
  await assert.rejects(f.adapter.createSession(leader), errorCode("provider-unavailable"));
  assert.equal(f.agentCreates.length, 0);
});

test("default model identity is recorded and reconciled without selecting a new default on retry", async () => {
  const f = fake();
  const target = { ...leader, ai: { ...leader.ai, modelId: null } };
  const first = await f.adapter.createSession(target);
  f.clearModels();
  assert.deepEqual(await f.adapter.createSession(target), first);
  assert.equal(f.agentCreates.length, 1);
  assert.equal(f.agents.get(first.agentId)?.model, "default-model");
});

test("Git teams get isolated deterministic worktrees and ordinary directories keep root execution", async () => {
  const f = fake();
  const a = { projectId: "project-A", teamId: "team-A", title: "Team A" };
  const b = { ...a, teamId: "team-B", title: "Team B" };
  const directory = { ...a, projectId: "directory-A", teamId: "directory-team" };
  const idA = await f.adapter.ensureTeamWorkspace(a);
  const idB = await f.adapter.ensureTeamWorkspace(b);
  const idC = await f.adapter.ensureTeamWorkspace(directory);
  assert.equal(idA, plannedTeamWorkspaceId(hostId, a.teamId));
  assert.notEqual(idA, idB);
  assert.notEqual(idB, idC);
  const expectedBranch = (teamId: string, slug: string) => "atrium-team/" + slug + "-" + plannedTeamWorkspaceId(hostId, teamId).slice(4, 10);
  const expectedWorktree = (teamId: string, slug: string) => ({
    kind: "worktree", action: "branch-off", projectId: "project-A", cwd: "/test/project",
    refName: rootCommit, baseBranch: rootCommit, branchName: expectedBranch(teamId, slug), worktreeSlug: plannedTeamWorktreeSlug(hostId, teamId),
  });
  assert.deepEqual(f.workspaceCreates.map(x => x.source), [
    expectedWorktree(a.teamId, "team-a"), expectedWorktree(b.teamId, "team-b"),
    { kind: "directory", projectId: "directory-A", path: "/test/directory" },
  ]);
  assert.equal(f.workspaceCreates[0].callerAgentId, undefined);
  assert.equal(f.workspaceCreates[0].agent, undefined);
  assert.deepEqual(f.workspaceCreates[0].metadata?.["atrium.team.workspace"], {
    version: 2, hostId, teamId: a.teamId, projectId: a.projectId, mode: "worktree",
    branch: expectedBranch(a.teamId, "team-a"), baseRef: rootCommit,
  });
  assert.notEqual(f.workspaces.get(idA)?.workspaceDirectory, f.workspaces.get(idB)?.workspaceDirectory);
  assert.notEqual(f.workspaces.get(idA)?.workspaceDirectory, "/test/project");
  assert.equal(f.workspaces.get(idC)?.workspaceDirectory, "/test/directory");
  assert.match(f.workspaceCreates[0].idempotencyKey!, /^atrium-team-workspace-[0-9a-f]{64}$/);
  assert.equal(await f.adapter.ensureTeamWorkspace(a), idA);
  assert.equal(f.workspaceCreates.length, 3);
});

test("team worktree retry reconciles ambiguous creation and refuses foreign identity", async () => {
  const f = fake();
  const target = { projectId: "project-A", teamId: "team-A", title: "Team A" };
  f.failWorkspace();
  await assert.rejects(f.adapter.ensureTeamWorkspace(target), errorCode("sdk-failed"));
  const id = plannedTeamWorkspaceId(hostId, target.teamId);
  assert.equal(await f.adapter.ensureTeamWorkspace(target), id);
  assert.equal(f.workspaceCreates.length, 1);
  assert.equal(await f.adapter.ensureTeamWorkspace({ ...target, existingWorkspaceId: id }), id);
  await assert.rejects(f.adapter.ensureTeamWorkspace({ ...target, existingWorkspaceId: "wrong" }), errorCode("ownership-mismatch"));
  f.workspaces.set(id, workspace({ id, metadata: {} }));
  await assert.rejects(f.adapter.ensureTeamWorkspace(target), errorCode("ownership-mismatch"));
  await assert.rejects(f.adapter.ensureTeamWorkspace({ ...target, projectId: "invalid" }), errorCode("workspace-unavailable"));
  await assert.rejects(fake("other-host").adapter.ensureTeamWorkspace(target), errorCode("other-host"));
  f.workspaces.delete(id);
  await assert.rejects(f.adapter.ensureTeamWorkspace({ ...target, existingWorkspaceId: id }), errorCode("workspace-unavailable"));
  assert.equal(f.workspaceCreates.length, 1);
});

test("new primary branch is readable, bounded, stable after team rename and extends on ref conflicts", async () => {
  const f = fake();
  const target = { projectId: "project-A", teamId: "team-readable", title: "Fix the Sidebar Ordering Very Long" };
  const suffix = plannedTeamWorkspaceId(hostId, target.teamId).slice(4);
  const prefix = "atrium-team/fix-the-sidebar-ordering-";
  f.setExistingBranches([prefix + suffix.slice(0, 6), prefix + suffix.slice(0, 8) + "/user-task"]);
  const id = await f.adapter.ensureTeamWorkspace(target);
  const source = f.workspaceCreates[0].source;
  assert.equal(source.kind, "worktree");
  assert.equal(source.kind === "worktree" && source.branchName, prefix + suffix.slice(0, 10));
  assert.equal(await f.adapter.ensureTeamWorkspace({ ...target, title: "Renamed", existingWorkspaceId: id }), id);
  assert.equal(f.workspaceCreates.length, 1);

  const korean = { ...target, teamId: "team-korean", title: "한글 제목" };
  await f.adapter.ensureTeamWorkspace(korean);
  const koreanSource = f.workspaceCreates[1].source;
  assert.equal(koreanSource.kind === "worktree" && koreanSource.branchName,
    "atrium-team/team-" + plannedTeamWorkspaceId(hostId, korean.teamId).slice(4, 10));
  const blocked = fake();
  blocked.setExistingBranches(["atrium-team"]);
  await assert.rejects(blocked.adapter.ensureTeamWorkspace(target));
  assert.equal(blocked.workspaceCreates.length, 0);
});

test("legacy v1 dedicated Git directory bindings remain usable without creating a worktree", async () => {
  const f = fake();
  const target = { projectId: "project-A", teamId: "team-A", title: "Team A" };
  const id = plannedTeamWorkspaceId(hostId, target.teamId);
  f.workspaces.set(id, workspace({ id, metadata: { "atrium.team.workspace": { version: 1, hostId, teamId: target.teamId, projectId: target.projectId } } }));
  assert.equal(await f.adapter.ensureTeamWorkspace(target), id);
  assert.equal(await f.adapter.ensureTeamWorkspace({ ...target, existingWorkspaceId: id }), id);
  assert.equal(f.workspaceCreates.length, 0);
  assert.equal(f.commands.length, 0);
});

test("legacy v2 primary worktree keeps its exact hex branch after upgrade and rename", async () => {
  const f = fake();
  const target = { projectId: "project-A", teamId: "team-A", title: "Renamed Team" };
  const id = plannedTeamWorkspaceId(hostId, target.teamId);
  const branch = plannedTeamBranch(hostId, target.teamId);
  const slug = plannedTeamWorktreeSlug(hostId, target.teamId);
  f.workspaces.set(id, workspace({ id, workspaceKind: "worktree", worktreeSlug: slug, workspaceDirectory: "/test/teams/" + slug,
    gitRuntime: { currentBranch: branch, isPaseoOwnedWorktree: true },
    metadata: { "atrium.team.workspace": { version: 2, hostId, teamId: target.teamId, projectId: target.projectId, mode: "worktree", branch, baseRef: rootCommit } } }));
  assert.equal(await f.adapter.ensureTeamWorkspace({ ...target, existingWorkspaceId: id }), id);
  assert.equal(f.workspaceCreates.length, 0);
});

test("Git teams fail closed without a committed HEAD or verified isolated worktree", async () => {
  const target = { projectId: "project-A", teamId: "team-A", title: "Team A" };
  const absentHead = fake();
  absentHead.failHead();
  await assert.rejects(absentHead.adapter.ensureTeamWorkspace(target), errorCode("workspace-unavailable"));
  assert.equal(absentHead.workspaceCreates.length, 0);
  for (const fields of [
    { workspaceDirectory: "/test/project" },
    { workspaceKind: "directory" as const },
    { worktreeSlug: "wrong" },
    { gitRuntime: { currentBranch: "wrong", isPaseoOwnedWorktree: true } },
    { gitRuntime: { currentBranch: plannedTeamBranch(hostId, target.teamId), isPaseoOwnedWorktree: false } },
  ]) {
    const f = fake();
    f.setCreatedWorkspaceFields(fields);
    await assert.rejects(f.adapter.ensureTeamWorkspace(target), errorCode("ownership-mismatch"));
    assert.equal(f.workspaceCreates.length, 1);
    assert.equal(f.workspaceCreates[0].source.kind, "worktree");
  }
  const wrongCommit = fake();
  wrongCommit.setWorktreeCommit("b".repeat(40));
  await assert.rejects(wrongCommit.adapter.ensureTeamWorkspace(target), errorCode("ownership-mismatch"));
  await assert.rejects(wrongCommit.adapter.ensureTeamWorkspace(target), errorCode("ownership-mismatch"));
  assert.equal(wrongCommit.workspaceCreates.length, 1);
});


test("fresh Git workspace may prove branch ownership through SDK checkout while Git runtime is pending", async () => {
  const target = { projectId: "project-A", teamId: "team-A", title: "Team A" };
  const directory = "/test/teams/" + plannedTeamWorktreeSlug(hostId, target.teamId);
  const project = {
    projectKey: target.projectId, projectName: "test",
    checkout: { cwd: directory, isGit: true as const, currentBranch: "atrium-team/team-a-" + plannedTeamWorkspaceId(hostId, target.teamId).slice(4, 10),
      remoteUrl: null, worktreeRoot: directory, isPaseoOwnedWorktree: true as const, mainRepoRoot: "/test/project" },
  };
  const f = fake();
  f.setCreatedWorkspaceFields({ gitRuntime: undefined, project });
  assert.equal(await f.adapter.ensureTeamWorkspace(target), plannedTeamWorkspaceId(hostId, target.teamId));
  const foreign = fake();
  foreign.setCreatedWorkspaceFields({ gitRuntime: undefined, project: { ...project, checkout: { ...project.checkout, mainRepoRoot: "/wrong/repo" } } });
  await assert.rejects(foreign.adapter.ensureTeamWorkspace(target), errorCode("ownership-mismatch"));
  const conflicting = fake();
  conflicting.setCreatedWorkspaceFields({ gitRuntime: { currentBranch: "different", isPaseoOwnedWorktree: true }, project });
  await assert.rejects(conflicting.adapter.ensureTeamWorkspace(target), errorCode("ownership-mismatch"));
});

test("archived detached member reconciles by historical ownership, not a live parent label", async () => {
  const f = fake();
  await f.adapter.createSession(leader);
  const { agentId } = await f.adapter.createSession(member);
  const original = f.agents.get(agentId)!;
  const { "paseo.parent-agent-id": _parent, ...labels } = original.labels;
  f.agents.set(agentId, { ...original, labels });
  await assert.rejects(f.adapter.reconcileSession(member), errorCode("ownership-mismatch"));
  f.agents.set(agentId, { ...original, labels, archivedAt: "2026-12-09T00:00:00Z", status: "closed" });
  assert.equal((await f.adapter.reconcileSession(member))?.status, "archived");
  assert.equal((await f.adapter.archive(member)).status, "archived");
  assert.deepEqual(f.archived, []);
  await assert.rejects(f.adapter.reconcileSession({ ...member, parentAgentId: "foreign" }), errorCode("ownership-mismatch"));
  const archived = f.agents.get(agentId)!;
  for (const patch of [
    { status: "running" as const },
    { status: "initializing" as const },
    { labels: { ...labels, "paseo.parent-agent-id": "foreign" } },
    { workspaceId: "foreign" },
    { metadata: {} },
  ]) {
    f.agents.set(agentId, { ...archived, ...patch });
    await assert.rejects(f.adapter.reconcileSession(member), errorCode("ownership-mismatch"));
  }
});


test("owner archive alone may settle a verified live detached member without reauthenticating it for work", async () => {
  const f = fake();
  await f.adapter.createSession(leader);
  const { agentId } = await f.adapter.createSession(member);
  const original = f.agents.get(agentId)!;
  const { "paseo.parent-agent-id": _parent, ...labels } = original.labels;
  f.agents.set(agentId, { ...original, labels, status: "idle" });
  await assert.rejects(f.adapter.reconcileSession(member), errorCode("ownership-mismatch"));
  await assert.rejects(f.adapter.send(member, "Must not deliver", { messageId: "message-id" }), errorCode("ownership-mismatch"));
  assert.equal((await f.adapter.reconcileSession(member, true))?.status, "idle");
  f.agents.set(agentId, { ...original, labels: { ...labels, "paseo.parent-agent-id": "foreign" } });
  await assert.rejects(f.adapter.archive(member, true), errorCode("ownership-mismatch"));
  f.agents.set(agentId, { ...original, labels, status: "running" });
  await assert.rejects(f.adapter.archive(member, true), errorCode("sdk-failed"));
  assert.deepEqual(f.archived, []);
  f.agents.set(agentId, { ...original, labels, status: "idle" });
  assert.equal((await f.adapter.archive(member, true)).status, "archived");
  assert.deepEqual(f.archived, [agentId]);
});

test("an unselected execution mode is never launched (no provider-default fallback)", async () => {
  const f = fake();
  await assert.rejects(f.adapter.createSession({ ...leader, ai: { ...leader.ai, modeId: "atrium:choose-mode" } }),
    (error: unknown) => error instanceof TeamSdkError && error.code === "mode-required");
  assert.equal(f.agentCreates.length, 0);
});

test("a launch names the team's temporary folder only when the prompt is sent, and other messages never do", async () => {
  let folder: string | null = "/home/user/.atrium/t/0123456789ab";
  const f = fake(hostId, async () => { if (!folder) throw new Error("disk"); return folder; });
  await f.adapter.createSession(leader);
  assert.ok((f.agentCreates[0].options.prompt as string).startsWith(leader.prompt + "\n\n"));
  assert.ok((f.agentCreates[0].options.prompt as string).includes(folder));
  assert.equal(JSON.stringify(f.agentCreates[0].options.metadata).includes(folder), false);
  // A launch prompt held back at creation arrives as a message.
  await f.adapter.createSession({ ...member, prompt: undefined });
  assert.equal(f.agentCreates[1].options.prompt, undefined);
  const launch = formatTeamLaunchPrompt(["Common."], ["Assignment."]);
  await f.adapter.send(member, launch, { messageId: "launch" });
  await f.adapter.send(member, "Review the diff", { messageId: "later" });
  const texts = (f.sends as { text: string }[]).map(item => item.text);
  assert.ok(texts[0].includes(folder) && splitTeamLaunchPrompt(texts[0])?.assignment === "Assignment.");
  assert.equal(texts[1], "Review the diff");
  folder = null;
  await f.adapter.createSession({ ...leader, teamId: "team-B" });
  assert.equal(f.agentCreates[2].options.prompt, leader.prompt);
});
