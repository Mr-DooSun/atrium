import assert from "node:assert/strict";
import { test } from "node:test";
import { attachProfileQuotas, plannerCatalog, preferClaudeHeadroom, projectProviderCatalog, quotaHeadroom, readProviderCatalog, validateCatalogSelection } from "../server/team/provider-catalog.ts";
import { TeamSdkError } from "../server/team/sessions.ts";
import type { AiSelection } from "../shared/team/model.ts";

const selection = (providerId: string, modelId: string | null, thinkingOptionId: string | null = null, modeId: string | null = null): AiSelection =>
  ({ providerId, modelId, thinkingOptionId, modeId });
const profile = (provider: string) => ({
  provider, enabled: true, status: "ready" as const, label: "private-email@invalid",
  error: "private-diagnostic", description: "private-provider-description",
  models: [
    { provider, id: "claude-sonnet", isDefault: true, label: "Sonnet", description: "Balanced coding", metadata: { private: "secret" }, thinkingOptions: [{ id: "high", label: "High", metadata: { private: "secret" } }] },
    { provider, id: "claude-haiku", label: "Haiku", description: "Fast" },
    { provider, id: "unselectable", label: "Unavailable", isSelectable: false },
    { provider, id: "duplicate", label: "Duplicate" }, { provider, id: "duplicate", label: "Duplicate" },
    { provider: "another-account", id: "other", label: "Wrong profile" },
  ],
  modes: [{ id: "ask", label: "Always Ask" }],
  defaultModeId: "ask",
});

test("planner catalog carries exact selectable IDs and groups equivalent profiles but never credentials or raw diagnostics", () => {
  const providers = projectProviderCatalog([
    profile("claude-profile-a"), profile("claude-profile-b"),
    { ...profile("disabled"), enabled: false }, { ...profile("unavailable"), status: "unavailable" },
    { ...profile("loading"), status: "loading" },
    { provider: "codex", enabled: true, status: "ready", models: [{ provider: "codex", id: "gpt-coding", label: "GPT coding" }] },
  ]);
  assert.deepEqual(providers.map(p => p.id), ["claude-profile-a", "claude-profile-b", "codex"]);
  const groups = plannerCatalog(providers);
  assert.equal(groups.length, 2);
  assert.deepEqual(groups[0].profiles, [
    { providerId: "claude-profile-a", label: "claude-profile-a" },
    { providerId: "claude-profile-b", label: "claude-profile-b" },
  ]);
  assert.deepEqual(groups[0].models.map(m => m.id), ["claude-haiku", "claude-sonnet"]);
  assert.deepEqual(groups[0].models.find(m => m.id === "claude-sonnet")?.thinkingOptionIds, ["high"]);
  assert.equal(groups[0].models.find(m => m.id === "claude-sonnet")?.description, "Balanced coding");
  assert.doesNotMatch(JSON.stringify(groups), /private|secret|unselectable|duplicate|another-account/);
  assert.equal(validateCatalogSelection(providers, selection("claude-profile-b", null, "high", "ask")).id, "claude-sonnet");
  for (const invalid of [
    selection("claude-profile-b", "unselectable"),
    selection("claude-profile-b", "gpt-coding"),
    selection("claude-profile-b", "claude-haiku", "high"),
    selection("claude-profile-b", "claude-haiku", null, "missing"),
  ]) assert.throws(() => validateCatalogSelection(providers, invalid), e => e instanceof TeamSdkError && e.code === "invalid-model");
  assert.throws(() => validateCatalogSelection(providers, selection("disabled", "claude-sonnet")), e => e instanceof TeamSdkError && e.code === "provider-unavailable");
});

test("ambiguous default models do not silently choose another default", () => {
  const entry = profile("claude-profile-a");
  entry.models.push({ provider: entry.provider, id: "duplicate", label: "Duplicate", isDefault: true, description: "Duplicate", metadata: { private: "secret" }, thinkingOptions: [] });
  const catalog = projectProviderCatalog([entry]);
  assert.throws(() => validateCatalogSelection(catalog, selection(entry.provider, null)), e => e instanceof TeamSdkError && e.code === "invalid-model");
  assert.equal(validateCatalogSelection(catalog, selection(entry.provider, "claude-sonnet")).id, "claude-sonnet");
});

test("catalog discovery is scoped to the requested workspace and fails without raw diagnostics", async () => {
  const seen: unknown[] = [];
  const sdk = { providers: { waitForReady: async (options: unknown) => { seen.push(options); return { entries: [profile("claude-profile-a")] }; } } };
  assert.equal((await readProviderCatalog(sdk as never, "/workspace")).length, 1);
  assert.deepEqual(seen, [{ cwd: "/workspace" }]);
  await assert.rejects(readProviderCatalog({ providers: { waitForReady: async () => { throw new Error("secret path"); } } } as never, "/workspace"),
    e => e instanceof TeamSdkError && e.code === "provider-unavailable" && !e.message.includes("secret path"));
});

test("Claude account selection prefers fresh usable weekly and five-hour headroom, preserving model and execution settings", () => {
  const now = Date.parse("2026-12-10T13:00:00Z");
  const profiles = ["Claude A", "Claude B", "Claude C", "Claude D"].map((label, index) => ({ ...profile("claude-" + (index + 1)), label }));
  const report = (label: string, weekly: number, fiveHour: number, observedAt = new Date(now).toISOString()) => ({
    sourceId: "claude-profiles", account: { label, email: "private@invalid" },
    report: { status: "available", observedAt, windows: [
      { id: "weekly", remainingPct: weekly }, { id: "five_hour", remainingPct: fiveHour },
    ], details: [{ id: "email", value: "private@invalid" }] },
  });
  const catalog = attachProfileQuotas(projectProviderCatalog(profiles), [
    report("Claude A", 3, 99), report("Claude B", 92, 85), report("Claude C", 80, 99),
    report("Claude D", 100, 100, new Date(now - 60 * 60 * 1000).toISOString()),
  ], now);
  const desired = selection("claude-1", "claude-sonnet", "high", "ask");
  assert.deepEqual(preferClaudeHeadroom(catalog, desired, new Map()), { ...desired, providerId: "claude-2" });
  assert.deepEqual(preferClaudeHeadroom(catalog, desired, new Map([["claude-2", 1]])), { ...desired, providerId: "claude-3" });
  assert.equal(catalog[3].quota, undefined);
  assert.equal(quotaHeadroom(catalog[0], validateCatalogSelection(catalog, desired)), 3);
  assert.doesNotMatch(JSON.stringify(plannerCatalog(catalog)), /private@invalid/);
  assert.equal(preferClaudeHeadroom(catalog, selection("claude-1", "claude-haiku"), new Map()).modelId, "claude-haiku");
  const duplicate = attachProfileQuotas(projectProviderCatalog(profiles), [report("Claude A", 90, 100), report("Claude A", 99, 100)], now);
  assert.equal(duplicate[0].quota, undefined);
  assert.deepEqual(preferClaudeHeadroom(duplicate, desired, new Map()), desired);
});
