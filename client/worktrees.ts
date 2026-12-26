// The git worktree and branch of session folders, asked of the plugin's own daemon. Shared by the
// Atrium tree and the badge it adds to Paseo's own sidebar rows (worktree-badge-item.tsx).
//
// Paseo's workspace snapshot already has the branch and whether a workspace is a worktree. It has
// no linked worktree path, no default branch and no detached HEAD, and nothing at all per agent
// folder, so the badge still needs this lookup; the branch-only fallback uses the snapshot.
import { useCallback, useMemo, useRef } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAgents, useRpc, useWorkspaces } from "@getpaseo/plugin/client";
import type { PluginAgentSnapshot, PluginWorkspaceSnapshot } from "@getpaseo/plugin";
import { MAX_WORKTREE_CWDS, projectWorktrees, worktreeKey, type WorktreeInfo } from "../shared/project-rpc";
import { keepSame } from "./keep-same";
import { OWN_HOST_KEY, OWN_HOST_REFRESH_MS, useOwnHost } from "./own-host";
import { remoteWorktreeEntries, type WorkspaceFacts } from "./remote-worktrees";

const visibleWorkspace = (w: PluginWorkspaceSnapshot) => !w.background && !w.archivingAt;
const visibleAgent = (a: PluginAgentSnapshot) => !a.background;

const WORKTREE_REFRESH_MS = OWN_HOST_REFRESH_MS;
const NO_WORKTREES: ReadonlyMap<string, Extract<WorktreeInfo, { kind: "git" }>> = new Map();

/**
 * The git worktree and branch of every session folder, asked of the server in batches. A session
 * can switch branches while it works, so the answer is refreshed now and then (the server caches
 * each folder for a few seconds as well); between refreshes the last answer stays on screen.
 *
 * Only the plugin's own daemon can look into a folder, so only its host's sessions are asked
 * about, and the map is keyed by `worktreeKey(hostId, cwd)`: the same path on another host is a
 * different folder. Other hosts' rows are described from Paseo's workspace snapshots instead
 * (useRemoteWorktrees).
 */
export function useWorktrees(options: { agents?: boolean; enabled?: boolean } = {}): ReadonlyMap<string, Extract<WorktreeInfo, { kind: "git" }>> {
  const withAgents = options.agents ?? true;
  const enabled = options.enabled ?? true;
  const fetchWorktrees = useRpc(projectWorktrees);
  const queryClient = useQueryClient();
  const ownHost = useOwnHost();
  const onOwnHost = useCallback((s: { hostId: string }) => enabled && ownHost !== null && s.hostId === ownHost, [enabled, ownHost]);
  // Agents grouped by the folder they work in: one entry per distinct cwd.
  const byCwd = useAgents({ where: (a) => withAgents && visibleAgent(a) && onOwnHost(a), groupBy: (a) => a.cwd });
  // Sorted and distinct, so the key only changes when the set of folders does, not their order.
  // A workspace's own folder is asked about too: a workspace with one agent is drawn as one row.
  const byDirectory = useWorkspaces({ where: (w) => visibleWorkspace(w) && onOwnHost(w), groupBy: (w) => w.directory });
  const cwds = useMemo(
    () => [...new Set([...byCwd, ...byDirectory].map((g) => g.key).filter((c) => c.length > 0))].sort(),
    [byCwd, byDirectory],
  );
  const cwdsKey = cwds.join("\n");
  const query = useQuery({
    queryKey: ["atrium", "worktrees", ownHost, cwdsKey],
    queryFn: async ({ signal }) => {
      const found = new Map<string, Extract<WorktreeInfo, { kind: "git" }>>();
      if (ownHost === null) return found;
      for (let i = 0; i < cwds.length; i += MAX_WORKTREE_CWDS) {
        if (signal.aborted) return found;
        const { hostId, worktrees } = await fetchWorktrees({ cwds: cwds.slice(i, i + MAX_WORKTREE_CWDS) });
        // Another daemon answers now (the sidebar was moved to another host, or ownHost was only
        // a guess): its folders are not ownHost's. Learn its name; the next round asks its own sessions.
        if (hostId !== null && hostId !== ownHost) {
          queryClient.setQueryData(OWN_HOST_KEY, hostId);
          return new Map<string, Extract<WorktreeInfo, { kind: "git" }>>();
        }
        for (const [cwd, info] of Object.entries(worktrees)) {
          if (info.kind === "git") found.set(worktreeKey(ownHost, cwd), info);
        }
      }
      return found;
    },
    enabled: enabled && ownHost !== null && cwds.length > 0,
    staleTime: WORKTREE_REFRESH_MS,
    refetchInterval: WORKTREE_REFRESH_MS,
    refetchIntervalInBackground: false,
    placeholderData: keepPreviousData,
    // React Query keeps equal JSON by itself, but not a Map: without this every refresh redraws the sidebar.
    structuralSharing: (previous, next) => keepSame(previous, next),
    retry: 1,
  });
  const remote = useRemoteWorktrees(enabled, withAgents, ownHost);
  // A failed refresh (or a server without project.worktrees) keeps the last answer, or none: the
  // rows lose their badge at worst and the sidebar is unaffected. An answer is only kept for the
  // host it was asked of: when the host becomes unknown or changes, the badges go rather than freeze.
  const last = useRef<{ host: string | null; map: ReadonlyMap<string, Extract<WorktreeInfo, { kind: "git" }>> }>({ host: null, map: NO_WORKTREES });
  if (last.current.host !== ownHost) last.current = { host: ownHost, map: NO_WORKTREES };
  if (ownHost !== null && query.data && query.isPlaceholderData === false) last.current = { host: ownHost, map: query.data };
  const own = enabled ? last.current.map : NO_WORKTREES;
  return useMemo(() => remote.size ? new Map([...remote, ...own]) : own, [own, remote]);
}

/**
 * Other hosts' folders, from what Paseo already reports about their workspaces. No Atrium on
 * those hosts is needed. Paseo names no default branch or detached HEAD there, so a main checkout
 * gets no badge (as on its default branch) and only linked worktrees show their branch and folder.
 * An agent gets the badge of the workspace it runs in only when it works in that folder itself.
 */
function useRemoteWorktrees(enabled: boolean, withAgents: boolean, ownHost: string | null): ReadonlyMap<string, Extract<WorktreeInfo, { kind: "git" }>> {
  const elsewhere = (s: { hostId: string }) => enabled && ownHost !== null && s.hostId !== ownHost;
  // The hooks hand out refs; the facts needed travel in the group keys.
  const workspaceGroups = useWorkspaces({ where: w => visibleWorkspace(w) && elsewhere(w),
    groupBy: w => JSON.stringify([w.hostId, w.id, w.kind, w.directory, w.projectRootPath, w.branch]) });
  const agentGroups = useAgents({ where: a => withAgents && visibleAgent(a) && elsewhere(a),
    groupBy: a => JSON.stringify([a.hostId, a.cwd, a.workspaceId]) });
  const signature = JSON.stringify([workspaceGroups.map(g => g.key).sort(), agentGroups.map(g => g.key).sort()]);
  // Rebuilt only when what it says changes, so rows do not redraw on every snapshot.
  return useMemo(() => {
    const [w, a] = JSON.parse(signature) as [string[], string[]];
    const workspaces = w.map(key => {
      const [hostId, id, kind, directory, projectRootPath, branch] = JSON.parse(key) as [string, string, WorkspaceFacts["kind"], string, string | null, string | null];
      return { hostId, id, kind, directory, projectRootPath, branch };
    });
    const agents = a.map(key => { const [hostId, cwd, workspaceId] = JSON.parse(key) as [string, string, string | null]; return { hostId, cwd, workspaceId }; });
    const entries = remoteWorktreeEntries(workspaces, agents);
    return entries.length ? new Map(entries) : NO_WORKTREES;
  }, [signature]);
}
