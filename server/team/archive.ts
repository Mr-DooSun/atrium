import type { TeamRecord } from "../../shared/team/model";
import { hasTeamOwnershipHint, type TeamArchivePlan, type TeamArchiveTarget } from "../../shared/team/archive-rpc";
import { agentFamily } from "../../shared/agent-family";
import { hasRunningBackgroundWork } from "../../shared/background-work";
import { allAgents, allWorkspaces } from "./cleanup";
import { sessionEntries } from "./operations";
import { plannedAgentId, plannedTeamWorkspaceId, plannedWorktreeWorkspaceId } from "./sessions";

type Agent = Awaited<ReturnType<typeof allAgents>>[number];
type Workspace = Awaited<ReturnType<typeof allWorkspaces>>[number];
const historical = (status: string) => ["archived", "removed", "cancelled"].includes(status);
const terminal = (team: TeamRecord) => ["closed", "cancelled"].includes(team.status);
const busy = (agent: Agent) => !agent.archivedAt && (!["idle", "closed", "error", "failed"].includes(agent.status) ||
  !!agent.activeTurn || !!agent.pendingPermissions.length || agent.attentionReason === "permission");

/** Full daemon snapshot + owner records. No labels, UI parent adoption, or workspace co-location
 * can confer team ownership. Labels can only deny an otherwise ordinary operation.
 * Archiving keeps the team record and its goal image paths, so the files stay with the
 * history until the user deletes the record. */
export function calculateTeamArchive(target: TeamArchiveTarget, teams: readonly TeamRecord[], agents: readonly Agent[], workspaces: readonly Workspace[]): TeamArchivePlan {
  const hostTeams = teams.filter(team => team.hostId === target.hostId);
  const plain = (blockedReason: TeamArchivePlan["blockedReason"] = null, agentIds: string[] = []): TeamArchivePlan => ({
    kind: "ordinary", teamId: null, revision: null, sessionId: null, agentIds: agentIds.sort(), extraAgentIds: [], blockedReason,
  });
  const records = hostTeams.flatMap(team => sessionEntries(team).map(({session, kind}) => ({team, session, kind,
    agentId: plannedAgentId(team.hostId, team.id, session.id)})));
  const members = (id: string) => records.filter(r => r.agentId === id || r.session.agentId === id);
  const owners = (id: string) => hostTeams.filter(team =>
    team.workspaceOwnership === "dedicated" && (team.workspaceId === id || plannedTeamWorkspaceId(team.hostId, team.id) === id) ||
    team.worktrees.some(w => w.status !== "deleted" && (w.workspaceId === id || plannedWorktreeWorkspaceId(team.hostId, team.id, w.id) === id)));
  let team: TeamRecord | undefined;
  let entry: typeof records[number] | undefined;
  let kind: TeamArchivePlan["kind"] = "close";
  if (target.kind === "team") {
    team = hostTeams.find(t => t.id === target.id);
    if (!team) return plain("unavailable");
  } else if (target.kind === "agent") {
    const matches = members(target.id);
    if (matches.length > 1) return plain("ambiguous");
    entry = matches[0]; team = entry?.team;
    if (entry && team) kind = entry.session.id === team.leader?.id || entry.kind === "planner" ? "close" : "member";
  } else {
    const matches = owners(target.id);
    if (matches.length > 1) return plain("ambiguous");
    team = matches[0];
  }
  const active = agents.filter(agent => !agent.archivedAt);
  if (!team) {
    const agent = agents.find(a => a.id === target.id);
    const workspace = workspaces.find(w => w.id === target.id);
    if (target.kind === "agent" && !agent || target.kind === "workspace" && !workspace) return plain("unavailable");
    const roots = target.kind === "agent" ? [target.id] : active.filter(a => a.workspaceId === target.id).map(a => a.id);
    // Workspace rows may first archive their root, which cascades across workspaces.
    const family = agentFamily(roots, agents, target.hostId);
    const all = family.members.filter(a => !a.archivedAt);
    if (family.collision) return plain("foreign-descendants", all.map(a => a.id));
    if (all.some(a => members(a.id).length || hasTeamOwnershipHint(a) || a.workspaceId && owners(a.workspaceId).length) ||
        target.kind === "agent" && !!agent && hasTeamOwnershipHint(agent) || target.kind === "workspace" && !!workspace && hasTeamOwnershipHint(workspace))
      return plain(target.kind === "workspace" ? "shared-workspace" : "foreign-descendants", all.map(a => a.id));
    // A legacy shared binding can have queued/no visible sessions; do not archive it under the team.
    if (target.kind === "workspace" && hostTeams.some(t => !terminal(t) && (t.workspaceId === target.id || sessionEntries(t).some(e => e.session.workspaceId === target.id))))
      return plain("shared-workspace", all.map(a => a.id));
    // Archiving ends what the sessions left running. Closing a team is not held back by it.
    return plain(all.some(a => busy(a) || hasRunningBackgroundWork(a)) || target.kind === "workspace" && !!workspace && (workspace.archivingAt || ["running", "needs_input"].includes(workspace.status)) ? "busy" : null, all.map(a => a.id));
  }
  const selected = kind === "member" && entry ? [entry] : records.filter(r => r.team.id === team!.id);
  const ids = new Set(selected.map(r => r.agentId));
  const actual = active.filter(a => ids.has(a.id));
  const plan: TeamArchivePlan = {kind, teamId: team.id, revision: team.revision,
    sessionId: kind === "member" ? entry!.session.id : null,
    agentIds: actual.map(a => a.id).sort(), extraAgentIds: [], blockedReason: null};
  if (terminal(team) || entry && historical(entry.session.status)) return {...plan, blockedReason: "historical-session"};
  if (selected.some(r => r.session.agentId !== null && r.session.agentId !== r.agentId) ||
      actual.some(a => members(a.id).length !== 1 || selected.find(r => r.agentId === a.id)?.session.workspaceId !== a.workspaceId))
    return {...plan, blockedReason: "ambiguous"};
  const family = agentFamily(plan.agentIds, agents, target.hostId);
  // A cross-host cascade is never eligible for the extra-session consent flow.
  if (family.collision) return { ...plan, blockedReason: "foreign-descendants" };
  const extra = family.members.filter(child => !child.archivedAt && !ids.has(child.id));
  // Another team's session (or one claiming to be) under ours is never archived along.
  if (extra.some(a => members(a.id).length || hasTeamOwnershipHint(a) || !!a.workspaceId && owners(a.workspaceId).some(other => other.id !== team!.id)))
    return {...plan, blockedReason: "foreign-descendants"};
  const withExtra = {...plan, extraAgentIds: extra.map(a => a.id).sort()};
  // A session that is gone takes no message any more, so one still recorded for it holds nothing back.
  // The record may say "missing" of one that is back.
  const gone = (r: typeof records[number]) => r.session.status === "missing" && !actual.some(a => a.id === r.agentId);
  if (actual.some(busy) || extra.some(busy) || selected.some(r => !historical(r.session.status) && !gone(r) && !!r.session.pendingMessage)) return {...withExtra, blockedReason: "busy"};
  // A session nobody has written to holds no work; one that was used needs the user's consent.
  if (!target.includeDescendants && extra.some(a => a.lastUserMessageAt != null)) return {...withExtra, blockedReason: "foreign-descendants"};
  if (kind === "member" && team.status === "closing") return {...withExtra, blockedReason: "unavailable"};
  return withExtra;
}
