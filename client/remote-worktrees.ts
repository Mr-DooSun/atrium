// Worktree facts for other hosts' folders, from Paseo's workspace snapshots (see useWorktrees).
import type { PluginWorkspaceSnapshot } from "@getpaseo/plugin";
import { worktreeKey, type WorktreeInfo } from "../shared/project-rpc";

export type WorkspaceFacts = Pick<PluginWorkspaceSnapshot, "hostId" | "id" | "kind" | "directory" | "projectRootPath" | "branch">;
type AgentFacts = { hostId: string; cwd: string; workspaceId: string | null };

/** Map entries for workspaces in a git checkout of their project, keyed like the own-host answer. */
export function remoteWorktreeEntries(workspaces: readonly WorkspaceFacts[], agents: readonly AgentFacts[]): [string, Extract<WorktreeInfo, { kind: "git" }>][] {
  const found = new Map<string, Extract<WorktreeInfo, { kind: "git" }>>();
  const byId = new Map<string, Extract<WorktreeInfo, { kind: "git" }>>();
  for (const w of workspaces) {
    if (!w.directory || !w.projectRootPath || (w.kind !== "worktree" && w.kind !== "local_checkout" && w.kind !== "checkout")) continue;
    const isMain = w.kind !== "worktree" && w.directory === w.projectRootPath;
    // A worktree reported at its project's own root is not something this can describe.
    if (w.kind === "worktree" && w.directory === w.projectRootPath) continue;
    const info = { kind: "git" as const, worktreePath: w.directory, mainWorktreePath: w.projectRootPath, isMain,
      branch: w.branch, defaultBranch: null, head: null, detached: false };
    found.set(worktreeKey(w.hostId, w.directory), info);
    byId.set(JSON.stringify([w.hostId, w.id]), info);
  }
  for (const a of agents) {
    const info = a.workspaceId ? byId.get(JSON.stringify([a.hostId, a.workspaceId])) : undefined;
    if (info && a.cwd === info.worktreePath) found.set(worktreeKey(a.hostId, a.cwd), info);
  }
  return [...found].sort(([x], [y]) => x < y ? -1 : x > y ? 1 : 0);
}
