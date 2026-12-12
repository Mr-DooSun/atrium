// How a role may split its own work (shared/team/model.ts roleSubwork) and the roster helpers the
// proposal review uses to show it (client/team/proposal-logic.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_TEAM_LIMITS, TeamRoleSchema, roleSubwork, withRoleSubwork, withoutDefaultStaffing, type TeamComposition } from "../shared/team/model.ts";
import { limitsSummary, profilesToName, splitRoleName } from "../client/team/proposal-logic.ts";

const ai = { providerId: "example-profile", modelId: "m", thinkingOptionId: null, modeId: null };

test("roles saved before app subagents existed may use them; only solo is written", () => {
  const legacy = TeamRoleSchema.parse({ id: "r", name: "R", instructions: "", ai, permissions: { canDelegate: false, canCreateWorktree: true } });
  assert.equal(roleSubwork(legacy.permissions), "app");
  assert.equal(roleSubwork({ ...legacy.permissions, canDelegate: true }), "team");
  assert.equal(roleSubwork({ ...legacy.permissions, appSubagents: false }), "solo");
  // canDelegate wins: team helpers include the app's own subagents.
  assert.equal(roleSubwork({ canDelegate: true, canCreateWorktree: false, appSubagents: false }), "team");
});

test("choosing a level keeps the worktree permission and writes appSubagents only for solo", () => {
  const base = { canDelegate: false, canCreateWorktree: true };
  assert.deepEqual(withRoleSubwork(base, "solo"), { canDelegate: false, canCreateWorktree: true, appSubagents: false });
  assert.deepEqual(withRoleSubwork({ ...base, appSubagents: false }, "app"), { canDelegate: false, canCreateWorktree: true });
  assert.deepEqual(withRoleSubwork({ ...base, appSubagents: false }, "team"), { canDelegate: true, canCreateWorktree: true });
});

test("saving drops appSubagents: true so older plugins can still read the file", () => {
  const composition = {
    name: "T", goal: "G", plannerAi: ai, leaderAi: ai, leaderInstructions: "", limits: { ...DEFAULT_TEAM_LIMITS },
    roles: [
      { id: "a", name: "A", instructions: "", ai, permissions: { canDelegate: false, canCreateWorktree: false, appSubagents: true } },
      { id: "b", name: "B", instructions: "", ai, permissions: { canDelegate: false, canCreateWorktree: false, appSubagents: false }, staffing: "single" as const },
      { id: "c", name: "C", instructions: "", ai, permissions: { canDelegate: false, canCreateWorktree: false }, staffing: "pool" as const },
    ],
  } satisfies TeamComposition;
  const roles = withoutDefaultStaffing(composition).roles;
  assert.deepEqual(roles.map(role => role.permissions), [
    { canDelegate: false, canCreateWorktree: false },
    { canDelegate: false, canCreateWorktree: false, appSubagents: false },
    { canDelegate: false, canCreateWorktree: false },
  ]);
  assert.deepEqual(roles.map(role => "staffing" in role ? role.staffing : "-"), ["-", "single", "-"]);
});

test("a trailing parenthesis in a role name becomes its note", () => {
  assert.deepEqual(splitRoleName("팀원 A: 목록 소개 다듬기 (docs(listing) PR)"), { title: "팀원 A: 목록 소개 다듬기", note: "docs(listing) PR" });
  assert.deepEqual(splitRoleName("PR review (no code changes)"), { title: "PR review", note: "no code changes" });
  assert.deepEqual(splitRoleName("Reviewer（独立）"), { title: "Reviewer", note: "独立" });
  assert.deepEqual(splitRoleName("Reviewer"), { title: "Reviewer", note: null });
  assert.deepEqual(splitRoleName("(only a note)"), { title: "(only a note)", note: null });
  assert.deepEqual(splitRoleName("Broken )"), { title: "Broken )", note: null });
  assert.deepEqual(splitRoleName("fn(x) call"), { title: "fn(x) call", note: null });
});

test("profiles are named only where a family has more than one", () => {
  const family = (id: string) => id.startsWith("claude") ? "claude" : id;
  assert.deepEqual([...profilesToName(["claude-a", "claude-a", "codex"], family)], []);
  assert.deepEqual([...profilesToName(["claude-a", "claude-b", "codex"], family)].sort(), ["claude-a", "claude-b"]);
});

test("the collapsed limits row reads blank or null as unlimited", () => {
  const words = { concurrent: (n: string) => `C${n}`, total: (n: string) => `T${n}`, depth: (n: string) => `D${n}`, unlimited: "∞" };
  assert.equal(limitsSummary({ concurrentMembers: 5, totalMembers: null, delegationDepth: " " }, words), "C5 · T∞ · D∞");
  assert.equal(limitsSummary({ concurrentMembers: "7", totalMembers: 20, delegationDepth: 3 }, words), "C7 · T20 · D3");
});
