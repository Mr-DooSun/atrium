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
import { createTeamSessionAdapter, plannedAgentId, type TeamSessionCreate, type TeamSessionObservation, type TeamSessionTarget } from "../server/team/sessions.ts";
import { createTeamStore } from "../server/team/store.ts";
import { registerTeamAgentTools } from "../server/team/tools.ts";
import { projectProviderCatalog } from "../server/team/provider-catalog.ts";
import {
  DEFAULT_TEAM_LIMITS, TeamRoleSchema, liveSingleRoleMember, roleStaffing,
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
  const adapter = {
    async ensureTeamWorkspace(request: { existingWorkspaceId?: string }) { return request.existingWorkspaceId ?? workspaceId; },
    async createSession(request: TeamSessionCreate) {
      launched.push(request);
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
  return { file, store, operations, read, team, leader, actorOf, idle, agents, launched, dispatched, tools, descriptions };
}

const request = (requestId: string, roleId: string, task = "Check item " + requestId) => ({ requestId, roleId, task, placement: { kind: "team" as const } });
const member = (id: string, status: TeamMember["status"], roleId = owner.id): TeamMember => ({
  id, agentId: status === "queued" || status === "cancelled" ? null : "agent-" + id, workspaceId: "workspace",
  status, createdAt: "2026-12-12T00:00:00.000Z", ai, roleId, parentMemberId: null, task: "Task " + id,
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
  const team = { composition, members: [] as TeamMember[] };
  for (const status of ["queued", "creating", "creation-failed", "running", "blocked", "idle"] as const) {
    assert.equal(liveSingleRoleMember({ ...team, members: [member("m", status)] }, owner.id)?.id, "m", status);
  }
  for (const status of ["failed", "missing", "archived", "removed", "cancelled"] as const) {
    assert.equal(liveSingleRoleMember({ ...team, members: [member("m", status)] }, owner.id), undefined, status);
  }
  // A pool role never has a holder, however many members are running.
  assert.equal(liveSingleRoleMember({ ...team, members: [member("a", "running", verifier.id), member("b", "idle", verifier.id)] }, verifier.id), undefined);
  assert.equal(liveSingleRoleMember(team, "unknown"), undefined);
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
  // The agent tool tells the caller where to send the work instead.
  const tool = (await f.tools(f.leader)).get("team_request_member")!;
  const refused = await tool(request("owner-3", owner.id));
  assert.equal(refused.isError, true);
  const content = refused.structuredContent as { status: string; code: string; sessionId: string; guidance: string };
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
  assert.match(planner, /"single".*follow-up work goes to the same member/);
  assert.match(planner, /"pool".*judged independently or run in parallel/);
  assert.match(planner, /include the roles those sub-members will use/);

  const lead = f.launched.find(entry => entry.kind === "leader")!.prompt!;
  assert.match(lead, /Send follow-up work .* with team_message/);
  assert.match(lead, /Request a new member only when the work must be judged independently or run in parallel/);
  assert.match(lead, /role-has-member/);

  // A member requested by the lead reports to the current lead, not a session ID that a lead replacement would make stale.
  let team = saved(await f.operations.requestMember(f.leader, request("owner-1", owner.id)));
  const ownerPrompt = splitTeamLaunchPrompt(f.launched.find(entry => entry.sessionId === "owner-1")!.prompt!)!;
  assert.match(ownerPrompt.common, /Report to: the current team lead \(leader\.id in team_roster\)/);
  assert.match(ownerPrompt.common, /follow-up work .* arrives in this same session/);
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
