// Requirement 5: no fixed reviewer/backend/frontend/QA/verification template in the planner or
// lead instructions; the team and any sub-delegation are sized to the work.
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadClient } from "./helpers/client-sandbox.ts";
import { NEW_ROLE_PERMISSIONS, proposedPermissions, roleSubwork, type TeamRole } from "../shared/team/model.ts";
import { registerTeamAgentTools } from "../server/team/tools.ts";
import { composition, gpt, hostId, teamId, pb1, plannerFixture, role, saved } from "./helpers/team-planner.ts";

const { buildProposalRetryPrompt, buildRefinementPrompt } = loadClient<typeof import("../client/team/refinement.tsx")>("client/team/refinement.tsx");

test("planner and lead instructions size the team to the work instead of a fixed template", async t => {
  const f = await plannerFixture(t, composition());
  const planner = f.planner.planner!.launchPrompt!;
  assert.doesNotMatch(planner, /identify implementation ownership and independent verification/);
  assert.match(planner, /There is no fixed template/);
  assert.match(planner, /a small, focused change may need a single role/);
  assert.match(planner, /leave permissions out for a new role unless there is a specific reason: it is then saved with canDelegate true/);
  assert.match(planner, /Lower a role only for a reason in the work itself, and give that reason in your summary/);
  assert.match(planner, /canCreateWorktree is separate and off by default/);
  // A pool role can run as several sessions, so role names describe the work, not a numbered person.
  assert.match(planner, /Name each role after the work it does/);
  assert.match(planner, /not as a person or a numbered member such as "Member C"/);
  assert.match(buildProposalRetryPrompt(), /one is fine for a small change/);
  assert.match(buildRefinementPrompt("Add a role"), /there is no fixed role template/);

  // A single-role team is a valid proposal (with a lead from the other family).
  const proposed = saved(await f.operations.propose(f.actor, { leaderInstructions: "Do it.", leaderAi: gpt, roles: [role("fix", pb1)] }));
  assert.equal(proposed.composition.roles.length, 1);
  const started = saved(await f.operations.approve("team", proposed.revision));
  const lead = f.launched.find(request => request.kind === "leader")!;
  assert.equal(started.status, "active");
  assert.match(lead.prompt!, /Delegate in proportion to the work/);
  assert.match(lead.prompt!, /no required sequence of reviewer, backend, frontend, QA or verification steps/);
});

test("a new proposed role without staffing is one member; a role sent back without staffing keeps its own", async t => {
  const f = await plannerFixture(t, composition());
  const first = saved(await f.operations.propose(f.actor, { leaderInstructions: "Do it.", leaderAi: gpt,
    roles: [role("fix", pb1), { ...role("check", gpt), staffing: "pool" }] }));
  const staffing = (team: typeof first) => team.composition.roles.map(({ id, staffing }) => [id, staffing ?? null]);
  // "pool" is never written, so the stored check role has no key and still reads as pool.
  assert.deepEqual(staffing(first), [["fix", "single"], ["check", null]]);
  // A revision that omits staffing changes neither role; a new role in it starts as single.
  const revised = saved(await f.operations.propose(f.actor, { leaderInstructions: "Do it.",
    roles: [...first.composition.roles.map(({ staffing: _, ...rest }) => rest), role("docs", pb1)] }));
  assert.deepEqual(staffing(revised), [["fix", "single"], ["check", null], ["docs", "single"]]);
  // An explicit choice still wins.
  const changed = saved(await f.operations.propose(f.actor, { leaderInstructions: "Do it.",
    roles: revised.composition.roles.map(r => r.id === "fix" ? { ...r, staffing: "pool" as const } : r) }));
  assert.deepEqual(staffing(changed), [["fix", null], ["check", null], ["docs", "single"]]);
});

test("proposed permissions: a new role may request members, a lower level is explicit, a stored role is kept", () => {
  assert.deepEqual(proposedPermissions(undefined, undefined, false), { canDelegate: true, canCreateWorktree: false });
  assert.deepEqual(proposedPermissions({ canCreateWorktree: true }, undefined, false), { canDelegate: true, canCreateWorktree: true });
  assert.equal(roleSubwork(proposedPermissions({ canDelegate: false }, undefined, false)), "app");
  // "Alone" needs only the one key; it rules out team members too.
  assert.deepEqual(proposedPermissions({ appSubagents: false }, undefined, false), { canDelegate: false, canCreateWorktree: false, appSubagents: false });
  const solo = { canDelegate: false, canCreateWorktree: true, appSubagents: false };
  assert.deepEqual(proposedPermissions({ ...NEW_ROLE_PERMISSIONS }, solo, false), solo);
  // A requested change touches only what was sent.
  assert.deepEqual(proposedPermissions({ canDelegate: true }, solo, true), { canDelegate: true, canCreateWorktree: true });
  assert.deepEqual(proposedPermissions({ appSubagents: true }, solo, true), { canDelegate: false, canCreateWorktree: true });
  assert.deepEqual(proposedPermissions({ appSubagents: false }, NEW_ROLE_PERMISSIONS, true), { canDelegate: false, canCreateWorktree: false, appSubagents: false });
  assert.deepEqual(proposedPermissions(undefined, solo, true), solo);
});

test("team_propose: permissions may be left out, and a level already in the draft survives planner revisions", async t => {
  const f = await plannerFixture(t, composition());
  const hooks = new Map<string, (payload: never, context: never) => Promise<unknown>>();
  t.after(registerTeamAgentTools({
    addHook(name: string, handler: (payload: never, context: never) => Promise<unknown>) { hooks.set(name, handler); return () => {}; },
  } as never, async () => ({ store: f.store, operations: f.operations })));
  const agent = { id: f.actor.agentId, workspaceId: "workspace",
    metadata: { "atrium.team.session": { version: 1, hostId, teamId, projectId: "project", sessionId: f.actor.sessionId, kind: "planner" } } };
  const opened = await hooks.get("agent.open.before")!({ request: { agentId: agent.id, workspaceId: agent.workspaceId, metadata: agent.metadata, purpose: "interactive", tools: [] } } as never, {} as never) as
    { tools: { name: string; input: { parse(value: unknown): unknown }; execute(input: unknown, context: unknown): Promise<{ structuredContent: { status: string; result: { keptPermissions?: string[] } } }> }[] };
  const tool = opened.tools.find(entry => entry.name === "team_propose")!;
  const propose = async (input: object) => {
    const answer = await tool.execute(tool.input.parse({ leaderInstructions: "Do it.", ...input }), { agent, signal: new AbortController().signal });
    assert.equal(answer.structuredContent.status, "saved", JSON.stringify(answer));
    return answer.structuredContent.result;
  };
  const levels = async () => (await f.read()).composition.roles.map((entry: TeamRole) => [entry.id, roleSubwork(entry.permissions), entry.permissions.canCreateWorktree]);
  const bare = (id: string, ai = pb1) => { const { permissions: _, ...rest } = role(id, ai); return rest; };

  assert.equal((await propose({ leaderAi: gpt, roles: [bare("build"), { ...bare("verify", gpt), permissions: { canDelegate: false } }, { ...bare("write"), permissions: { appSubagents: false } }] })).keptPermissions, undefined);
  assert.deepEqual(await levels(), [["build", "team", false], ["verify", "app", false], ["write", "solo", false]]);

  // The user lowers "build" on the review screen.
  let draft = await f.read();
  await f.store.saveDraft(teamId, draft.revision, { ...draft.composition,
    roles: draft.composition.roles.map((entry: TeamRole) => entry.id === "build" ? { ...entry, permissions: { canDelegate: false, canCreateWorktree: false, appSubagents: false } } : entry) });
  // A revision that raises every role, or leaves permissions out, changes none of the stored ones.
  const raised = { canDelegate: true, canCreateWorktree: true };
  const kept = await propose({ roles: [{ ...bare("build"), permissions: raised }, bare("verify", gpt), bare("write"), bare("docs")] });
  assert.deepEqual(kept.keptPermissions, ["build"]);
  assert.deepEqual(await levels(), [["build", "solo", false], ["verify", "app", false], ["write", "solo", false], ["docs", "team", false]]);
  // Asked for by the user: only the named role changes.
  const changed = await propose({ permissionChanges: ["build"], roles: [{ ...bare("build"), permissions: raised }, { ...bare("verify", gpt), permissions: raised }, bare("write"), bare("docs")] });
  assert.deepEqual(changed.keptPermissions, ["verify"]);
  assert.deepEqual(await levels(), [["build", "team", true], ["verify", "app", false], ["write", "solo", false], ["docs", "team", false]]);
});
