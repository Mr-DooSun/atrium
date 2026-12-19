import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type { TeamRecord } from "../../shared/team/model";
import { agentFamily } from "../../shared/agent-family";
import { allAgents, allWorkspaces } from "./cleanup";
import { sessionEntries } from "./operations";
import { sweepEmptyWorkspaces, type SweepResult } from "./workspace-sweep";

type Paseo = PluginHandlerContext["paseo"];
type Agent = Awaited<ReturnType<typeof allAgents>>[number];
type Workspace = Awaited<ReturnType<typeof allWorkspaces>>[number];

/** A session Atrium's team record has finished while Paseo still lists it as open. */
export interface AuditSession {
  teamId: string;
  teamName: string;
  agentId: string;
  title: string | null;
  /** "team-ended": the team is closed or cancelled. "session-archived": the record archived this session. */
  reason: "team-ended" | "session-archived";
}
export interface AuditWorkspace { id: string; name: string | null; worktree: boolean; reason: string }
export interface ArchiveAudit {
  sessions: AuditSession[];
  /** Workspaces every session has left and the sweep would archive now. */
  archivable: AuditWorkspace[];
  /** Workspaces every session has left that stay, with the reason (changes, unmerged, pinned...). */
  kept: AuditWorkspace[];
  /** Teams whose closure has not finished. */
  closing: { teamId: string; teamName: string }[];
}
export interface ArchiveRepair {
  archivedSessions: string[];
  skippedSessions: { agentId: string; reason: "busy" | "descendants" | "unavailable" | "archive-failed" }[];
  sweep: SweepResult;
}

const ended = (team: TeamRecord) => team.status === "closed" || team.status === "cancelled";
const label = (value: unknown) => typeof value === "string" && value.trim() ? value.trim() : null;
const workspaceName = (workspace: Workspace) => {
  const named = workspace as { title?: unknown; name?: unknown };
  return label(named.title) ?? label(named.name);
};

/**
 * Sessions a team record says are over (archived, or in a closed team) that Paseo still has
 * open. Only agents that exist, on this host, are compared; a missing one is already gone.
 */
export function recordedButOpen(teams: readonly TeamRecord[], agents: readonly Agent[]): AuditSession[] {
  const byId = new Map(agents.map(agent => [agent.id, agent]));
  const found: AuditSession[] = [];
  for (const team of teams) {
    for (const { session } of sessionEntries(team)) {
      if (!session.agentId) continue;
      const over = ended(team) ? "team-ended" as const : session.status === "archived" ? "session-archived" as const : null;
      if (!over) continue;
      const agent = byId.get(session.agentId);
      if (!agent || agent.archivedAt) continue;
      found.push({ teamId: team.id, teamName: team.composition.name, agentId: agent.id, title: label((agent as { title?: unknown }).title), reason: over });
    }
  }
  return found;
}

/** Compare the three places archive state lives on this host, without changing anything. */
export async function auditArchiveState(paseo: Paseo, teams: readonly TeamRecord[]): Promise<ArchiveAudit> {
  const [agents, workspaces, sweep] = await Promise.all([
    allAgents(paseo), allWorkspaces(paseo), sweepEmptyWorkspaces(paseo, teams, { dryRun: true }),
  ]);
  const byId = new Map(workspaces.map(workspace => [workspace.id, workspace]));
  const describe = (id: string, reason: string): AuditWorkspace => {
    const workspace = byId.get(id);
    return { id, name: workspace ? workspaceName(workspace) : null, worktree: workspace?.workspaceKind === "worktree", reason };
  };
  return {
    sessions: recordedButOpen(teams, agents),
    archivable: sweep.archived.map(id => describe(id, "archivable")),
    kept: sweep.kept.map(({ id, reason }) => describe(id, reason)),
    closing: teams.filter(team => team.status === "closing").map(team => ({ teamId: team.id, teamName: team.composition.name })),
  };
}

/**
 * Archive the sessions found by recordedButOpen, each re-read first: one that started working
 * again, or that has an open session under it the record does not know, is left alone. Paseo
 * cascades an archive to children, so a family goes leaf first.
 */
export async function archiveRecordedSessions(paseo: Paseo, teams: readonly TeamRecord[], hostId: string): Promise<Pick<ArchiveRepair, "archivedSessions" | "skippedSessions">> {
  const agents = await allAgents(paseo);
  const wanted = new Set(recordedButOpen(teams, agents).map(session => session.agentId));
  const archivedSessions: string[] = [];
  const skippedSessions: ArchiveRepair["skippedSessions"] = [];
  const family = agentFamily([...wanted], agents, hostId);
  if (family.collision) {
    for (const agentId of wanted) skippedSessions.push({ agentId, reason: "descendants" });
    return { archivedSessions, skippedSessions };
  }
  // Every open session in the family must be one the record ended.
  const strangers = new Set(family.members.filter(agent => !agent.archivedAt && !wanted.has(agent.id)).map(agent => agent.id));
  for (const agent of family.members) {
    if (!wanted.has(agent.id)) continue;
    // A child left open (a stranger, or one skipped above) would go with this archive.
    if (agentFamily([agent.id], agents, hostId).members.some(member => member.id !== agent.id &&
        (strangers.has(member.id) || skippedSessions.some(skipped => skipped.agentId === member.id)))) {
      skippedSessions.push({ agentId: agent.id, reason: "descendants" });
      continue;
    }
    try {
      const handle = paseo.agents.ref(agent.id);
      const current = (await handle.refresh())?.agent;
      if (!current || current.id !== agent.id) { skippedSessions.push({ agentId: agent.id, reason: "unavailable" }); continue; }
      if (current.archivedAt) { archivedSessions.push(agent.id); continue; }
      if (!["idle", "closed", "error"].includes(current.status) || current.activeTurn || current.pendingPermissions?.length) {
        skippedSessions.push({ agentId: agent.id, reason: "busy" });
        continue;
      }
      await handle.archive();
      archivedSessions.push(agent.id);
    } catch { skippedSessions.push({ agentId: agent.id, reason: "archive-failed" }); }
  }
  return { archivedSessions, skippedSessions };
}
