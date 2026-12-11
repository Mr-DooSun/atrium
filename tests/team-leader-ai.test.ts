// Requirement 3: the lead AI is never the planner's own settings carried over. The planner must
// propose a lead suited to the goal (leaderAi), and models are chosen on merit, not by default.
// A lead the user picked stays.
import assert from "node:assert/strict";
import { test } from "node:test";
import { registerTeamAgentTools } from "../server/team/tools.ts";
import { plannerCatalog, projectProviderCatalog } from "../server/team/provider-catalog.ts";
import * as form from "../client/team/form.ts";
import type { AgentToolDefinition } from "@getpaseo/plugin/server";
import { claudeProfile, codexProfile, composition, gpt, pb1, plannerFixture, role, saved } from "./helpers/team-planner.ts";

test("a first proposal without leaderAi is refused while the lead slot holds the planner's settings", async t => {
  const f = await plannerFixture(t, composition({ plannerAi: gpt, leaderAi: gpt }));
  const roles = [role("fix", pb1), role("check", gpt)];
  assert.deepEqual(await f.operations.propose(f.actor, { leaderInstructions: "Lead.", roles }),
    { status: "error", code: "leader-ai-required" });
  const proposed = saved(await f.operations.propose(f.actor, { leaderInstructions: "Lead.", roles, leaderAi: pb1 }));
  assert.deepEqual(proposed.composition.leaderAi, pb1);
  assert.equal(proposed.composition.leaderAiSource, "planner");
  assert.deepEqual(proposed.composition.plannerAi, gpt, "the planner's own selection is unchanged");
  // Once chosen, later revisions may omit leaderAi and keep the chosen lead.
  const revised = saved(await f.operations.propose(f.actor, { leaderInstructions: "Lead again.", roles: proposed.composition.roles }));
  assert.deepEqual(revised.composition.leaderAi, pb1);
});

test("a lead the user picked is kept when the planner does not ask to change it", async t => {
  const f = await plannerFixture(t, composition({ plannerAi: gpt, leaderAi: pb1, leaderAiSource: "user" }));
  assert.match(f.planner.planner!.launchPrompt!, /chosen by the user/);
  const proposed = saved(await f.operations.propose(f.actor, { leaderInstructions: "Lead.", roles: [role("fix", gpt)] }));
  assert.deepEqual(proposed.composition.leaderAi, pb1);
  assert.equal(proposed.composition.leaderAiSource, "user");
});

test("team_roster hides an unchosen lead instead of showing the planner's settings as the lead", async t => {
  const f = await plannerFixture(t, composition({ plannerAi: gpt, leaderAi: gpt }));
  let hook: ((input: { request: Record<string, unknown> }, context: unknown) => Promise<{ tools: AgentToolDefinition[] } | undefined>) | undefined;
  registerTeamAgentTools({ addHook: (name: string, handler: typeof hook) => { if (name === "agent.open.before") hook = handler; return () => {}; } } as never,
    async () => ({ store: f.store, operations: f.operations }));
  const metadata = { "atrium.team.session": { version: 1, hostId: "test-host", teamId: "team", projectId: "project", sessionId: f.actor.sessionId, kind: "planner" } };
  const opened = await hook!({ request: { purpose: "run", agentId: f.actor.agentId, workspaceId: "workspace", metadata, tools: [] } }, {});
  const roster = opened!.tools.find(tool => tool.name === "team_roster")!;
  const result = await roster.execute({}, { agent: { id: f.actor.agentId, workspaceId: "workspace", metadata }, signal: new AbortController().signal } as never);
  const content = (result.structuredContent as { result: Record<string, unknown> }).result;
  assert.equal(content.leaderAi, null);
  assert.equal(content.leaderAiSource, "inherited");
  assert.equal("plannerAi" in content, false);
});

test("the planner chooses models on merit: no default marker and no null-model instruction", async t => {
  const groups = plannerCatalog(projectProviderCatalog([claudeProfile("claude-pb1"), codexProfile()]));
  for (const group of groups) for (const model of group.models) assert.equal("isDefault" in model, false, model.id);
  const f = await plannerFixture(t, composition());
  const prompt = f.planner.planner!.launchPrompt!;
  assert.match(prompt, /Always set modelId and thinkingOptionId explicitly/);
  assert.match(prompt, /never pick a model because it is listed first or is a default/);
  assert.match(prompt, /you must supply leaderAi/);
  assert.doesNotMatch(prompt, /Null thinking means/);
});

test("client: an inherited lead appears unchosen in the editor and blocks approval until chosen", () => {
  const inherited = composition({ plannerAi: gpt, leaderAi: gpt });
  const edited = form.editTeamForm(inherited);
  assert.equal(edited.leaderAi, null);
  assert.equal(form.isLeaderChosen(form.buildTeamComposition(edited)!), false);
  // Saving the untouched editor round-trips to the same stored composition.
  assert.deepEqual(form.buildTeamComposition(edited), inherited);
  assert.equal(form.isLeaderChosen(form.buildTeamComposition({ ...edited, leaderAi: pb1, leaderAiSource: "user" })!), true);
  assert.deepEqual(form.editTeamForm(composition({ leaderAi: pb1, leaderAiSource: "planner" })).leaderAi, pb1);
});
