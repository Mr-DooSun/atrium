import type { TeamMemberStatus, TeamRecord, TeamSessionStatus, TeamStatus, TeamWorktree } from "../../shared/team/model";
import { proposalState } from "./form";

export const TEAM_STATUS = {
  draft: "statusDraft", starting: "statusStarting", active: "statusActive", paused: "statusPaused", "completion-pending": "statusCompletionPending",
  closing: "statusClosing", closed: "statusClosed", cancelled: "statusCancelled",
} as const satisfies Record<TeamStatus, string>;

/** A draft whose planner is still starting or designing the team reads as "generating", not a plain draft. */
export function isTeamGenerating(team: TeamRecord): boolean {
  const state = proposalState(team);
  return state === "proposalStarting" || state === "proposalAnalyzing";
}

export function teamStatusLabel(team: TeamRecord): (typeof TEAM_STATUS)[TeamStatus] | "statusGenerating" {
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
