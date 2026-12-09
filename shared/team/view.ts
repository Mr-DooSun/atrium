import type { TeamMember, TeamRecord, TeamRole, TeamSession } from "./model";

export type TeamDisplayState = "draft" | "running" | "waiting" | "idle" | "blocked" | "error" |
  "paused" | "completion-pending" | "closing" | "closed" | "cancelled";

export interface TeamAgentView {
  team: TeamRecord;
  session: TeamSession | TeamMember;
  kind: "planner" | "leader" | "previous-leader" | "member";
  role?: TeamRole;
}

export interface WaitingRole {
  role: TeamRole;
  queued: number;
}

const entityKey = (hostId: string, id: string) => JSON.stringify([hostId, id]);

export function isVisibleTeam(team: TeamRecord): boolean {
  return team.status !== "closed" && team.status !== "cancelled";
}

/** A role is shown as waiting before its first member starts, or while requests await launch. */
export function waitingRoles(team: TeamRecord): WaitingRole[] {
  if (team.status === "closed" || team.status === "cancelled" || team.status === "closing") return [];
  return team.composition.roles.flatMap(role => {
    const members = team.members.filter(member => member.roleId === role.id && member.status !== "cancelled");
    const pending = members.filter(member => member.status === "queued" || (member.status === "creating" && !member.agentId));
    return !members.length || pending.length ? [{ role, queued: pending.length }] : [];
  });
}

export function teamDisplayState(team: TeamRecord): TeamDisplayState {
  switch (team.status) {
    case "draft": return "draft";
    case "paused": return "paused";
    case "completion-pending": return "completion-pending";
    case "closing": return "closing";
    case "closed": return "closed";
    case "cancelled": return "cancelled";
  }
  const sessions = [team.leader, ...team.members].filter(session => session !== null);
  if (sessions.some(session => ["failed", "creation-failed", "missing"].includes(session.status))) return "error";
  if (sessions.some(session => session.status === "blocked")) return "blocked";
  if (team.status === "starting" || sessions.some(session => session.status === "running" || session.status === "creating")) return "running";
  if (waitingRoles(team).length) return "waiting";
  return "idle";
}

export interface TeamViewIndex {
  byAgent(hostId: string, agentId: string): TeamAgentView | undefined;
  inWorkspace(hostId: string, workspaceId: string): readonly TeamRecord[];
  inProject(hostId: string, projectId: string): readonly TeamRecord[];
}

/** View-only joins. No parent links are inferred or rewritten here. */
export function indexTeamViews(teams: readonly TeamRecord[]): TeamViewIndex {
  const agents = new Map<string, TeamAgentView>();
  const workspaces = new Map<string, TeamRecord[]>();
  const projects = new Map<string, TeamRecord[]>();
  for (const team of teams) {
    if (!isVisibleTeam(team)) continue;
    const addSession = (session: TeamSession | TeamMember | null, kind: TeamAgentView["kind"], role?: TeamRole) => {
      if (session?.agentId && session.status !== "archived" && session.status !== "removed") {
        agents.set(entityKey(team.hostId, session.agentId), { team, session, kind, ...(role ? { role } : {}) });
      }
    };
    addSession(team.planner, "planner");
    addSession(team.leader, "leader");
    for (const leader of team.previousLeaders) addSession(leader, "previous-leader");
    const roles = new Map(team.composition.roles.map(role => [role.id, role]));
    for (const member of team.members) addSession(member, "member", roles.get(member.roleId));

    if (team.workspaceId) append(workspaces, entityKey(team.hostId, team.workspaceId), team);
    append(projects, entityKey(team.hostId, team.projectId), team);
  }
  return {
    byAgent: (hostId, agentId) => agents.get(entityKey(hostId, agentId)),
    inWorkspace: (hostId, workspaceId) => workspaces.get(entityKey(hostId, workspaceId)) ?? [],
    inProject: (hostId, projectId) => projects.get(entityKey(hostId, projectId)) ?? [],
  };
}

function append(map: Map<string, TeamRecord[]>, key: string, team: TeamRecord): void {
  const existing = map.get(key);
  if (existing) existing.push(team);
  else map.set(key, [team]);
}

export interface TeamSidebarSnapshot {
  hostId: string | null;
  generation: number;
  records: readonly TeamRecord[];
}

export function resetTeamSidebarHost(snapshot: TeamSidebarSnapshot, hostId: string | null): TeamSidebarSnapshot {
  return snapshot.hostId === hostId ? snapshot : { hostId, generation: snapshot.generation + 1, records: [] };
}

/** A disconnected or replaced subscription cannot revive records from its old generation. */
export function applyTeamSidebarSnapshot(snapshot: TeamSidebarSnapshot, generation: number, records: readonly TeamRecord[]): TeamSidebarSnapshot {
  if (snapshot.generation !== generation || snapshot.hostId === null) return snapshot;
  return { ...snapshot, records: records.filter(team => team.hostId === snapshot.hostId) };
}
