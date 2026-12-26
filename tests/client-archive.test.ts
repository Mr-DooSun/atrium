import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentRef, ProjectRef, WorkspaceRef } from "@getpaseo/plugin/client";
import type { ArchiveState, ArchiveTarget } from "../client/archive.tsx";
import { previewTeamArchive, executeTeamArchive, hasTeamOwnershipHint } from "../shared/team/archive-rpc";
import { createReact, loadClient } from "./helpers/client-sandbox.ts";
import { sessionFactsModules } from "./helpers/session-facts.ts";

const agent: AgentRef = { kind: "agent", key: "agent", id: "agent", hostId: "host" };
const workspace: WorkspaceRef = { kind: "workspace", key: "workspace", id: "workspace", hostId: "host" };
const project: ProjectRef = { kind: "project", key: "project", id: "project", hostId: "host" };
const emptied = { refs: [], worktrees: 0 };
const workspaceTarget: ArchiveTarget = { kind: "workspace", ref: workspace, rootAgent: agent, worktree: false, hasChanges: false, emptied };

async function archive(target: ArchiveTarget, failure?: "agent" | "workspace", within: ProjectRef | null = project) {
  const { react, mount } = createReact();
  const calls: unknown[] = [];
  const refreshed: string[] = [];
  const { useArchive } = loadClient<{
    useArchive(target: ArchiveTarget, project: ProjectRef | null, openProject: (ref: ProjectRef) => void, affected?: ReadonlySet<string>, leave?: () => void): ArchiveState;
  }>("client/archive.tsx", [], {
    react,
    modules: {
      "../shared/team/archive-rpc": { previewTeamArchive, executeTeamArchive, hasTeamOwnershipHint },
      "./sidebar-directory": { refreshSidebarDirectory: (id: string) => refreshed.push(id) },
      ...sessionFactsModules(react, { ownHost: "host" }),
      "@getpaseo/plugin/client": {
        useRpc: (contract: {name: string}) => async () => contract.name === "team.archive.preview" ? { status: "ready", plan: { kind: "ordinary", teamId: null, revision: null, sessionId: null, agentIds: calls.includes("archive agent") ? [] : ["agent"], blockedReason: null } } : { status: "ordinary" },
        useTranslation: () => ({ t: (key: string) => key }),
        usePaseo: () => ({
          agents: { ref: () => ({ archive: async () => {
            calls.push("archive agent");
            if (failure === "agent") throw new Error("agent archive failed");
          } }) },
          workspaces: { ref: () => ({ archive: async () => {
            calls.push("archive workspace");
            return { error: failure === "workspace" ? "workspace archive failed" : null };
          } }) },
        }),
      },
      "@getpaseo/plugin/client/ui": { useToast: () => ({ show: () => undefined, error: (error: string) => calls.push(error) }) },
    },
  });
  const state = mount(() => useArchive(target, within, (ref) => calls.push(["new workspace", ref]), undefined, () => calls.push("leave")), undefined);
  await state.tree().begin();
  return { calls, state, refreshed };
}

test("archiving a chat workspace opens the project’s new-workspace composer as the row leaves, then archives both", async () => {
  const { calls, state, refreshed } = await archive(workspaceTarget);
  await state.tree().confirm();
  assert.deepEqual(refreshed, ["host"]);
  assert.deepEqual(calls, [["new workspace", project], "archive agent", "archive workspace"]);
  assert.equal(state.tree().confirming, false);
});

test("a workspace archive failure still opens a fresh composer if the agent was archived", async () => {
  const { calls, state, refreshed } = await archive(workspaceTarget, "workspace");
  await state.tree().confirm();
  assert.deepEqual(refreshed, ["host"]);
  assert.deepEqual(calls, [["new workspace", project], "archive agent", "archive workspace", "workspace archive failed"]);
});

test("a chat with no project archives only its session and leaves through the caller's own way out", async () => {
  const { calls, state } = await archive({ kind: "agent", ref: agent, emptied }, undefined, null);
  await state.tree().confirm();
  assert.deepEqual(calls, ["leave", "archive agent"]);
  const failed = await archive({ kind: "agent", ref: agent, emptied }, "agent", null);
  await failed.state.tree().confirm();
  assert.deepEqual(failed.calls, ["leave", "archive agent", "agent archive failed"]);
});

test("a failed chat archive reports the failure; the pane had moved on when the row left", async () => {
  const { calls, state, refreshed } = await archive({ kind: "agent", ref: agent, emptied }, "agent");
  await state.tree().confirm();
  assert.deepEqual(refreshed, ["host"]);
  assert.deepEqual(calls, [["new workspace", project], "archive agent", "agent archive failed"]);
});
