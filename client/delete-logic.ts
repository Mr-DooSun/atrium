// Pure decisions for the delete actions: which failure code shows which text, whether delete is
// offered, and which lines the confirmation holds. Kept free of React so tests can load it.

export type DeleteCode = "agent-running" | "dirty-worktree" | "other-host" | "not-found" | "cli-failed" | "in-flight";

export type DeleteFailureKey =
  | "deleteErrAgentRunning"
  | "deleteErrDirtyWorktree"
  | "deleteErrOtherHost"
  | "deleteErrNotFound"
  | "deleteErrCliFailed"
  | "deleteErrInFlight"
  | "deleteFailed";

const FAILURE_KEYS: Record<DeleteCode, DeleteFailureKey> = {
  "agent-running": "deleteErrAgentRunning",
  "dirty-worktree": "deleteErrDirtyWorktree",
  "other-host": "deleteErrOtherHost",
  "not-found": "deleteErrNotFound",
  "cli-failed": "deleteErrCliFailed",
  "in-flight": "deleteErrInFlight",
};

/** The string key for a server failure code; an unknown code gets the generic one. */
export function deleteFailureKey(code: string): DeleteFailureKey {
  return Object.prototype.hasOwnProperty.call(FAILURE_KEYS, code) ? FAILURE_KEYS[code as DeleteCode] : "deleteFailed";
}

/** Whether a failed delete may have removed some of what it was asked to: refresh the sidebar. */
export function deleteMayBePartial(code: string): boolean {
  return code === "cli-failed" || code === "not-found";
}

/** Text shown for a failed answer: the localized message, the server's detail kept as a second line. */
export function deleteFailureText(
  result: { code: string; detail?: string },
  t: (key: DeleteFailureKey) => string,
): string {
  const message = t(deleteFailureKey(result.code));
  const detail = typeof result.detail === "string" ? result.detail.trim() : "";
  return detail && result.code !== "agent-running" && result.code !== "other-host" ? `${message}\n${detail}` : message;
}

/**
 * Delete only works on the host this daemon runs on. Unknown (null) own host or target host
 * does not block: the server answers other-host and the dialog says so.
 */
export function isOtherHost(ownHost: string | null | undefined, targetHost: string | null | undefined): boolean {
  return !!ownHost && !!targetHost && ownHost !== targetHost;
}

/** Same checks as archive: only finished work, nothing running in the row or below it. */
export function canDeleteSession(input: {
  running: boolean;
  hasActiveDescendants: boolean;
  hasAgent: boolean;
  ownHost?: string | null;
  hostId?: string | null;
}): boolean {
  return input.hasAgent && !input.running && !input.hasActiveDescendants && !isOtherHost(input.ownHost, input.hostId);
}

export function canDeleteProject(input: { ownHost?: string | null; hostId?: string | null }): boolean {
  return !isOtherHost(input.ownHost, input.hostId);
}

type SessionDeleteLine = "deleteSessionBody" | "deleteSessionDescendants" | "deleteSessionWorkspace" | "deleteSessionWorktree";

/**
 * Confirmation lines for deleting a session: always the base, plus the nested count, the
 * workspaces it leaves empty (archived with it) and how many of those are worktrees, when any.
 */
export function sessionDeleteWarning(
  descendants: number,
  emptied: { workspaces: number; worktrees: number } = { workspaces: 0, worktrees: 0 },
): { key: SessionDeleteLine; n?: number }[] {
  const lines: { key: SessionDeleteLine; n?: number }[] = [{ key: "deleteSessionBody" }];
  if (descendants > 0) lines.push({ key: "deleteSessionDescendants", n: descendants });
  if (emptied.workspaces > 0) lines.push({ key: "deleteSessionWorkspace", n: emptied.workspaces });
  if (emptied.worktrees > 0) lines.push({ key: "deleteSessionWorktree", n: emptied.worktrees });
  return lines;
}

/**
 * A General chat's sub-sessions at every level (the delete takes them too), and whether the
 * chat and those sub-sessions are every session in its workspace, so the delete empties it.
 */
export function chatFamily(
  rootKey: string,
  children: ReadonlyMap<string, readonly string[]>,
  workspaceAgents: readonly string[],
): { descendants: string[]; emptiesWorkspace: boolean } {
  const family = new Set([rootKey]);
  const descendants: string[] = [];
  const queue = [rootKey];
  while (queue.length) {
    for (const child of children.get(queue.shift()!) ?? []) {
      if (family.has(child)) continue;
      family.add(child);
      descendants.push(child);
      queue.push(child);
    }
  }
  return { descendants, emptiesWorkspace: workspaceAgents.every((key) => family.has(key)) };
}

export interface DeleteScope {
  descendants: number;
  emptied: { workspaces: number; worktrees: number };
}

/** The sub-sessions a delete takes, wherever they run, and the workspaces that leaves with no session. */
export function deleteScope(
  rootKey: string,
  children: ReadonlyMap<string, readonly string[]>,
  workspaceAgents: ReadonlyMap<string, readonly string[]>,
  worktreeKeys: ReadonlySet<string>,
): DeleteScope {
  const { descendants } = chatFamily(rootKey, children, []);
  const family = new Set([rootKey, ...descendants]);
  const emptied = [...workspaceAgents].filter(([, agents]) => agents.length > 0 && agents.every((key) => family.has(key)));
  return {
    descendants: descendants.length,
    emptied: { workspaces: emptied.length, worktrees: emptied.filter(([key]) => worktreeKeys.has(key)).length },
  };
}
