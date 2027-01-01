// The branch a workspace's folder is on. Paseo tells it (`gitRuntime`) only for folders it watches: after
// a restart it tells none until an app looks at the folder, and without an app what it tells can be old.
import { setTimeout as delay } from "node:timers/promises";
import { getWorktreeInfo } from "../core/worktree";

const READ_LIMIT_MS = 1_500;

/** What is checked out in the folder now. null: a detached HEAD, no Git folder, or not readable in
 * time. Git runs at most every few seconds for one folder (getWorktreeInfo keeps its answer that long). */
export async function folderBranch(path: string): Promise<string | null> {
  const info = await Promise.race([getWorktreeInfo(path), delay(READ_LIMIT_MS, null, { ref: false })]);
  return info?.kind === "git" ? info.branch : null;
}

/** For a label: what Paseo tells, and the folder only where it tells nothing. */
export async function workspaceBranch(workspace: { workspaceDirectory: string; gitRuntime?: { currentBranch?: string | null } | null }): Promise<string | null> {
  const told = workspace.gitRuntime?.currentBranch;
  return told !== undefined ? told : folderBranch(workspace.workspaceDirectory);
}
