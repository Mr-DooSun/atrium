// Requirement 5: no fixed reviewer/backend/frontend/QA/verification template in the planner or
// lead instructions; the team and any sub-delegation are sized to the work.
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadClient } from "./helpers/client-sandbox.ts";
import { composition, gpt, pb1, plannerFixture, role, saved } from "./helpers/team-planner.ts";

const { buildProposalRetryPrompt, buildRefinementPrompt } = loadClient<typeof import("../client/team/refinement.tsx")>("client/team/refinement.tsx");

test("planner and lead instructions size the team to the work instead of a fixed template", async t => {
  const f = await plannerFixture(t, composition());
  const planner = f.planner.planner!.launchPrompt!;
  assert.doesNotMatch(planner, /identify implementation ownership and independent verification/);
  assert.match(planner, /There is no fixed template/);
  assert.match(planner, /a small, focused change may need a single role/);
  assert.match(planner, /Grant canDelegate to a role whose share may be large enough to need separate team members/);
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
