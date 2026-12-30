import "./helpers/isolated-home.ts";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { test, type TestContext } from "node:test";
import { createTeamOperations, findTeamActor, serializeTeamOperation, type TeamActor } from "../server/team/operations.ts";
import {
  createTeamSessionAdapter, plannedAgentId, plannedWorktreeWorkspaceId, TeamSdkError,
  type TeamSessionObservation, type TeamSessionCreate, type TeamSessionTarget,
  type TeamWorktreeCreate, type TeamWorktreeTarget, type TeamWorktreeObservation,
} from "../server/team/sessions.ts";
import type { DecodedGoalImage } from "../server/team/attachments.ts";
import { splitTeamLaunchPrompt } from "../shared/team/launch-prompt.ts";
import { createTeamStore } from "../server/team/store.ts";
import { assertBuildOutputRule } from "./helpers/build-output.ts";
import { registerTeamAgentTools } from "../server/team/tools.ts";
import { projectProviderCatalog, type CatalogProvider } from "../server/team/provider-catalog.ts";
import { completedTurnContainsMessage } from "../server/team/turn-message.ts";
import type { AgentToolDefinition } from "@getpaseo/plugin/server";
import { DEFAULT_TEAM_LIMITS, leaderAiSource, type TeamComposition, type TeamRecord } from "../shared/team/model.ts";
import type { TeamOperationResult } from "../shared/team/operations-rpc.ts";

const hostId = "test-host";
const projectId = "project";
const workspaceId = "workspace";
const teamId = "team";
const ai = { providerId: "example-profile", modelId: "example-model", thinkingOptionId: null, modeId: null };
const role = { id: "developer", name: "Developer", instructions: "Implement approved application features.", ai, permissions: { canDelegate: false, canCreateWorktree: false } };
const composition: TeamComposition = {
  name: "Project team", goal: "Build the approved application features.",
  plannerAi: ai, leaderAi: ai, leaderInstructions: "Coordinate work.", limits: { ...DEFAULT_TEAM_LIMITS },
  roles: [role],
};

function saved(result: TeamOperationResult): TeamRecord {
  assert.equal(result.status, "saved", JSON.stringify(result));
  assert.ok(result.status === "saved");
  return result.team;
}

async function fixture(t: TestContext, config: TeamComposition = composition, finalizeClosure?: (teamId: string, store: ReturnType<typeof createTeamStore>, force?: boolean) => Promise<TeamRecord>,
  options: { images?: DecodedGoalImage[]; origin?: TeamRecord["origin"]; workspaceId?: string; catalog?: CatalogProvider[] } = {}) {
  const folder = await mkdtemp(join(tmpdir(), "atrium-operations-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const store = createTeamStore(join(folder, "teams.json"), hostId);
  await store.create({ id: teamId, projectId, workspaceId: options.workspaceId ?? null, composition: config, ...(options.origin ? { origin: options.origin } : {}) }, options.images);
  const agents = new Map<string, TeamSessionObservation>();
  const worktrees = new Map<string, TeamWorktreeObservation>();
  const launched: TeamSessionCreate[] = [];
  const dispatched: { target: TeamSessionTarget; message: string; messageId: string }[] = [];
  const archived: string[] = [];
  const stopped: string[] = [];
  const worktreeRequests: TeamWorktreeCreate[] = [];
  let failCreate = false;
  let failWorktree = false;
  let failWorkspace = false;
  let workspaceCreates = 0;
  let failAfterCreate = false;
  let failedLeaderObservation = false;
  let failArchive = false;
  const failReconcile = new Set<string>();
  const detachedSessions = new Set<string>();
  let beforeReconcile: ((sessionId: string) => Promise<void> | void) | null = null;
  const completedMessages = new Map<string, string>();
  let failSend = false;
  let delaySendObservation = false;
  let ids = 0;
  const adapter = {
    async ensureTeamWorkspace(request: { teamId: string; projectId: string; title: string; existingWorkspaceId?: string }) {
      const persisted = (await store.get(request.teamId))!;
      assert.equal(request.projectId, projectId);
      if (request.existingWorkspaceId !== undefined) {
        assert.equal(persisted.workspaceId, request.existingWorkspaceId);
        return request.existingWorkspaceId;
      }
      assert.equal(persisted.workspaceId, null);
      workspaceCreates++;
      if (failWorkspace) throw new TeamSdkError("sdk-failed");
      return workspaceId;
    },
    async createSession(request: TeamSessionCreate) {
      const persisted = (await store.get(request.teamId))!;
      const reservation = [persisted.planner, persisted.leader, ...persisted.previousLeaders, ...persisted.members].find(s => s?.id === request.sessionId);
      assert.equal(reservation?.status, "creating", "reservation committed before create");
      assert.equal(reservation?.agentId, null);
      launched.push(request);
      const found = agents.get(request.sessionId);
      if (found) return found;
      if (failCreate) throw new TeamSdkError("sdk-failed");
      const observation: TeamSessionObservation = { agentId: plannedAgentId(hostId, request.teamId, request.sessionId), workspaceId: request.workspaceId, status: request.kind === "leader" && failedLeaderObservation ? "failed" : request.prompt ? "running" : "idle" };
      agents.set(request.sessionId, observation);
      if (failAfterCreate) throw new TeamSdkError("sdk-failed");
      return observation;
    },
    async reconcileSession(target: TeamSessionTarget, forArchive = false) {
      await beforeReconcile?.(target.sessionId);
      if (failReconcile.has(target.sessionId)) throw new TeamSdkError("ownership-mismatch");
      // Paseo detaches a member from an archived lead in another workspace; only archive reads accept it.
      if (detachedSessions.has(target.sessionId) && !forArchive) throw new TeamSdkError("ownership-mismatch");
      return agents.get(target.sessionId) ?? null;
    },
    async createWorktree(request: TeamWorktreeCreate) {
      const record = (await store.get(request.teamId))!.worktrees.find(candidate => candidate.id === request.worktreeId);
      assert.equal(record?.status, "creating", "worktree ownership reserved before create");
      worktreeRequests.push(request);
      if (failWorktree) throw new TeamSdkError("sdk-failed");
      const created = { workspaceId: plannedWorktreeWorkspaceId(hostId, request.teamId, request.worktreeId), path: "/test-worktree/" + request.worktreeId };
      worktrees.set(request.worktreeId, created);
      return created;
    },
    async reconcileWorktree(target: TeamWorktreeTarget) { return worktrees.get(target.worktreeId) ?? null; },
    async send(target: TeamSessionTarget, message: string, options: { messageId: string }) {
      dispatched.push({ target, message, messageId: options.messageId });
      if (failSend) throw new TeamSdkError("sdk-failed");
      if (!delaySendObservation) agents.set(target.sessionId, { ...agents.get(target.sessionId)!, status: "running" });
    },
    async stop(target: TeamSessionTarget) {
      stopped.push(target.sessionId);
      const observation = { ...agents.get(target.sessionId)!, status: "idle" as const };
      agents.set(target.sessionId, observation);
      return observation;
    },
    async archive(target: TeamSessionTarget) {
      if (failArchive) throw new TeamSdkError("sdk-failed");
      archived.push(target.sessionId);
      const observation = { ...agents.get(target.sessionId)!, status: "archived" as const };
      agents.set(target.sessionId, observation);
      return observation;
    },
  } as ReturnType<typeof createTeamSessionAdapter>;
  /** The same team through another connection to its host. */
  const connect = (connection: Partial<typeof adapter> = {}) => createTeamOperations({ hostId, store, adapter: { ...adapter, ...connection },
    ...(finalizeClosure ? { finalizeClosure: (id: string, force?: boolean) => finalizeClosure(id, store, force) } : {}),
    async readProviderCatalog() {
      return options.catalog ?? projectProviderCatalog([{
        provider: ai.providerId, enabled: true, status: "ready",
        models: [{ provider: ai.providerId, id: ai.modelId!, label: "Example", isDefault: true }],
      }]);
    },
    async validateScope(project, workspace) { assert.equal(project, projectId); assert.ok(workspace === workspaceId || workspace === null); },
    confirmCompletedMessage: async (target, turnId, messageId) => completedMessages.get(JSON.stringify([target.sessionId, turnId])) === messageId,
    newId: () => "reservation-" + ++ids,
  });
  const operations = connect();
  function actor(team: TeamRecord, kind: "planner" | "leader" | "member", memberId?: string): TeamActor {
    const session = kind === "planner" ? team.planner! : kind === "leader" ? team.leader! : team.members.find(m => m.id === memberId)!;
    return { teamId: team.id, sessionId: session.id, kind, agentId: plannedAgentId(hostId, team.id, session.id) };
  }
  const read = async () => (await store.get(teamId))!;
  const start = async () => saved(await operations.approve(teamId, (await read()).revision));
  const idle = (id: string) => agents.set(id, { ...agents.get(id)!, status: "idle" });
  return { store, file: join(folder, "teams.json"), operations, connect, read, start, actor, agents, idle, launched, dispatched, archived, stopped, worktreeRequests,
    workspaceCreates: () => workspaceCreates,
    failWorkspace: (value: boolean) => { failWorkspace = value; },
    failCreate: (value: boolean) => { failCreate = value; },
    failWorktree: (value: boolean) => { failWorktree = value; },
    failAfterCreate: (value: boolean) => { failAfterCreate = value; },
    failedLeaderObservation: (value: boolean) => { failedLeaderObservation = value; },
    failArchive: (value: boolean) => { failArchive = value; },
    failSend: (value: boolean) => { failSend = value; },
    failReconcile: (id: string) => failReconcile.add(id),
    detach: (id: string) => detachedSessions.add(id),
    beforeReconcile: (run: typeof beforeReconcile) => { beforeReconcile = run; },
    delaySendObservation: (value: boolean) => { delaySendObservation = value; },
    completedMessage: (sessionId: string, turnId: string, messageId: string) => completedMessages.set(JSON.stringify([sessionId, turnId]), messageId),
  };
}

test("planner receives file contents once and all launch and revision prompts reference the images", async t => {
  const images: DecodedGoalImage[] = [
    { name: "screen.webp", mimeType: "image/webp", content: Buffer.from("RIFF mock WEBP") },
    { name: "detail.gif", mimeType: "image/gif", content: Buffer.from("GIF89a") },
  ];
  const f = await fixture(t, composition, undefined, { images });
  const draft = saved(await f.operations.startPlanner(teamId, 0));
  const paths = draft.goalImages!.map(image => image.path);
  assert.equal(paths.length, images.length);
  const sent = images.map(({ content, mimeType }) => ({ data: content.toString("base64"), mimeType }));
  assert.deepEqual(f.launched[0].images, sent);
  assert.match(draft.planner!.launchPrompt!, /The attached images are part of the goal/);
  const message = "Change the proposed roles.";
  saved(await f.operations.send(teamId, draft.planner!.id, message, "revise"));
  assert.ok(f.dispatched[0].message.startsWith(message));
  f.idle(draft.planner!.id);
  const active = await f.start();
  const team = saved(await f.operations.requestMember(f.actor(active, "leader"), {
    requestId: "build", roleId: role.id, task: "Implement the design", placement: { kind: "team" },
  }));
  const json = await readFile(f.file, "utf8");
  for (const { data } of sent) {
    assert.ok(!json.includes(data));
    assert.ok(!f.dispatched[0].message.includes(data));
  }
  for (const path of paths) {
    assert.ok(isAbsolute(path));
    assert.ok(draft.planner!.launchPrompt!.includes(path));
    assert.ok(f.dispatched[0].message.includes(path));
    for (const session of [team.leader!, team.members[0]]) {
      const prompt = splitTeamLaunchPrompt(session.launchPrompt!)!;
      assert.ok(prompt.assignment.includes(path));
      assert.match(prompt.assignment, /Open each image directly/);
      assert.ok(!prompt.common.includes(path));
      assert.equal(f.launched.find(request => request.sessionId === session.id)!.images, undefined);
    }
  }
});

test("missing goal images fail planner creation without sending an incomplete goal", async t => {
  const f = await fixture(t, composition, undefined, {
    images: [{ name: "goal.png", mimeType: "image/png", content: Buffer.from("mock PNG") }],
  });
  await rm((await f.read()).goalImages![0].path);
  assert.deepEqual(await f.operations.startPlanner(teamId, 0), { status: "error", code: "storage-unavailable" });
  assert.equal(f.launched.length, 0);
  assert.equal((await f.read()).planner?.status, "creation-failed");
});

test("planner proposes only a draft, approval archives planner and starts only leader", async t => {
  const f = await fixture(t);
  const planner = saved(await f.operations.startPlanner(teamId, 0));
  assert.equal(planner.status, "draft");
  assert.equal(f.launched.length, 1);
  assert.equal(planner.leader, null);
  assert.match(planner.planner!.launchPrompt!, /actually call team_propose before ending your turn/);
  assert.match(planner.planner!.launchPrompt!, /Choose AI per role, not per planner/);
  assert.match(planner.planner!.launchPrompt!, /Claude and GPT\/Codex/);
  // The prompt describes the lead's provenance but never quotes an AI selection that could anchor role choices.
  assert.ok(!planner.planner!.launchPrompt!.includes(JSON.stringify(composition.leaderAi)));
  assert.ok(!planner.planner!.launchPrompt!.includes(composition.leaderAi.providerId));
  // A lead saved before the source was recorded is the user's lead (review decision D).
  assert.match(planner.planner!.launchPrompt!, /Lead \(coordinator\) AI: chosen by the user/);
  const actor = f.actor(planner, "planner");
  assert.equal(findTeamActor([planner], actor.agentId, workspaceId)?.kind, "planner");
  assert.equal(findTeamActor([planner], actor.agentId, "foreign-workspace"), null);
  const proposal = saved(await f.operations.propose(actor, { leaderInstructions: "Lead carefully.", roles: [role], leaderAi: ai }));
  assert.equal(proposal.composition.goal, composition.goal);
  assert.equal(proposal.composition.leaderInstructions, "Lead carefully.");
  assert.deepEqual(await f.operations.approve(teamId, proposal.revision), { status: "error", code: "invalid-state" });
  f.idle(planner.planner!.id);
  const leader = saved(await f.operations.approve(teamId, proposal.revision));
  assert.equal(leader.status, "active");
  assert.equal(f.launched.length, 2);
  assert.equal(leader.members.length, 0);
  assert.deepEqual(f.archived, [planner.planner!.id]);
  assert.equal((await f.operations.propose(actor, { leaderInstructions: "", roles: [] })).status, "error");
});

test("ambiguous leader create keeps reservation and retries same ID without duplicate creation", async t => {
  const f = await fixture(t);
  f.failAfterCreate(true);
  assert.deepEqual(await f.operations.approve(teamId, 0), { status: "error", code: "sdk-failed" });
  const failed = await f.read();
  assert.equal(failed.status, "starting");
  assert.equal(failed.leader?.status, "creation-failed");
  assert.equal(failed.leader?.agentId, null);
  f.failAfterCreate(false);
  const recovered = saved(await f.operations.approve(teamId, failed.revision));
  assert.equal(recovered.status, "active");
  assert.equal(recovered.leader?.id, failed.leader?.id);
  assert.equal(f.agents.size, 1);
  assert.equal(f.launched[0].sessionId, f.launched[1].sessionId);
});

test("the lead, a replacement lead and a member are sent the build output rule; only leads check other worktrees", async t => {
  const f = await fixture(t);
  let team = await f.start();
  const checksOthers = /Once a member's work is merged, check, without changing anything there, that no unneeded build output was left in its worktree.*Never wake or restart a closed member only to clean/;
  assert.match(assertBuildOutputRule(f.launched.at(-1)!.prompt), checksOthers);
  team = saved(await f.operations.requestMember(f.actor(team, "leader"), {
    requestId: "build", roleId: role.id, task: "Build it", placement: { kind: "team" },
  }));
  assert.equal(f.launched.at(-1)!.kind, "member");
  assert.doesNotMatch(assertBuildOutputRule(f.launched.at(-1)!.prompt), checksOthers);
  // A replacement starts without a prompt and gets it as its first message on resume.
  team = saved(await f.operations.command(teamId, team.revision, "pause"));
  team = saved(await f.operations.command(teamId, team.revision, "replace-leader"));
  assert.equal(f.launched.at(-1)!.prompt, undefined);
  team = saved(await f.operations.command(teamId, team.revision, "resume"));
  const first = f.dispatched.find(entry => entry.target.sessionId === team.leader!.id)!;
  assert.match(assertBuildOutputRule(first.message), checksOthers);
});

test("failed leader initialization preserves planner and retries the same reserved leader", async t => {
  const f = await fixture(t);
  const planning = saved(await f.operations.startPlanner(teamId, 0));
  f.idle(planning.planner!.id);
  const planned = saved(await f.operations.refreshTeam(teamId));
  f.failedLeaderObservation(true);
  assert.deepEqual(await f.operations.approve(teamId, planned.revision), { status: "error", code: "agent-unavailable" });
  const failed = await f.read();
  assert.equal(failed.status, "starting");
  assert.equal(failed.leader?.status, "failed");
  assert.equal(failed.planner?.status, planned.planner?.status);
  assert.deepEqual(failed.composition, planned.composition);
  assert.deepEqual(f.archived, []);
  // A leader that recovered before the retry is kept: no second leader is started.
  f.idle(failed.leader!.id);
  const active = saved(await f.operations.approve(teamId, (await f.read()).revision));
  assert.equal(active.status, "active");
  assert.equal(active.leader?.id, failed.leader!.id);
  assert.equal(active.leader?.status, "idle");
  assert.deepEqual(f.archived, [planned.planner!.id]);
  assert.equal(f.launched.length, 2);
});

test("retrying a start whose leader still failed starts a fresh leader and keeps the failed one in history", async t => {
  const f = await fixture(t);
  const planning = saved(await f.operations.startPlanner(teamId, 0));
  f.idle(planning.planner!.id);
  const planned = saved(await f.operations.refreshTeam(teamId));
  f.failedLeaderObservation(true);
  assert.deepEqual(await f.operations.approve(teamId, planned.revision), { status: "error", code: "agent-unavailable" });
  const failed = await f.read();
  assert.equal(failed.leader?.status, "failed");
  f.failedLeaderObservation(false);
  // The lead's own retry (team map) and the start retry take the same path.
  const active = saved(await f.operations.sessionCommand(teamId, failed.leader!.id, "retry", failed.revision));
  assert.equal(active.status, "active");
  assert.notEqual(active.leader?.id, failed.leader!.id);
  assert.notEqual(active.leader?.agentId, failed.leader!.agentId);
  assert.equal(active.leader?.launchPrompt, failed.leader!.launchPrompt);
  assert.deepEqual(active.previousLeaders.map(leader => [leader.id, leader.status]), [[failed.leader!.id, "failed"]]);
  assert.equal(f.launched.length, 3);
  assert.equal(f.launched[2].prompt, f.launched[1].prompt);
  assert.deepEqual(f.archived, [planned.planner!.id]);
});

test("a failed start can be ended early", async t => {
  const f = await fixture(t, composition, async (id, store) => (await store.get(id))!);
  f.failedLeaderObservation(true);
  assert.deepEqual(await f.operations.approve(teamId, 0), { status: "error", code: "agent-unavailable" });
  const failed = await f.read();
  assert.equal(failed.status, "starting");
  const closing = saved(await f.operations.command(teamId, failed.revision, "close"));
  assert.equal(closing.status, "closing");
});

test("planner archive failure after leader initialization keeps approval retryable", async t => {
  const f = await fixture(t);
  const planning = saved(await f.operations.startPlanner(teamId, 0));
  f.idle(planning.planner!.id);
  const planned = saved(await f.operations.refreshTeam(teamId));
  f.failArchive(true);
  assert.deepEqual(await f.operations.approve(teamId, planned.revision), { status: "error", code: "sdk-failed" });
  const pending = await f.read();
  assert.equal(pending.status, "starting");
  assert.ok(pending.leader?.agentId);
  assert.equal(pending.planner?.status, planned.planner?.status);
  f.failArchive(false);
  const active = saved(await f.operations.approve(teamId, pending.revision));
  assert.equal(active.status, "active");
  assert.equal(active.leader?.agentId, pending.leader?.agentId);
  assert.equal(f.launched.length, 2);
  assert.deepEqual(f.archived, [planned.planner!.id]);
});

test("planner cancellation reconciles unused reservation before cancelling", async t => {
  const f = await fixture(t);
  f.failCreate(true);
  assert.deepEqual(await f.operations.startPlanner(teamId, 0), { status: "error", code: "sdk-failed" });
  const before = await f.read();
  const cancelled = saved(await f.operations.command(teamId, before.revision, "cancel"));
  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.closedAt, cancelled.updatedAt);
  assert.equal((await f.read()).closedAt, cancelled.closedAt);
  assert.equal(cancelled.planner?.status, "cancelled");
  assert.equal(f.archived.length, 0);
});

test("managed concurrency queues members, worktrees reserve first, duplicate request is idempotent", async t => {
  const f = await fixture(t, { ...composition, limits: { ...composition.limits, concurrentMembers: 1, totalMembers: 2 } });
  let team = await f.start();
  const leader = f.actor(team, "leader");
  const first = { requestId: "first", roleId: role.id, task: "Implement the first feature", placement: { kind: "new-worktree" as const, branch: "feat/first", baseRef: "main" } };
  team = saved(await f.operations.requestMember(leader, first));
  assert.equal(team.members[0].status, "running");
  assert.equal(team.worktrees[0].status, "created");
  assert.equal(team.members[0].workspaceId, team.worktrees[0].workspaceId);
  assert.equal(f.worktreeRequests.length, 1);
  team = saved(await f.operations.requestMember(leader, first));
  assert.equal(team.members.length, 1);
  assert.equal(f.worktreeRequests.length, 1);
  assert.deepEqual(await f.operations.requestMember(leader, { ...first, task: "Different task" }), { status: "error", code: "request-conflict" });
  const second = { requestId: "second", roleId: role.id, task: "Implement second feature", placement: { kind: "team" as const } };
  team = saved(await f.operations.requestMember(leader, second));
  assert.equal(team.members[1].status, "queued");
  assert.equal(f.launched.length, 2);
  assert.deepEqual(await f.operations.requestMember(leader, { ...second, requestId: "third" }), { status: "error", code: "total-limit" });
  f.idle("first");
  team = saved(await f.operations.refreshTeam(teamId));
  assert.equal(team.members[1].status, "running");
  assert.equal(f.launched.length, 3);
  assert.equal(f.launched[2].parentAgentId, leader.agentId);
});

test("foreign actors, delegated role restrictions, and cross-team message targets are refused", async t => {
  const f = await fixture(t);
  let team = await f.start();
  const leader = f.actor(team, "leader");
  const request = { requestId: "member", roleId: role.id, task: "Implement feature", placement: { kind: "inherit" as const } };
  assert.deepEqual(await f.operations.requestMember({ ...leader, agentId: "foreign" }, request), { status: "error", code: "session-unavailable" });
  team = saved(await f.operations.requestMember(leader, request));
  const member = f.actor(team, "member", "member");
  assert.deepEqual(await f.operations.requestMember(member, { ...request, requestId: "child" }), { status: "error", code: "delegation-denied" });
  assert.deepEqual(await f.operations.communicate(member, "foreign-session", "Hello", "message"), { status: "error", code: "session-unavailable" });
  assert.deepEqual(await f.operations.completion(member, "Done"), { status: "error", code: "not-current-leader" });
  team = saved(await f.operations.completion(leader, "Completed the feature."));
  assert.equal(team.status, "completion-pending");
  assert.equal(team.completionReport, "Completed the feature.");
  assert.equal(f.archived.length, 0);
  assert.deepEqual(await f.operations.command(teamId, team.revision, "close"), { status: "error", code: "invalid-state" });
  assert.equal((await f.read()).status, "completion-pending");
  f.idle(leader.sessionId);
  f.idle(member.sessionId);
  team = saved(await f.operations.refreshTeam(teamId));
  const closed = saved(await f.operations.command(teamId, team.revision, "close"));
  assert.equal(closed.status, "closing");
});

test("pause blocks queued creation, resume admits approved members, replacement requires explicit resume", async t => {
  const f = await fixture(t, { ...composition, limits: { ...composition.limits, concurrentMembers: 1 } });
  let team = await f.start();
  const oldLeader = f.actor(team, "leader");
  const request = { requestId: "one", roleId: role.id, task: "Implement approved feature", placement: { kind: "team" as const } };
  team = saved(await f.operations.requestMember(oldLeader, request));
  team = saved(await f.operations.requestMember(oldLeader, { ...request, requestId: "two" }));
  team = saved(await f.operations.command(teamId, team.revision, "pause"));
  assert.equal(team.status, "paused");
  assert.equal(team.members[1].status, "queued");
  assert.ok(f.stopped.includes(team.members[0].id));
  team = saved(await f.operations.refreshTeam(teamId));
  assert.equal(team.members[1].status, "queued");
  team = saved(await f.operations.command(teamId, team.revision, "resume"));
  assert.equal(team.members[1].status, "running");
  team = saved(await f.operations.command(teamId, team.revision, "replace-leader"));
  assert.equal(team.status, "paused");
  assert.equal(team.previousLeaders.length, 1);
  assert.notEqual(team.leader?.id, oldLeader.sessionId);
  assert.equal(f.launched.at(-1)?.prompt, undefined);
  team = saved(await f.operations.command(teamId, team.revision, "resume"));
  assert.equal(team.status, "active");
  assert.equal(f.dispatched.at(-1)?.target.sessionId, team.leader?.id);
  assert.equal((await f.operations.completion(oldLeader, "Old result")).status, "error");
});

test("delayed send keeps capacity through explicit refresh and stale turn events until execution is observed", async t => {
  const f = await fixture(t, { ...composition, limits: { ...composition.limits, concurrentMembers: 1 } });
  let team = await f.start();
  const leader = f.actor(team, "leader");
  team = saved(await f.operations.requestMember(leader, { requestId: "one", roleId: role.id, task: "Implement", placement: { kind: "team" } }));
  f.idle("one");
  f.delaySendObservation(true);
  team = saved(await f.operations.send(teamId, "one", "Continue", "message-one"));
  assert.equal(team.members[0].pendingMessage?.acknowledged, true);
  assert.equal(team.members[0].status, "running");
  team = saved(await f.operations.requestMember(leader, { requestId: "two", roleId: role.id, task: "Review", placement: { kind: "team" } }));
  assert.equal(team.members[1].status, "queued");
  team = saved(await f.operations.refreshTeam(teamId));
  assert.equal(team.members[0].status, "running");
  assert.equal(team.members[1].status, "queued");
  // A delayed notification for an older turn cannot release this reservation.
  const hooks = new Map<string, (payload: never, context: never) => Promise<unknown>>();
  const dispose = registerTeamAgentTools({
    addHook(name: string, handler: (payload: never, context: never) => Promise<unknown>) {
      hooks.set(name, handler); return () => { hooks.delete(name); };
    },
  } as never, async () => ({ store: f.store, operations: f.operations }));
  const member = team.members[0];
  const metadata = { "atrium.team.session": { version: 1, hostId, teamId, projectId, sessionId: member.id, kind: "member" } };
  f.completedMessage(member.id, "old-turn", "old-message");
  await hooks.get("agent.turn.after")!({ agent: { id: member.agentId, workspaceId, metadata }, turnId: "old-turn" } as never, {} as never);
  team = await f.read();
  assert.equal(team.members[0].pendingMessage?.acknowledged, true);
  assert.equal(team.members[1].status, "queued");
  f.agents.set("one", { ...f.agents.get("one")!, status: "running" });
  team = saved(await f.operations.refreshTeam(teamId));
  assert.equal(team.members[0].pendingMessage, null);
  assert.equal(team.members[1].status, "queued");
  f.idle("one");
  team = saved(await f.operations.refreshTeam(teamId));
  assert.equal(team.members[1].status, "running");
  dispose();
});

test("agent-open tools are scoped to persisted identity and recheck callers at execution", async t => {
  const f = await fixture(t);
  const team = saved(await f.operations.startPlanner(teamId, 0));
  const actor = f.actor(team, "planner");
  const hooks = new Map<string, (payload: never, context: never) => Promise<unknown>>();
  const dispose = registerTeamAgentTools({
    addHook(name: string, handler: (payload: never, context: never) => Promise<unknown>) {
      hooks.set(name, handler);
      return () => { hooks.delete(name); };
    },
  } as never, async () => ({ store: f.store, operations: f.operations }));
  const metadata = { "atrium.team.session": { version: 1, hostId, teamId, projectId, sessionId: actor.sessionId, kind: actor.kind } };
  const request = { agentId: actor.agentId, workspaceId, metadata, purpose: "interactive", tools: [] };
  const open = (input: unknown) => hooks.get("agent.open.before")!({ request: input } as never, {} as never);
  assert.equal(await open({ ...request, agentId: "foreign" }), undefined);
  assert.equal(await open({ ...request, metadata: { "atrium.team.session": { ...metadata["atrium.team.session"], hostId: "foreign" } } }), undefined);
  assert.equal(await open({ ...request, purpose: "history" }), undefined);
  const result = await open(request) as { tools: AgentToolDefinition[] };
  assert.deepEqual(result.tools.map(tool => tool.name), ["team_roster", "team_propose"]);
  const propose = result.tools.find(tool => tool.name === "team_propose")!;
  const context = { agent: { id: actor.agentId, workspaceId, metadata }, signal: new AbortController().signal };
  const readRoster = result.tools.find(tool => tool.name === "team_roster")!;
  const roster = await readRoster.execute({}, context as never);
  assert.match(JSON.stringify(roster.structuredContent), /providerCatalog.*example-profile.*example-model/);
  const rosterResult = (roster.structuredContent as { result: Record<string, unknown> }).result;
  assert.equal("plannerAi" in rosterResult, false);
  assert.equal(rosterResult.leaderAiSource, "user");
  // A draft saved before the source was recorded keeps its lead as stored; only an explicitly
  // inherited lead is hidden (see team-leader-ai.test.ts).
  assert.deepEqual(rosterResult.leaderAi, ai);
  const unauthorized = await propose.execute({ leaderInstructions: "x", roles: [] }, { ...context, agent: { ...context.agent, id: "foreign" } } as never);
  assert.equal(unauthorized.isError, true);
  const ok = await propose.execute({ leaderInstructions: "Approved draft.", roles: [role], leaderAi: ai }, context as never);
  assert.equal(ok.isError, undefined);
  const current = await f.read();
  assert.equal(current.composition.leaderInstructions, "Approved draft.");
  f.idle(actor.sessionId);
  const running = saved(await f.operations.approve(teamId, current.revision));
  const stale = await propose.execute({ leaderInstructions: "Stale", roles: [] }, context as never);
  assert.equal(stale.isError, true);
  assert.equal((await f.read()).status, "active");
  assert.equal(running.members.length, 0);
  dispose();
  assert.equal(hooks.size, 0);
});

test("idle stop cannot release an unstarted send; an authoritative running stop clears it", async t => {
  const f = await fixture(t, { ...composition, limits: { ...composition.limits, concurrentMembers: 1 } });
  let team = await f.start();
  const leader = f.actor(team, "leader");
  team = saved(await f.operations.requestMember(leader, { requestId: "one", roleId: role.id, task: "Implement", placement: { kind: "team" } }));
  f.idle("one");
  f.delaySendObservation(true);
  team = saved(await f.operations.send(teamId, "one", "Continue", "message-one"));
  assert.equal(team.members[0].pendingMessage?.acknowledged, true);
  assert.deepEqual(await f.operations.send(teamId, "one", "Different", "message-two"), { status: "error", code: "message-unconfirmed" });
  assert.deepEqual(await f.operations.sessionCommand(teamId, "one", "stop"), { status: "error", code: "cli-failed" });
  team = await f.read();
  assert.ok(team.members[0].pendingMessage);
  assert.equal(team.members[0].status, "running");
  assert.equal(f.stopped.length, 0);
  team = saved(await f.operations.requestMember(leader, { requestId: "two", roleId: role.id, task: "Review", placement: { kind: "team" } }));
  assert.equal(team.members[1].status, "queued");
  team = saved(await f.operations.refreshTeam(teamId));
  assert.equal(team.members[1].status, "queued");
  f.agents.set("one", { ...f.agents.get("one")!, status: "running" });
  team = saved(await f.operations.sessionCommand(teamId, "one", "stop"));
  assert.equal(team.members[0].pendingMessage, null);
  assert.equal(team.members[0].status, "idle");
  assert.deepEqual(f.stopped, ["one"]);
  f.delaySendObservation(false);
  team = saved(await f.operations.send(teamId, "one", "Different", "message-two"));
  assert.equal(team.members[0].status, "running");
  assert.equal(f.dispatched.at(-1)?.messageId, "message-two");
});

test("a confirmed absent leader can be replaced; pausing still stops members despite missing prior leader", async t => {
  const f = await fixture(t);
  let team = await f.start();
  const oldLeader = f.actor(team, "leader");
  team = saved(await f.operations.requestMember(oldLeader, { requestId: "worker", roleId: role.id, task: "Implement", placement: { kind: "team" } }));
  const leaderId = team.leader!.id;
  f.agents.delete(leaderId);
  team = saved(await f.operations.command(teamId, team.revision, "replace-leader"));
  assert.equal(team.previousLeaders[0].id, leaderId);
  assert.equal(team.previousLeaders[0].status, "missing");
  assert.equal(team.previousLeaders[0].agentId, oldLeader.agentId);
  team = saved(await f.operations.command(teamId, team.revision, "resume"));
  assert.equal(team.status, "active");
  const result = await f.operations.command(teamId, team.revision, "pause");
  assert.deepEqual(result, { status: "error", code: "agent-unavailable" });
  team = await f.read();
  assert.equal(team.status, "paused");
  assert.equal(team.previousLeaders[0].status, "missing");
  assert.equal(team.members[0].status, "idle");
  assert.ok(f.stopped.includes("worker"));
});

test("retrying a failed member's request may correct the branch and base of its never-created worktree", async t => {
  const f = await fixture(t, { ...composition, roles: [{ ...role, permissions: { canDelegate: false, canCreateWorktree: true } }] });
  let team = await f.start();
  const leader = f.actor(team, "leader");
  const first = { requestId: "first", roleId: role.id, task: "Implement approved feature", placement: { kind: "new-worktree" as const, branch: "feature", baseRef: "HEAD" } };
  f.failWorktree(true);
  assert.deepEqual(await f.operations.requestMember(leader, first), { status: "error", code: "sdk-failed" });
  team = await f.read();
  assert.equal(team.members[0].status, "creation-failed");
  assert.equal(team.worktrees[0].status, "creation-failed");
  f.failWorktree(false);
  team = saved(await f.operations.requestMember(leader, { ...first, placement: { ...first.placement, baseRef: "main" } }));
  assert.equal(team.members[0].status, "running");
  assert.equal(team.worktrees[0].baseRef, "main");
  // The task itself is still the request's identity.
  assert.deepEqual(await f.operations.requestMember(leader, { ...first, task: "Other" }), { status: "error", code: "request-conflict" });
});

test("same request ID retries a failed reservation and a queued request after fresh capacity checks", async t => {
  const f = await fixture(t, { ...composition, limits: { ...composition.limits, concurrentMembers: 1 } });
  let team = await f.start();
  const leader = f.actor(team, "leader");
  const first = { requestId: "first", roleId: role.id, task: "Implement approved feature", placement: { kind: "team" as const } };
  f.failCreate(true);
  assert.deepEqual(await f.operations.requestMember(leader, first), { status: "error", code: "sdk-failed" });
  team = await f.read();
  assert.equal(team.members[0].status, "creation-failed");
  f.failCreate(false);
  team = saved(await f.operations.requestMember(leader, first));
  assert.equal(team.members[0].status, "running");
  assert.equal(team.members.length, 1);
  const second = { ...first, requestId: "second", task: "Review" };
  team = saved(await f.operations.requestMember(leader, second));
  assert.equal(team.members[1].status, "queued");
  const repeated = saved(await f.operations.requestMember(leader, second));
  assert.equal(repeated.members[1].status, "queued");
  f.idle("first");
  team = saved(await f.operations.sessionCommand(teamId, "second", "retry"));
  assert.equal(team.members[1].status, "running");
  assert.equal(f.agents.size, 3);
});

test("queued work from a prior leader cannot silently acquire a new parent; user cancels and new leader reassigns", async t => {
  const f = await fixture(t, { ...composition, limits: { ...composition.limits, concurrentMembers: 1 } });
  let team = await f.start();
  const leader = f.actor(team, "leader");
  const request = { requestId: "first", roleId: role.id, task: "Implement", placement: { kind: "team" as const } };
  team = saved(await f.operations.requestMember(leader, request));
  team = saved(await f.operations.requestMember(leader, { ...request, requestId: "queued", task: "Review" }));
  team = saved(await f.operations.command(teamId, team.revision, "replace-leader"));
  const replacement = f.actor(team, "leader");
  f.idle("first");
  team = saved(await f.operations.command(teamId, team.revision, "resume"));
  assert.equal(team.members[1].status, "queued");
  assert.deepEqual(await f.operations.sessionCommand(teamId, "queued", "retry"), { status: "error", code: "parent-unavailable" });
  team = saved(await f.operations.sessionCommand(teamId, "queued", "archive"));
  assert.equal(team.members[1].status, "cancelled");
  team = saved(await f.operations.requestMember(replacement, { ...request, requestId: "reassigned", task: "Review" }));
  assert.equal(team.members[2].status, "running");
  assert.equal(team.members[2].parentAgentId, replacement.agentId);
});

test("uncertain leader identity blocks replacement but pause still stops other verified sessions", async t => {
  const f = await fixture(t);
  let team = await f.start();
  const leader = f.actor(team, "leader");
  team = saved(await f.operations.requestMember(leader, { requestId: "worker", roleId: role.id, task: "Implement", placement: { kind: "team" } }));
  f.failReconcile(leader.sessionId);
  assert.deepEqual(await f.operations.command(teamId, team.revision, "replace-leader"), { status: "error", code: "ownership-mismatch" });
  team = await f.read();
  assert.equal(team.leader?.id, leader.sessionId);
  assert.equal(team.previousLeaders.length, 0);
  assert.deepEqual(await f.operations.command(teamId, team.revision, "pause"), { status: "error", code: "ownership-mismatch" });
  team = await f.read();
  assert.equal(team.status, "paused");
  assert.equal(team.members[0].status, "idle");
  assert.ok(f.stopped.includes("worker"));
  assert.equal(f.launched.length, 2);
});

test("matching completed turn message settles a fast send without observing active execution", async t => {
  const f = await fixture(t, { ...composition, limits: { ...composition.limits, concurrentMembers: 1 } });
  let team = await f.start();
  const leader = f.actor(team, "leader");
  team = saved(await f.operations.requestMember(leader, { requestId: "one", roleId: role.id, task: "Implement", placement: { kind: "team" } }));
  f.idle("one");
  f.delaySendObservation(true);
  team = saved(await f.operations.send(teamId, "one", "Continue", "message-one"));
  team = saved(await f.operations.requestMember(leader, { requestId: "two", roleId: role.id, task: "Review", placement: { kind: "team" } }));
  assert.equal(team.members[1].status, "queued");
  const hooks = new Map<string, (payload: never, context: never) => Promise<unknown>>();
  const dispose = registerTeamAgentTools({
    addHook(name: string, handler: (payload: never, context: never) => Promise<unknown>) {
      hooks.set(name, handler); return () => { hooks.delete(name); };
    },
  } as never, async () => ({ store: f.store, operations: f.operations }));
  const member = team.members[0];
  const metadata = { "atrium.team.session": { version: 1, hostId, teamId, projectId, sessionId: member.id, kind: "member" } };
  f.completedMessage(member.id, "completed-turn", "message-one");
  await hooks.get("agent.turn.after")!({ agent: { id: member.agentId, workspaceId, metadata }, turnId: "completed-turn" } as never, {} as never);
  team = await f.read();
  assert.equal(team.members[0].pendingMessage, null);
  assert.equal(team.members[0].status, "idle");
  assert.equal(team.members[1].status, "running");
  dispose();
});

test("completed turn timeline proof checks exact agent, turn and user message IDs only", async () => {
  const target: TeamSessionTarget = { teamId, projectId, workspaceId, sessionId: "one", kind: "member", roleId: role.id, ai };
  const id = plannedAgentId(hostId, teamId, target.sessionId);
  const request: unknown[] = [];
  let page = {
    agentId: id, error: null as string | null, gap: false, staleCursor: false,
    entries: [
      { turnId: "old", item: { type: "user_message", messageId: "new-message" } },
      { turnId: "new", item: { type: "user_message", clientMessageId: "new-message" } },
      { turnId: "new", item: { type: "assistant_message", messageId: "unrelated" } },
    ],
  };
  const paseo = { agents: { ref(agentId: string) {
    assert.equal(agentId, id);
    return { timeline: { refetch: async (options: unknown) => { request.push(options); return page; } } };
  } } };
  assert.equal(await completedTurnContainsMessage(paseo as never, hostId, target, "new", "new-message"), true);
  assert.deepEqual(request[0], { direction: "tail", limit: 1, wholeTurns: true, projection: "canonical" });
  assert.equal(await completedTurnContainsMessage(paseo as never, hostId, target, "new", "unrelated"), false);
  assert.equal(await completedTurnContainsMessage(paseo as never, hostId, target, "unseen", "new-message"), false);
  page = { ...page, gap: true };
  assert.equal(await completedTurnContainsMessage(paseo as never, hostId, target, "new", "new-message"), false);
  page = { ...page, gap: false, agentId: "foreign" };
  assert.equal(await completedTurnContainsMessage(paseo as never, hostId, target, "new", "new-message"), false);
});

test("close persists confirmation and invokes resource finalizer, including a closing retry", async t => {
  const seen: string[] = [];
  const f = await fixture(t, composition, async (id, store) => {
    const record = (await store.get(id))!;
    assert.equal(record.status, "closing", "user-confirmed closing is durable before any cleanup");
    seen.push(record.completionReport ?? "");
    return record;
  });
  let team = await f.start();
  team = saved(await f.operations.completion(f.actor(team, "leader"), "Verified result"));
  // The report tool executes within the leader's turn. Approval must wait until it settles.
  assert.deepEqual(await f.operations.command(team.id, team.revision, "close"), { status: "error", code: "invalid-state" });
  f.idle(team.leader!.id);
  team = saved(await f.operations.refreshTeam(team.id));
  team = saved(await f.operations.command(team.id, team.revision, "close"));
  assert.equal(team.status, "closing");
  assert.equal(team.completionReport, "Verified result");
  team = saved(await f.operations.command(team.id, team.revision, "close"));
  assert.deepEqual(seen, ["Verified result", "Verified result"]);
});

test("approving a reported team accepts a member Paseo detached from its archived lead", async t => {
  const f = await fixture(t, composition, async (id, store) => (await store.get(id))!);
  let team = await f.start();
  team = saved(await f.operations.completion(f.actor(team, "leader"), "Done"));
  f.idle(team.leader!.id);
  team = saved(await f.operations.refreshTeam(team.id));
  // The member in its own worktree lost its parent label when the lead was archived elsewhere.
  f.detach(team.leader!.id);
  team = saved(await f.operations.command(team.id, team.revision, "close"));
  assert.equal(team.status, "closing");
});

test("a stale queued cancellation cannot archive a member launched after the confirmation", async t => {
  const f = await fixture(t, { ...composition, limits: { ...composition.limits, concurrentMembers: 1 } });
  let team = await f.start();
  const leader = f.actor(team, "leader");
  const request = { requestId: "first", roleId: role.id, task: "Prepare the fixture", placement: { kind: "team" as const } };
  team = saved(await f.operations.requestMember(leader, request));
  team = saved(await f.operations.requestMember(leader, { ...request, requestId: "queued", task: "Review the fixture" }));
  assert.equal(team.members[1].status, "queued");
  const reviewedRevision = team.revision;
  f.idle("first");
  team = saved(await f.operations.refreshTeam(teamId));
  assert.equal(team.members[1].status, "running");
  assert.equal((await f.operations.sessionCommand(teamId, "queued", "archive", reviewedRevision)).status, "conflict");
  assert.equal(f.archived.length, 0);
});

test("an approved configuration change sets a reported team back to work", async t => {
  const f = await fixture(t);
  let team = await f.start();
  team = saved(await f.operations.completion(f.actor(team, "leader"), "Original goal completed"));
  const changed = { ...team.composition, goal: "Different goal" };
  team = saved(await f.operations.updateComposition(teamId, team.revision, changed));
  assert.equal(team.status, "active");
  assert.equal(team.completionReport, null);
  assert.equal(team.composition.goal, "Different goal");
});

test("a reported team goes back to work when its lead uses the team tools or the user writes to it", async t => {
  const f = await fixture(t);
  let team = await f.start();
  const leader = f.actor(team, "leader");
  team = saved(await f.operations.completion(leader, "First round done"));
  assert.equal(team.status, "completion-pending");
  // Reading changes nothing.
  team = saved(await f.operations.roster(leader));
  assert.equal(team.status, "completion-pending");
  team = saved(await f.operations.requestMember(leader, { requestId: "follow-up", roleId: role.id, task: "Follow-up work", placement: { kind: "team" } }));
  assert.equal(team.status, "active");
  assert.equal(team.completionReport, null);
  assert.equal(team.members[0].status, "running");
  f.idle("follow-up");
  f.idle(leader.sessionId);
  team = saved(await f.operations.refreshTeam(teamId));
  team = saved(await f.operations.completion(leader, "Second round done"));
  team = saved(await f.operations.send(teamId, leader.sessionId, "One more thing", "user-message"));
  assert.equal(team.status, "active");
  assert.equal(team.completionReport, null);
  // A member's tool call does not reopen a reported team, and a paused team stays paused.
  f.idle(leader.sessionId);
  team = saved(await f.operations.refreshTeam(teamId));
  team = saved(await f.operations.command(teamId, team.revision, "pause"));
  assert.deepEqual(await f.operations.addTask(leader, { title: "x" } as never), { status: "error", code: "invalid-state" });
  assert.equal((await f.read()).status, "paused");
});

test("workspace failure leaves draft intact; planner and approval reuse the dedicated workspace and approved origin text", async t => {
  const origin = { agentId: "source-session", context: "User-confirmed planning context." };
  const f = await fixture(t, composition, undefined, { origin });
  f.failWorkspace(true);
  assert.deepEqual(await f.operations.startPlanner(teamId, 0), { status: "error", code: "sdk-failed" });
  const failed = await f.read();
  assert.equal(failed.workspaceId, null);
  assert.equal(failed.revision, 0);
  assert.equal(failed.planner, null);
  assert.equal(failed.status, "draft");
  f.failWorkspace(false);
  const planner = saved(await f.operations.startPlanner(teamId, failed.revision));
  assert.equal(planner.workspaceOwnership, "dedicated");
  assert.equal(planner.workspaceId, workspaceId);
  assert.equal(planner.planner?.workspaceId, workspaceId);
  assert.ok(f.launched[0].prompt?.includes(origin.context));
  assert.equal(f.launched[0].parentAgentId, undefined);
  f.idle(planner.planner!.id);
  const leader = saved(await f.operations.approve(teamId, planner.revision));
  assert.equal(leader.leader?.workspaceId, workspaceId);
  assert.ok(f.launched[1].prompt?.includes(origin.context));
  assert.equal(f.launched[1].parentAgentId, undefined);
  assert.equal(f.workspaceCreates(), 2); // one failed attempt, one successful; approval reuses.
});

test("legacy workspace binding remains unchanged and empty origin context is not inserted", async t => {
  const f = await fixture(t, composition, undefined, { workspaceId, origin: { agentId: "origin", context: "" } });
  const leader = await f.start();
  assert.equal(leader.workspaceId, workspaceId);
  assert.equal(leader.workspaceOwnership, undefined);
  assert.equal(f.workspaceCreates(), 0);
  assert.ok(!f.launched[0].prompt?.includes("User-approved context"));
});

test("reconnect and concurrent refresh resume only an authorized closure, serialized and idempotent", async t => {
  let calls = 0;
  let inFlight = 0;
  const f = await fixture(t, composition, async (id, store) => {
    const record = (await store.get(id))!;
    assert.equal(record.status, "closing");
    assert.equal(++inFlight, 1);
    calls++;
    await new Promise(resolve => setTimeout(resolve, 5));
    inFlight--;
    if (calls === 1) throw new TeamSdkError("sdk-failed");
    const result = await store.mutate(id, record.revision, current => ({
      ...current, status: "closed", leader: { ...current.leader!, status: "archived" },
    }));
    assert.equal(result.status, "saved");
    return result.team;
  });
  let team = await f.start();
  await f.operations.refreshTeam(team.id, false);
  assert.equal(calls, 0, "active teams cannot be closed by refresh");
  assert.deepEqual(await f.operations.command(team.id, team.revision, "close"), { status: "error", code: "sdk-failed" });
  team = await f.read();
  assert.equal(team.status, "closing", "confirmation remains durable after transient failure");
  const results = await Promise.all([
    f.operations.refreshTeam(team.id, false),
    f.operations.refreshTeam(team.id, true),
  ]);
  for (const result of results) assert.equal(saved(result).status, "closed");
  assert.equal(calls, 2);
  assert.equal((await f.read()).status, "closed");
});

test("a revision chat uses the reviewed draft revision; approval waits until the planner finishes", async t => {
  const f = await fixture(t);
  const planning = saved(await f.operations.startPlanner(teamId, 0));
  const actor = f.actor(planning, "planner");
  f.idle(actor.sessionId);
  const ready = saved(await f.operations.refreshTeam(teamId));
  // Another window saved a newer draft. An outdated conversation request is not sent.
  const edited = saved(await f.operations.updateComposition(teamId, ready.revision, {
    ...ready.composition, leaderInstructions: "Edited manually.",
  }));
  const stale = await f.operations.send(teamId, actor.sessionId, "Change the reviewer", "request-1", ready.revision);
  assert.equal(stale.status, "conflict");
  assert.equal(f.dispatched.length, 0);

  const sent = saved(await f.operations.send(teamId, actor.sessionId, "Change the reviewer", "request-1", edited.revision));
  assert.equal(sent.planner?.status, "running");
  assert.equal(f.dispatched.length, 1);
  assert.deepEqual(await f.operations.approve(teamId, sent.revision), { status: "error", code: "invalid-state" });
  assert.equal(f.launched.length, 1);
  assert.equal((await f.read()).status, "draft");

  const revised = saved(await f.operations.propose(actor, {
    leaderInstructions: edited.composition.leaderInstructions,
    roles: [...edited.composition.roles, { ...role, id: "reviewer", name: "Independent reviewer" }], leaderAi: ai,
  }));
  assert.equal(revised.composition.roles.length, 2);
  assert.deepEqual(await f.operations.approve(teamId, revised.revision), { status: "error", code: "invalid-state" });
  f.idle(actor.sessionId);
  const settled = saved(await f.operations.refreshTeam(teamId));
  const active = saved(await f.operations.approve(teamId, settled.revision));
  assert.equal(active.status, "active");
  assert.equal(active.composition.roles.length, 2);
  assert.equal(f.launched.length, 2);
});

test("automatic team proposals pick from current mixed-family profiles and reject fabricated or unnecessarily homogeneous selections", async t => {
  const gpt = { providerId: "codex", modelId: "gpt-coding", thinkingOptionId: null, modeId: null };
  const claude = { providerId: "claude-profile-b", modelId: "claude-visual", thinkingOptionId: null, modeId: null };
  const catalog = projectProviderCatalog([
    { provider: gpt.providerId, status: "ready", enabled: true, models: [{ provider: gpt.providerId, id: gpt.modelId, label: "GPT Coding" }] },
    { provider: claude.providerId, status: "ready", enabled: true, models: [{ provider: claude.providerId, id: claude.modelId, label: "Claude Visual" }] },
  ]);
  const config = { ...composition, plannerAi: gpt, leaderAi: gpt, roles: [] };
  const f = await fixture(t, config, undefined, { catalog });
  const planner = saved(await f.operations.startPlanner(teamId, 0));
  const actor = f.actor(planner, "planner");
  const build = { ...role, ai: gpt };
  const review = { ...role, id: "reviewer", name: "Independent reviewer", ai: gpt };
  const proposed = { leaderInstructions: "Coordinate.", roles: [build, review], leaderAi: gpt };
  assert.deepEqual(await f.operations.propose(actor, proposed), { status: "error", code: "mixed-provider-required" });
  assert.deepEqual(await f.operations.propose(actor, { ...proposed, roles: [build, { ...review, ai: { ...claude, modelId: "fabricated" } }] }),
    { status: "error", code: "invalid-model" });
  assert.deepEqual(await f.operations.propose(actor, { ...proposed, roles: [build, { ...review, ai: { ...claude, providerId: "missing-profile" } }] }),
    { status: "error", code: "provider-unavailable" });
  assert.equal((await f.read()).composition.roles.length, 0);
  const mixed = saved(await f.operations.propose(actor, { ...proposed, roles: [build, { ...review, ai: claude }] }));
  assert.deepEqual(mixed.composition.roles.map(r => r.ai), [gpt, claude]);
  assert.deepEqual(mixed.composition.leaderAi, gpt);
  // Future user revisions preserve choices or use a single family without the initial diversity gate.
  const changed = saved(await f.operations.propose(actor, proposed));
  assert.deepEqual(changed.composition.roles.map(r => r.ai), [gpt, gpt]);
  assert.deepEqual(changed.composition.leaderAi, gpt);
  assert.deepEqual(await f.operations.propose(actor, { ...proposed, leaderAi: { ...claude, modelId: "fabricated" } }),
    { status: "error", code: "invalid-model" });
  const newLead = saved(await f.operations.propose(actor, { ...proposed, leaderAi: claude }));
  assert.deepEqual(newLead.composition.leaderAi, claude);
  assert.deepEqual(newLead.composition.plannerAi, gpt);
  assert.equal(newLead.status, "draft");
  assert.equal(newLead.leader, null);
});

test("first proposal respects an explicit single-family user preference", async t => {
  const config = { ...composition, goal: "Use Claude roles only.", roles: [] };
  const catalog = projectProviderCatalog([
    { provider: "claude-profile-a", status: "ready", enabled: true, models: [{ provider: "claude-profile-a", id: "claude-model", label: "Claude" }] },
    { provider: "codex", status: "ready", enabled: true, models: [{ provider: "codex", id: "gpt-model", label: "GPT" }] },
  ]);
  const f = await fixture(t, config, undefined, { catalog });
  const planner = saved(await f.operations.startPlanner(teamId, 0));
  const ai = { providerId: "claude-profile-a", modelId: "claude-model", thinkingOptionId: null, modeId: null };
  const roles = [{ ...role, ai }, { ...role, id: "reviewer", ai }];
  const approved = saved(await f.operations.propose(f.actor(planner, "planner"), { leaderInstructions: "Coordinate.", roles, leaderAi: ai, singleFamilyReason: "The user requested Claude only." }));
  assert.deepEqual(approved.composition.roles.map(r => r.ai), [ai, ai]);
  assert.equal("singleFamilyReason" in approved.composition, false);
});

test("automatic proposal allocates equivalent Claude profiles by quota, preserving requested account pins and existing roles", async t => {
  const gpt = { providerId: "codex", modelId: "gpt-coding", thinkingOptionId: null, modeId: null };
  const low = { providerId: "claude-low", modelId: "claude-sonnet", thinkingOptionId: null, modeId: null };
  const high = { ...low, providerId: "claude-high" };
  const catalog = projectProviderCatalog([
    { provider: gpt.providerId, status: "ready", enabled: true, models: [{ provider: gpt.providerId, id: gpt.modelId, label: "GPT Coding" }] },
    { provider: low.providerId, status: "ready", enabled: true, models: [{ provider: low.providerId, id: low.modelId, label: "Sonnet" }] },
    { provider: high.providerId, status: "ready", enabled: true, models: [{ provider: high.providerId, id: high.modelId, label: "Sonnet" }] },
  ]).map(provider => provider.id === low.providerId ? { ...provider, quota: { weekly: 1, fiveHour: 99, models: {} } } :
    provider.id === high.providerId ? { ...provider, quota: { weekly: 95, fiveHour: 80, models: {} } } : provider);
  const f = await fixture(t, { ...composition, plannerAi: gpt, leaderAi: gpt, roles: [] }, undefined, { catalog });
  const planner = saved(await f.operations.startPlanner(teamId, 0));
  const actor = f.actor(planner, "planner");
  assert.deepEqual(await f.operations.propose(actor, { leaderInstructions: "Lead.", roles: [{ ...role, ai: gpt }], leaderAi: gpt }), { status: "error", code: "mixed-provider-required" });
  const first = saved(await f.operations.propose(actor, { leaderInstructions: "Lead.", roles: [{ ...role, ai: low }], leaderAi: gpt }));
  assert.deepEqual(first.composition.roles[0].ai, high);
  const pinned = saved(await f.operations.propose(actor, { leaderInstructions: "Lead.", roles: [{ ...role, ai: low }, { ...role, id: "pinned", ai: low }], preserveProfileAssignments: true }));
  assert.deepEqual(pinned.composition.roles.map(role => role.ai), [low, low]);
  const revised = saved(await f.operations.propose(actor, { leaderInstructions: "Lead.", roles: [...pinned.composition.roles, { ...role, id: "new-role", ai: low }] }));
  assert.deepEqual(revised.composition.roles.map(role => role.ai), [low, low, high]);
});

test("lead provenance: a user-chosen lead is described without IDs, a remembered lead no longer counts as inherited, and a proposed lead is recorded", async t => {
  const gpt = { providerId: "codex", modelId: "gpt-coding", thinkingOptionId: null, modeId: null };
  const claude = { providerId: "claude-profile", modelId: "claude-model", thinkingOptionId: null, modeId: null };
  const catalog = projectProviderCatalog([
    { provider: gpt.providerId, status: "ready", enabled: true, models: [{ provider: gpt.providerId, id: gpt.modelId, label: "GPT" }] },
    { provider: claude.providerId, status: "ready", enabled: true, models: [{ provider: claude.providerId, id: claude.modelId, label: "Claude" }] },
  ]);
  const f = await fixture(t, { ...composition, plannerAi: claude, leaderAi: gpt, leaderAiSource: "user", roles: [] }, undefined, { catalog });
  const planner = saved(await f.operations.startPlanner(teamId, 0));
  assert.match(planner.planner!.launchPrompt!, /Lead \(coordinator\) AI: chosen by the user/);
  assert.ok(!planner.planner!.launchPrompt!.includes(gpt.modelId));
  const actor = f.actor(planner, "planner");
  const build = { ...role, ai: gpt };
  const review = { ...role, id: "reviewer", name: "Independent reviewer", ai: gpt };
  // A lead from the other family does not excuse two roles that share one family.
  assert.deepEqual(await f.operations.propose(actor, { leaderInstructions: "Lead.", roles: [build, review], leaderAi: claude }),
    { status: "error", code: "mixed-provider-required" });
  const mixed = saved(await f.operations.propose(actor, { leaderInstructions: "Lead.", roles: [build, { ...review, ai: claude }] }));
  assert.deepEqual(mixed.composition.leaderAi, gpt);
  assert.equal(mixed.composition.leaderAiSource, "user");
  const relead = saved(await f.operations.propose(actor, { leaderInstructions: "Lead.", roles: mixed.composition.roles, leaderAi: claude }));
  assert.deepEqual(relead.composition.leaderAi, claude);
  assert.equal(relead.composition.leaderAiSource, "planner");
});

test("legacy drafts without a recorded source keep their lead as the user's, even when it equals the planner", () => {
  assert.equal(leaderAiSource({ plannerAi: ai, leaderAi: ai }), "user");
  assert.equal(leaderAiSource({ plannerAi: ai, leaderAi: { ...ai, providerId: "other" } }), "user");
  assert.equal(leaderAiSource({ plannerAi: ai, leaderAi: ai, leaderAiSource: "planner" }), "planner");
  assert.equal(leaderAiSource({ plannerAi: ai, leaderAi: ai, leaderAiSource: "inherited" }), "inherited");
});

// --- Joined refreshes ---------------------------------------------------------------------------

/** A started team whose lead and two members each took a message in a turn that already ended: only
 * the finished turn's ID can settle them. `reads` lists the sessions asked about since then. */
async function withFastTurns(t: TestContext) {
  const f = await fixture(t);
  const leader = f.actor(await f.start(), "leader");
  const request = { roleId: role.id, task: "Implement", placement: { kind: "team" as const } };
  saved(await f.operations.requestMember(leader, { ...request, requestId: "first" }));
  saved(await f.operations.requestMember(leader, { ...request, requestId: "second" }));
  const ids = [leader.sessionId, "first", "second"];
  for (const id of ids) f.idle(id);
  saved(await f.operations.refreshTeam(teamId));
  f.delaySendObservation(true);
  for (const id of ids) {
    saved(await f.operations.send(teamId, id, "Continue", "message-" + id));
    f.completedMessage(id, "turn-" + id, "message-" + id);
  }
  const reads: string[] = [];
  f.beforeReconcile(id => { reads.push(id); });
  const pending = (team: TeamRecord) => [team.leader!, ...team.members].filter(session => session.pendingMessage).map(session => session.id);
  assert.deepEqual(pending(await f.read()), ids);
  return { ...f, ids, reads, pending, turn: (id: string) => ({ sessionId: id, turnId: "turn-" + id }) };
}

/** Holds the team's queue until released, so that what is asked meanwhile waits. */
function holdQueue() {
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  return { release, done: serializeTeamOperation(hostId, teamId, () => held) };
}

test("refreshes that wait together run once and settle every turn they reported", async t => {
  const f = await withFastTurns(t);
  const queue = holdQueue();
  const asked = [...f.ids.map(id => f.operations.refreshTeam(teamId, true, f.turn(id))), ...Array.from({ length: 5 }, () => f.operations.refreshTeam(teamId))];
  queue.release();
  const teams = (await Promise.all(asked)).map(saved);
  assert.deepEqual(f.reads, f.ids, "every session was read once for eight requests");
  for (const team of teams) assert.deepEqual(f.pending(team), []);
});

test("two turns of one session both count, whichever took the message", async t => {
  const f = await withFastTurns(t);
  const queue = holdQueue();
  const asked = ["turn-first", "later-turn"].map(turnId => f.operations.refreshTeam(teamId, true, { sessionId: "first", turnId }));
  queue.release();
  for (const result of await Promise.all(asked)) assert.ok(!f.pending(saved(result)).includes("first"));
});

test("an event during a refresh gets a refresh of its own", async t => {
  const f = await withFastTurns(t);
  let late: ReturnType<typeof f.operations.refreshTeam> | undefined;
  f.beforeReconcile(id => {
    f.reads.push(id);
    // The lead has been read already; its turn is reported only now.
    if (id === "first") late ??= f.operations.refreshTeam(teamId, true, f.turn(f.ids[0]));
  });
  const team = saved(await f.operations.refreshTeam(teamId));
  assert.ok(f.pending(team).includes(f.ids[0]));
  assert.ok(!f.pending(saved(await late!)).includes(f.ids[0]));
  assert.deepEqual(f.reads, [...f.ids, ...f.ids]);
});

test("a refresh never joins one that waits before another operation or admits differently", async t => {
  const f = await withFastTurns(t);
  const order: string[] = [];
  const queue = holdQueue();
  const log = <T,>(name: string, result: Promise<T>) => result.then(value => { order.push(name); return value; });
  const asked = [
    log("refresh 1", f.operations.refreshTeam(teamId)),
    log("message", f.operations.send(teamId, "first", "Second message", "message-second")),
    log("refresh 2", f.operations.refreshTeam(teamId, true, f.turn("first"))),
    log("refresh 3", f.operations.refreshTeam(teamId)),
    log("reconnect", f.operations.refreshTeam(teamId, false)),
    log("task", f.operations.addTask(f.actor(await f.read(), "leader"), { title: "Task" })),
    log("refresh 4", f.operations.refreshTeam(teamId)),
  ];
  queue.release();
  const [before, message, after, joined, , task, last] = await Promise.all(asked);
  assert.deepEqual(order, ["refresh 1", "message", "refresh 2", "refresh 3", "reconnect", "task", "refresh 4"]);
  // The message found the earlier one still pending: refresh 2's turn did not get ahead of it.
  assert.ok(f.pending(saved(before)).includes("first"));
  assert.notEqual(message.status, "saved");
  assert.ok(!f.pending(saved(after)).includes("first"));
  assert.equal(joined, after);
  // What a refresh returns includes every operation asked for before it.
  assert.equal(saved(last).tasks.length, saved(task).tasks.length);
  assert.equal(saved(after).tasks.length, saved(last).tasks.length - 1);
});

test("a joined refresh that fails is repeated per turn, and an applied turn is not applied twice", async t => {
  const f = await withFastTurns(t);
  const saves: number[] = [];
  const watching = new AbortController();
  await f.store.subscribe(collection => { saves.push(collection.teams[0].revision); }, watching.signal);
  const start = saves[0];
  let failures = 1;
  f.beforeReconcile(id => {
    f.reads.push(id);
    if (id === "second" && failures-- > 0) throw new TeamSdkError("sdk-failed");
  });
  const queue = holdQueue();
  const asked = [...f.ids.map(id => f.operations.refreshTeam(teamId, true, f.turn(id))), f.operations.refreshTeam(teamId)];
  queue.release();
  const teams = (await Promise.all(asked)).map(saved);
  watching.abort();
  // The failed run settled the lead and "first"; the runs after it repeat both turns and settle "second".
  assert.deepEqual(f.pending(teams[0]), ["second"]);
  assert.deepEqual(f.pending(teams[3]), []);
  assert.deepEqual(saves, [start, start + 1, start + 2, start + 3], "one save per settled session, none for a repeated turn");
  assert.equal(f.reads.length, 5 * f.ids.length);
});

test("every caller of a joined refresh gets the error of its own attempt", async t => {
  const f = await withFastTurns(t);
  f.failReconcile("second");
  const queue = holdQueue();
  const asked = [f.operations.refreshTeam(teamId, true, f.turn("first")), f.operations.refreshTeam(teamId), f.operations.refreshTeam(teamId)];
  queue.release();
  for (const result of await Promise.all(asked)) assert.deepEqual(result, { status: "error", code: "ownership-mismatch" });
  assert.deepEqual(f.pending(await f.read()), [f.ids[0], "second"], "the turn reported for the readable session still counts");
  assert.equal(f.reads.length, 3 * 3, "one joined run, one for the turn, one for the two plain requests");
});

test("a request through a new connection is not refreshed through the lost one it joined", async t => {
  const f = await withFastTurns(t);
  const lost = f.connect({ async reconcileSession() { f.reads.push("lost"); throw new TeamSdkError("sdk-failed"); } });
  let queue = holdQueue();
  let asked = [lost.refreshTeam(teamId, true, f.turn("first")), f.operations.refreshTeam(teamId, true, f.turn("second"))];
  queue.release();
  // One run through the latest connection settles both turns, the one the lost connection reported too.
  for (const result of await Promise.all(asked)) assert.deepEqual(f.pending(saved(result)), [f.ids[0]]);
  assert.deepEqual(f.reads, f.ids);

  // The other way round the joined run fails, and then each turn is tried through its own connection.
  f.reads.length = 0;
  queue = holdQueue();
  asked = [f.operations.refreshTeam(teamId, true, f.turn(f.ids[0])), f.operations.refreshTeam(teamId), lost.refreshTeam(teamId, true, f.turn("first"))];
  queue.release();
  const [reported, plain, failed] = await Promise.all(asked);
  assert.deepEqual(f.pending(saved(reported)), []);
  assert.deepEqual(f.pending(saved(plain)), []);
  assert.deepEqual(failed, { status: "error", code: "sdk-failed" });
  assert.deepEqual(f.reads, ["lost", ...f.ids, "lost", ...f.ids]);
});

test("only a repeated request to close a closing team ends sessions that are still at work", async t => {
  const forced: (boolean | undefined)[] = [];
  const f = await fixture(t, composition, async (id, store, force) => { forced.push(force); return (await store.get(id))!; });
  const team = await f.start();
  f.idle(team.leader!.id);
  saved(await f.operations.completion(f.actor(team, "leader"), "Done"));
  const closing = saved(await f.operations.command(teamId, (await f.read()).revision, "close"));
  assert.equal(closing.status, "closing");
  saved(await f.operations.refreshTeam(teamId));
  saved(await f.operations.command(teamId, closing.revision, "close"));
  assert.deepEqual(forced.map(Boolean), [false, false, true]);
});
