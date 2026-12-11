// A draft team with a running planner, for testing what team_propose saves. Only the session
// calls the planner path needs are faked; every agent starts idle and is found by its reservation.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { createTeamOperations, type TeamActor } from "../../server/team/operations.ts";
import { createTeamSessionAdapter, plannedAgentId, type TeamSessionCreate, type TeamSessionObservation, type TeamSessionTarget } from "../../server/team/sessions.ts";
import { createTeamStore } from "../../server/team/store.ts";
import { projectProviderCatalog, type CatalogProvider } from "../../server/team/provider-catalog.ts";
import { DEFAULT_TEAM_LIMITS, type AiSelection, type TeamComposition, type TeamRecord } from "../../shared/team/model.ts";
import type { TeamOperationResult } from "../../shared/team/operations-rpc.ts";

export const hostId = "test-host";
export const teamId = "team";
const projectId = "project";
const workspaceId = "workspace";

type Entry = Parameters<typeof projectProviderCatalog>[0][number];
export const claudeModes = [
  { id: "plan", label: "Plan" }, { id: "default", label: "Always Ask" }, { id: "acceptEdits", label: "Accept edits" },
  { id: "auto", label: "Auto" }, { id: "bypassPermissions", label: "Bypass" },
];
export const codexModes = [{ id: "auto", label: "Default" }, { id: "auto-review", label: "Auto-review" }, { id: "full-access", label: "Full access" }];
const claudeModels = (provider: string) => [
  { provider, id: "claude-opus-5-5", label: "Opus 5.5", isDefault: true, thinkingOptions: [{ id: "low", label: "Low" }, { id: "medium", label: "Medium" }, { id: "high", label: "High" }] },
  { provider, id: "claude-sonnet-5-5", label: "Sonnet 5.5", thinkingOptions: [{ id: "low", label: "Low" }, { id: "high", label: "High" }] },
];
export function claudeProfile(provider: string, overrides: Partial<Entry> = {}): Entry {
  return { provider, label: provider, status: "ready", enabled: true, models: claudeModels(provider), modes: claudeModes, ...overrides } as Entry;
}
export function codexProfile(provider = "codex"): Entry {
  return {
    provider, label: "Codex", status: "ready", enabled: true, modes: codexModes,
    models: [
      { provider, id: "gpt-6.2-sol", label: "GPT 6.2 Sol", isDefault: true, thinkingOptions: [{ id: "medium", label: "Medium" }, { id: "xhigh", label: "XHigh" }] },
      { provider, id: "gpt-6.1-terra", label: "GPT 6.1 Terra", thinkingOptions: [{ id: "low", label: "Low" }, { id: "medium", label: "Medium" }] },
    ],
  } as Entry;
}

export const pb1: AiSelection = { providerId: "claude-pb1", modelId: "claude-opus-5-5", thinkingOptionId: "high", modeId: "bypassPermissions" };
export const gpt: AiSelection = { providerId: "codex", modelId: "gpt-6.2-sol", thinkingOptionId: "xhigh", modeId: "full-access" };
export const role = (id: string, ai: AiSelection) => ({ id, name: id, instructions: "Do the " + id + " work.", ai, permissions: { canDelegate: false, canCreateWorktree: false } });

export function composition(overrides: Partial<TeamComposition> = {}): TeamComposition {
  return {
    name: "Team", goal: "Fix the sidebar ordering bug", plannerAi: pb1, leaderAi: pb1, leaderAiSource: "inherited",
    leaderInstructions: "", limits: { ...DEFAULT_TEAM_LIMITS }, roles: [], ...overrides,
  };
}

export function saved(result: TeamOperationResult): TeamRecord {
  assert.equal(result.status, "saved", JSON.stringify(result));
  assert.ok(result.status === "saved");
  return result.team;
}

export async function plannerFixture(t: TestContext, config: TeamComposition, entries: Entry[] = [claudeProfile("claude-pb1"), claudeProfile("claude-pb4"), codexProfile()],
  mapCatalog: (catalog: CatalogProvider[]) => CatalogProvider[] = catalog => catalog, options: { startPlanner?: boolean } = {}) {
  const folder = await mkdtemp(join(tmpdir(), "atrium-planner-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const store = createTeamStore(join(folder, "teams.json"), hostId);
  await store.create({ id: teamId, projectId, workspaceId: null, composition: config });
  const agents = new Map<string, TeamSessionObservation>();
  const launched: TeamSessionCreate[] = [];
  const adapter = {
    async ensureTeamWorkspace(request: { existingWorkspaceId?: string }) { return request.existingWorkspaceId ?? workspaceId; },
    async createSession(request: TeamSessionCreate) {
      launched.push(request);
      const observation: TeamSessionObservation = { agentId: plannedAgentId(hostId, request.teamId, request.sessionId), workspaceId: request.workspaceId, status: "idle" };
      agents.set(request.sessionId, observation);
      return observation;
    },
    async reconcileSession(target: TeamSessionTarget) { return agents.get(target.sessionId) ?? null; },
    async archive(target: TeamSessionTarget) { const archived = { ...agents.get(target.sessionId)!, status: "archived" as const }; agents.set(target.sessionId, archived); return archived; },
  } as unknown as ReturnType<typeof createTeamSessionAdapter>;
  let ids = 0;
  const operations = createTeamOperations({
    hostId, store, adapter,
    async readProviderCatalog() { return mapCatalog(projectProviderCatalog(entries)); },
    async validateScope() {},
    newId: () => "reservation-" + ++ids,
  });
  if (options.startPlanner === false) {
    // A draft whose planner never ran: no workspace and no planner session yet.
    const draft = (await store.get(teamId))!;
    return { store, operations, actor: null as unknown as TeamActor, planner: draft, launched, read: async () => (await store.get(teamId))! };
  }
  const planner = saved(await operations.startPlanner(teamId, 0));
  const actor: TeamActor = { teamId, sessionId: planner.planner!.id, kind: "planner", agentId: plannedAgentId(hostId, teamId, planner.planner!.id) };
  return { store, operations, actor, planner, launched, read: async () => (await store.get(teamId))! };
}
