import type { TeamMemberStatus, TeamRecord, TeamSessionStatus, TeamStatus, TeamWorktree } from "../../shared/team/model";
import { proposalState } from "./form";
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

export function teamStatusLabel(team: TeamRecord): (typeof TEAM_STATUS)[TeamStatus] | "statusGenerating" | "statusWorking" | "statusAwaitingReply" {
  const activity = completionActivity(team);
  if (activity) return activity === "running" ? "statusWorking" : "statusAwaitingReply";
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
  blocked: "sessionBlocked", error: "sessionFailed", paused: "statusPaused",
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
  error: { label: "sessionFailed", tone: "danger" },
  generating: { label: "statusGenerating", tone: "running" },
  working: { label: "statusWorking", tone: "running" },
  done: { label: "statusCompletionPending", tone: "success" },
  closing: { label: "statusClosing", tone: "running" },
  paused: { label: "statusPaused", tone: "muted" },
  idle: { label: "sessionIdle", tone: "muted" },
} as const;
export type TeamActivity = keyof typeof TEAM_ACTIVITY;

export function teamActivity(team: TeamRecord): TeamActivity | null {
  const proposal = proposalState(team);
  if (proposal === "proposalBlocked") return "reply";
  if (proposal === "proposalReady") return "approval";
  if (proposal === "proposalFailed") return "error";
  if (isTeamGenerating(team)) return "generating";
  switch (teamDisplayState(team)) {
    case "blocked": return "reply";
    case "error": return "error";
    case "completion-pending": return "done";
    case "running": return team.status === "starting" ? "generating" : "working";
    case "closing": return "closing";
    case "paused": return "paused";
    case "waiting":
    case "idle": return "idle";
    default: return null;
  }
}

/** Each current team contributes once. Ordered so requests for attention appear first. */
export function summarizeTeamActivity(teams: readonly TeamRecord[], hostId: string) {
  const counts = new Map<TeamActivity, number>();
  for (const team of teams) {
    if (team.hostId !== hostId) continue;
    const activity = teamActivity(team);
    if (activity) counts.set(activity, (counts.get(activity) ?? 0) + 1);
  }
  return (Object.keys(TEAM_ACTIVITY) as TeamActivity[]).flatMap(activity => {
    const count = counts.get(activity);
    return count ? [{ activity, count }] : [];
  });
}

export const TEAM_BADGE = {
  ...TEAM_ACTIVITY,
  memberFailures: { label: "memberFailures", tone: "warning" },
} as const;
type TeamBadge = keyof typeof TEAM_BADGE;

/** Which activity speaks for all teams when only one fits (docs/design/ui-ux-standards.md §5.2).
 * Idle never takes the badge: a quiet sidebar means nothing needs the user. */
export const TEAM_ACTIVITY_PRIORITY = ["error", "reply", "approval", "memberFailures", "generating", "working", "done", "closing", "paused"] as const satisfies readonly TeamBadge[];

export function topTeamActivity(summary: readonly { activity: TeamActivity; count: number }[], failedMembers = 0): { activity: TeamBadge; count: number } | null {
  for (const activity of TEAM_ACTIVITY_PRIORITY) {
    if (activity === "memberFailures" && failedMembers > 0) return { activity, count: failedMembers };
    const entry = summary.find(item => item.activity === activity && item.count > 0);
    if (entry) return entry;
  }
  return null;
}
