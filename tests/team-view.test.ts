import assert from "node:assert/strict";
import test from "node:test";
import { createTeamDraft } from "../shared/team/lifecycle";
import { type TeamComposition, type TeamMember, type TeamRecord, type TeamSession } from "../shared/team/model";
import { applyTeamSidebarSnapshot, indexTeamViews, resetTeamSidebarHost, teamDisplayState, waitingRoles } from "../shared/team/view";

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
  assert.equal(teamDisplayState({ ...value, members: [member("one", "failed")] }), "error");
  assert.equal(teamDisplayState({ ...value, members: [member("one", "running")] }), "running");
  assert.equal(teamDisplayState({ ...value, status: "completion-pending" }), "completion-pending");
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
