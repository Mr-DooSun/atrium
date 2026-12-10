import assert from "node:assert/strict";
import { test } from "node:test";
import { plannerCatalog, projectProviderCatalog, readProviderCatalog, validateCatalogSelection } from "../server/team/provider-catalog.ts";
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
