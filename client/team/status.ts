import type { TeamMemberStatus, TeamRecord, TeamSessionStatus, TeamStatus, TeamWorktree } from "../../shared/team/model";
import { proposalState } from "./form";
import { teamStartFailed } from "./management-logic";
import { completionActivity, teamDisplayState } from "../../shared/team/view";

export const TEAM_STATUS = {
  draft: "statusDraft", starting: "statusStarting", active: "statusActive", paused: "statusPaused", "completion-pending": "statusCompletionPending",
  closing: "statusClosing", closed: "statusClosed", cancelled: "statusCancelled",
} as const satisfies Record<TeamStatus, string>;

/** A draft whose planner is still starting or designing the team reads as "generating", not a plain draft. */
export function isTeamGenerating(team: TeamRecord): boolean {
  const state = proposalState(team);
  return state === "proposalStarting" || state === "proposalAnalyzing";
}

/** The planner's stored questions wait for the user; no session is blocked meanwhile. */
export const plannerAsks = (team: TeamRecord): boolean => proposalState(team) === "proposalQuestions";

export function teamStatusLabel(team: TeamRecord): (typeof TEAM_STATUS)[TeamStatus] | "statusGenerating" | "statusWorking" | "statusAwaitingReply" | "statusStartFailed" | "statusUnconfirmed" {
  const activity = completionActivity(team);
  if (teamDisplayState(team) === "unconfirmed" || proposalState(team) === "proposalUnconfirmed") return "statusUnconfirmed";
  if (activity) return activity === "running" ? "statusWorking" : "statusAwaitingReply";
  if (teamStartFailed(team)) return "statusStartFailed";
  if (plannerAsks(team)) return "statusAwaitingReply";
  return isTeamGenerating(team) ? "statusGenerating" : TEAM_STATUS[team.status];
}
export const TEAM_SESSION_STATUS = {
  creating: "sessionCreating", "creation-failed": "sessionCreationFailed", idle: "sessionIdle", running: "sessionRunning",
  blocked: "sessionBlocked", failed: "sessionFailed", missing: "sessionMissing", archived: "sessionArchived", cancelled: "sessionCancelled",
  queued: "sessionQueued", removed: "sessionRemoved",
} as const satisfies Record<TeamSessionStatus | TeamMemberStatus | "removed", string>;

export const TEAM_WORKTREE_STATUS = {
  queued: "sessionQueued", creating: "worktreeCreating", created: "worktreeCreated", "creation-failed": "sessionCreationFailed",
  retained: "worktreeRetained", deleted: "worktreeDeleted", cancelled: "sessionCancelled",
} as const satisfies Record<TeamWorktree["status"], string>;

/** Aggregate observed activity, distinct from the persisted lifecycle status. */
export const TEAM_DISPLAY_STATUS = {
  draft: "statusDraft", running: "sessionRunning", waiting: "waitingRole", idle: "sessionIdle",
  blocked: "sessionBlocked", unconfirmed: "statusUnconfirmed", error: "sessionFailed", paused: "statusPaused",
  "completion-pending": "statusCompletionPending", closing: "statusClosing",
  closed: "statusClosed", cancelled: "statusCancelled",
} as const satisfies Record<import("../../shared/team/view").TeamDisplayState, string>;

/** Compact, host-scoped activity for the directory and its sidebar entry. A genuinely
 * blocked session is waiting for input; idle sessions and unassigned roles are not.
 * "approval" is only a plan waiting for the user's go-ahead, a real choice. A lead's finished
 * report is "done": nothing is stuck on the user, so it reads as news, not as a request. */
export const TEAM_ACTIVITY = {
  reply: { label: "statusAwaitingReply", tone: "warning" },
  approval: { label: "statusAwaitingApproval", tone: "warning" },
  unconfirmed: { label: "statusUnconfirmed", tone: "warning" },
  error: { label: "sessionFailed", tone: "danger" },
  generating: { label: "statusGenerating", tone: "running" },
  working: { label: "statusWorking", tone: "running" },
  done: { label: "statusCompletionPending", tone: "success" },
  closing: { label: "statusClosing", tone: "running" },
  paused: { label: "statusPaused", tone: "muted" },
  idle: { label: "sessionIdle", tone: "muted" },
} as const;
export type TeamActivity = keyof typeof TEAM_ACTIVITY;

const CREATION_STATUS = {
  planning: { label: "statusGenerating", activity: "generating" },
  launching: { label: "statusStarting", activity: "generating" },
  reply: { label: "statusAwaitingReply", activity: "reply" },
  approval: { label: "statusAwaitingApproval", activity: "approval" },
  unconfirmed: { label: "statusUnconfirmed", activity: "unconfirmed" },
  failed: { label: "sessionCreationFailed", activity: "error" },
  checking: { label: "proposalChecking", activity: null },
  missingProposal: { label: "proposalMissing", activity: null },
} as const;

export type TeamCreationStatus = typeof CREATION_STATUS[keyof typeof CREATION_STATUS];

/** Creation progress comes from the saved planner and leader, including after navigation. */
export function teamCreationStatus(team: TeamRecord): TeamCreationStatus | null {
  if (team.status === "starting") {
    const state = teamDisplayState(team);
    if (state === "error") return CREATION_STATUS.failed;
    if (state === "blocked") return CREATION_STATUS.reply;
    return CREATION_STATUS.launching;
  }
  switch (proposalState(team)) {
    case "proposalStarting":
    case "proposalAnalyzing": return CREATION_STATUS.planning;
    case "proposalBlocked":
    case "proposalQuestions": return CREATION_STATUS.reply;
    case "proposalUnconfirmed": return CREATION_STATUS.unconfirmed;
    case "proposalChecking": return CREATION_STATUS.checking;
    case "proposalReady": return CREATION_STATUS.approval;
    case "proposalFailed": return CREATION_STATUS.failed;
    case "proposalMissing": return CREATION_STATUS.missingProposal;
    default: return null;
  }
}

export function teamActivity(team: TeamRecord): TeamActivity | null {
  const creation = teamCreationStatus(team);
  if (creation) return creation.activity;
  switch (teamDisplayState(team)) {
    case "blocked": return "reply";
    case "unconfirmed": return "unconfirmed";
    case "error": return "error";
    case "completion-pending": return "done";
    case "running": return "working";
    case "closing": return "closing";
    case "paused": return "paused";
    case "waiting":
    case "idle": return "idle";
    default: return null;
  }
}

/** What the sidebar row counts for the user (docs/agent-team-plan.md): teams at work, sessions
 * waiting for the user's answer, what failed, and leads that reported done. */
export interface SidebarTeamCounts {
  /** Atrium and automatic teams that are working (or still being designed). */
  working: number;
  /** Sessions blocked on the user's answer, in teams or alone, plus plans waiting for a go-ahead. */
  waiting: number;
  /** Teams that failed and members that failed. */
  failures: number;
  /** Teams whose lead reported done. */
  done: number;
}

/** Counts the sidebar row shows. `records` are the host's Atrium teams; `autos` its automatic
 * teams; `agents` every live session outside Atrium teams (lone ones too), so a lone session
 * waiting for an answer counts once and a team session never twice. */
export function sidebarTeamCounts(records: readonly TeamRecord[], hostId: string,
  autos: readonly { activity: TeamActivity }[], agents: readonly { status: string }[], failedMembers = 0): SidebarTeamCounts {
  const counts: SidebarTeamCounts = { working: 0, waiting: 0, failures: failedMembers, done: 0 };
  for (const team of records) {
    if (team.hostId !== hostId || ["closed", "cancelled"].includes(team.status)) continue;
    const activity = teamActivity(team);
    if (activity === "working" || activity === "generating") counts.working++;
    // A draft waits for its go-ahead, or for answers to its planner's questions.
    if (activity === "approval" || plannerAsks(team)) counts.waiting++;
    if (activity === "error") counts.failures++;
    if (activity === "done") counts.done++;
    counts.waiting += [team.planner, team.leader, ...team.members].filter(session => session?.status === "blocked").length;
  }
  for (const auto of autos) {
    if (auto.activity === "working") counts.working++;
    if (auto.activity === "error") counts.failures++;
  }
  counts.waiting += agents.filter(agent => agent.status === "blocked").length;
  return counts;
}

/** Team-only actions and the agent finishes already represented by them on one host. */
export function teamAttention(records: readonly TeamRecord[], hostId: string) {
  const byId = new Map<string, TeamRecord>();
  for (const team of records) {
    if (team.hostId !== hostId) continue;
    const previous = byId.get(team.id);
    if (!previous || previous.revision <= team.revision) byId.set(team.id, team);
  }

  const excludedSessions = new Set<string>();
  const representedFinishes = new Set<string>();
  let approvals = 0;
  let reports = 0;
  for (const team of byId.values()) {
    if (team.status === "closed" || team.status === "cancelled") {
      for (const session of [team.planner, team.leader, ...team.previousLeaders, ...team.members]) {
        if (session?.agentId) excludedSessions.add(session.agentId);
      }
      continue;
    }
    if (proposalState(team) === "proposalReady" || plannerAsks(team)) {
      approvals++;
      if (team.planner?.agentId) representedFinishes.add(team.planner.agentId);
    }
    if (team.status === "completion-pending" && !completionActivity(team)) {
      reports++;
      if (team.leader?.agentId) representedFinishes.add(team.leader.agentId);
    }
  }
  return { approvals, reports, excludedSessions, representedFinishes };
}
