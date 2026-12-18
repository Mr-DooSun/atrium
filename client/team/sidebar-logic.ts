import type { TeamMember, TeamRecord, TeamRole } from "../../shared/team/model";
import { teamListCategory, teamMemberFailures, type TeamAgentView, type TeamViewIndex, type ProjectTeamRows } from "../../shared/team/view";
import type { TreeNode } from "../../shared/tree";
import { teamCreationStatus, type TeamCreationStatus } from "./status";

type Ref = { hostId: string; id: string };
const identity = (hostId: string, id: string) => JSON.stringify([hostId, id]);

/** Paseo's generated worktree folder may use the workspace ID with a hyphen in
 * place of its underscore. Suppress only this exact internal name for an
 * explicitly owned team workspace, not a user's custom folder or branch. */
export function hideTeamWorktreeFolder(team: TeamRecord | undefined, workspace: Ref | undefined, folder: string | null | undefined): boolean {
  if (!team || !workspace || workspace.hostId !== team.hostId || !folder) return false;
  const owned = team.workspaceOwnership === "dedicated" && team.workspaceId === workspace.id ||
    team.worktrees.some(tree => tree.workspaceId === workspace.id && tree.status !== "deleted" && tree.status !== "cancelled");
  if (!owned || !/^wks[-_][0-9a-f]+$/i.test(workspace.id)) return false;
  return folder === workspace.id || folder === workspace.id.replace(/^wks_/, "wks-");
}

export interface ProjectTeamCreation {
  team: TeamRecord;
  status: TeamCreationStatus;
}

/** Project navigation for configuration records. Session membership is indexed separately. */
export function indexProjectTeamCreations(records: readonly TeamRecord[]) {
  const projects = new Map<string, ProjectTeamCreation[]>();
  for (const team of records) {
    const status = teamCreationStatus(team);
    if (!status) continue;
    const key = identity(team.hostId, team.projectId);
    const entries = projects.get(key) ?? [];
    entries.push({ team, status });
    projects.set(key, entries);
  }
  return (project: Ref): readonly ProjectTeamCreation[] => projects.get(identity(project.hostId, project.id)) ?? [];
}

function addOwner(map: Map<string, Set<string>>, key: string, owner: string) {
  const owners = map.get(key) ?? new Set<string>();
  owners.add(owner);
  map.set(key, owners);
}

/** A checkout label can outlive the entire team. Only records from that
 * workspace's host put it under the team sidebar's presentation rules. */
export function indexWorkspaceClaims(records: readonly TeamRecord[]) {
  const claims = new Map<string, Set<string>>();
  for (const team of records) {
    const owner = identity(team.hostId, team.id);
    // Include legacy primary bindings for ambiguity checks, not exclusive ownership.
    if (team.workspaceId) addOwner(claims, identity(team.hostId, team.workspaceId), owner);
    for (const tree of team.worktrees) {
      if (!tree.workspaceId || tree.status === "cancelled" || tree.status === "deleted") continue;
      addOwner(claims, identity(team.hostId, tree.workspaceId), owner);
    }
  }
  return (ref: Ref) => claims.get(identity(ref.hostId, ref.id))?.size ?? 0;
}

/** Hide only sessions that the persisted team roster explicitly owns. A currently visible
 * membership always wins over old records, and host collisions never count as ownership. */
export function excludedTeamRows(records: readonly TeamRecord[], visible: TeamViewIndex, claims = indexWorkspaceClaims(records)) {
  const excludedAgents = new Map<string, Set<string>>();
  const excludedWorkspaces = new Map<string, Set<string>>();
  for (const team of records) {
    const owner = identity(team.hostId, team.id);
    for (const session of [team.planner, team.leader, ...team.previousLeaders, ...team.members]) {
      if (session?.agentId && !visible.byAgent(team.hostId, session.agentId)) {
        addOwner(excludedAgents, identity(team.hostId, session.agentId), owner);
      }
    }
    if (team.workspaceId && team.workspaceOwnership === "dedicated" &&
        ["configuring", "ended"].includes(teamListCategory(team)) &&
        visible.inWorkspace(team.hostId, team.workspaceId).length === 0) {
      addOwner(excludedWorkspaces, identity(team.hostId, team.workspaceId), owner);
    }
    // Additional worktree records are explicit ownership, independent of session membership.
    // An archived member can leave an empty workspace with retained work; the directory
    // manages that worktree, while the project session tree must not expose it as a new chat.
    for (const worktree of team.worktrees) {
      if (!worktree.workspaceId || worktree.status === "cancelled" || worktree.status === "deleted") continue;
      const key = identity(team.hostId, worktree.workspaceId);
      if (visible.inWorkspace(team.hostId, worktree.workspaceId).length === 0) {
        addOwner(excludedWorkspaces, key, owner);
      }
    }
  }
  return (node: TreeNode, agentRefs: ReadonlyMap<string, Ref>, workspaceRefs: ReadonlyMap<string, Ref>): boolean => {
    // Never rewrite parentage or the tree used by archive/delete. Preserve a parent if any
    // descendant might be ordinary, on another team, or not yet resolved in the live SDK.
    const ownerOf = (row: TreeNode): string | undefined => {
      const agentKey = row.kind === "agent" ? row.key : row.agentKey;
      const ref = agentKey ? agentRefs.get(agentKey) : workspaceRefs.get(row.key);
      if (!ref) return undefined;
      const key = identity(ref.hostId, ref.id);
      if (!agentKey && claims(ref) !== 1) return undefined;
      const owners = (agentKey ? excludedAgents : excludedWorkspaces).get(key);
      if (owners?.size !== 1) return undefined;
      return owners.values().next().value;
    };
    const owner = ownerOf(node);
    const belongs = (row: TreeNode): boolean => ownerOf(row) === owner && row.children.every(belongs);
    return owner !== undefined && belongs(node);
  };
}

/** Only strip a single UI-generated marker, when the exact unprefixed launch name is known.
 * Do not trim a user's own # name or mutate a launch record / SDK snapshot. */
export function teamSessionTitle(title: string | null | undefined, view: TeamAgentView): string {
  const launchTitle = view.session.launchTitle;
  const fallback = view.kind === "member" ? view.role?.name : view.team.composition.name;
  const name = title || launchTitle || fallback || view.team.composition.name;
  const expected = launchTitle ?? fallback;
  return expected && name === "# " + expected ? expected : name;
}

/** A team's own subtree names members by their role. Outside it the explicit affiliation
 * remains important; a customized name must also remain discoverable inside the subtree.
 * Inside a role group the heading already names the role, so a row shows its request ID. */
export function teamSessionPresentation(title: string | null | undefined, view: TeamAgentView, roleLabel: string, inOwnTeam: boolean, mergedLeader = false, inRoleGroup = false) {
  const name = teamSessionTitle(title, view);
  const defaultName = view.session.launchTitle ?? (view.kind === "member" ? view.role?.name : view.team.composition.name);
  if (!inOwnTeam) return { title: name, customName: undefined };
  const shown = mergedLeader && view.kind === "leader" ? view.team.composition.name
    : inRoleGroup && view.kind === "member" ? view.session.id : roleLabel;
  return { title: shown, customName: title && name !== defaultName && name !== roleLabel ? name : undefined };
}

/** The first non-blank line of a member's task, for a one-line row summary. */
export function taskSummary(task: string): string {
  return task.split("\n").map(line => line.trim()).find(Boolean) ?? "";
}

/** Several members of one role under the same parent, drawn as one foldable heading. Display only:
 * it holds the real tree nodes unchanged and is never an archive, delete or drag target. */
export interface TeamRoleGroup {
  kind: "role-group";
  key: string;
  team: TeamRecord;
  role: TeamRole;
  nodes: readonly TreeNode[];
  members: readonly TeamMember[];
}
export type TeamChildRow = { kind: "row"; node: TreeNode } | TeamRoleGroup;

/** Groups sibling rows that are members of the same team role. A group takes the place of its
 * first member; a role with one member under this parent stays an ordinary row. */
export function groupTeamRoleRows(parentKey: string, children: readonly TreeNode[], viewOf: (node: TreeNode) => TeamAgentView | undefined): TeamChildRow[] {
  const groups = new Map<string, { team: TeamRecord; role: TeamRole; nodes: TreeNode[]; members: TeamMember[] }>();
  const keyOf = new Map<TreeNode, string>();
  for (const node of children) {
    const view = viewOf(node);
    if (view?.kind !== "member" || !view.role || !("roleId" in view.session)) continue;
    const key = "__team-role__" + JSON.stringify([view.team.hostId, view.team.id, parentKey, view.role.id]);
    const group = groups.get(key) ?? { team: view.team, role: view.role, nodes: [], members: [] };
    group.nodes.push(node);
    group.members.push(view.session);
    groups.set(key, group);
    keyOf.set(node, key);
  }
  const rows: TeamChildRow[] = [];
  const emitted = new Set<string>();
  for (const node of children) {
    const key = keyOf.get(node);
    const group = key ? groups.get(key) : undefined;
    if (!key || !group || group.nodes.length < 2) { rows.push({ kind: "row", node }); continue; }
    if (emitted.has(key)) continue;
    emitted.add(key);
    rows.push({ kind: "role-group", key, ...group });
  }
  return rows;
}

/** "Running" is work in progress (including waiting on a permission); "idle" finished its turn
 * and waits, the same word the session status uses. */
export function teamRoleGroupCounts(members: readonly Pick<TeamMember, "status">[]): { running: number; idle: number } {
  return {
    running: members.filter(member => ["running", "blocked", "creating"].includes(member.status)).length,
    idle: members.filter(member => member.status === "idle").length,
  };
}

/** A group nobody is working in starts folded; an explicit fold or unfold is kept either way. */
export function teamRoleGroupFolded(key: string, counts: { running: number; idle: number }, collapsed: ReadonlySet<string>, expanded: ReadonlySet<string>): boolean {
  if (collapsed.has(key)) return true;
  if (expanded.has(key)) return false;
  return counts.running === 0;
}

/** The current leader can replace the team heading only when it has a visible root row.
 * Other roots are still independent sessions: callers may nest them for presentation only. */
export function projectTeamLeaderRoot(group: ProjectTeamRows, agentRefs: ReadonlyMap<string, Ref>, hidden: (node: TreeNode) => boolean): TreeNode | undefined {
  const leader = group.team.leader;
  if (!leader?.agentId || ["archived", "missing", "removed", "cancelled"].includes(leader.status)) return undefined;
  return group.roots.find(node => {
    const key = node.kind === "agent" ? node.key : node.agentKey;
    const ref = key ? agentRefs.get(key) : undefined;
    return ref?.hostId === group.team.hostId && ref.id === leader.agentId && !hidden(node);
  });
}

/** UI-only fold/reveal tree. Never pass this node to archive, delete or reorder operations. */
export function mergedTeamFoldNode(leader: TreeNode, peers: readonly TreeNode[]): TreeNode {
  return peers.length ? { ...leader, children: [...leader.children, ...peers] } : leader;
}

/** The header counts affected members across this host, separately from counts of teams. */
export function sidebarMemberFailures(teams: readonly TeamRecord[], hostId: string): number {
  return teams.reduce((sum, team) => team.hostId === hostId ? sum + teamMemberFailures(team) : sum, 0);
}

/** Active roster counts do not include queue reservations, historical sessions or the leader. */
export function activeTeamMembers(team: Pick<TeamRecord, "members">): { n: number; running: number } {
  const current = team.members.filter(member => !!member.agentId && !["archived", "removed", "cancelled", "missing"].includes(member.status));
  return { n: current.length, running: current.filter(member => member.status === "running").length };
}

/** The team tree already shows its parent checkout. Suppress only a member's identical
 * inherited workspace in its own team section; keep distinct or unresolved checkouts visible. */
export function showTeamCheckout(view: TeamAgentView | undefined, workspaceId: string | undefined, inOwnTeam: boolean): boolean {
  if (!inOwnTeam || !workspaceId || view?.kind !== "member") return true;
  const member = view.team.members.find(entry => entry.id === view.session.id);
  if (!member) return true;
  const parentWorkspace = member.parentMemberId
    ? view.team.members.find(entry => entry.id === member.parentMemberId)?.workspaceId
    : view.team.leader?.workspaceId ?? view.team.workspaceId;
  return !parentWorkspace || parentWorkspace !== workspaceId;
}
