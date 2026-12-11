// Regressions from the PR #102 pre-merge review.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { adaptAiSelection, MODE_UNSELECTED } from "../shared/team/ai-compat.ts";
import { isTeamAiSelectionAvailable } from "../client/team/ai-selection.ts";
import { suggestTeamName } from "../client/team/team-name.ts";
import { createTeamStore } from "../server/team/store.ts";
import { createTeamDraft } from "../shared/team/lifecycle.ts";
import { createReact, loadClient } from "./helpers/client-sandbox.ts";
import { composition } from "./helpers/team-planner.ts";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

test("a started team's inherited lead is read as chosen, so configuration changes can be approved", async t => {
  const folder = await mkdtemp(join(tmpdir(), "atrium-pr102-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const file = join(folder, "teams.json");
  const now = "2026-12-11T00:00:00.000Z";
  const record = (id: string, status: string) => ({
    ...JSON.parse(JSON.stringify(createTeamDraft({ id, projectId: "project", workspaceId: null, hostId: "host", createdAt: now, composition: composition() }))),
    status,
  });
  const inheritedActive = record("active-inherited", "draft");
  inheritedActive.composition.leaderAiSource = "inherited";
  const legacyActive = record("active-legacy", "draft");
  delete legacyActive.composition.leaderAi;
  delete legacyActive.composition.leaderAiSource;
  const legacyDraft = record("draft-legacy", "draft");
  delete legacyDraft.composition.leaderAi;
  delete legacyDraft.composition.leaderAiSource;
  // A valid paused team: a running lead in its workspace.
  for (const [index, team] of [inheritedActive, legacyActive].entries()) {
    team.status = "paused";
    team.workspaceId = "workspace-" + index;
    team.leader = { id: "lead-" + index, agentId: "agent-" + index, workspaceId: team.workspaceId, status: "idle", createdAt: now,
      ai: { providerId: "claude", modelId: null, thinkingOptionId: null, modeId: null } };
  }
  await writeFile(file, JSON.stringify({ version: 1, hostId: "host", teams: [inheritedActive, legacyActive, legacyDraft] }));
  const teams = await createTeamStore(file, "host", () => now).list();
  const source = (id: string) => teams.teams.find(team => team.id === id)?.composition.leaderAiSource;
  assert.equal(source("active-inherited"), "user");
  assert.equal(source("active-legacy"), "user");
  assert.equal(source("draft-legacy"), "inherited");
});

test("switching to another provider family never picks a model by a shared version digit alone", () => {
  const claude = {
    models: [{ id: "claude-haiku-4-5", thinkingOptionIds: ["high"] }, { id: "claude-opus-4-6", thinkingOptionIds: ["high"] }],
    defaultModelId: "claude-opus-4-6", modeIds: ["default", "bypassPermissions"],
  };
  const result = adaptAiSelection({ providerId: "codex", modelId: "gpt-5.4", thinkingOptionId: "high", modeId: "full-access" }, "claude", claude);
  assert.equal(result.selection.modelId, null, "falls back to the new profile's default, not claude-haiku-4-5");
  assert.ok(result.adjusted.includes("model"));
  // A shared family name still counts.
  const same = adaptAiSelection({ providerId: "a", modelId: "claude-opus-4-5", thinkingOptionId: null, modeId: null }, "b", claude);
  assert.equal(same.selection.modelId, "claude-opus-4-6");
});

test("a goal starting with markup-only lines still gets a suggested name", () => {
  assert.equal(suggestTeamName("```\nFix the login bug\n```"), "Fix the login bug");
  assert.equal(suggestTeamName("---\n## \n1. Improve the sidebar"), "Improve the sidebar");
  assert.equal(suggestTeamName("```"), "");
});

test("an unselected mode does not make the profile look unavailable", () => {
  const providers = [{
    id: "claude", label: "Claude", available: true,
    models: [{ id: "opus", label: "Opus", isDefault: true, isSelectable: true, thinkingOptions: [{ id: "high", label: "High" }] }],
    modes: [{ id: "default", label: "Default" }],
  }];
  assert.equal(isTeamAiSelectionAvailable(providers, { providerId: "claude", modelId: null, thinkingOptionId: "high", modeId: MODE_UNSELECTED }), true);
  assert.equal(isTeamAiSelectionAvailable(providers, { providerId: "claude", modelId: null, thinkingOptionId: "high", modeId: "gone" }), false);
});

test("ActionMenu keeps its hook order when it gains its first item", () => {
  const { react, mount } = createReact();
  const reactNative = new Proxy({} as Record<string, unknown>, {
    get: (_t, key) => key === "__esModule" ? true : key === "Platform" ? { OS: "web" } : key === "useWindowDimensions" ? () => ({ width: 1440, height: 900 }) : String(key),
  });
  let contextReads = 0;
  const reactWithCount = { ...react, useContext: (context: Any) => { contextReads++; return react.useContext(context); } };
  const { ActionMenu } = loadClient<Any>("client/team/menu.tsx", [], {
    react: reactWithCount,
    modules: {
      "react-native": reactNative,
      "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string) => key }) },
      "../project-add-position": { projectAddPosition: () => ({ left: 0, top: 0, width: 232 }) },
    },
  });
  mount(ActionMenu, { items: [false], p: {} });
  assert.equal(contextReads, 1, "useContext runs even when the menu renders nothing");
});

test("an archived project-chat workspace is reopened by cwd only when it returns the original ID", async () => {
  const { restoreArchivedSession, WorkspaceRestoreRequired } = await import("../client/restore-archive.ts");
  let archivedAt: string | null = "2026-12-11T00:00:00.000Z";
  const calls: string[] = [];
  const client = (reopenedId: string, others: { id: string; workspaceId: string }[] = []) => ({
    agents: {
      ref: () => ({ workspaceId: "workspace", cwd: "/projects/app", get archivedAt() { return archivedAt; },
        async refresh() { return { agent: { id: "agent", labels: {}, metadata: {} } }; },
        async reload() { calls.push("reload"); archivedAt = null; return { agent: { id: "agent" } }; } }),
      async list() { return { entries: [{ agent: { id: "agent", workspaceId: "workspace" } }, ...others.map(agent => ({ agent }))], pageInfo: { hasMore: false } }; },
    },
    workspaces: {
      ref: () => ({ async refresh() { return null; } }),
      async open() { calls.push("open"); return { id: reopenedId, async refresh() { return { id: reopenedId, metadata: {} }; } }; },
    },
  }) as unknown as Parameters<typeof restoreArchivedSession>[0];
  await restoreArchivedSession(client("workspace"), "agent");
  assert.deepEqual(calls, ["open", "reload"]);
  assert.equal(archivedAt, null);

  archivedAt = "2026-12-11T00:00:00.000Z"; calls.length = 0;
  await assert.rejects(restoreArchivedSession(client("other"), "agent"), WorkspaceRestoreRequired);
  assert.deepEqual(calls, ["open"]);

  calls.length = 0;
  await assert.rejects(restoreArchivedSession(client("workspace", [{ id: "sibling", workspaceId: "workspace" }]), "agent"), WorkspaceRestoreRequired);
  assert.deepEqual(calls, [], "a shared workspace is never reopened");

  await assert.rejects(restoreArchivedSession(client("workspace"), "agent", true), WorkspaceRestoreRequired);
  assert.deepEqual(calls, [], "another host's workspace is never reopened");
});
