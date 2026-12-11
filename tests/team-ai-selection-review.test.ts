// Review round 1 of the team AI selection change (cross-reviewer findings 1-6).
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { adaptAiSelection } from "../shared/team/ai-compat.ts";
import * as selection from "../client/team/ai-selection.ts";
import * as form from "../client/team/form.ts";
import { projectProviderCatalog } from "../server/team/provider-catalog.ts";
import { createTeamStore } from "../server/team/store.ts";
import { createTeamDraft } from "../shared/team/lifecycle.ts";
import { leaderAiSource } from "../shared/team/model.ts";
import { claudeProfile, composition, gpt, pb1, plannerFixture, role, saved } from "./helpers/team-planner.ts";

// Review 2-A. Mode IDs mean different things per provider, so modes are never ranked. A mode is
// kept, mapped team-default to team-default, or left unselected (and the team cannot start).
const UNSELECTED = "atrium:choose-mode";
test("review 2-A: a mode is kept, mapped between unattended team defaults, or left for the user to choose", () => {
  const to = (modeIds: string[], modeId: string | null) =>
    adaptAiSelection({ ...pb1, modeId }, "target", { models: [{ id: pb1.modelId!, thinkingOptionIds: ["high"] }], defaultModelId: null, modeIds });
  assert.deepEqual(to(["plan", "default", "bypassPermissions"], "plan"), { selection: { ...pb1, providerId: "target", modeId: "plan" }, adjusted: [] });
  assert.deepEqual(to(["auto", "auto-review", "full-access"], "bypassPermissions"), { selection: { ...pb1, providerId: "target", modeId: "full-access" }, adjusted: ["mode"] });
  assert.equal(to(["plan", "default", "bypassPermissions"], "full-access").selection.modeId, "bypassPermissions");
  // acceptEdits is not Claude auto; dontAsk is not any asking mode; no guess, never null.
  for (const [modes, mode] of [[["default", "auto", "bypassPermissions"], "acceptEdits"], [["bypassPermissions"], "dontAsk"], [["auto", "full-access"], "default"], [["default"], "bypassPermissions"]] as const) {
    assert.deepEqual(to([...modes], mode), { selection: { ...pb1, providerId: "target", modeId: UNSELECTED }, adjusted: ["mode"] }, `${mode} -> ${modes}`);
  }
  // An explicit "provider default" stays the user's choice.
  assert.deepEqual(to(["auto"], null).selection.modeId, null);
  const providers = selection.teamProviders([claudeProfile("claude-pb1")]);
  // The profile is still available; needsModeChoice (client) and mode-required (server) gate starting.
  assert.equal(selection.isTeamAiSelectionAvailable(providers, { ...pb1, modeId: UNSELECTED }), true);
});

test("review 2-A: the server saves an unselected mode from a profile switch but refuses to start or update with it", async t => {
  const narrow = projectProviderCatalog([claudeProfile("claude-narrow", { modes: [{ id: "default", label: "Ask" }] } as never)]);
  const f = await plannerFixture(t, composition({ leaderAi: gpt, leaderAiSource: "user", leaderInstructions: "Lead.", roles: [role("fix", pb1), role("check", gpt)] }),
    undefined, catalog => [...catalog, ...narrow]);
  const moved = saved(await f.operations.propose(f.actor, { leaderInstructions: "Lead.", roles: [role("fix", { ...pb1, providerId: "claude-narrow" }), role("check", gpt)] }));
  assert.equal(moved.composition.roles[0]!.ai.modeId, UNSELECTED);
  assert.deepEqual(moved.composition.aiAdjustments, [{ roleId: "fix", fields: ["mode"] }]);
  const before = await f.read();
  assert.deepEqual(await f.operations.approve("team", before.revision), { status: "error", code: "mode-required" });
  const after = await f.read();
  assert.deepEqual([after.revision, after.workspaceId, after.leader], [before.revision, before.workspaceId, null]);
});

// 2. The server refuses to start a lead nobody chose, whatever the client shows.
test("review 2: approve refuses an inherited lead; a legacy draft without a recorded source still starts", async t => {
  const inherited = await plannerFixture(t, composition({ plannerAi: gpt, leaderAi: gpt, leaderInstructions: "Lead.", roles: [role("fix", pb1)] }));
  const draft = await inherited.read();
  assert.deepEqual(await inherited.operations.approve("team", draft.revision), { status: "error", code: "leader-ai-required" });
  assert.equal((await inherited.read()).leader, null);
  const { leaderAiSource: _source, ...legacy } = composition({ plannerAi: gpt, leaderAi: gpt, leaderInstructions: "Lead.", roles: [role("fix", pb1)] });
  const old = await plannerFixture(t, legacy);
  assert.equal(saved(await old.operations.approve("team", (await old.read()).revision)).status, "active");
});

// 3. Re-sending the user's own lead neither relabels it nor moves it to another profile.
test("review 3: a user-chosen lead sent back unchanged keeps its source and profile", async t => {
  const f = await plannerFixture(t, composition({ plannerAi: gpt, leaderAi: pb1, leaderAiSource: "user" }), undefined,
    catalog => catalog.map(provider => provider.id.startsWith("claude") ? { ...provider, quota: { weekly: provider.id === "claude-pb4" ? 95 : 5, fiveHour: 90, models: {} } } : provider));
  const proposed = saved(await f.operations.propose(f.actor, { leaderInstructions: "Lead.", leaderAi: { ...pb1 }, roles: [role("fix", gpt), role("check", pb1)] }));
  assert.deepEqual(proposed.composition.leaderAi, pb1);
  assert.equal(proposed.composition.leaderAiSource, "user");
});

// 4. A provider-default model is resolved on the new profile before keeping its effort.
test("review 4: a default model moves to a profile without a default by resolving the model and effort there", () => {
  const providers = selection.teamProviders([
    claudeProfile("claude-pb1"),
    claudeProfile("claude-low", { models: [{ provider: "claude-low", id: "claude-haiku", label: "Haiku", thinkingOptions: [{ id: "low", label: "Low" }] }] } as never),
    claudeProfile("claude-other-default", { models: [
      { provider: "claude-other-default", id: "claude-sonnet-5-5", label: "Sonnet", isDefault: true, thinkingOptions: [{ id: "high", label: "High" }] },
      { provider: "claude-other-default", id: "claude-opus-5-5", label: "Opus", thinkingOptions: [{ id: "high", label: "High" }] },
    ] } as never),
  ]);
  const find = (id: string) => providers.find(entry => entry.id === id)!;
  const previous = { ...pb1, modelId: null };
  const low = selection.switchTeamProvider(previous, find("claude-low"), { from: find("claude-pb1") });
  assert.deepEqual(low.selection, { providerId: "claude-low", modelId: "claude-haiku", thinkingOptionId: "low", modeId: "bypassPermissions" });
  assert.deepEqual(low.adjusted, ["model", "thinking"]);
  assert.equal(selection.isTeamAiSelectionAvailable(providers, low.selection), true);
  // The new profile's default is a different model: keep the model that was actually running.
  const kept = selection.switchTeamProvider(previous, find("claude-other-default"), { from: find("claude-pb1") });
  assert.deepEqual(kept, { selection: { ...pb1, providerId: "claude-other-default" }, adjusted: [] });
});

// 5. Corrections the server makes are saved with the proposal for the review screen.
test("review 5: server-side corrections are recorded for the review notice and cleared by the user's next save", async t => {
  const small = projectProviderCatalog([claudeProfile("claude-small", {
    models: [{ provider: "claude-small", id: "claude-sonnet-5-5", label: "Sonnet", isDefault: true, thinkingOptions: [{ id: "medium", label: "Medium" }] }],
    modes: [{ id: "default", label: "Ask" }, { id: "bypassPermissions", label: "Bypass" }],
  } as never)]);
  const f = await plannerFixture(t, composition({ leaderAi: gpt, leaderAiSource: "user", roles: [role("fix", pb1), role("check", gpt)] }), undefined,
    catalog => [...catalog, ...small]);
  const moved = saved(await f.operations.propose(f.actor, { leaderInstructions: "Lead.", roles: [role("fix", { ...pb1, providerId: "claude-small" }), role("check", gpt)] }));
  assert.deepEqual(moved.composition.aiAdjustments, [{ roleId: "fix", fields: ["model", "thinking"] }]);
  assert.deepEqual(form.aiAdjustmentFields(moved.composition, "fix"), ["model", "thinking"]);
  assert.deepEqual(form.aiAdjustmentFields(moved.composition, null), []);
  // The editor never carries the notice into a saved composition.
  assert.equal("aiAdjustments" in form.buildTeamComposition(form.editTeamForm(moved.composition))!, false);
  const unchanged = saved(await f.operations.propose(f.actor, { leaderInstructions: "Lead.", roles: moved.composition.roles }));
  assert.equal("aiAdjustments" in unchanged.composition, false);
});

// Review 2-B. Record-level isolation is deferred: an unreadable record fails the store closed as
// before. A record from before leaderAi existed is an old format, not corruption, and is migrated.
test("review 2-B: an unreadable record keeps the store closed; a record from before leaderAi existed is migrated", async t => {
  const folder = await mkdtemp(join(tmpdir(), "atrium-store-review-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const file = join(folder, "teams.json");
  const now = "2026-12-11T00:00:00.000Z";
  const draft = (id: string) => JSON.parse(JSON.stringify(createTeamDraft({ id, projectId: "project", workspaceId: null, hostId: "host", createdAt: now, composition: composition() })));
  const old = draft("old");
  delete old.composition.leaderAi;
  delete old.composition.leaderAiSource;
  await writeFile(file, JSON.stringify({ version: 1, hostId: "host", teams: [draft("good"), old] }));
  const store = createTeamStore(file, "host", () => now);
  const teams = (await store.list()).teams;
  assert.deepEqual(teams.map(team => team.id), ["good", "old"]);
  const migrated = teams.find(team => team.id === "old")!.composition;
  assert.deepEqual([migrated.leaderAi, migrated.leaderAiSource], [migrated.plannerAi, "inherited"]);

  const broken = JSON.stringify({ version: 1, hostId: "host", teams: [draft("good"), { ...draft("broken"), status: "not-a-status" }] });
  await writeFile(file, broken);
  await assert.rejects(store.list(), /storage-corrupt/);
  await assert.rejects(store.create({ id: "new", projectId: "project", workspaceId: null, composition: composition() }), /storage-corrupt/);
  assert.equal(await readFile(file, "utf8"), broken);
});

// Review 2-C. A refused start changes nothing: no workspace, no revision.
test("review 2-C: approve refuses an unchosen lead before allocating a workspace or saving", async t => {
  const f = await plannerFixture(t, composition({ plannerAi: gpt, leaderAi: gpt, leaderInstructions: "Lead.", roles: [role("fix", pb1)] }),
    undefined, undefined, { startPlanner: false });
  const before = await f.read();
  assert.equal(before.workspaceId, null);
  assert.deepEqual(await f.operations.approve("team", before.revision), { status: "error", code: "leader-ai-required" });
  const after = await f.read();
  assert.deepEqual([after.revision, after.workspaceId], [before.revision, null]);
});

// Review 2-D. A lead without a recorded source was chosen before sources existed: it counts as
// the user's lead everywhere (screen, approve, planner instructions, roster, re-proposal).
test("review 2-D: a lead with no recorded source is the user's lead in every view", async t => {
  const { leaderAiSource: _source, ...legacy } = composition({ plannerAi: gpt, leaderAi: gpt, leaderInstructions: "Lead.", roles: [role("fix", pb1), role("check", gpt)] });
  assert.equal(leaderAiSource(legacy), "user");
  assert.equal(form.isLeaderChosen(legacy), true);
  assert.deepEqual(form.editTeamForm(legacy).leaderAi, gpt);
  const f = await plannerFixture(t, legacy);
  assert.match(f.planner.planner!.launchPrompt!, /chosen by the user/);
  assert.doesNotMatch(f.planner.planner!.launchPrompt!, /not chosen yet/);
  const proposed = saved(await f.operations.propose(f.actor, { leaderInstructions: "Lead.", roles: legacy.roles }));
  assert.deepEqual(proposed.composition.leaderAi, gpt);
  assert.equal(saved(await f.operations.approve("team", proposed.revision)).status, "active");
});

// Review 3. Starting the planner with an unselected mode changes nothing either: no workspace,
// no failed reservation that would lock the planner selector, no revision.
test("review 3: startPlanner refuses an unselected planner mode before allocating a workspace or reserving", async t => {
  const f = await plannerFixture(t, composition({ plannerAi: { ...pb1, modeId: UNSELECTED } }), undefined, undefined, { startPlanner: false });
  const before = await f.read();
  assert.deepEqual(await f.operations.startPlanner("team", before.revision), { status: "error", code: "mode-required" });
  const after = await f.read();
  assert.deepEqual([after.revision, after.workspaceId, after.planner], [before.revision, null, null]);
  assert.equal(f.launched.length, 0);
});
