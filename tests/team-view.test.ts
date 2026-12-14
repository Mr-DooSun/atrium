import assert from "node:assert/strict";
import test from "node:test";
import { createTeamDraft } from "../shared/team/lifecycle";
import type { TreeNode } from "../shared/tree";
import { type TeamComposition, type TeamMember, type TeamRecord, type TeamSession } from "../shared/team/model";
import { applyTeamSidebarSnapshot, indexSidebarTeamViews, indexTeamViews, teamListCategory, teamClosedAt, partitionProjectTeams, projectTeamNodeKeys, projectTeamRowKey, resetTeamSidebarHost, teamDisplayState, teamMemberFailures, countedMemberFailures, supersededMemberFailures, waitingRoles } from "../shared/team/view";

const ai = { providerId: "claude", modelId: null, thinkingOptionId: null, modeId: null };
const now = "2026-12-09T00:00:00.000Z";
const composition: TeamComposition = {
  name: "Team", goal: "Build a dashboard", plannerAi: ai, leaderAi: ai, leaderInstructions: "",
  limits: { concurrentMembers: 5, totalMembers: 20, delegationDepth: 3 },
  roles: ["worker", "reviewer"].map(id => ({ id, name: id, instructions: "", ai, permissions: { canDelegate: false, canCreateWorktree: false } })),
};
function session(id: string, workspaceId: string, status: TeamSession["status"] = "idle"): TeamSession {
  return { id, agentId: id + "-agent", workspaceId, ai, status, createdAt: now };
}
function team(id: string, hostId = "host"): TeamRecord {
  return { ...createTeamDraft({ id, hostId, projectId: "project", workspaceId: "workspace", composition, createdAt: now }),
    status: "active", leader: session(id + "-lead", "workspace") };
}
function member(id: string, status: TeamMember["status"] = "running"): TeamMember {
  return { ...session(id, "different-worktree"), status, agentId: status === "queued" ? null : id + "-agent",
    parentMemberId: null, roleId: "worker", task: "Build" };
}

test("explicit membership keeps multiple teams in one workspace and hosts separate", () => {
  const first = { ...team("one"), members: [member("member1")] };
  const second = team("two");
  const remote = { ...team("one", "other"), members: [member("member1")] };
  const view = indexTeamViews([first, second, remote]);
  assert.deepEqual(view.inWorkspace("host", "workspace").map(x => x.id), ["one", "two"]);
  assert.equal(view.byAgent("host", "member1-agent")?.team.id, "one");
  assert.equal(view.byAgent("other", "member1-agent")?.team.hostId, "other");
  assert.equal(view.byAgent("host", "member1-agent")?.session.workspaceId, "different-worktree");
  assert.equal(view.byAgent("host", "plain-agent"), undefined);
  assert.equal(view.inWorkspace("host", "different-worktree").length, 0);
  assert.equal(view.inProject("host", "project").length, 2);
});

test("waiting roles include queued requests and unstarted roles but not archived completed instances", () => {
  const value = { ...team("one"), members: [member("one", "archived"), member("two", "queued")] };
  assert.deepEqual(waitingRoles(value).map(x => [x.role.id, x.queued]), [["worker", 1], ["reviewer", 0]]);
  assert.deepEqual(waitingRoles({ ...value, members: [member("one", "archived")] }).map(x => x.role.id), ["reviewer"]);
  assert.equal(teamDisplayState(value), "waiting");
  assert.equal(teamDisplayState({ ...value, members: [member("one", "failed")] }), "waiting");
  assert.equal(teamDisplayState({ ...value, members: [member("one", "running")] }), "running");
  assert.equal(teamDisplayState({ ...value, status: "completion-pending" }), "completion-pending");
});

test("only a failed lead or no surviving current session fails an operating team", () => {
  const base = team("one");
  for (const status of ["failed", "creation-failed", "missing"] as const) {
    const broken = { ...base, leader: session("lead", "workspace", status), members: [member("working"), member("bad", status)] };
    assert.equal(teamDisplayState(broken), "error");
    assert.equal(teamMemberFailures(broken), 0);
    const partial = { ...broken, leader: base.leader };
    assert.equal(teamDisplayState(partial), "running");
    assert.equal(teamMemberFailures(partial), 1);
  }
  const empty = { ...base, leader: null, planner: session("planner", "workspace", "running"), previousLeaders: [base.leader!] };
  assert.equal(teamDisplayState(empty), "error");
  const gone = { ...empty, leader: session("old", "workspace", "archived"),
    members: [member("bad", "failed"), member("queued", "queued"), member("gone", "removed")] };
  assert.equal(teamDisplayState(gone), "error");
  assert.equal(teamMemberFailures(gone), 0);
  assert.equal(teamDisplayState({ ...gone, members: [member("new", "creating")] }), "running");
  assert.equal(teamDisplayState({ ...gone, members: [member("new", "blocked")] }), "blocked");
  assert.equal(teamDisplayState({ ...gone, status: "completion-pending" }), "running");
  for (const status of ["draft", "paused", "completion-pending", "closing", "closed", "cancelled"] as const) {
    assert.equal(teamDisplayState({ ...gone, planner: null, status }), status);
    assert.equal(teamMemberFailures({ ...gone, status }), 0);
  }
});

test("parallel members count separately, ended sessions do not, and failures preserve idle or blocked", () => {
  const base = team("one");
  const failed = member("one", "failed");
  const later = { ...member("two"), createdAt: "2026-12-09T00:01:00.000Z" };
  const pool = { ...base, members: [failed, later, member("three")] };
  assert.equal(teamMemberFailures(pool), 1);
  assert.equal(teamDisplayState(pool), "running");
  const quiet = { ...base, members: [failed, { ...member("review", "missing"), roleId: "reviewer" },
    member("old", "archived"), member("removed", "removed"), member("cancelled", "cancelled")] };
  assert.equal(teamMemberFailures(quiet), 2);
  assert.equal(teamDisplayState(quiet), "idle");
  assert.equal(teamDisplayState({ ...quiet, members: [...quiet.members, member("blocked", "blocked")] }), "blocked");
});

test("only a newer live single-role holder replaces a failure, never a same-role helper", () => {
  const base = { ...team("one"), composition: { ...composition, roles: composition.roles.map(role => ({ ...role, staffing: "single" as const })) } };
  const old = member("old", "failed");
  const next = { ...member("next"), createdAt: "2026-12-09T00:01:00.000Z" };
  const count = (...members: TeamMember[]) => teamMemberFailures({ ...base, members });
  assert.equal(count(old, next), 0);
  assert.equal(count({ ...next, status: "idle" }, old), 0);
  assert.equal(count(old, { ...next, createdAt: now }), 1);
  assert.equal(count(old, { ...next, roleId: "reviewer" }), 1);
  assert.equal(count(old, { ...next, parentMemberId: old.id }), 1);
  assert.equal(count(old, { ...member("helper", "missing"), parentMemberId: old.id }, next), 1);
  for (const status of ["queued", "archived", "removed", "cancelled"] as const) {
    assert.equal(count(old, { ...next, status }), 1);
  }
});

test("countedMemberFailures lists the failures teamMemberFailures counts; supersededMemberFailures the ones taken over", () => {
  const base = { ...team("one"), composition: { ...composition, roles: composition.roles.map(role => ({ ...role, staffing: "single" as const })) } };
  const old = member("old", "failed");
  const next = { ...member("next"), createdAt: "2026-12-09T00:01:00.000Z" };
  const other = { ...member("other", "missing"), roleId: "reviewer" };
  const replaced = { ...base, members: [old, next, other] };
  assert.deepEqual(countedMemberFailures(replaced).map(member => member.id), ["other"]);
  assert.equal(teamMemberFailures(replaced), 1);
  assert.deepEqual([...supersededMemberFailures(replaced)], ["old"]);
  // A helper's failure is never taken over; nor is one with no later live holder.
  assert.deepEqual([...supersededMemberFailures({ ...base, members: [old, { ...next, parentMemberId: old.id }] })], []);
  assert.deepEqual([...supersededMemberFailures({ ...base, members: [old] })], []);
  // A team that failed as a whole, or is not running, counts no partial failures, but a taken-over
  // failure is still taken over.
  const paused = { ...replaced, status: "paused" as const };
  assert.deepEqual(countedMemberFailures(paused), []);
  assert.deepEqual([...supersededMemberFailures(paused)], ["old"]);
});

test("closed teams and archived sessions do not tag ordinary sidebar rows", () => {
  const closed = { ...team("one"), status: "closed" as const };
  const current = { ...team("two"), previousLeaders: [session("old", "workspace", "archived")],
    members: [member("archived", "archived")] };
  const view = indexTeamViews([closed, current]);
  assert.deepEqual(view.inWorkspace("host", "workspace").map(x => x.id), ["two"]);
  assert.equal(view.byAgent("host", "one-lead-agent"), undefined);
  assert.equal(view.byAgent("host", "old-agent"), undefined);
  assert.equal(view.byAgent("host", "archived-agent"), undefined);
  assert.equal(view.byAgent("host", "two-lead-agent")?.kind, "leader");
});

test("a host switch clears snapshots and cannot resurrect a former stream on returning to the same host", () => {
  const first = { hostId: "host", generation: 0, records: [team("one")] };
  const offline = resetTeamSidebarHost(first, null);
  const back = resetTeamSidebarHost(offline, "host");
  assert.deepEqual(back.records, []);
  assert.equal(applyTeamSidebarSnapshot(back, 0, first.records), back);
  const fresh = applyTeamSidebarSnapshot(back, back.generation, [team("two"), team("remote", "other")]);
  assert.deepEqual(fresh.records.map(t => t.id), ["two"]);
});

test("project team rows include drafts, group independent roots and retain genuine parentage", () => {
  const first = { ...team("one"), members: [member("different")] };
  const second = team("two");
  const draft = createTeamDraft({ id: "draft", hostId: "host", projectId: "project", workspaceId: null, composition, createdAt: now });
  const remote = { ...team("remote", "other"), members: [member("different")] };
  const otherProject = { ...team("else"), projectId: "another" };
  const view = indexTeamViews([first, second, draft, remote, otherProject]);
  const agent = (key: string, children: readonly TreeNode[] = []): TreeNode => ({ kind: "agent", key, ownsWorkspace: false, children });
  const worktreeMember = agent("worktree-member", [agent("ordinary-delegated-child")]);
  const leadRoot = agent("lead-one", [worktreeMember]);
  const secondLead = agent("lead-two");
  const ordinary: TreeNode = { kind: "workspace", key: "shared-workspace", agentKey: "ordinary", sharedWorkspace: true, children: [] };
  const roots = [ordinary, leadRoot, secondLead];
  const agentRefs = new Map([
    ["ordinary", { hostId: "host", id: "ordinary-agent" }],
    ["lead-one", { hostId: "host", id: "one-lead-agent" }],
    ["lead-two", { hostId: "host", id: "two-lead-agent" }],
    ["worktree-member", { hostId: "host", id: "different-agent" }],
  ]);
  const result = partitionProjectTeams({ hostId: "host", id: "project" }, roots, view, agentRefs, new Map());
  assert.deepEqual(result.roots, [ordinary], "the shared workspace continues to represent the ordinary session");
  assert.deepEqual(result.teams.map(group => group.team.id), ["one", "two", "draft"]);
  assert.deepEqual(result.teams.map(group => group.roots), [[leadRoot], [secondLead], []]);
  assert.equal(result.teams[0].roots[0], leadRoot, "never reconstruct parentage for destructive session actions");
  assert.deepEqual([...projectTeamNodeKeys(result.teams)], ["lead-one", "worktree-member", "ordinary-delegated-child", "lead-two"]);
  assert.notEqual(projectTeamRowKey(first), projectTeamRowKey({ ...first, hostId: "other" }));
});

test("only a dedicated empty workspace is claimed; legacy empty workspaces remain independent", () => {
  const owned = { ...team("owned"), workspaceId: "owned-ws", workspaceOwnership: "dedicated" as const };
  const legacy = { ...team("legacy"), workspaceId: "legacy-ws" };
  const empty = (key: string): TreeNode => ({ kind: "workspace", key, agentKey: null, children: [] });
  const a = empty("owned"), b = empty("legacy");
  const workspaceRefs = new Map([
    ["owned", { hostId: "host", id: "owned-ws" }],
    ["legacy", { hostId: "host", id: "legacy-ws" }],
  ]);
  const partition = partitionProjectTeams({ hostId: "host", id: "project" }, [a, b], indexTeamViews([owned, legacy]), new Map(), workspaceRefs);
  assert.deepEqual(partition.roots, [b]);
  assert.deepEqual(partition.teams.map(group => group.roots), [[a], []]);
});

test("a team member with a missing parent appears only once as its own team root", () => {
  const first = { ...team("one"), members: [member("different")] };
  const lead: TreeNode = { kind: "workspace", key: "ws", agentKey: "lead", children: [] };
  const adopted: TreeNode = { kind: "workspace", key: "worktree", agentKey: "member", children: [] };
  const agentRefs = new Map([["lead", { hostId: "host", id: "one-lead-agent" }], ["member", { hostId: "host", id: "different-agent" }]]);
  const result = partitionProjectTeams({ hostId: "host", id: "project" }, [lead, adopted], indexTeamViews([first]), agentRefs, new Map());
  assert.equal(result.roots.length, 0);
  assert.deepEqual(result.teams[0].roots, [lead, adopted]);
});

test("directory categories retain legacy records while project navigation excludes configuration and ended teams", () => {
  const current = { ...team("current"), planner: session("planner", "workspace") };
  const draft = { ...createTeamDraft({ id: "draft", hostId: "host", projectId: "project", workspaceId: "workspace", composition, createdAt: now }), planner: session("draft-planner", "workspace") };
  const pending = { ...team("pending"), status: "completion-pending" as const };
  const ended = { ...team("ended"), status: "closed" as const };
  const remote = team("remote", "other");
  const records = [current, draft, pending, ended, remote];
  assert.deepEqual(records.map(teamListCategory), ["operating", "configuring", "completion-pending", "ended", "operating"]);
  assert.equal(teamClosedAt(current), null);
  assert.equal(teamClosedAt(ended), now);
  assert.equal(teamClosedAt({ ...ended, closedAt: "2026-12-10T00:00:00.000Z" }), "2026-12-10T00:00:00.000Z");
  const sidebar = indexSidebarTeamViews(records);
  assert.deepEqual(sidebar.inProject("host", "project").map(t => t.id), ["current", "pending"]);
  assert.equal(sidebar.byAgent("host", "planner-agent"), undefined);
  assert.equal(sidebar.byAgent("host", "draft-planner-agent"), undefined);
  assert.equal(sidebar.byAgent("host", "ended-lead-agent"), undefined);
  assert.equal(sidebar.byAgent("host", "remote-lead-agent"), undefined);
  assert.equal(sidebar.byAgent("other", "remote-lead-agent")?.team.id, "remote");
});


test("completion report keeps its record but remains operating while sessions are active", () => {
  const pending: TeamRecord = { ...team("reported"), status: "completion-pending", completionReport: "Complete" };
  assert.equal(teamDisplayState(pending), "completion-pending");
  const running = { ...pending, leader: session("lead", "workspace", "running") };
  assert.equal(teamDisplayState(running), "running");
  assert.equal(teamListCategory(running), "operating");
  const blocked = { ...running, members: [member("one", "blocked")] };
  assert.equal(teamDisplayState(blocked), "blocked");
  assert.equal(teamListCategory(blocked), "operating");
  assert.equal(teamDisplayState({ ...pending, members: [member("one", "idle")] }), "completion-pending");
});
