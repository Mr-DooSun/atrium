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
import { claudeProfile, composition, gpt, pb1, plannerFixture, role, saved } from "./helpers/team-planner.ts";

// 1. A closest-value search never widens what runs without approval.
test("review 1: a mode switch never widens permissions; dontAsk falls back to an asking mode", () => {
  const to = (modeIds: string[], modeId: string) =>
    adaptAiSelection({ ...pb1, modeId }, "target", { models: [{ id: pb1.modelId!, thinkingOptionIds: ["high"] }], defaultModelId: null, modeIds });
  // dontAsk denies anything not pre-approved; bypassPermissions would approve everything.
  assert.deepEqual(to(["default", "bypassPermissions"], "dontAsk"), { selection: { ...pb1, providerId: "target", modeId: "default" }, adjusted: ["mode"] });
  assert.equal(to(["default", "bypassPermissions"], "plan").selection.modeId, "default");
  assert.equal(to(["plan", "bypassPermissions"], "acceptEdits").selection.modeId, "plan");
  // Nothing at or below the old level and no asking mode: leave it to the provider default.
  assert.deepEqual(to(["bypassPermissions"], "acceptEdits").selection.modeId, null);
  // Equal or narrower values are still preferred, and an explicit match is untouched.
  assert.equal(to(["auto", "full-access"], "bypassPermissions").selection.modeId, "full-access");
  assert.deepEqual(to(["default", "bypassPermissions"], "bypassPermissions").adjusted, []);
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

// 6. One unreadable record must not take every team down, and must never be lost.
test("review 6: an invalid record is skipped and preserved; a record from before leaderAi existed is migrated", async t => {
  const folder = await mkdtemp(join(tmpdir(), "atrium-store-review-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const file = join(folder, "teams.json");
  const now = "2026-12-11T00:00:00.000Z";
  const draft = (id: string) => JSON.parse(JSON.stringify(createTeamDraft({ id, projectId: "project", workspaceId: null, hostId: "host", createdAt: now, composition: composition() })));
  const good = draft("good");
  const old = draft("old");
  delete old.composition.leaderAi;
  delete old.composition.leaderAiSource;
  const broken = { ...draft("broken"), status: "not-a-status" };
  await writeFile(file, JSON.stringify({ version: 1, hostId: "host", teams: [good, old, broken] }));
  const warnings: unknown[] = [];
  const warn = console.warn;
  console.warn = (...args: unknown[]) => { warnings.push(args.join(" ")); };
  t.after(() => { console.warn = warn; });
  const store = createTeamStore(file, "host", () => now);
  const teams = (await store.list()).teams;
  assert.deepEqual(teams.map(team => team.id), ["good", "old"]);
  const migrated = teams.find(team => team.id === "old")!.composition;
  assert.deepEqual([migrated.leaderAi, migrated.leaderAiSource], [migrated.plannerAi, "inherited"]);
  assert.ok(warnings.some(line => String(line).includes("broken")), "the skipped record is logged by ID");
  // Writing another team keeps the unreadable record byte-for-byte in the file.
  await store.create({ id: "new", projectId: "project", workspaceId: null, composition: composition() });
  const stored = JSON.parse(await readFile(file, "utf8")) as { teams: { id: string }[] };
  assert.deepEqual(stored.teams.map(team => team.id).sort(), ["broken", "good", "new", "old"]);
  assert.deepEqual(stored.teams.find(team => team.id === "broken"), broken);
  // Its ID stays reserved: a new team cannot silently shadow it.
  await assert.rejects(store.create({ id: "broken", projectId: "project", workspaceId: null, composition: composition() }), /invalid-team/);
});
