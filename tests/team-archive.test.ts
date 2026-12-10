import { test } from "node:test";
import assert from "node:assert/strict";
import { calculateTeamArchive } from "../server/team/archive";
import { plannedAgentId } from "../server/team/sessions";
import { DEFAULT_TEAM_LIMITS, type TeamRecord, type TeamMember, type TeamSession } from "../shared/team/model";
import type { TeamArchiveTarget } from "../shared/team/archive-rpc";
import type { allAgents, allWorkspaces } from "../server/team/cleanup";

type Agent = Awaited<ReturnType<typeof allAgents>>[number];
type Workspace = Awaited<ReturnType<typeof allWorkspaces>>[number];
const ai = { providerId: "codex", modelId: "model", thinkingOptionId: null, modeId: null };
const stamp = "2026-12-01T00:00:00Z";
function team(id: string, hostId = "local", workspaceId = "shared", dedicated = false): TeamRecord {
  function session(sessionId: string): TeamSession {
    return { id: sessionId, agentId: plannedAgentId(hostId, id, sessionId), workspaceId, status: "idle", createdAt: stamp, ai };
  }
  const member: TeamMember = {...session("member"), roleId: "role", task: "Task", parentMemberId: null};
  return {id, hostId, projectId: "project", workspaceId, ...(dedicated ? {workspaceOwnership: "dedicated" as const} : {}), status: "active", revision: 3,
    createdAt: stamp, updatedAt: stamp, composition: {name: id, goal: "Goal", leaderInstructions: "", plannerAi: ai, leaderAi: ai, limits: DEFAULT_TEAM_LIMITS, roles: []},
    planner: null, leader: session("leader"), previousLeaders: [], members: [member], worktrees: [], completionReport: null};
}
function agent(id: string, workspaceId = "shared", patch: Partial<Agent> = {}): Agent {
  return {id, workspaceId, status: "idle", labels: {}, metadata: {}, pendingPermissions: [], ...patch} as Agent;
}
const ws = (id: string) => ({id, status: "idle", labels: []} as unknown as Workspace);
function plan(kind: TeamArchiveTarget["kind"], id: string, teams: TeamRecord[], agents: Agent[], spaces = [ws("shared")]) {
  return calculateTeamArchive({hostId: "local", kind, id}, teams, agents, spaces);
}
const ids = (team: TeamRecord) => [team.leader!.agentId!, team.members[0].agentId!];

test("leader closes only exact owner team, including members without parent labels in shared workspace", () => {
  const a = team("a"), b = team("b"), remote = team("a", "remote");
  const agents = [...ids(a), ...ids(b), ...ids(remote), "ordinary"].map(id => agent(id));
  const result = plan("agent", a.leader!.agentId!, [a, b, remote], agents);
  assert.equal(result.kind, "close"); assert.equal(result.teamId, "a");
  assert.deepEqual(result.agentIds, ids(a).sort()); assert.equal(result.blockedReason, null);
  assert.equal(plan("workspace", "shared", [a,b], agents).blockedReason, "shared-workspace");
  assert.equal(plan("agent", "ordinary", [a,b], agents).kind, "ordinary");
});

test("member archive targets only one; foreign descendants and active turns block", () => {
  const a = team("a"), [leader, member] = ids(a);
  const agents = [agent(leader), agent(member)];
  const selected = plan("agent", member, [a], agents);
  assert.equal(selected.kind, "member"); assert.deepEqual(selected.agentIds, [member]); assert.equal(selected.sessionId, "member");
  const child = agent("foreign", "shared", {labels: {"paseo.parent-agent-id": member}});
  assert.equal(plan("agent", member, [a], [...agents, child]).blockedReason, "foreign-descendants");
  assert.equal(plan("team", a.id, [a], [agent(leader), agent(member, "shared", {status:"running"})]).blockedReason, "busy");
  assert.equal(plan("team", a.id, [a], [agent(leader), agent(member, "shared", {attentionReason:"permission"})]).blockedReason, "busy");
  assert.equal(plan("team", a.id, [a], [agent(leader), agent(member, "shared", {status:"error"})]).blockedReason, null);
});

test("dedicated workspace closes team but preserves unrelated session and workspace; owned member workspace also closes", () => {
  const a = team("a", "local", "owned", true);
  a.worktrees.push({id:"member-tree", workspaceId:"member-tree-workspace", path:"/synthetic", branch:"branch", baseRef:"base", status:"created"});
  const [leader, member] = ids(a); a.members[0].workspaceId = "member-tree-workspace";
  const agents = [agent(leader, "owned"), agent(member, "member-tree-workspace"), agent("ordinary", "owned")];
  for (const id of ["owned", "member-tree-workspace"]) {
    const result = plan("workspace", id, [a], agents, [ws("owned"),ws("member-tree-workspace")]);
    assert.equal(result.kind,"close"); assert.equal(result.blockedReason,null); assert.deepEqual(result.agentIds,[leader,member].sort());
  }
});

test("historical member restore and label-only orphan never fall through to ordinary", () => {
  const a = team("a"); const [leader,member] = ids(a); a.members[0].status = "archived";
  const agents = [agent(leader), agent(member,"shared",{archivedAt:stamp}), agent("orphan","shared",{labels:{"atrium.team-id":"orphan"}})];
  assert.equal(plan("agent", member, [a], agents).blockedReason,"historical-session");
  assert.equal(plan("agent", "orphan", [a], agents).blockedReason,"foreign-descendants");
  assert.deepEqual(plan("team", a.id, [a], agents).agentIds,[leader]);
});

test("ordinary ancestor cannot cascade into a team session; normal error and archived sessions remain ordinary", () => {
  const a = team("a"); const [leader, member] = ids(a);
  const agents = [agent("ordinary"), agent(leader,"shared",{labels:{"paseo.parent-agent-id":"ordinary"}}), agent(member), agent("error","shared",{status:"error"}), agent("archived","shared",{archivedAt:stamp})];
  assert.equal(plan("agent","ordinary",[a],agents).blockedReason,"foreign-descendants");
  assert.equal(plan("agent","error",[a],agents).blockedReason,null);
  assert.equal(plan("agent","archived",[a],agents).blockedReason,null);
});
