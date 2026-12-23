import { useMemo } from "react";
import { useAgents, useWorkspaces, type AgentRef } from "@getpaseo/plugin/client";
import { deleteScope, type DeleteScope } from "./delete-logic";

/**
 * What deleting a session takes with it, from every session on its host rather than the rows a
 * list shows: a sub-session can sit in another project's workspace, or in one with no project,
 * which the tree leaves out. The server deletes the same family, and archived sub-sessions too,
 * which are not listed here. It scans every session, so mount it only while a dialog is open.
 */
export function useDeleteScope(root: AgentRef): DeleteScope {
  const children = useAgents({
    where: (a) => a.hostId === root.hostId && !!a.parentAgent,
    groupBy: (a) => a.parentAgent?.key ?? "",
  });
  const inWorkspace = useAgents({ where: (a) => a.hostId === root.hostId, groupBy: (a) => a.workspace.key });
  const worktrees = useWorkspaces({ where: (w) => w.hostId === root.hostId && w.kind === "worktree" });
  return useMemo(() => deleteScope(
    root.key,
    new Map(children.map((group) => [String(group.key), group.items.map((ref) => ref.key)])),
    new Map(inWorkspace.map((group) => [String(group.key), group.items.map((ref) => ref.key)])),
    new Set(worktrees.map((ref) => ref.key)),
  ), [root.key, children, inWorkspace, worktrees]);
}
