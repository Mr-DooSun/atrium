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
    planner: null, leader: session("leader"), previousLeaders: [], members: [member], worktrees: [], tasks: [], completionReport: null};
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
  // A used ordinary session under a team session needs consent; it is listed, never silently archived.
  const child = agent("foreign", "shared", {labels: {"paseo.parent-agent-id": member}, lastUserMessageAt: stamp});
  const blocked = plan("agent", member, [a], [...agents, child]);
  assert.equal(blocked.blockedReason, "foreign-descendants"); assert.deepEqual(blocked.extraAgentIds, ["foreign"]);
  assert.equal(plan("team", a.id, [a], [agent(leader), agent(member, "shared", {status:"running"})]).blockedReason, "busy");
  assert.equal(plan("team", a.id, [a], [agent(leader), agent(member, "shared", {attentionReason:"permission"})]).blockedReason, "busy");
  assert.equal(plan("team", a.id, [a], [agent(leader), agent(member, "shared", {status:"error"})]).blockedReason, null);
});

test("background work left on a session or one under it blocks ordinary archive, not closing its team", () => {
  const child = (count: object) => agent("child", "other", {labels: {"paseo.parent-agent-id": "root"}, backgroundWork: count} as Partial<Agent>);
  assert.equal(plan("agent", "root", [], [agent("root", "shared", {backgroundWork: {count: 1}})]).blockedReason, "busy");
  assert.equal(plan("workspace", "shared", [], [agent("root", "shared", {backgroundWork: {count: 1}})]).blockedReason, "busy");
  assert.equal(plan("agent", "root", [], [agent("root"), child({count: 1})]).blockedReason, "busy");
  assert.equal(plan("agent", "root", [], [agent("root", "shared", {backgroundWork: {count: 0}}), child({count: 1, runningCount: 0})]).blockedReason, null);
  const a = team("a"), [leader, member] = ids(a);
  assert.equal(plan("team", a.id, [a], [agent(leader), agent(member, "shared", {backgroundWork: {count: 1}})]).blockedReason, null);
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

test("sessions opened under team sessions: empty ones go along, used ones need consent, another team's never", () => {
  const a = team("a"), b = team("b"), [leader, member] = ids(a);
  const base = [agent(leader), agent(member), ...ids(b).map(id => agent(id))];
  const under = (id: string, parent: string, patch: Partial<Agent> = {}) => agent(id, "shared", {labels: {"paseo.parent-agent-id": parent}, lastUserMessageAt: null, ...patch});
  const empty = under("empty-tab", leader);
  let result = plan("team", a.id, [a, b], [...base, empty]);
  assert.equal(result.blockedReason, null); assert.deepEqual(result.extraAgentIds, ["empty-tab"]);
  assert.deepEqual(result.agentIds, [leader, member].sort());
  // A used one, including a grandchild of an empty one, asks first; consent lifts only that block.
  const used = under("used-helper", "empty-tab", {lastUserMessageAt: stamp});
  result = plan("team", a.id, [a, b], [...base, empty, used]);
  assert.equal(result.blockedReason, "foreign-descendants"); assert.deepEqual(result.extraAgentIds, ["empty-tab", "used-helper"]);
  const agreed = calculateTeamArchive({hostId: "local", kind: "team", id: a.id, includeDescendants: true}, [a, b], [...base, empty, used], [ws("shared")]);
  assert.equal(agreed.blockedReason, null); assert.deepEqual(agreed.extraAgentIds, ["empty-tab", "used-helper"]);
  // A running one is busy even with consent.
  const running = calculateTeamArchive({hostId: "local", kind: "team", id: a.id, includeDescendants: true}, [a, b], [...base, under("busy-tab", leader, {status: "running"})], [ws("shared")]);
  assert.equal(running.blockedReason, "busy");
  // Another team's session (or one with team labels) is never offered.
  const foreignTeam = under(b.leader!.agentId!, member);
  const other = calculateTeamArchive({hostId: "local", kind: "team", id: a.id, includeDescendants: true}, [a, b], [agent(leader), agent(member), foreignTeam, agent(b.members[0].agentId!)], [ws("shared")]);
  assert.equal(other.blockedReason, "foreign-descendants"); assert.deepEqual(other.extraAgentIds, []);
  const labelled = under("labelled", leader, {labels: {"paseo.parent-agent-id": leader, "atrium.team-id": "x"}});
  assert.deepEqual(plan("team", a.id, [a, b], [...base, labelled]).extraAgentIds, []);
  // Archived sessions under the team are not in the way.
  assert.deepEqual(plan("team", a.id, [a, b], [...base, under("old", leader, {archivedAt: stamp, lastUserMessageAt: stamp})]).extraAgentIds, []);
});

test("an empty local checkout needs an actual team reference on its own host for team archive", () => {
  const standalone = { ...ws("checkout"), workspaceKind: "local_checkout", title: "Aiur", status: "done" } as Workspace;
  const unrelated = [team("Aiur"), team("other", "remote", "checkout", true)];
  const ordinary = plan("workspace", standalone.id, unrelated, [], [standalone]);
  assert.equal(ordinary.kind, "ordinary");
  assert.equal(ordinary.blockedReason, null);
  assert.deepEqual(ordinary.agentIds, []);
  const owner = team("owner", "local", standalone.id, true);
  assert.equal(plan("workspace", standalone.id, [...unrelated, owner], [], [standalone]).kind, "close");
  assert.equal(plan("workspace", standalone.id, [team("legacy", "local", standalone.id)], [], [standalone]).blockedReason, "shared-workspace");
});

test("a cross-host parent collision blocks ordinary archive and cannot be consented into team cleanup", () => {
  const owner = team("a");
  const [leader] = ids(owner);
  const child = (server: string) => agent("child", "elsewhere", {
    labels: { "paseo.parent-agent-id": leader, "paseo.parent-server-id": server },
  });
  const agents = [agent(leader), child("remote")];
  for (const kind of ["agent", "workspace"] as const) {
    const ordinary = plan(kind, kind === "agent" ? leader : "shared", [], agents);
    assert.equal(ordinary.blockedReason, "foreign-descendants");
    assert.deepEqual(ordinary.agentIds, [leader]);
  }
  const blocked = calculateTeamArchive({ hostId: "local", kind: "team", id: owner.id, includeDescendants: true }, [owner], agents, [ws("shared")]);
  assert.equal(blocked.blockedReason, "foreign-descendants");
  assert.deepEqual(blocked.extraAgentIds, []);
  assert.equal(plan("agent", "unrelated", [], [...agents, agent("unrelated")]).blockedReason, null);
  const permitted = plan("team", owner.id, [owner], [agent(leader), child("local")]);
  assert.equal(permitted.blockedReason, null);
  assert.deepEqual(permitted.extraAgentIds, ["child"]);
});
