// The branch a workspace's folder is on. Paseo tells it (`gitRuntime`) only for folders it watches, and
// after a restart it watches none until an app looks at them, so the folder itself is asked then.
import { setTimeout as delay } from "node:timers/promises";
import { getWorktreeInfo } from "../core/worktree";

const READ_LIMIT_MS = 1_500;

/** null: a detached HEAD, no Git folder, or not readable in time. Git runs only where Paseo is silent,
 * and at most every few seconds for one folder (getWorktreeInfo keeps its answer that long). */
export async function workspaceBranch(workspace: { workspaceDirectory: string; gitRuntime?: { currentBranch?: string | null } | null }): Promise<string | null> {
  const told = workspace.gitRuntime?.currentBranch;
  if (told !== undefined) return told;
  const info = await Promise.race([getWorktreeInfo(workspace.workspaceDirectory), delay(READ_LIMIT_MS, null, { ref: false })]);
  return info?.kind === "git" ? info.branch : null;
}
