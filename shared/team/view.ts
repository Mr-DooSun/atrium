import { isRoleHelper, roleStaffing, unconfirmedMessage, type TeamMember, type TeamRecord, type TeamRole, type TeamSession } from "./model";
import type { TreeNode } from "../tree";

export type TeamDisplayState = "draft" | "running" | "unconfirmed" | "waiting" | "idle" | "blocked" | "error" |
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

/** A submitted report is not proof of quiescence. Keep its durable lifecycle, but expose
 * actual activity (including late turns and pending sends) until all team sessions settle.
 * "unconfirmed": nothing runs, but a message to one of them may or may not have arrived. */
export function completionActivity(team: TeamRecord): "running" | "blocked" | "unconfirmed" | null {
  if (team.status !== "completion-pending") return null;
  const sessions = [team.planner, team.leader, ...team.previousLeaders, ...team.members]
    .filter(session => session !== null && !["archived", "removed", "cancelled", "queued", "missing"].includes(session.status));
  if (sessions.some(session => session?.status === "blocked")) return "blocked";
  if (sessions.some(session => (session?.pendingMessage && !unconfirmedMessage(session)) || session?.status === "running" || session?.status === "creating")) return "running";
  return sessions.some(session => session && unconfirmedMessage(session)) ? "unconfirmed" : null;
}

/** Whether nothing in the team (or in that one session of it) works and only the delivery of a
 * message is unconfirmed. */
export function onlyUnconfirmed(team: TeamRecord, sessionId: string | null = null): boolean {
  const sessions = [team.planner, team.leader, ...team.previousLeaders, ...team.members]
    .filter(session => session !== null && (sessionId === null || session.id === sessionId));
  return sessions.some(session => !!session && !!unconfirmedMessage(session)) &&
    !sessions.some(session => session && (["running", "blocked", "creating"].includes(session.status) || (session.pendingMessage && session.status !== "missing" && !unconfirmedMessage(session))));
}

function failed(session: TeamSession | TeamMember): boolean {
  return session.status === "failed" || session.status === "creation-failed" || session.status === "missing";
}

function live(session: TeamSession | TeamMember): boolean {
  return session.status === "creating" || session.status === "running" || session.status === "idle" || session.status === "blocked";
}

function teamFailed(team: TeamRecord): boolean {
  if (team.leader && failed(team.leader)) return true;
  return !(team.leader && live(team.leader)) && !team.members.some(live);
}

/** Failed members another session took over: a later live holder of the same single role. Pool
 * members and same-role helpers run independently, so their failures are never taken over. */
export function supersededMemberFailures(team: TeamRecord): Set<string> {
  const single = new Set(team.composition.roles.filter(role => roleStaffing(role) === "single").map(role => role.id));
  const latest = new Map<string, number>();
  for (const member of team.members) {
    if (!live(member) || !single.has(member.roleId) || isRoleHelper(team, member)) continue;
    latest.set(member.roleId, Math.max(latest.get(member.roleId) ?? -Infinity, Date.parse(member.createdAt)));
  }
  return new Set(team.members.filter(member => {
    if (!failed(member) || isRoleHelper(team, member)) return false;
    const replacement = latest.get(member.roleId);
    return replacement !== undefined && replacement > Date.parse(member.createdAt);
  }).map(member => member.id));
}

/** The failed members a partial warning counts: sessions, not roles, leaving out the ones another
 * session took over. None unless the team is starting or active and has not failed as a whole. */
export function countedMemberFailures(team: TeamRecord): TeamMember[] {
  if ((team.status !== "active" && team.status !== "starting") || teamFailed(team)) return [];
  const superseded = supersededMemberFailures(team);
  return team.members.filter(member => failed(member) && !superseded.has(member.id));
}

/** How many members a partial warning counts as failed (countedMemberFailures). */
export function teamMemberFailures(team: TeamRecord): number {
  return countedMemberFailures(team).length;
}

export function teamDisplayState(team: TeamRecord): TeamDisplayState {
  switch (team.status) {
    case "draft": return "draft";
    case "paused": return "paused";
    case "completion-pending": return completionActivity(team) ?? "completion-pending";
    case "closing": return "closing";
    case "closed": return "closed";
    case "cancelled": return "cancelled";
  }
  if (teamFailed(team)) return "error";
  const sessions = [team.leader, ...team.members].filter(session => session !== null);
  if (sessions.some(session => session.status === "blocked")) return "blocked";
  if (team.status === "starting" || sessions.some(session => session.status === "running" || session.status === "creating")) return "running";
  if (sessions.some(unconfirmedMessage)) return "unconfirmed";
  if (waitingRoles(team).length) return "waiting";
  return "idle";
}

export interface TeamViewIndex {
  byAgent(hostId: string, agentId: string): TeamAgentView | undefined;
  inWorkspace(hostId: string, workspaceId: string): readonly TeamRecord[];
  inProject(hostId: string, projectId: string): readonly TeamRecord[];
}

/** View-only joins. No parent links are inferred or rewritten here. */
export function indexTeamViews(teams: readonly TeamRecord[], options: { sidebar?: boolean } = {}): TeamViewIndex {
  const agents = new Map<string, TeamAgentView>();
  const workspaces = new Map<string, TeamRecord[]>();
  const projects = new Map<string, TeamRecord[]>();
  for (const team of teams) {
    if (!isVisibleTeam(team)) continue;
    if (options.sidebar && teamListCategory(team) === "configuring") continue;
    const addSession = (session: TeamSession | TeamMember | null, kind: TeamAgentView["kind"], role?: TeamRole) => {
      if (session?.agentId && session.status !== "archived" && session.status !== "removed") {
        agents.set(entityKey(team.hostId, session.agentId), { team, session, kind, ...(role ? { role } : {}) });
      }
    };
    if (!options.sidebar) addSession(team.planner, "planner");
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


export interface ProjectTeamRows {
  readonly team: TeamRecord;
  readonly roots: readonly TreeNode[];
}

/** Stable, host-scoped presentation key. Never a daemon entity ID. */
export const projectTeamRowKey = (team: TeamRecord) => "__project-team__" + entityKey(team.hostId, team.id);

interface EntityRef { readonly hostId: string; readonly id: string }

/**
 * Team membership is explicit, not inferred from a shared workspace or title. Move only whole
 * root subtrees into the team section: their real parentage and archive/delete accounting remain
 * unchanged. Multiple independent roots can share a workspace, and a member may run in any of
 * the team's worktrees. Never invent a second row for an agent already in a subtree.
 */
export function partitionProjectTeams(
  project: EntityRef,
  roots: readonly TreeNode[],
  view: TeamViewIndex,
  agentRefs: ReadonlyMap<string, EntityRef>,
  workspaceRefs: ReadonlyMap<string, EntityRef>,
): { readonly roots: readonly TreeNode[]; readonly teams: readonly ProjectTeamRows[] } {
  const teams = view.inProject(project.hostId, project.id);
  const rows = new Map(teams.map(team => [team.id, [] as TreeNode[]]));
  const plain: TreeNode[] = [];
  for (const root of roots) {
    const agentKey = root.kind === "agent" ? root.key : root.agentKey;
    const agent = agentKey ? agentRefs.get(agentKey) : undefined;
    let team = agent ? view.byAgent(agent.hostId, agent.id)?.team : undefined;
    // Only newly provisioned, explicitly owned empty workspaces may move into the team.
    // Legacy workspaces could have ordinary users and must not be claimed.
    if (!agentKey && root.kind === "workspace") {
      const workspace = workspaceRefs.get(root.key);
      if (workspace) {
        const owners = view.inWorkspace(workspace.hostId, workspace.id);
        if (owners.length === 1 && owners[0].workspaceOwnership === "dedicated") team = owners[0];
      }
    }
    const group = team?.hostId === project.hostId && team.projectId === project.id ? rows.get(team.id) : undefined;
    if (group) group.push(root);
    else plain.push(root);
  }
  return { roots: plain, teams: teams.map(team => ({ team, roots: rows.get(team.id)! })) };
}

/** Saved session groups cannot move team subtrees out of their owning project. */
export function projectTeamNodeKeys(teams: readonly ProjectTeamRows[]): ReadonlySet<string> {
  const keys = new Set<string>();
  const walk = (node: TreeNode) => {
    keys.add(node.key);
    node.children.forEach(walk);
  };
  teams.forEach(group => group.roots.forEach(walk));
  return keys;
}

function append(map: Map<string, TeamRecord[]>, key: string, team: TeamRecord): void {
  const existing = map.get(key);
  if (existing) existing.push(team);
  else map.set(key, [team]);
}

/** Management categories track lifecycle, except submitted reports awaiting active session settlement. */
export type TeamListCategory = "operating" | "completion-pending" | "configuring" | "ended";

export function teamListCategory(team: TeamRecord): TeamListCategory {
  if (!isVisibleTeam(team)) return "ended";
  if (team.status === "completion-pending") return completionActivity(team) ? "operating" : "completion-pending";
  if (team.status === "draft" || team.status === "starting") return "configuring";
  return "operating";
}

/** Legacy terminal records used updatedAt as their last known closure time. */
export function teamClosedAt(team: TeamRecord): string | null {
  return isVisibleTeam(team) ? null : team.closedAt ?? team.updatedAt;
}

/** Project navigation includes operational teams only; management retains every record. */
export function indexSidebarTeamViews(teams: readonly TeamRecord[]): TeamViewIndex {
  return indexTeamViews(teams, { sidebar: true });
}
