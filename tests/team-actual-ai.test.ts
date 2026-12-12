// A team session's provider account or model can be switched by the user while it runs (#107).
// team_roster reports the AI each live session actually runs on, read from its live snapshot, next
// to the approved selection; the team record itself never stores it.
import "./helpers/isolated-home.ts";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { AgentToolDefinition } from "@getpaseo/plugin/server";
import { createTeamOperations, type TeamActor } from "../server/team/operations.ts";
import { createTeamSessionAdapter, plannedAgentId, TeamSdkError, type TeamSessionCreate, type TeamSessionObservation, type TeamSessionTarget } from "../server/team/sessions.ts";
import { createTeamStore } from "../server/team/store.ts";
import { registerTeamAgentTools } from "../server/team/tools.ts";
import { DEFAULT_TEAM_LIMITS, type TeamComposition, type TeamRecord } from "../shared/team/model.ts";
import type { TeamOperationResult } from "../shared/team/operations-rpc.ts";

const hostId = "test-host";
const projectId = "project";
const workspaceId = "workspace";
const teamId = "team";
const ai = { providerId: "claude-pb11", modelId: "claude-opus-5-5", thinkingOptionId: null, modeId: "bypassPermissions" };
const role = { id: "dev", name: "Dev", instructions: "Implement.", ai, permissions: { canDelegate: false, canCreateWorktree: false } };
const composition: TeamComposition = {
  name: "Team", goal: "Ship the feature.", plannerAi: ai, leaderAi: ai, leaderInstructions: "Coordinate.",
  limits: { ...DEFAULT_TEAM_LIMITS }, roles: [role],
};

function saved(result: TeamOperationResult): TeamRecord {
  assert.equal(result.status, "saved", JSON.stringify(result));
  assert.ok(result.status === "saved");
  return result.team;
}

type Live = { providerId: string; modelId: string | null } | "unreadable";

async function fixture(t: TestContext) {
  const folder = await mkdtemp(join(tmpdir(), "atrium-actual-ai-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const file = join(folder, "teams.json");
  const store = createTeamStore(file, hostId);
  await store.create({ id: teamId, projectId, workspaceId: null, composition });
  const agents = new Map<string, TeamSessionObservation>();
  // What each live snapshot reports; a session absent here runs on its approved AI.
  const live = new Map<string, Live>();
  const reads: string[] = [];
  const adapter = {
    async ensureTeamWorkspace(request: { existingWorkspaceId?: string }) { return request.existingWorkspaceId ?? workspaceId; },
    async createSession(request: TeamSessionCreate) {
      const observation: TeamSessionObservation = { agentId: plannedAgentId(hostId, request.teamId, request.sessionId), workspaceId: request.workspaceId, status: "idle" };
      agents.set(request.sessionId, observation);
      return observation;
    },
    async reconcileSession(target: TeamSessionTarget) { return agents.get(target.sessionId) ?? null; },
    async readSessionAi(target: TeamSessionTarget) {
      reads.push(target.sessionId);
      if (!agents.has(target.sessionId)) return null;
      const value = live.get(target.sessionId);
      if (value === "unreadable") throw new TeamSdkError("ownership-mismatch");
      return value ?? { providerId: target.ai.providerId, modelId: target.ai.modelId };
    },
    async archive(target: TeamSessionTarget) { const archived = { ...agents.get(target.sessionId)!, status: "archived" as const }; agents.set(target.sessionId, archived); return archived; },
  } as unknown as ReturnType<typeof createTeamSessionAdapter>;
  let ids = 0;
  const operations = createTeamOperations({
    hostId, store, adapter, async readProviderCatalog() { return []; }, async validateScope() {},
    newId: () => "reservation-" + ++ids,
  });
  const team = saved(await operations.approve(teamId, 0));
  const leader: TeamActor = { teamId, sessionId: team.leader!.id, kind: "leader", agentId: plannedAgentId(hostId, teamId, team.leader!.id) };
  async function roster(actor: TeamActor) {
    const hooks = new Map<string, (payload: never, context: never) => Promise<unknown>>();
    const dispose = registerTeamAgentTools({
      addHook(name: string, handler: (payload: never, context: never) => Promise<unknown>) { hooks.set(name, handler); return () => { hooks.delete(name); }; },
    } as never, async () => ({ store, operations }));
    t.after(dispose);
    const metadata = { "atrium.team.session": { version: 1, hostId, teamId, projectId, sessionId: actor.sessionId, kind: actor.kind } };
    const opened = await hooks.get("agent.open.before")!({ request: { agentId: actor.agentId, workspaceId, metadata, purpose: "interactive", tools: [] } } as never, {} as never) as { tools: AgentToolDefinition[] };
    const tool = opened.tools.find(entry => entry.name === "team_roster")!;
    const result = await tool.execute({} as never, { agent: { id: actor.agentId, workspaceId, metadata }, signal: new AbortController().signal } as never);
    return (result.structuredContent as { result: RosterResult }).result;
  }
  return { file, store, operations, team, leader, live, reads, agents, roster };
}

type RosterAi = { providerId: string; modelId: string | null } | null;
type RosterResult = { leader: { id: string; actualAi: RosterAi }; members: { id: string; actualAi: RosterAi }[] };
const request = (requestId: string) => ({ requestId, roleId: role.id, task: "Task " + requestId, placement: { kind: "team" as const } });

test("team_roster reports the AI each live session actually runs on, approved or switched", async t => {
  const f = await fixture(t);
  saved(await f.operations.requestMember(f.leader, request("same")));
  saved(await f.operations.requestMember(f.leader, request("switched")));
  saved(await f.operations.requestMember(f.leader, request("unreadable")));
  saved(await f.operations.requestMember(f.leader, request("ended")));
  // The user moved the lead and one member to another account (and that member to another model).
  f.live.set(f.team.leader!.id, { providerId: "claude-pb10", modelId: "claude-opus-5-5" });
  f.live.set("switched", { providerId: "claude-pb10", modelId: "claude-sonnet-5-5" });
  f.live.set("unreadable", "unreadable");
  saved(await f.operations.sessionCommand(teamId, "ended", "archive"));
  f.reads.length = 0;
  const roster = await f.roster(f.leader);
  assert.deepEqual(roster.leader.actualAi, { providerId: "claude-pb10", modelId: "claude-opus-5-5" });
  const byId = new Map(roster.members.map(member => [member.id, member.actualAi]));
  // Always present (same shape for every session), so the lead compares it with the approved AI.
  assert.deepEqual(byId.get("same"), { providerId: ai.providerId, modelId: ai.modelId });
  assert.deepEqual(byId.get("switched"), { providerId: "claude-pb10", modelId: "claude-sonnet-5-5" });
  // A snapshot that cannot be read or verified, or a session that has ended, reports null.
  assert.equal(byId.get("unreadable"), null);
  assert.equal(byId.get("ended"), null);
  assert.equal(f.reads.includes("ended"), false);
});

test("the actual AI is never written to the team file", async t => {
  const f = await fixture(t);
  saved(await f.operations.requestMember(f.leader, request("switched")));
  f.live.set("switched", { providerId: "claude-pb10", modelId: "claude-sonnet-5-5" });
  await f.roster(f.leader);
  const text = await readFile(f.file, "utf8");
  assert.equal(text.includes("actualAi"), false);
  assert.equal(text.includes("claude-pb10"), false);
  // The approved selection is unchanged.
  assert.deepEqual((await f.store.get(teamId))!.members[0].ai, ai);
});
