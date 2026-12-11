// Requirement 2: new leads and roles store bypassPermissions (Claude) / full-access (Codex)
// explicitly. A null mode would launch in the provider default, which asks before tool use and
// stalls the team. A mode the user chose is never replaced.
import assert from "node:assert/strict";
import { test } from "node:test";
import { teamDefaultModeId } from "../shared/team/ai-compat.ts";
import * as selection from "../client/team/ai-selection.ts";
import * as form from "../client/team/form.ts";
import { plannerCatalog, projectProviderCatalog } from "../server/team/provider-catalog.ts";
import { claudeProfile, codexProfile, composition, pb1, plannerFixture, role, saved } from "./helpers/team-planner.ts";

const providers = selection.teamProviders([claudeProfile("claude-pb1"), codexProfile()]);
const claude = providers.find(entry => entry.id === "claude-pb1")!;
const codex = providers.find(entry => entry.id === "codex")!;

test("the team default mode is the provider's unattended mode when it offers one", () => {
  assert.equal(teamDefaultModeId(["plan", "default", "bypassPermissions"]), "bypassPermissions");
  assert.equal(teamDefaultModeId(["auto", "auto-review", "full-access"]), "full-access");
  assert.equal(teamDefaultModeId(["auto"]), null);
});

test("client: a first lead or role profile choice stores the explicit unattended mode; the planner keeps the default", () => {
  assert.equal(selection.switchTeamProvider(null, claude, { defaultMode: true }).selection.modeId, "bypassPermissions");
  assert.equal(selection.switchTeamProvider(null, codex, { defaultMode: true }).selection.modeId, "full-access");
  assert.equal(selection.switchTeamProvider(null, claude).selection.modeId, null);
  // An explicit user choice survives a profile change, including "provider default" (null).
  assert.equal(selection.switchTeamProvider({ ...pb1, modeId: "plan" }, claude).selection.modeId, "plan");
  assert.equal(selection.switchTeamProvider({ ...pb1, modeId: null }, codex).selection.modeId, null);
});

test("client: a new role row gets the unattended mode instead of copying a null mode", () => {
  const withDefault = (ai: typeof pb1 | null) => selection.withTeamDefaultModeFor(providers, ai);
  const planner = { ...pb1, modeId: null };
  const blank = { ...form.blankTeamForm({ plannerAi: planner }), goal: "Goal" };
  assert.deepEqual(form.newRoleAi(blank, null, withDefault), { ...planner, modeId: "bypassPermissions" });
  assert.deepEqual(form.newRoleAi(blank, { ...planner, providerId: "codex", modelId: null, thinkingOptionId: null }, withDefault)?.modeId, "full-access");
  assert.deepEqual(form.newRoleAi(blank, { ...pb1, modeId: "acceptEdits" }, withDefault)?.modeId, "acceptEdits");
});

test("server: the planner sees teamDefaultModeId per profile group", () => {
  const groups = plannerCatalog(projectProviderCatalog([claudeProfile("claude-pb1"), codexProfile()]));
  assert.deepEqual(groups.map(group => group.teamDefaultModeId).sort(), ["bypassPermissions", "full-access"]);
});

test("server: new roles and a newly chosen lead are saved with an explicit mode; chosen modes stay", async t => {
  const f = await plannerFixture(t, composition());
  const nullMode = (ai: typeof pb1) => ({ ...ai, modeId: null });
  const codexRole = { providerId: "codex", modelId: "gpt-6.1-terra", thinkingOptionId: "medium", modeId: null };
  const first = saved(await f.operations.propose(f.actor, { leaderInstructions: "Lead.", leaderAi: nullMode(pb1),
    roles: [role("fix", nullMode(pb1)), role("check", codexRole), role("plan", { ...pb1, modeId: "plan" })] }));
  assert.equal(first.composition.leaderAi.modeId, "bypassPermissions");
  assert.deepEqual(first.composition.roles.map(r => r.ai.modeId), ["bypassPermissions", "full-access", "plan"]);
  // Existing roles are the user's (or an earlier proposal's) choice and are not rewritten.
  const edited = saved(await f.operations.updateComposition("team", first.revision, {
    ...first.composition, roles: first.composition.roles.map(r => r.id === "fix" ? { ...r, ai: nullMode(r.ai) } : r),
  }));
  const revised = saved(await f.operations.propose(f.actor, { leaderInstructions: "Lead.", roles: edited.composition.roles }));
  assert.equal(revised.composition.roles.find(r => r.id === "fix")!.ai.modeId, null);
});

test("server prompts no longer push the planner toward minimal permissions", async t => {
  const f = await plannerFixture(t, composition());
  const prompt = f.planner.planner!.launchPrompt!;
  assert.doesNotMatch(prompt, /Keep permissions minimal|do not pick elevated permissions/);
  assert.match(prompt, /teamDefaultModeId \(bypassPermissions for Claude, full-access for Codex\)/);
});
