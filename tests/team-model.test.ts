import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AiSelectionSchema, DEFAULT_TEAM_LIMITS, TeamCollectionSchema, TeamCompositionSchema, TeamMemberSchema,
  TeamRecordSchema, TeamWorktreeSchema, evaluateMemberCreation, evaluateMemberRun, memberDepth,
  teamKey, teamMemberCounts, teamsInWorkspace,
  type AiSelection, type TeamMember, type TeamRecord,
} from "../shared/team/model.ts";
import { canTransitionTeam, cloneTeamDraft, createTeamDraft, transitionTeam } from "../shared/team/lifecycle.ts";

const now = "2026-12-09T00:00:00.000Z";
const later = "2026-12-09T00:01:00.000Z";
const ai: AiSelection = {
  providerId: "claude-custom-profile", modelId: "example-model", thinkingOptionId: "high", modeId: "default",
};
function draft(id = "team-a", hostId = "host-a"): TeamRecord {
  return createTeamDraft({
    id, hostId, projectId: "shared-project", workspaceId: "original-workspace", createdAt: now,
    composition: {
      name: "same-name", goal: "Implement a local application feature", plannerAi: ai, leaderAi: ai,
      leaderInstructions: "", limits: { ...DEFAULT_TEAM_LIMITS },
      roles: [{
        id: "developer", name: "Developer", ai, instructions: "",
        permissions: { canDelegate: true, canCreateWorktree: true },
      }, {
        id: "reviewer", name: "Reviewer", ai, instructions: "",
        permissions: { canDelegate: false, canCreateWorktree: false },
      }],
    },
  });
}

function active(id = "team-a"): TeamRecord {
  const team = transitionTeam(draft(id), "starting", later);
  return transitionTeam({
    ...team, leader: {
      id: "leader", agentId: `agent-${id}`, workspaceId: team.workspaceId, status: "idle", ai, createdAt: now,
    },
  }, "active", later);
}

function member(id: string, options: Partial<TeamMember> = {}): TeamMember {
  return {
    id, agentId: `agent-${id}`, workspaceId: "other-workspace", status: "idle", createdAt: now,
    ai, roleId: "developer", parentMemberId: null, task: "Implement component", ...options,
  };
}

test("IDs isolate same-name teams in the same workspace; names and cross-host IDs are not identity", () => {
  const a = active();
  const b = active("team-b");
  const otherHost = draft("team-a", "host-b");
  assert.deepEqual(teamsInWorkspace([a, b, otherHost], "host-a", "original-workspace"), [a, b]);
  assert.notEqual(teamKey(a.hostId, a.id), teamKey(otherHost.hostId, otherHost.id));
  assert.equal(TeamCollectionSchema.safeParse({ version: 1, hostId: "host-a", teams: [a, b] }).success, true);
  assert.equal(TeamCollectionSchema.safeParse({ version: 1, hostId: "host-a", teams: [a, a] }).success, false);
  assert.equal(TeamCollectionSchema.safeParse({ version: 1, hostId: "host-a", teams: [otherHost] }).success, false);
  assert.equal(TeamCollectionSchema.safeParse({ version: 2, hostId: "host-a", teams: [] }).success, false);
});

test("role instances may repeat while role IDs, member IDs, and actual agent IDs must be unique", () => {
  const team = active();
  team.members = [member("one"), member("two", { parentMemberId: "one" })];
  assert.equal(TeamRecordSchema.safeParse(team).success, true);
  assert.equal(TeamRecordSchema.safeParse({ ...team, members: [member("one"), member("one")] }).success, false);
  assert.equal(TeamRecordSchema.safeParse({
    ...team, members: [member("one"), member("two", { agentId: team.leader!.agentId })],
  }).success, false);
  const other = active("team-b");
  other.members = [member("one")];
  assert.equal(TeamCollectionSchema.safeParse({ hostId: "host-a", version: 1, teams: [team, other] }).success, false);
  assert.equal(TeamCompositionSchema.safeParse({
    ...team.composition, roles: [...team.composition.roles, team.composition.roles[0]],
  }).success, false);
});

test("logical parent chain is distinct from actual workspace locations, and rejects missing/cross-team parents or cycles", () => {
  const team = active();
  team.members = [
    member("one"),
    member("two", { parentMemberId: "one", workspaceId: "third-workspace" }),
    member("three", { parentMemberId: "two" }),
  ];
  const byId = new Map(team.members.map((m) => [m.id, m]));
  assert.equal(memberDepth(byId, null), 0);
  assert.equal(memberDepth(byId, "three"), 3);
  assert.equal(TeamRecordSchema.safeParse(team).success, true);
  assert.equal(memberDepth(byId, "outside"), null);
  assert.equal(TeamRecordSchema.safeParse({
    ...team, members: [member("one", { parentMemberId: "another-team-member" })],
  }).success, false);
  assert.equal(TeamRecordSchema.safeParse({
    ...team, members: [member("one", { parentMemberId: "two" }), member("two", { parentMemberId: "one" })],
  }).success, false);
  assert.equal(TeamRecordSchema.safeParse({
    ...team, members: [member("one", { parentMemberId: "one" })],
  }).success, false);
});

test("inputs validate version, selection IDs, unknown role, and explicit unlimited values through JSON", () => {
  const team = draft();
  assert.equal(AiSelectionSchema.safeParse({ ...ai, credential: "dummy-should-not-be-accepted" }).success, false);
  assert.equal(AiSelectionSchema.safeParse({ ...ai, providerId: "claude/model" }).success, false);
  assert.equal(TeamRecordSchema.safeParse({ ...team, id: "../bad-path" }).success, false);
  assert.equal(TeamRecordSchema.safeParse({ ...team, composition: { ...team.composition, goal: "  " } }).success, false);
  const operating = active();
  assert.equal(TeamRecordSchema.safeParse({ ...operating, members: [member("one", { roleId: "unapproved" })] }).success, false);
  assert.equal(TeamMemberSchema.safeParse(member("one", { agentId: null })).success, false);
  assert.equal(TeamMemberSchema.safeParse(member("one", { workspaceId: null })).success, false);
  assert.equal(TeamMemberSchema.safeParse(member("one", { status: "queued" })).success, false);
  assert.equal(TeamMemberSchema.safeParse(member("one", { status: "creating", agentId: null, workspaceId: null })).success, true);
  const limits = { concurrentMembers: null, totalMembers: null, delegationDepth: null };
  const unbounded = TeamCompositionSchema.parse({ ...team.composition, limits });
  assert.deepEqual(JSON.parse(JSON.stringify(unbounded)).limits, limits);
  for (const invalid of [-1, 1.5, Infinity, Number.NaN]) {
    assert.equal(TeamCompositionSchema.safeParse({
      ...team.composition, limits: { ...DEFAULT_TEAM_LIMITS, concurrentMembers: invalid },
    }).success, false);
  }
});

test("default limits are 5 concurrent, 20 lifetime creations and 3 levels, each independently configurable", () => {
  assert.deepEqual(DEFAULT_TEAM_LIMITS, { concurrentMembers: 5, totalMembers: 20, delegationDepth: 3 });
  const team = active();
  const request = { roleId: "developer", parentMemberId: null };
  team.members = Array.from({ length: 5 }, (_, i) => member(`member-${i}`, { status: "running" }));
  assert.deepEqual(evaluateMemberCreation(team, request), { allowed: false, reason: "concurrent-limit" });
  team.members = Array.from({ length: 20 }, (_, i) => member(`member-${i}`, { status: "archived" }));
  assert.deepEqual(evaluateMemberCreation(team, request), { allowed: false, reason: "total-limit" });
  team.members = [member("one"), member("two", { parentMemberId: "one" }), member("three", { parentMemberId: "two" })];
  assert.deepEqual(evaluateMemberCreation(team, { ...request, parentMemberId: "three" }), { allowed: false, reason: "depth-limit" });
  team.composition.limits = { concurrentMembers: 0, totalMembers: null, delegationDepth: null };
  assert.deepEqual(evaluateMemberCreation(team, request), { allowed: false, reason: "concurrent-limit" });
  team.composition.limits = { concurrentMembers: null, totalMembers: 0, delegationDepth: null };
  assert.deepEqual(evaluateMemberCreation(team, request), { allowed: false, reason: "total-limit" });
  team.composition.limits = { concurrentMembers: null, totalMembers: null, delegationDepth: null };
  assert.deepEqual(evaluateMemberCreation(team, { ...request, parentMemberId: "three" }), { allowed: true, depth: 4 });
});

test("capacity uses a team-wide reservation counter and retains uncertain creations until reconciled", () => {
  const team = active();
  team.members = [
    member("queued", { status: "queued", agentId: null }),
    member("cancelled", { status: "cancelled", agentId: null }),
    member("creating", { status: "creating", agentId: null }),
    member("uncertain", { status: "creation-failed", agentId: null }),
    member("running", { status: "running" }),
    member("blocked", { status: "blocked" }),
    member("missing", { status: "missing" }),
    member("idle", { status: "idle" }),
    member("failed", { status: "failed" }),
    member("archived", { status: "archived" }),
  ];
  team.planner = { ...team.leader!, id: "planner", agentId: "agent-planner", status: "running" };
  team.leader = { ...team.leader!, status: "running" };
  assert.deepEqual(teamMemberCounts(team), { concurrent: 5, total: 8 });
  assert.deepEqual(evaluateMemberCreation(team, { roleId: "developer", parentMemberId: "idle" }), {
    allowed: false, reason: "concurrent-limit",
  });
  assert.deepEqual(evaluateMemberRun(team, "idle"), { allowed: false, reason: "concurrent-limit" });
  assert.deepEqual(evaluateMemberRun(team, "running"), { allowed: true });
  team.composition.limits.concurrentMembers = 6;
  team.composition.limits.totalMembers = 8;
  assert.deepEqual(evaluateMemberRun(team, "idle"), { allowed: true }, "resume does not increase creation count");
});

test("new child creation requires a same-team parent with approved delegation and worktree rights", () => {
  const team = active();
  team.members = [member("reviewer-one", { roleId: "reviewer" }), member("developer-one")];
  const request = { roleId: "reviewer", parentMemberId: "developer-one", requiresNewWorktree: true };
  assert.deepEqual(evaluateMemberCreation(team, request), { allowed: true, depth: 2 });
  assert.deepEqual(evaluateMemberCreation(team, { ...request, roleId: "other" }), { allowed: false, reason: "unknown-role" });
  assert.deepEqual(evaluateMemberCreation(team, { ...request, parentMemberId: "foreign" }), { allowed: false, reason: "parent-unavailable" });
  assert.deepEqual(evaluateMemberCreation(team, { ...request, parentMemberId: "reviewer-one" }), { allowed: false, reason: "delegation-denied" });
  team.composition.roles[0].permissions.canCreateWorktree = false;
  assert.deepEqual(evaluateMemberCreation(team, request), { allowed: false, reason: "worktree-denied" });
  assert.deepEqual(evaluateMemberCreation(team, { ...request, requiresNewWorktree: false }), { allowed: true, depth: 2 });
  team.members[1].status = "archived";
  assert.deepEqual(evaluateMemberCreation(team, { ...request, requiresNewWorktree: false }), { allowed: false, reason: "parent-unavailable" });
});

test("worktree ownership records are single-team and existing workspace sharing is allowed without ownership", () => {
  const team = active();
  team.members = [member("one"), member("two")];
  const worktree = {
    id: "worktree-one", workspaceId: "other-workspace", path: "/example/worktree", branch: "feat/example", baseRef: "main",
    status: "created" as const,
  };
  team.worktrees = [worktree];
  assert.equal(TeamRecordSchema.safeParse(team).success, true);
  assert.equal(TeamWorktreeSchema.safeParse({ ...worktree, path: null }).success, false);
  const otherTeam = active("team-b");
  otherTeam.members = [member("three")]; // using another team's real workspace does not transfer ownership
  assert.equal(TeamCollectionSchema.safeParse({ hostId: "host-a", version: 1, teams: [team, otherTeam] }).success, true);
  otherTeam.worktrees = [{ ...worktree, id: "other-worktree-id" }];
  assert.equal(TeamCollectionSchema.safeParse({ hostId: "host-a", version: 1, teams: [team, otherTeam] }).success, false);
  otherTeam.worktrees = [{ ...worktree, id: "other-worktree-id", workspaceId: "another-workspace" }];
  assert.equal(TeamCollectionSchema.safeParse({ hostId: "host-a", version: 1, teams: [team, otherTeam] }).success, false);
});

test("team transitions are explicit; approval starts a leader, idle doesn't complete and completion requires a report", () => {
  const d = draft();
  assert.throws(() => transitionTeam(d, "active", later), /invalid-team-transition/);
  const starting = transitionTeam(d, "starting", later);
  assert.equal(starting.status, "starting");
  assert.equal(starting.revision, 1);
  assert.throws(() => transitionTeam(starting, "active", later));
  const team = active();
  assert.equal(team.status, "active");
  assert.equal(team.leader?.status, "idle");
  assert.equal(canTransitionTeam("active", "closed"), false);
  assert.equal(transitionTeam(team, "paused", later).status, "paused");
  assert.throws(() => transitionTeam(team, "completion-pending", later));
  const reported = transitionTeam(team, "completion-pending", later, "Implementation and tests complete");
  assert.equal(reported.completionReport, "Implementation and tests complete");
  const resumed = transitionTeam(reported, "active", later);
  assert.equal(resumed.status, "active");
  assert.equal(resumed.completionReport, null);
  assert.equal(transitionTeam(reported, "paused", later).completionReport, null);
  const closing = transitionTeam(reported, "closing", later);
  assert.throws(() => transitionTeam(closing, "closed", later));
  const closed = transitionTeam({ ...closing, leader: { ...closing.leader!, status: "archived" } }, "closed", later);
  assert.equal(closed.status, "closed");
  assert.equal(closed.closedAt, later);
  assert.equal(canTransitionTeam("closed", "active"), false);
  assert.equal(transitionTeam(d, "cancelled", later).status, "cancelled");
  assert.equal(transitionTeam(d, "cancelled", later).closedAt, later);
  assert.deepEqual(evaluateMemberCreation(reported, { roleId: "developer", parentMemberId: null }), {
    allowed: false, reason: "team-not-active",
  });
});

test("cloning a prior team retains configuration only and starts independent counters", () => {
  const source = active();
  source.members = [member("one", { status: "archived" })];
  const clone = cloneTeamDraft(source, { id: "new-team", projectId: "another-project", createdAt: later });
  assert.equal(clone.status, "draft");
  assert.equal(clone.leader, null);
  assert.equal(clone.planner, null);
  assert.equal(clone.members.length, 0);
  assert.equal(clone.revision, 0);
  assert.deepEqual(clone.composition, source.composition);
  assert.notStrictEqual(clone.composition.roles, source.composition.roles);
  assert.throws(() => cloneTeamDraft(source, {
    id: source.id, projectId: source.projectId, createdAt: now,
  }));
});


test("terminal transitions preserve cancelled records only once failed creations are reconciled as absent", () => {
  const failedSession = {
    id: "reservation", ai, createdAt: now, agentId: null, workspaceId: null, status: "creation-failed" as const,
  };
  const drafting = { ...draft(), planner: failedSession };
  assert.throws(() => transitionTeam(drafting, "cancelled", later));
  const cancelled = transitionTeam({
    ...drafting, planner: { ...failedSession, status: "cancelled" },
  }, "cancelled", later);
  assert.equal(cancelled.planner?.status, "cancelled");
  assert.equal(TeamRecordSchema.safeParse({
    ...cancelled, planner: { ...cancelled.planner!, agentId: "actual-agent" },
  }).success, false);

  const starting = {
    ...transitionTeam(draft(), "starting", later), leader: failedSession,
    worktrees: [{
      id: "reserved-worktree", workspaceId: null, path: null,
      branch: "feat/example", baseRef: "main", status: "creation-failed" as const,
    }],
  };
  const closing = transitionTeam(starting, "closing", later);
  assert.throws(() => transitionTeam(closing, "closed", later));
  const closed = transitionTeam({
    ...closing, leader: { ...failedSession, status: "cancelled" },
    worktrees: [{ ...closing.worktrees[0], status: "cancelled" }],
  }, "closed", later);
  assert.equal(closed.leader?.status, "cancelled");
  assert.equal(closed.worktrees[0].status, "cancelled");
  assert.equal(TeamWorktreeSchema.safeParse({
    ...closed.worktrees[0], path: "/example/actual-worktree",
  }).success, false);
});

test("primary cleanup evidence is optional for legacy records and scoped to a terminal dedicated workspace", () => {
  const current = active("primary");
  const evidence = { workspaceId: "original-workspace", path: "/tmp/team-worktree", branch: "atrium-team/example", status: "deleted" as const };
  assert.equal(TeamRecordSchema.safeParse({ ...current, workspaceOwnership: "dedicated", primaryWorktreeCleanup: evidence }).success, false);
  assert.equal(TeamRecordSchema.safeParse({ ...current, closedAt: later }).success, false);
  const closed = { ...current, workspaceOwnership: "dedicated", status: "closed", leader: { ...current.leader!, status: "archived" }, closedAt: later };
  assert.equal(TeamRecordSchema.safeParse(closed).success, true);
  assert.equal(TeamRecordSchema.safeParse({ ...closed, primaryWorktreeCleanup: evidence }).success, true);
  assert.equal(TeamRecordSchema.safeParse({ ...closed, primaryWorktreeCleanup: { ...evidence, status: "cleaning" } }).success, true);
  const copied = cloneTeamDraft(TeamRecordSchema.parse({ ...closed, primaryWorktreeCleanup: evidence }), { id: "copy-primary", projectId: "another-project", createdAt: later });
  assert.equal(copied.primaryWorktreeCleanup, undefined);
  assert.equal(copied.closedAt, undefined);
  assert.equal(copied.workspaceId, null);
  assert.equal(TeamRecordSchema.safeParse({ ...closed, primaryWorktreeCleanup: { ...evidence, workspaceId: "foreign" } }).success, false);
});
