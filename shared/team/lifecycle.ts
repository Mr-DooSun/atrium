import { TeamRecordSchema, type TeamComposition, type TeamRecord, type TeamOrigin, type TeamStatus } from "./model";
import { plannerQuestionsOff, type TeamPlanning } from "./planning";

const transitions: Readonly<Record<TeamStatus, readonly TeamStatus[]>> = {
  draft: ["starting", "cancelled"],
  starting: ["active", "closing"],
  active: ["paused", "completion-pending", "closing"],
  paused: ["active", "closing"],
  "completion-pending": ["active", "paused", "closing"],
  closing: ["closed"],
  closed: [],
  cancelled: [],
};

export function canTransitionTeam(from: TeamStatus, to: TeamStatus): boolean {
  return transitions[from].includes(to);
}

/** Lifecycle changes are explicit; a session becoming idle never completes a team. */
export function transitionTeam(
  team: TeamRecord,
  to: TeamStatus,
  updatedAt: string,
  completionReport?: string,
): TeamRecord {
  if (!canTransitionTeam(team.status, to)) throw new Error("invalid-team-transition");
  return TeamRecordSchema.parse({
    ...team,
    status: to,
    completionReport: to === "completion-pending"
      ? completionReport ?? null
      : to === "active" || to === "paused" ? null : team.completionReport,
    updatedAt,
    ...(to === "closed" || to === "cancelled" ? { closedAt: updatedAt } : {}),
    revision: team.revision + 1,
  });
}

export function createTeamDraft(input: {
  id: string;
  hostId: string;
  projectId: string;
  workspaceId: string | null;
  origin?: TeamOrigin;
  planning?: TeamPlanning;
  composition: TeamComposition;
  createdAt: string;
}): TeamRecord {
  return TeamRecordSchema.parse({
    ...input,
    status: "draft",
    planner: null,
    leader: null,
    previousLeaders: [],
    members: [],
    worktrees: [],
    tasks: [],
    completionReport: null,
    updatedAt: input.createdAt,
    revision: 0,
  });
}

/** Configuration only: a clone starts without old sessions, reservations or worktree ownership. */
export function cloneTeamDraft(
  source: TeamRecord,
  target: { id: string; projectId: string; createdAt: string; name?: string },
): TeamRecord {
  if (target.id === source.id) throw new Error("duplicate-team-id");
  return createTeamDraft({
    id: target.id,
    hostId: source.hostId,
    projectId: target.projectId,
    workspaceId: null,
    // The choice is configuration; the questions and answers belonged to the source's planner.
    ...(plannerQuestionsOff(source.planning) ? { planning: { questions: "off" as const } } : {}),
    composition: { ...source.composition, name: target.name ?? source.composition.name },
    createdAt: target.createdAt,
  });
}
