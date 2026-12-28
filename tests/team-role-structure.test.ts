// docs/agent-team-plan.md 9.3/9.5: per-role staffing ("pool" default, "single"), follow-up work by
// team_message, agent IDs accepted as message recipients, and the report target in member prompts.
import "./helpers/isolated-home.ts";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { AgentToolDefinition } from "@getpaseo/plugin/server";
import { createTeamOperations, type TeamActor } from "../server/team/operations.ts";
import { createTeamSessionAdapter, plannedAgentId, TeamSdkError, type TeamSessionCreate, type TeamSessionObservation, type TeamSessionTarget } from "../server/team/sessions.ts";
import { createTeamStore } from "../server/team/store.ts";
import { assertBuildOutputRule } from "./helpers/build-output.ts";
import { registerTeamAgentTools } from "../server/team/tools.ts";
import { summarizeTaskLedger } from "../server/team/ledger.ts";
import { projectProviderCatalog } from "../server/team/provider-catalog.ts";
import {
  DEFAULT_TEAM_LIMITS, TeamRoleSchema, liveSingleRoleMember, roleStaffing, teamMemberCounts,
  type TeamComposition, type TeamMember, type TeamRecord, type TeamRole,
} from "../shared/team/model.ts";
import type { TeamOperationResult } from "../shared/team/operations-rpc.ts";
import { splitTeamLaunchPrompt } from "../shared/team/launch-prompt.ts";

const hostId = "test-host";
const projectId = "project";
const workspaceId = "workspace";
const teamId = "team";
const ai = { providerId: "example-profile", modelId: "example-model", thinkingOptionId: null, modeId: "full-access" };
const permissions = { canDelegate: false, canCreateWorktree: false };
const verifier: TeamRole = { id: "verifier", name: "Verifier", instructions: "Verify independently.", ai, permissions };
const owner: TeamRole = { id: "owner", name: "Owner", instructions: "Implement and keep context.", ai, permissions, staffing: "single" };
const captain: TeamRole = { id: "captain", name: "Captain", instructions: "Split checks.", ai, permissions: { canDelegate: true, canCreateWorktree: false } };
const composition: TeamComposition = {
  name: "Role team", goal: "Check the approved feature.", plannerAi: ai, leaderAi: ai,
  leaderInstructions: "Coordinate.", limits: { ...DEFAULT_TEAM_LIMITS }, roles: [verifier, owner, captain],
};

function saved(result: TeamOperationResult): TeamRecord {
  assert.equal(result.status, "saved", JSON.stringify(result));
  assert.ok(result.status === "saved");
  return result.team;
}

async function fixture(t: TestContext, config: TeamComposition = composition) {
  const folder = await mkdtemp(join(tmpdir(), "atrium-role-structure-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const file = join(folder, "teams.json");
  const store = createTeamStore(file, hostId);
  await store.create({ id: teamId, projectId, workspaceId: null, composition: config });
  const agents = new Map<string, TeamSessionObservation>();
  const launched: TeamSessionCreate[] = [];
  const dispatched: { target: TeamSessionTarget; message: string; messageId: string }[] = [];
  let failCreate: string | null = null;
  const adapter = {
    async ensureTeamWorkspace(request: { existingWorkspaceId?: string }) { return request.existingWorkspaceId ?? workspaceId; },
    async createSession(request: TeamSessionCreate) {
      launched.push(request);
      if (request.sessionId === failCreate) throw new TeamSdkError("sdk-failed");
      const observation: TeamSessionObservation = { agentId: plannedAgentId(hostId, request.teamId, request.sessionId), workspaceId: request.workspaceId, status: request.prompt ? "running" : "idle" };
      agents.set(request.sessionId, observation);
      return observation;
    },
    async reconcileSession(target: TeamSessionTarget) { return agents.get(target.sessionId) ?? null; },
    async send(target: TeamSessionTarget, message: string, options: { messageId: string }) {
      dispatched.push({ target, message, messageId: options.messageId });
      agents.set(target.sessionId, { ...agents.get(target.sessionId)!, status: "running" });
    },
    async stop(target: TeamSessionTarget) { const stopped = { ...agents.get(target.sessionId)!, status: "idle" as const }; agents.set(target.sessionId, stopped); return stopped; },
    async archive(target: TeamSessionTarget) { const archived = { ...agents.get(target.sessionId)!, status: "archived" as const }; agents.set(target.sessionId, archived); return archived; },
  } as unknown as ReturnType<typeof createTeamSessionAdapter>;
  let ids = 0;
  const operations = createTeamOperations({
    hostId, store, adapter,
    async readProviderCatalog() {
      return projectProviderCatalog([{ provider: ai.providerId, enabled: true, status: "ready", models: [{ provider: ai.providerId, id: ai.modelId, label: "Example", isDefault: true }] }]);
    },
    async validateScope() {},
    newId: () => "reservation-" + ++ids,
  });
  const read = async () => (await store.get(teamId))!;
  const team = saved(await operations.approve(teamId, (await read()).revision));
  const actorOf = (record: TeamRecord, sessionId: string, kind: TeamActor["kind"]): TeamActor =>
    ({ teamId, sessionId, kind, agentId: plannedAgentId(hostId, teamId, sessionId) });
  const leader = actorOf(team, team.leader!.id, "leader");
  const idle = (id: string) => agents.set(id, { ...agents.get(id)!, status: "idle" });
  // The agent tools exactly as an agent sees them when its session opens.
  async function tools(actor: TeamActor): Promise<Map<string, (input: unknown) => Promise<{ isError?: boolean; structuredContent?: unknown }>>> {
    const hooks = new Map<string, (payload: never, context: never) => Promise<unknown>>();
    const dispose = registerTeamAgentTools({
      addHook(name: string, handler: (payload: never, context: never) => Promise<unknown>) { hooks.set(name, handler); return () => { hooks.delete(name); }; },
    } as never, async () => ({ store, operations }));
    t.after(dispose);
    const metadata = { "atrium.team.session": { version: 1, hostId, teamId, projectId, sessionId: actor.sessionId, kind: actor.kind } };
    const opened = await hooks.get("agent.open.before")!({ request: { agentId: actor.agentId, workspaceId, metadata, purpose: "interactive", tools: [] } } as never, {} as never) as { tools: AgentToolDefinition[] };
    const context = { agent: { id: actor.agentId, workspaceId, metadata }, signal: new AbortController().signal };
    return new Map(opened.tools.map(tool => [tool.name, (input: unknown) => tool.execute(input as never, context as never) as Promise<{ isError?: boolean; structuredContent?: unknown }>]));
  }
  async function descriptions(actor: TeamActor): Promise<Map<string, string>> {
    const hooks = new Map<string, (payload: never, context: never) => Promise<unknown>>();
    const dispose = registerTeamAgentTools({
      addHook(name: string, handler: (payload: never, context: never) => Promise<unknown>) { hooks.set(name, handler); return () => { hooks.delete(name); }; },
    } as never, async () => ({ store, operations }));
    t.after(dispose);
    const metadata = { "atrium.team.session": { version: 1, hostId, teamId, projectId, sessionId: actor.sessionId, kind: actor.kind } };
    const opened = await hooks.get("agent.open.before")!({ request: { agentId: actor.agentId, workspaceId, metadata, purpose: "interactive", tools: [] } } as never, {} as never) as { tools: AgentToolDefinition[] };
    return new Map(opened.tools.map(tool => [tool.name, tool.description]));
  }
  return { file, store, operations, read, team, leader, actorOf, idle, agents, launched, dispatched, tools, descriptions,
    failCreate: (sessionId: string | null) => { failCreate = sessionId; } };
}

const request = (requestId: string, roleId: string, task = "Check item " + requestId) => ({ requestId, roleId, task, placement: { kind: "team" as const } });
const member = (id: string, status: TeamMember["status"], roleId = owner.id): TeamMember => ({
  id, agentId: status === "queued" || status === "cancelled" ? null : "agent-" + id, workspaceId: "workspace",
  status, createdAt: "2026-12-12T00:00:00.000Z", ai, roleId, parentMemberId: null, task: "Task " + id,
});

test("task edits are allowed for the assignee, creator and lead", async t => {
  const f = await fixture(t);
  let team = saved(await f.operations.requestMember(f.leader, request("builder", owner.id)));
  team = saved(await f.operations.requestMember(f.leader, request("checker", verifier.id)));
  const leadTools = await f.tools(f.leader);
  const builderTools = await f.tools(f.actorOf(team, "builder", "member"));
  const checkerTools = await f.tools(f.actorOf(team, "checker", "member"));

  const add = await leadTools.get("team_task_add")!({ title: "Build it", assigneeId: "builder", doneCriteria: "Publishes output" });
  assert.equal(add.isError, undefined);
  assert.deepEqual(await checkerTools.get("team_task_update")!({ taskId: "task-1", assigneeId: "checker", status: "done" }), {
    isError: true, structuredContent: { status: "error", code: "task-edit-denied" },
  });
  assert.equal((await builderTools.get("team_task_update")!({ taskId: "task-1", status: "in_progress", note: "Design agreed" })).isError, undefined);
  assert.equal((await checkerTools.get("team_task_add")!({ title: "Check it", assigneeId: "builder" })).isError, undefined);
  assert.equal((await checkerTools.get("team_task_update")!({ taskId: "task-2", status: "review", note: "Review started" })).isError, undefined);
  assert.equal((await leadTools.get("team_task_update")!({ taskId: "task-2", status: "done", artifacts: ["branch/checks"] })).isError, undefined);

  const { tasks } = await f.read();
  assert.deepEqual(tasks.map(task => [task.id, task.createdBy, task.status]), [
    ["task-1", f.leader.sessionId, "in_progress"], ["task-2", "checker", "done"],
  ]);
  assert.deepEqual(tasks[0]!.notes.map(note => [note.by, note.text]), [["builder", "Design agreed"]]);
  assert.deepEqual(tasks[1]!.notes.map(note => [note.by, note.text]), [["checker", "Review started"]]);
  assert.deepEqual(tasks[1]!.artifacts, ["branch/checks"]);
  assert.deepEqual((await checkerTools.get("team_tasks")!({ assigneeId: "builder" })).structuredContent, {
    status: "saved", result: { tasks },
  });
  assert.deepEqual((await checkerTools.get("team_tasks")!({ assigneeId: null })).structuredContent, {
    status: "saved", result: { tasks: [] },
  });
  assert.equal(checkerTools.has("team_report_completion"), false);
});

test("completion returns outstanding tasks and dropping a task requires a reason", async t => {
  const f = await fixture(t);
  const tools = await f.tools(f.leader);
  const addTask = tools.get("team_task_add")!;
  const updateTask = tools.get("team_task_update")!;
  const complete = tools.get("team_report_completion")!;
  const results = await Promise.all([
    addTask({ title: "Verify behavior" }), addTask({ title: "Optional follow-up" }), addTask({ title: "Blocked work" }),
  ]);
  assert.ok(results.every(result => !result.isError));
  const tasks = (await f.read()).tasks;
  assert.deepEqual(tasks.map(task => task.id), ["task-1", "task-2", "task-3"]);
  const first = tasks.find(task => task.title === "Verify behavior")!;
  const second = tasks.find(task => task.title === "Optional follow-up")!;
  const third = tasks.find(task => task.title === "Blocked work")!;
  assert.equal((await updateTask({ taskId: first.id, status: "done" })).isError, undefined);
  assert.equal((await updateTask({ taskId: third.id, status: "blocked" })).isError, undefined);
  for (const reason of [{}, { dropReason: "  " }]) {
    assert.deepEqual(await updateTask({ taskId: second.id, status: "dropped", ...reason }), {
      isError: true, structuredContent: { status: "error", code: "drop-reason-required" },
    });
  }
  const pending = await f.read();
  assert.deepEqual(await complete({ report: "Verified" }), {
    isError: true, structuredContent: { status: "error", code: "tasks-remaining", remainingTasks: pending.tasks.filter(task => task.id !== first.id)
      .map(({ id, title, status, assigneeId }) => ({ id, title, status, assigneeId })) },
  });
  assert.equal((await f.read()).status, "active");
  assert.equal((await f.read()).completionReport, null);

  assert.equal((await updateTask({ taskId: second.id, status: "dropped", dropReason: "Out of scope", note: "Agreed with lead" })).isError, undefined);
  assert.equal((await updateTask({ taskId: third.id, status: "done" })).isError, undefined);
  assert.equal((await complete({ report: "Verified" })).isError, undefined);
  const completed = await f.read();
  assert.equal(completed.status, "completion-pending");
  assert.equal(completed.completionReport, "Verified");
  assert.equal(summarizeTaskLedger(completed, { assigneeId: f.leader.sessionId }), "No tasks in the ledger.");
  assert.ok(summarizeTaskLedger(completed).includes(`- [dropped] ${second.id} "Optional follow-up" — assignee: unassigned — drop reason: Out of scope — last note: Agreed with lead`));
});

test("a role without staffing is a pool role; only pool and single are accepted", () => {
  const legacy = TeamRoleSchema.parse({ id: "r", name: "R", instructions: "", ai, permissions });
  assert.equal("staffing" in legacy, false);
  assert.equal(roleStaffing(legacy), "pool");
  assert.equal(roleStaffing(TeamRoleSchema.parse({ ...legacy, staffing: "single" })), "single");
  assert.equal(roleStaffing(TeamRoleSchema.parse({ ...legacy, staffing: "pool" })), "pool");
  assert.equal(TeamRoleSchema.safeParse({ ...legacy, staffing: "captain" }).success, false);
});

test("a single role is held by a live member; failed, missing and ended members free it", () => {
  const team = { composition, leader: null, members: [] as TeamMember[] };
  for (const status of ["queued", "creating", "creation-failed", "running", "blocked", "idle"] as const) {
    assert.equal(liveSingleRoleMember({ ...team, members: [member("m", status)] }, owner.id)?.id, "m", status);
  }
  for (const status of ["failed", "missing", "archived", "removed", "cancelled"] as const) {
    assert.equal(liveSingleRoleMember({ ...team, members: [member("m", status)] }, owner.id), undefined, status);
  }
  // A pool role never has a holder, however many members are running.
  assert.equal(liveSingleRoleMember({ ...team, members: [member("a", "running", verifier.id), member("b", "idle", verifier.id)] }, verifier.id), undefined);
  assert.equal(liveSingleRoleMember(team, "unknown"), undefined);
  // Several holders (a missing member that came back): the newest one is the role's member.
  assert.equal(liveSingleRoleMember({ ...team, members: [member("old", "idle"), member("new", "running")] }, owner.id)?.id, "new");
  // A queued reservation from a replaced lead can never start, so it does not hold the role.
  const lead = { agentId: "agent-new-lead" };
  const orphan = { ...member("q", "queued"), parentAgentId: "agent-old-lead" };
  assert.equal(liveSingleRoleMember({ ...team, leader: lead, members: [orphan] }, owner.id), undefined);
  assert.equal(liveSingleRoleMember({ ...team, leader: lead, members: [{ ...orphan, parentAgentId: lead.agentId }] }, owner.id)?.id, "q");
  // A creation already under way may have an agent; it keeps holding until reconciled.
  assert.equal(liveSingleRoleMember({ ...team, leader: lead, members: [{ ...orphan, status: "creating", agentId: null }] }, owner.id)?.id, "q");
});

test("a team file saved before staffing existed loads unchanged and reads every role as pool", async t => {
  const folder = await mkdtemp(join(tmpdir(), "atrium-role-legacy-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const file = join(folder, "teams.json");
  const legacyRole = { id: "dev", name: "Dev", instructions: "", ai, permissions };
  const created = createTeamStore(file, hostId);
  saved(await created.create({ id: "old", projectId, workspaceId: null, composition: { ...composition, roles: [legacyRole] } }) as TeamOperationResult);
  // The file as an older plugin wrote it: no staffing anywhere.
  const raw = JSON.parse(await readFile(file, "utf8"));
  assert.equal(JSON.stringify(raw).includes("staffing"), false);
  await writeFile(file, JSON.stringify(raw));
  const reloaded = createTeamStore(file, hostId);
  const team = (await reloaded.get("old"))!;
  assert.equal(roleStaffing(team.composition.roles[0]), "pool");
  // Saving "pool" writes nothing, so a file stays readable by the previous version.
  saved(await reloaded.saveDraft("old", team.revision, { ...team.composition, roles: [{ ...legacyRole, staffing: "pool" }] }) as TeamOperationResult);
  assert.equal((await readFile(file, "utf8")).includes("staffing"), false);
  const next = (await reloaded.get("old"))!;
  saved(await reloaded.saveDraft("old", next.revision, { ...next.composition, roles: [{ ...legacyRole, staffing: "single" }] }) as TeamOperationResult);
  assert.match(await readFile(file, "utf8"), /"staffing":"single"/);
  assert.equal(roleStaffing((await reloaded.get("old"))!.composition.roles[0]), "single");
});

test("a second request for a live single role is refused with that member's session ID; the same request ID still retries", async t => {
  const f = await fixture(t);
  let team = saved(await f.operations.requestMember(f.leader, request("owner-1", owner.id)));
  assert.equal(f.launched.filter(entry => entry.kind === "member").length, 1);
  // Retrying the same request is idempotent and never a refusal.
  team = saved(await f.operations.requestMember(f.leader, request("owner-1", owner.id)));
  assert.equal(team.members.length, 1);
  assert.deepEqual(await f.operations.requestMember(f.leader, request("owner-2", owner.id)), { status: "error", code: "role-has-member" });
  assert.equal((await f.read()).members.length, 1);
  // The agent tool adds routing guidance and exposes only the allowed error fields.
  const operation = t.mock.method(f.operations, "requestMember", async () => ({
    status: "error" as const, code: "role-has-member" as const, remainingTasks: [], internalDiagnostics: "test-only detail",
  }));
  const tool = (await f.tools(f.leader)).get("team_request_member")!;
  const refused = await tool(request("owner-3", owner.id));
  operation.mock.restore();
  assert.equal(refused.isError, true);
  const content = refused.structuredContent as { status: string; code: string; sessionId: string; guidance: string };
  assert.deepEqual(Object.keys(content).sort(), ["code", "guidance", "sessionId", "status"]);
  assert.equal(content.status, "error");
  assert.equal(content.code, "role-has-member");
  assert.equal(content.sessionId, "owner-1");
  assert.match(content.guidance, /team_message/);
  // A pool role keeps today's behaviour: every request starts a new member.
  saved(await f.operations.requestMember(f.leader, request("check-1", verifier.id)));
  team = saved(await f.operations.requestMember(f.leader, request("check-2", verifier.id)));
  assert.equal(team.members.filter(entry => entry.roleId === verifier.id).length, 2);
});

test("an ended single member frees its role for a new member", async t => {
  const f = await fixture(t);
  let team = saved(await f.operations.requestMember(f.leader, request("owner-1", owner.id)));
  f.idle("owner-1");
  team = saved(await f.operations.sessionCommand(teamId, "owner-1", "archive"));
  assert.equal(team.members[0].status, "archived");
  team = saved(await f.operations.requestMember(f.leader, request("owner-2", owner.id)));
  assert.equal(team.members.find(entry => entry.id === "owner-2")?.status, "running");
});

test("team_message accepts a member's agent ID and delivers to its team session", async t => {
  const f = await fixture(t);
  const team = saved(await f.operations.requestMember(f.leader, request("owner-1", owner.id)));
  f.idle("owner-1");
  const agentId = team.members[0].agentId!;
  saved(await f.operations.communicate(f.leader, agentId, "Follow-up work", "follow-up-1"));
  assert.equal(f.dispatched.at(-1)?.target.sessionId, "owner-1");
  assert.equal(f.dispatched.at(-1)?.message, "Follow-up work");
  // The same through the agent tool, and a member may reach the lead by its agent ID.
  f.idle("owner-1");
  const message = (await f.tools(f.leader)).get("team_message")!;
  assert.equal((await message({ sessionId: agentId, message: "Second follow-up", messageId: "follow-up-2" })).isError, undefined);
  assert.equal(f.dispatched.at(-1)?.target.sessionId, "owner-1");
  const ownerActor = f.actorOf(team, "owner-1", "member");
  saved(await f.operations.communicate(ownerActor, team.leader!.agentId!, "Report", "report-1"));
  assert.equal(f.dispatched.at(-1)?.target.sessionId, team.leader!.id);
  // Unknown IDs and the sender's own agent ID are still refused.
  assert.deepEqual(await f.operations.communicate(f.leader, "00000000-0000-4000-8000-000000000000", "x", "x-1"), { status: "error", code: "session-unavailable" });
  assert.deepEqual(await f.operations.communicate(f.leader, f.leader.agentId, "x", "x-2"), { status: "error", code: "invalid-state" });
});

test("tool descriptions route follow-up work to team_message and the roster shows each role's staffing", async t => {
  const f = await fixture(t);
  const described = await f.descriptions(f.leader);
  const requestMember = described.get("team_request_member")!;
  assert.doesNotMatch(requestMember, /Use a new request ID for each unique assignment/);
  assert.match(requestMember, /follow-up work .* send team_message to that member's session ID/i);
  assert.match(requestMember, /Reuse a request ID only to retry the same request/);
  assert.match(requestMember, /staffing is "single".*role-has-member/);
  assert.match(described.get("team_message")!, /An agent ID of a session in this team is also accepted/);
  const roster = await (await f.tools(f.leader)).get("team_roster")!({});
  const roles = (roster.structuredContent as { result: { roles: { id: string; staffing: string }[] } }).result.roles;
  assert.deepEqual(roles.map(role => [role.id, role.staffing]), [["verifier", "pool"], ["owner", "single"], ["captain", "pool"]]);
});

test("planner, lead and member prompts carry the staffing, follow-up and report-to rules", async t => {
  const folder = await mkdtemp(join(tmpdir(), "atrium-role-planner-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const f = await fixture(t);
  // Planner prompt (reserved when the planner starts on a draft).
  const draftStore = createTeamStore(join(folder, "teams.json"), hostId);
  await draftStore.create({ id: teamId, projectId, workspaceId: null, composition });
  const planning = createTeamOperations({
    hostId, store: draftStore, adapter: { async ensureTeamWorkspace() { return workspaceId; }, async createSession(r: TeamSessionCreate) { return { agentId: plannedAgentId(hostId, r.teamId, r.sessionId), workspaceId, status: "running" }; }, async reconcileSession() { return null; } } as unknown as ReturnType<typeof createTeamSessionAdapter>,
    async readProviderCatalog() { return []; }, async validateScope() {},
  });
  const planner = saved(await planning.startPlanner(teamId, 0)).planner!.launchPrompt!;
  assert.match(planner, /staffing/);
  assert.match(planner, /"single" is the default \(a new role without staffing is saved as single\)/);
  assert.match(planner, /splits them itself as its subwork allows/);
  assert.match(planner, /Choose "pool" only when separate requests must be judged independently of one another/);
  assert.match(planner, /may request helpers of its own role or other approved roles within the team limits\. Do not add roles only to serve as its sub-members/);

  const lead = f.launched.find(entry => entry.kind === "leader")!.prompt!;
  assert.match(lead, /Send follow-up work .* with team_message/);
  assert.match(lead, /For a role whose staffing is "single", send every further piece of that role's work, including several parallel pieces, to its one member/);
  assert.match(lead, /Request a new member only for a pool role, or for a role that has no live member yet/);
  assert.match(lead, /role-has-member/);

  // A member requested by the lead reports to the current lead, not a session ID that a lead replacement would make stale.
  let team = saved(await f.operations.requestMember(f.leader, request("owner-1", owner.id)));
  const ownerPrompt = splitTeamLaunchPrompt(f.launched.find(entry => entry.sessionId === "owner-1")!.prompt!)!;
  assert.match(ownerPrompt.common, /Report to: the current team lead \(leader\.id in team_roster\)/);
  assert.match(ownerPrompt.common, /follow-up and additional work for this role arrives in this same session/);
  // A single member splits several pieces itself, within its subwork level, so the work shows under it.
  assert.match(ownerPrompt.common, /When several independent pieces arrive, split them only in the ways allowed above/);
  assert.equal(ownerPrompt.assignment, `Role: ${owner.name}\n\nRole instructions: ${owner.instructions}\n\nTask: Check item owner-1`);
  saved(await f.operations.requestMember(f.leader, request("check-1", verifier.id)));
  const poolPrompt = splitTeamLaunchPrompt(f.launched.find(entry => entry.sessionId === "check-1")!.prompt!)!;
  assert.match(poolPrompt.common, /Report to: the current team lead/);
  assert.doesNotMatch(poolPrompt.common, /arrives in this same session/);
  // A sub-member requested by a delegating member reports to that member's session.
  team = saved(await f.operations.requestMember(f.leader, request("captain-1", captain.id)));
  const captainActor = f.actorOf(team, "captain-1", "member");
  saved(await f.operations.requestMember(captainActor, request("sub-1", verifier.id)));
  const subPrompt = splitTeamLaunchPrompt(f.launched.find(entry => entry.sessionId === "sub-1")!.prompt!)!;
  assert.match(subPrompt.common, /Report to: captain-1 \(Captain\), the team member that requested this task/);
});

type ToolContent = { status: string; code: string; sessionId?: string; pendingRequestId?: string; guidance?: string };
const fail = (f: Awaited<ReturnType<typeof fixture>>, id: string) => f.agents.set(id, { ...f.agents.get(id)!, status: "failed" });

test("verifier (1): a message cannot revive a failed single member while another member holds the role", async t => {
  const f = await fixture(t);
  let team = saved(await f.operations.requestMember(f.leader, request("owner-1", owner.id)));
  const firstAgent = team.members[0].agentId!;
  fail(f, "owner-1");
  team = saved(await f.operations.refreshTeam(teamId));
  assert.equal(team.members[0].status, "failed");
  team = saved(await f.operations.requestMember(f.leader, request("owner-2", owner.id)));
  assert.equal(team.members.find(entry => entry.id === "owner-2")?.status, "running");
  f.idle("owner-2");
  const sent = f.dispatched.length;
  assert.deepEqual(await f.operations.communicate(f.leader, "owner-1", "More work", "more-1"), { status: "error", code: "role-has-member" });
  assert.deepEqual(await f.operations.communicate(f.leader, firstAgent, "More work", "more-2"), { status: "error", code: "role-has-member" });
  assert.equal(f.dispatched.length, sent);
  assert.equal((await f.read()).members[0].status, "failed");
  // The tool answer names the member that holds the role now.
  const refused = await (await f.tools(f.leader)).get("team_message")!({ sessionId: "owner-1", message: "More work", messageId: "more-3" });
  assert.equal(refused.isError, true);
  const content = refused.structuredContent as ToolContent;
  assert.equal(content.code, "role-has-member");
  assert.equal(content.sessionId, "owner-2");
  assert.match(content.guidance!, /team_message/);
  // A failed member that comes back (missing, then observed again) is still not the role's member.
  f.idle("owner-1");
  team = saved(await f.operations.refreshTeam(teamId));
  assert.equal(team.members[0].status, "idle");
  assert.equal(liveSingleRoleMember(team, owner.id)?.id, "owner-2");
  assert.deepEqual(await f.operations.communicate(f.leader, "owner-1", "More work", "more-4"), { status: "error", code: "role-has-member" });
  saved(await f.operations.communicate(f.leader, "owner-2", "More work", "more-5"));
  assert.equal(f.dispatched.at(-1)?.target.sessionId, "owner-2");
  // With no other holder, a failed single member is still resumed by a message (it becomes the holder again).
  // Pool roles are unaffected: a failed pool member is resumed by a message as before.
  saved(await f.operations.requestMember(f.leader, request("check-1", verifier.id)));
  fail(f, "check-1");
  saved(await f.operations.refreshTeam(teamId));
  saved(await f.operations.communicate(f.leader, "check-1", "Retry the check", "check-retry"));
  assert.equal(f.dispatched.at(-1)?.target.sessionId, "check-1");
});

test("verifier (2): an unstarted single reservation says to wait; freed capacity starts it", async t => {
  const f = await fixture(t, { ...composition, limits: { ...composition.limits, concurrentMembers: 1 } });
  saved(await f.operations.requestMember(f.leader, request("check-1", verifier.id)));
  let team = saved(await f.operations.requestMember(f.leader, request("owner-1", owner.id)));
  assert.equal(team.members.find(entry => entry.id === "owner-1")?.status, "queued");
  const refused = await (await f.tools(f.leader)).get("team_request_member")!(request("owner-2", owner.id));
  const content = refused.structuredContent as ToolContent;
  assert.equal(content.code, "role-has-member");
  // No session can receive a message yet, so none is offered as a target.
  assert.equal(content.sessionId, undefined);
  assert.equal(content.pendingRequestId, "owner-1");
  assert.match(content.guidance!, /has not started/);
  assert.match(content.guidance!, /same requestId and task/);
  // The pending reservation can be retried with its own request ID.
  team = saved(await f.operations.requestMember(f.leader, request("owner-1", owner.id)));
  assert.equal(team.members.find(entry => entry.id === "owner-1")?.status, "queued");
  f.idle("check-1");
  team = saved(await f.operations.refreshTeam(teamId));
  assert.equal(team.members.find(entry => entry.id === "owner-1")?.status, "running");
  const started = await (await f.tools(f.leader)).get("team_request_member")!(request("owner-2", owner.id));
  assert.equal((started.structuredContent as ToolContent).sessionId, "owner-1");
});

test("verifier (2): a single reservation queued by a replaced lead frees the role for the new lead", async t => {
  const f = await fixture(t, { ...composition, limits: { ...composition.limits, concurrentMembers: 1 } });
  saved(await f.operations.requestMember(f.leader, request("check-1", verifier.id)));
  let team = saved(await f.operations.requestMember(f.leader, request("owner-1", owner.id)));
  team = saved(await f.operations.command(teamId, team.revision, "replace-leader"));
  const replacement = f.actorOf(team, team.leader!.id, "leader");
  f.idle("check-1");
  team = saved(await f.operations.command(teamId, team.revision, "resume"));
  // Queued work never silently takes the new lead as its parent (existing rule), so it stays queued
  // and its old request ID stays the old lead's.
  assert.equal(team.members.find(entry => entry.id === "owner-1")?.status, "queued");
  assert.deepEqual(await f.operations.requestMember(replacement, request("owner-1", owner.id)), { status: "error", code: "request-conflict" });
  // It can never start, so it no longer holds the role: the new lead can assign the work again.
  assert.equal(liveSingleRoleMember(team, owner.id), undefined);
  team = saved(await f.operations.requestMember(replacement, request("owner-2", owner.id)));
  assert.equal(team.members.find(entry => entry.id === "owner-2")?.status, "running");
  assert.equal(team.members.find(entry => entry.id === "owner-2")?.parentAgentId, replacement.agentId);
  assert.equal(liveSingleRoleMember(team, owner.id)?.id, "owner-2");
  // The orphaned reservation still cannot start, so the role keeps one running member.
  f.idle("owner-2");
  team = saved(await f.operations.refreshTeam(teamId));
  assert.equal(team.members.find(entry => entry.id === "owner-1")?.status, "queued");
});

test("verifier (3): a role with two live members cannot be switched to single; with one it can", async t => {
  const f = await fixture(t);
  saved(await f.operations.requestMember(f.leader, request("check-1", verifier.id)));
  let team = saved(await f.operations.requestMember(f.leader, request("check-2", verifier.id)));
  const toSingle = (roleId: string) => ({ ...composition, roles: composition.roles.map(role => role.id === roleId ? { ...role, staffing: "single" as const } : role) });
  assert.deepEqual(await f.operations.updateComposition(teamId, team.revision, toSingle(verifier.id)), { status: "error", code: "role-has-member" });
  assert.equal(roleStaffing((await f.read()).composition.roles[0]), "pool");
  // Once only one member is live the switch is allowed, and that member holds the role.
  f.idle("check-2");
  team = saved(await f.operations.sessionCommand(teamId, "check-2", "archive"));
  team = saved(await f.operations.updateComposition(teamId, team.revision, toSingle(verifier.id)));
  assert.equal(roleStaffing(team.composition.roles[0]), "single");
  assert.equal(liveSingleRoleMember(team, verifier.id)?.id, "check-1");
});

test("verifier (4): a creation-failed holder is retried by its own request ID; messages to it explain why", async t => {
  const f = await fixture(t);
  f.failCreate("owner-1");
  await f.operations.requestMember(f.leader, request("owner-1", owner.id));
  assert.equal((await f.read()).members[0].status, "creation-failed");
  const tools = await f.tools(f.leader);
  const refused = (await tools.get("team_request_member")!(request("owner-2", owner.id))).structuredContent as ToolContent;
  assert.equal(refused.code, "role-has-member");
  assert.equal(refused.sessionId, undefined);
  assert.equal(refused.pendingRequestId, "owner-1");
  assert.match(refused.guidance!, /creation failed or is still in progress/);
  assert.match(refused.guidance!, /same requestId and task/);
  // A message cannot reach it yet; the answer says the same thing instead of a bare refusal.
  const message = (await tools.get("team_message")!({ sessionId: "owner-1", message: "next", messageId: "m-1" })).structuredContent as ToolContent;
  assert.equal(message.code, "session-unavailable");
  assert.equal(message.pendingRequestId, "owner-1");
  assert.match(message.guidance!, /same requestId and task/);
  f.failCreate(null);
  const team = saved(await f.operations.requestMember(f.leader, request("owner-1", owner.id)));
  assert.equal(team.members[0].status, "running");
});

test("re-verify ①: a reservation orphaned by a lead replacement takes no total-limit slot and says it will never start", async t => {
  const f = await fixture(t, { ...composition, limits: { ...composition.limits, concurrentMembers: 1, totalMembers: 2 } });
  saved(await f.operations.requestMember(f.leader, request("busy", verifier.id)));
  let team = saved(await f.operations.requestMember(f.leader, request("old", owner.id)));
  team = saved(await f.operations.command(teamId, team.revision, "replace-leader"));
  f.idle("busy");
  team = saved(await f.operations.command(teamId, team.revision, "resume"));
  const lead = f.actorOf(team, team.leader!.id, "leader");
  const message = (await (await f.tools(lead)).get("team_message")!({ sessionId: "old", message: "next", messageId: "m" })).structuredContent as ToolContent;
  assert.equal(message.code, "session-unavailable");
  assert.equal(message.pendingRequestId, "old");
  assert.doesNotMatch(message.guidance!, /starts on its own/);
  assert.match(message.guidance!, /will never start/);
  assert.match(message.guidance!, /ask the user to cancel \(archive\) it/i);
  assert.match(message.guidance!, /new requestId/);
  // The new lead can reassign at once: the orphan holds neither the role nor the last lifetime slot.
  team = saved(await f.operations.requestMember(lead, request("new", owner.id)));
  assert.equal(team.members.find(entry => entry.id === "new")?.status, "running");
  assert.equal(team.members.find(entry => entry.id === "old")?.status, "queued");
});

test("re-verify ②: a creation-failed reservation from a replaced lead keeps the role and names the recovery that works", async t => {
  const f = await fixture(t);
  f.failCreate("old");
  await f.operations.requestMember(f.leader, request("old", owner.id));
  let team = await f.read();
  assert.equal(team.members[0].status, "creation-failed");
  team = saved(await f.operations.command(teamId, team.revision, "replace-leader"));
  team = saved(await f.operations.command(teamId, team.revision, "resume"));
  const lead = f.actorOf(team, team.leader!.id, "leader");
  const tools = await f.tools(lead);
  // The creation may have produced an agent the SDK has not reported, so the role stays held.
  const refused = (await tools.get("team_request_member")!(request("new", owner.id))).structuredContent as ToolContent;
  assert.equal(refused.code, "role-has-member");
  assert.equal(refused.pendingRequestId, "old");
  assert.doesNotMatch(refused.guidance!, /Retry team_request_member with the same requestId/);
  assert.match(refused.guidance!, /requester was replaced/);
  assert.match(refused.guidance!, /ask the user to cancel \(archive\) it/i);
  const message = (await tools.get("team_message")!({ sessionId: "old", message: "next", messageId: "m" })).structuredContent as ToolContent;
  assert.match(message.guidance!, /ask the user to cancel \(archive\) it/i);
  // Following that guidance works: archiving reconciles the reservation, then a new ID runs.
  saved(await f.operations.sessionCommand(teamId, "old", "archive"));
  team = saved(await f.operations.requestMember(lead, request("new", owner.id)));
  assert.equal(team.members.find(entry => entry.id === "new")?.status, "running");
});

test("a delegating member of a single role may request a helper of its own role; the role still routes to it", async t => {
  const leadDev: TeamRole = { id: "lead-dev", name: "Lead developer", instructions: "Own the change.", ai, staffing: "single",
    permissions: { canDelegate: true, canCreateWorktree: false } };
  const f = await fixture(t, { ...composition, roles: [owner, leadDev] });
  let team = saved(await f.operations.requestMember(f.leader, request("lead-dev-1", leadDev.id)));
  const holder = f.actorOf(team, "lead-dev-1", "member");
  team = saved(await f.operations.requestMember(holder, request("helper-1", leadDev.id)));
  const helper = team.members.find(entry => entry.id === "helper-1")!;
  assert.equal(helper.parentMemberId, "lead-dev-1");
  assert.equal(helper.status, "running");
  // The helper reports to the member that asked for it, not to the lead.
  const helperPrompt = splitTeamLaunchPrompt(f.launched.find(entry => entry.sessionId === "helper-1")!.prompt!)!;
  assert.match(helperPrompt.common, /Report to: lead-dev-1 \(Lead developer\)/);
  assert.match(helperPrompt.common, /You are a helper for part of another member's task in your own role/);
  assert.match(helperPrompt.common, /You do not hold the role/);
  assertBuildOutputRule(f.launched.find(entry => entry.sessionId === "helper-1")!.prompt);
  assert.doesNotMatch(helperPrompt.common, /Your role keeps one member/);
  // The holder keeps the role: follow-up work from the lead is still routed to it.
  assert.equal(liveSingleRoleMember(team, leadDev.id)?.id, "lead-dev-1");
  assert.deepEqual(await f.operations.requestMember(f.leader, request("lead-dev-2", leadDev.id)), { status: "error", code: "role-has-member" });
  // Follow-up work for the helper reaches it: it is not a second holder of the role.
  f.idle("helper-1");
  saved(await f.operations.communicate(holder, "helper-1", "One more part", "helper-more-1"));
  assert.equal(f.dispatched.at(-1)?.target.sessionId, "helper-1");
  f.idle("lead-dev-1");
  saved(await f.operations.communicate(f.leader, "lead-dev-1", "Next", "holder-more-1"));
  assert.equal(f.dispatched.at(-1)?.target.sessionId, "lead-dev-1");
  // A single member that may not delegate cannot get a helper either.
  team = saved(await f.operations.requestMember(f.leader, request("owner-1", owner.id)));
  assert.deepEqual(await f.operations.requestMember(f.actorOf(team, "owner-1", "member"), request("owner-helper", owner.id)), { status: "error", code: "delegation-denied" });
});

test("member prompts say how the role may split its task: alone, app subagents, or team helpers", async t => {
  const solo: TeamRole = { id: "solo", name: "Solo", instructions: "Alone.", ai, permissions: { canDelegate: false, canCreateWorktree: false, appSubagents: false } };
  const f = await fixture(t, { ...composition, roles: [verifier, solo, captain] });
  saved(await f.operations.requestMember(f.leader, request("v-1", verifier.id)));
  saved(await f.operations.requestMember(f.leader, request("s-1", solo.id)));
  saved(await f.operations.requestMember(f.leader, request("c-1", captain.id)));
  const operationsOf = (id: string) => splitTeamLaunchPrompt(f.launched.find(entry => entry.sessionId === id)!.prompt!)!.common;
  assert.match(operationsOf("v-1"), /may use your AI app's own subagents inside this session/);
  assert.match(operationsOf("v-1"), /cannot request team members/);
  assert.match(operationsOf("s-1"), /Do this task yourself in this session\. Do not start your AI app's own subagents/);
  assert.match(operationsOf("c-1"), /Request team members with team_request_member only for large independent parts/);
  assert.match(operationsOf("c-1"), /request your own role \(roleId "captain"\)/);
  assert.match(operationsOf("c-1"), /Do not split by habit/);
  // Without the worktree permission a member is told its team members share an existing folder.
  assert.match(operationsOf("c-1"), /You may not create worktrees.*never let two sessions edit the same files/);
  assert.doesNotMatch(operationsOf("c-1"), /never pass it on whole/);
  // A helper that may delegate again is told not to pass its part on.
  const team = await f.read();
  saved(await f.operations.requestMember(f.actorOf(team, "c-1", "member"), request("c-2", captain.id)));
  assert.match(operationsOf("c-2"), /do that part yourself, never pass it on whole/);
});

test("the user's limits hold for a delegating member: concurrency queues, depth and total are refused with what to do", async t => {
  type Answer = { status: string; code?: string; guidance?: string; result?: { status: string; guidance?: string } };
  const start = async (limits: Partial<TeamComposition["limits"]>) => {
    const f = await fixture(t, { ...composition, limits: { ...DEFAULT_TEAM_LIMITS, ...limits } });
    const team = saved(await f.operations.requestMember(f.leader, request("c-1", captain.id)));
    const ask = async (from: string, id: string, extra: object = {}) =>
      (await (await f.tools(f.actorOf(team, from, "member"))).get("team_request_member")!({ ...request(id, captain.id), ...extra })).structuredContent as Answer;
    return { f, ask };
  };
  const depth = await start({ delegationDepth: 2 });
  assert.equal((await depth.ask("c-1", "c-2")).result?.status, "running");
  const tooDeep = await depth.ask("c-2", "c-3");
  assert.equal(tooDeep.code, "depth-limit");
  assert.match(tooDeep.guidance!, /do the part yourself/);
  // Requesting members does not include creating worktrees.
  const worktree = await depth.ask("c-1", "c-4", { placement: { kind: "new-worktree", branch: "b", baseRef: "main" } });
  assert.equal(worktree.code, "worktree-denied");
  assert.match(worktree.guidance!, /without a new worktree/);

  const total = await start({ totalMembers: 1 });
  const full = await total.ask("c-1", "c-2");
  assert.equal(full.code, "total-limit");
  assert.match(full.guidance!, /do the part yourself/);
  assert.equal((await total.f.read()).members.length, 1);

  const concurrent = await start({ concurrentMembers: 1 });
  const queued = await concurrent.ask("c-1", "c-2");
  assert.equal(queued.result?.status, "queued");
  assert.match(queued.result!.guidance!, /do not request it again/);
  // The requester ends its turn: the slot frees and the helper starts on its own, under it.
  concurrent.f.idle("c-1");
  const team = saved(await concurrent.f.operations.refreshTeam(teamId));
  const helper = team.members.find(entry => entry.id === "c-2")!;
  assert.deepEqual([helper.status, helper.parentMemberId], ["running", "c-1"]);
});

test("stored drafts and approved teams keep a role that may not delegate", async t => {
  const f = await fixture(t);
  // The approved file was loaded by this version: nothing was raised, and the server still refuses.
  const team = saved(await f.operations.requestMember(f.leader, request("owner-1", owner.id)));
  assert.deepEqual(team.composition.roles.map(role => role.permissions), composition.roles.map(role => role.permissions));
  const answer = await (await f.tools(f.actorOf(team, "owner-1", "member"))).get("team_request_member")!(request("x", verifier.id));
  assert.equal((answer.structuredContent as { code: string }).code, "delegation-denied");
});

test("only a member of the same role skips role-has-member; any other request for a held single role is refused", async t => {
  const leadDev: TeamRole = { id: "lead-dev", name: "Lead developer", instructions: "Own the change.", ai, staffing: "single",
    permissions: { canDelegate: true, canCreateWorktree: false } };
  const f = await fixture(t, { ...composition, roles: [owner, leadDev, captain] });
  let team = saved(await f.operations.requestMember(f.leader, request("owner-1", owner.id)));
  team = saved(await f.operations.requestMember(f.leader, request("lead-dev-1", leadDev.id)));
  team = saved(await f.operations.requestMember(f.leader, request("captain-1", captain.id)));
  // A delegating member of another role asks for the held single role: refused, as the lead would be.
  assert.deepEqual(await f.operations.requestMember(f.actorOf(team, "captain-1", "member"), request("captain-owner", owner.id)), { status: "error", code: "role-has-member" });
  // A delegating member asks for a different held single role: refused; its own helper exemption is for its own role only.
  assert.deepEqual(await f.operations.requestMember(f.actorOf(team, "lead-dev-1", "member"), request("lead-owner", owner.id)), { status: "error", code: "role-has-member" });
  // Its own role is allowed, and the role still has one holder.
  team = saved(await f.operations.requestMember(f.actorOf(team, "lead-dev-1", "member"), request("lead-helper", leadDev.id)));
  assert.equal(liveSingleRoleMember(team, leadDev.id)?.id, "lead-dev-1");
  assert.equal(liveSingleRoleMember(team, owner.id)?.id, "owner-1");
});

test("a team file saved before app subagents existed round-trips; only a solo role carries appSubagents", async t => {
  const folder = await mkdtemp(join(tmpdir(), "atrium-role-subwork-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const file = join(folder, "teams.json");
  const legacyRole = { id: "dev", name: "Dev", instructions: "", ai, permissions };
  const created = createTeamStore(file, hostId);
  saved(await created.create({ id: "old", projectId, workspaceId: null, composition: { ...composition, roles: [legacyRole] } }) as TeamOperationResult);
  // The file as an older plugin wrote it: no appSubagents anywhere.
  const raw = JSON.parse(await readFile(file, "utf8"));
  assert.equal(JSON.stringify(raw).includes("appSubagents"), false);
  await writeFile(file, JSON.stringify(raw));
  const store = createTeamStore(file, hostId);
  let team = (await store.get("old"))!;
  assert.deepEqual(team.composition.roles[0].permissions, permissions);
  const saveRole = async (rolePermissions: TeamRole["permissions"]) => {
    team = saved(await store.saveDraft("old", team.revision, { ...team.composition, roles: [{ ...legacyRole, permissions: rolePermissions }] }) as TeamOperationResult);
    return JSON.parse(await readFile(file, "utf8")).teams[0].composition.roles[0].permissions;
  };
  // Saving unchanged, or with the default spelled out, writes nothing new.
  assert.deepEqual(await saveRole(permissions), permissions);
  assert.deepEqual(await saveRole({ ...permissions, appSubagents: true }), permissions);
  // "Alone" is the only value written.
  assert.deepEqual(await saveRole({ ...permissions, appSubagents: false }), { ...permissions, appSubagents: false });
  assert.deepEqual((await store.get("old"))!.composition.roles[0].permissions, { ...permissions, appSubagents: false });
  // Team helpers include the app's own subagents, so a contradictory false is not written.
  assert.deepEqual(await saveRole({ canDelegate: true, canCreateWorktree: false, appSubagents: false }), { canDelegate: true, canCreateWorktree: false });
  // Back to the default: the key is gone again, so an older plugin reads the file.
  assert.deepEqual(await saveRole(permissions), permissions);
  assert.equal((await readFile(file, "utf8")).includes("appSubagents"), false);
});

test("only a helper's requester and the helpers it requested reach it; the lead and other members go to the role's member", async t => {
  const leadDev: TeamRole = { id: "lead-dev", name: "Lead developer", instructions: "Own the change.", ai, staffing: "single",
    permissions: { canDelegate: true, canCreateWorktree: false } };
  const f = await fixture(t, { ...composition, roles: [owner, leadDev] });
  let team = saved(await f.operations.requestMember(f.leader, request("lead-dev-1", leadDev.id)));
  team = saved(await f.operations.requestMember(f.leader, request("owner-1", owner.id)));
  const holder = f.actorOf(team, "lead-dev-1", "member");
  team = saved(await f.operations.requestMember(holder, request("helper-1", leadDev.id)));
  const helper = f.actorOf(team, "helper-1", "member");
  // A helper of the helper (A -> H -> H2): it reports to H, and H, not A, is its requester.
  team = saved(await f.operations.requestMember(helper, request("helper-2", leadDev.id)));
  const nested = f.actorOf(team, "helper-2", "member");
  const nestedPrompt = splitTeamLaunchPrompt(f.launched.find(entry => entry.sessionId === "helper-2")!.prompt!)!.common;
  assert.match(nestedPrompt, /Report to: helper-1 \(Lead developer\)/);
  assert.match(nestedPrompt, /You do not hold the role/);
  assert.equal(liveSingleRoleMember(team, leadDev.id)?.id, "lead-dev-1");
  for (const id of ["lead-dev-1", "helper-1", "helper-2", "owner-1"]) f.idle(id);
  const refused = { status: "error", code: "role-has-member" };
  // The lead and an unrelated member cannot wake a helper; the tool answer names the role's member.
  assert.deepEqual(await f.operations.communicate(f.leader, "helper-1", "Do this", "lead-to-h"), refused);
  assert.deepEqual(await f.operations.communicate(f.actorOf(team, "owner-1", "member"), "helper-1", "Do this", "owner-to-h"), refused);
  assert.deepEqual(await f.operations.communicate(f.leader, "helper-2", "Do this", "lead-to-h2"), refused);
  // The holder is not the nested helper's requester either.
  assert.deepEqual(await f.operations.communicate(holder, "helper-2", "Do this", "a-to-h2"), refused);
  const answer = await (await f.tools(f.leader)).get("team_message")!({ sessionId: "helper-1", message: "Do this", messageId: "lead-to-h-tool" });
  assert.equal((answer.structuredContent as ToolContent).sessionId, "lead-dev-1");
  // The requester sends follow-up work to its helper.
  saved(await f.operations.communicate(holder, "helper-1", "One more part", "a-to-h"));
  assert.equal(f.dispatched.at(-1)?.target.sessionId, "helper-1");
  f.idle("helper-1");
  saved(await f.operations.communicate(helper, "helper-2", "One more part", "h-to-h2"));
  assert.equal(f.dispatched.at(-1)?.target.sessionId, "helper-2");
  // Results flow back up: H2 -> H (a helper hearing from its own helper) and H -> A (the holder).
  f.idle("helper-1"); f.idle("helper-2");
  saved(await f.operations.communicate(nested, "helper-1", "Done", "h2-to-h"));
  assert.equal(f.dispatched.at(-1)?.target.sessionId, "helper-1");
  saved(await f.operations.communicate(helper, "lead-dev-1", "Done", "h-to-a"));
  assert.equal(f.dispatched.at(-1)?.target.sessionId, "lead-dev-1");
  // The user's own message from the team screen is not limited.
  f.idle("helper-1");
  saved(await f.operations.send(teamId, "helper-1", "From the user", "user-to-h"));
  assert.equal(f.dispatched.at(-1)?.target.sessionId, "helper-1");
});

test("switching a pool role to single counts a member and its same-role helpers as one; a second independent member blocks it", async t => {
  const builder: TeamRole = { id: "builder", name: "Builder", instructions: "Build.", ai, permissions: { canDelegate: true, canCreateWorktree: false } };
  const f = await fixture(t, { ...composition, roles: [builder] });
  const toSingle = (roles: TeamRole[]) => ({ ...composition, roles: roles.map(role => ({ ...role, staffing: "single" as const })) });
  let team = saved(await f.operations.requestMember(f.leader, request("b-1", builder.id)));
  // A pool member's child of the same role, as an earlier version could also create, is its helper.
  team = saved(await f.operations.requestMember(f.actorOf(team, "b-1", "member"), request("b-1-helper", builder.id)));
  const helper = team.members.find(entry => entry.id === "b-1-helper")!;
  assert.equal(helper.parentMemberId, "b-1");
  // Helpers still count toward the limits.
  assert.deepEqual(teamMemberCounts(team), { concurrent: 2, total: 2 });
  // Parent plus helper: allowed, and the parent holds the role.
  team = saved(await f.operations.updateComposition(teamId, team.revision, toSingle([builder])));
  assert.equal(liveSingleRoleMember(team, builder.id)?.id, "b-1");
  // Back to pool, add an independent member from the lead: two holders, so single is refused.
  team = saved(await f.operations.updateComposition(teamId, team.revision, { ...composition, roles: [builder] }));
  team = saved(await f.operations.requestMember(f.leader, request("b-2", builder.id)));
  assert.deepEqual(await f.operations.updateComposition(teamId, team.revision, toSingle([builder])), { status: "error", code: "role-has-member" });
});
