import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type { TeamRecord } from "../../shared/team/model";
import { allAgents, allWorkspaces, inspectLooseWorktree, type LooseWorktreeState } from "./cleanup";
import { sessionEntries } from "./operations";

type Paseo = PluginHandlerContext["paseo"];
type Workspace = Awaited<ReturnType<typeof allWorkspaces>>[number];
type Agent = Awaited<ReturnType<typeof allAgents>>[number];
type Terminal = { workspaceId: string; cwd: string };

export type SweepKeptReason = "pinned" | "busy" | "in-use" | "no-history" | "team-active" | "team-retained" | "archive-failed" |
  Exclude<LooseWorktreeState, "safe" | "deleted" | "not-applicable">;
export interface SweepResult {
  archived: string[];
  kept: { id: string; reason: SweepKeptReason }[];
  /** Closed teams owning one of the swept workspaces; their own cleanup decides those. */
  teams: string[];
}

const terminalTeam = (team: TeamRecord) => team.status === "closed" || team.status === "cancelled";

/** Workspace IDs a team record names, with the team. A deleted or cancelled worktree no longer counts. */
function teamClaims(teams: readonly TeamRecord[]): Map<string, TeamRecord[]> {
  const claims = new Map<string, TeamRecord[]>();
  const add = (id: string | null | undefined, team: TeamRecord) => {
    if (!id) return;
    const list = claims.get(id) ?? [];
    if (!list.includes(team)) list.push(team);
    claims.set(id, list);
  };
  for (const team of teams) {
    // An active team holds every workspace it names. A closed one only its own checkouts: a
    // project folder it merely shared is free again once its sessions are archived.
    if (!terminalTeam(team)) {
      add(team.workspaceId, team);
      for (const { session } of sessionEntries(team)) add(session.workspaceId, team);
    } else if (team.workspaceOwnership === "dedicated") add(team.workspaceId, team);
    for (const tree of team.worktrees) if (tree.status !== "deleted" && tree.status !== "cancelled") add(tree.workspaceId, team);
  }
  return claims;
}

/**
 * Archive the workspaces every session has left. Paseo archives a session but keeps its
 * workspace, so Paseo's own sidebar goes on listing it however the session was archived
 * (another device, a closed team, another tool). Atrium's sidebar only hid such rows.
 *
 * A workspace qualifies once it has archived sessions and no live one, nothing runs there and no
 * terminal is open. A plain folder is then archived as is: Paseo keeps its files. A worktree is
 * archived only when nothing in it is uncommitted and the project's branch already has its work,
 * because archiving removes the folder (the branch stays). A workspace a team record names is
 * left to that team: an active team keeps it, a closed team's own cleanup decides.
 */
export async function sweepEmptyWorkspaces(paseo: Paseo, teams: readonly TeamRecord[], options: { only?: ReadonlySet<string>; dryRun?: boolean } = {}): Promise<SweepResult> {
  const result: SweepResult = { archived: [], kept: [], teams: [] };
  const [agents, workspaces] = await Promise.all([allAgents(paseo), allWorkspaces(paseo)]);
  const listed = await paseo.terminals.list();
  // An unreadable terminal list is uncertainty: archive nothing rather than close a live shell.
  if (!Array.isArray(listed.entries)) return result;
  const terminals: Terminal[] = listed.entries;
  const claims = teamClaims(teams);
  const byWorkspace = new Map<string, Agent[]>();
  for (const agent of agents) {
    if (!agent.workspaceId) continue;
    const list = byWorkspace.get(agent.workspaceId) ?? [];
    list.push(agent);
    byWorkspace.set(agent.workspaceId, list);
  }
  const keep = (id: string, reason: SweepKeptReason) => { result.kept.push({ id, reason }); };
  for (const workspace of workspaces) {
    if (options.only && !options.only.has(workspace.id)) continue;
    if (workspace.internal || workspace.background) continue;
    // Archiving a workspace with no project removes its empty folder, and its archived chats must
    // stay restorable. Paseo does not list these to a plugin today; this holds once it does.
    if (workspace.projectId === null) continue;
    const sessions = byWorkspace.get(workspace.id) ?? [];
    // Only workspaces a session ran in: one never used stays, as in Atrium's sidebar.
    if (!sessions.length) { if (options.only) keep(workspace.id, "no-history"); continue; }
    if (sessions.some(agent => !agent.archivedAt)) { if (options.only) keep(workspace.id, "in-use"); continue; }
    if (workspace.pinnedAt) { keep(workspace.id, "pinned"); continue; }
    if (workspace.archivingAt || workspace.status === "running" || workspace.status === "needs_input" ||
        workspace.scripts?.some(script => script.lifecycle === "running")) { keep(workspace.id, "busy"); continue; }
    if (terminals.some(terminal => terminal.workspaceId === workspace.id)) { keep(workspace.id, "in-use"); continue; }
    const owners = claims.get(workspace.id) ?? [];
    if (owners.some(team => !terminalTeam(team))) { keep(workspace.id, "team-active"); continue; }
    if (owners.length) {
      for (const team of owners) if (!result.teams.includes(team.id)) result.teams.push(team.id);
      keep(workspace.id, "team-retained");
      continue;
    }
    if (workspace.workspaceKind === "worktree") {
      const state = await inspectLooseWorktree(paseo, workspace, agents, terminals);
      if (state !== "safe") { keep(workspace.id, state === "deleted" || state === "not-applicable" ? "unknown" : state); continue; }
    }
    if (options.dryRun) { result.archived.push(workspace.id); continue; }
    try {
      const archived = await paseo.workspaces.archive(workspace.id);
      if (archived.workspaceId !== workspace.id) throw new Error("archive-mismatch");
      result.archived.push(workspace.id);
    } catch { keep(workspace.id, "archive-failed"); }
  }
  return result;
}

/** Collects the workspaces of archived sessions and sweeps them once archiving settles: one
 * archive cascades through a family, and each member reports on its own. The caller that
 * finds work waiting runs it with its own context, which stays valid while it is awaited. */
export function createSweepQueue<Context>(run: (context: Context, only: ReadonlySet<string>) => Promise<void>, delayMs = 4_000) {
  let pending = new Set<string>();
  let chain: Promise<void> = Promise.resolve();
  let stopped = false;
  return {
    async add(workspaceId: string | null, context: Context): Promise<void> {
      if (!workspaceId || stopped) return;
      pending.add(workspaceId);
      await new Promise(resolve => setTimeout(resolve, delayMs));
      const next = chain.then(async () => {
        if (stopped || !pending.size) return;
        const only = pending;
        pending = new Set();
        await run(context, only).catch(() => {});
      });
      chain = next;
      await next;
    },
    stop() { stopped = true; pending.clear(); },
  };
}
