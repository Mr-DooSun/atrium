import { completionActivity } from "../../shared/team/view";
import type { TeamMember, TeamRecord, TeamSession, TeamStatus } from "../../shared/team/model";

export type TeamSessionEntry =
  | { kind: "planner" | "leader" | "previous-leader"; session: TeamSession }
  | { kind: "member"; session: TeamMember };

export function teamSessions(team: TeamRecord): TeamSessionEntry[] {
  return [
    ...(team.leader ? [{ kind: "leader" as const, session: team.leader }] : []),
    ...team.members.map((session) => ({ kind: "member" as const, session })),
    ...team.previousLeaders.map((session) => ({ kind: "previous-leader" as const, session })),
    ...(team.planner ? [{ kind: "planner" as const, session: team.planner }] : []),
  ];
}

/** Session identity is explicit. A shared workspace or a coincidentally named team never suffices. */
export function findManagementTeam(teams: readonly TeamRecord[], hostId: string, workspaceId: string, agentId: string): TeamRecord | null {
  if (!hostId || !workspaceId || !agentId) return null;
  const matches = teams.filter((team) => team.hostId === hostId).flatMap((team) =>
    teamSessions(team).filter(({ session }) => session.agentId === agentId && session.workspaceId === workspaceId).map(() => team));
  return matches.length === 1 ? matches[0] : null;
}

export function canEditTeamConfiguration(status: TeamStatus): boolean {
  // Approving a change to a reported team sets it back to work (the report no longer stands).
  return status === "active" || status === "paused" || status === "completion-pending";
}

export function roleInUse(team: TeamRecord, roleId: string): boolean {
  return team.members.some((member) => member.roleId === roleId);
}

export function allUsedRolesRetained(team: TeamRecord, roles: readonly { id: string }[]): boolean {
  const ids = new Set(roles.map(({ id }) => id));
  return team.members.every((member) => ids.has(member.roleId));
}

/** A start whose lead never came up: creation failed, or its first turn ended in an error, or its
 * agent vanished. Retry starts it again (a fresh lead for a failed one); ending the team gives up. */
export function teamStartFailed(team: TeamRecord): boolean {
  return team.status === "starting" && !!team.leader && ["creation-failed", "failed", "missing"].includes(team.leader.status);
}

export function teamControlAvailability(team: TeamRecord) {
  const status = team.status;
  const leader = team.leader;
  const unsettled = teamSessions(team).some(({ session }) =>
    ["running", "blocked", "creating", "creation-failed", "missing"].includes(session.status));
  return {
    pause: status === "active" || status === "completion-pending" || (status === "paused" && unsettled),
    // A reported team needs no resume: messaging its lead, or the lead using the team tools again,
    // sets it back to active. Only the user's own pause, or a lead waiting for its first prompt, does.
    resume: (status === "paused" || (status === "active" && leader?.deferLaunchPrompt === true))
      && !!leader?.agentId && ["idle", "running", "blocked", "failed"].includes(leader.status),
    replace: ["active", "paused", "completion-pending"].includes(status) && !!leader,
    close: ["starting", "active", "paused", "completion-pending", "closing"].includes(status) && !completionActivity(team),
    edit: canEditTeamConfiguration(status),
  };
}

export function sessionControlAvailability(team: TeamRecord, entry: TeamSessionEntry) {
  const { kind, session } = entry;
  const status = session.status;
  const liveTeam = !["closed", "cancelled", "closing"].includes(team.status);
  const terminal = ["archived", "removed", "cancelled"].includes(status);
  const canInteract = liveTeam && !terminal;
  const canSpeak = (kind === "leader" || kind === "member") && team.status === "active" ||
    // Writing to a reported team's lead asks for more work and sets the team back to active.
    (kind === "leader" && team.status === "completion-pending") ||
    (kind === "planner" && team.status === "draft");
  return {
    open: !!session.agentId && !terminal && status !== "missing",
    send: canInteract && canSpeak && !!session.agentId && ["idle", "running", "blocked", "failed"].includes(status),
    stop: canInteract && !!session.agentId && ["running", "blocked"].includes(status),
    archive: canInteract && kind !== "leader" && status !== "missing",
    cancelQueued: canInteract && kind === "member" && status === "queued",
    retry: canInteract && (
      (kind === "planner" && team.status === "draft" && ["creating", "creation-failed"].includes(status)) ||
      (kind === "leader" && ((team.status === "starting") || (team.status === "paused" && ["creating", "creation-failed"].includes(status)))) ||
      (kind === "member" && team.status === "active" && ["queued", "creating", "creation-failed"].includes(status))
    ),
  };
}

/** Native wide screens have no sticky panel: when details open for a card further down, the page
 * scrolls back once so the panel's top is in view. Null when the panel's top is already visible. */
export function detailsPanelScrollTarget(scrollOffset: number, panelTop: number, margin: number): number | null {
  const target = Math.max(0, panelTop - margin);
  return scrollOffset > target ? target : null;
}
