import { isModeUnselected, type AdjustedAiField } from "../../shared/team/ai-compat";
import { DEFAULT_TEAM_LIMITS, TeamCompositionSchema, isLeaderUnchosen, type AiSelection, type LeaderAiSource, type TeamComposition, type TeamLimits, type TeamRecord, type TeamRolePermissions, type TeamRoleStaffing } from "../../shared/team/model";
import { newGroupId } from "../../shared/session-groups";
import { suggestTeamName } from "./team-name";

export const LIMIT_FIELDS = ["concurrentMembers", "totalMembers", "delegationDepth"] as const;
export type LimitField = typeof LIMIT_FIELDS[number];
type LimitInput = Record<LimitField, string | null>;

export interface RoleForm {
  id: string;
  name: string;
  instructions: string;
  ai: AiSelection | null;
  permissions: TeamRolePermissions;
  /** Absent means "pool" (a new member per request); a new role starts as "single". */
  staffing?: TeamRoleStaffing;
}
export interface TeamForm {
  name: string;
  /** "user" once the user types a name; until then the name follows the goal (and the planner). */
  nameSource?: "auto" | "user";
  goal: string;
  plannerAi: AiSelection | null;
  leaderAi: AiSelection | null;
  /** Absent only for drafts saved before the source was recorded. */
  leaderAiSource?: LeaderAiSource;
  leaderInstructions: string;
  limits: LimitInput;
  roles: RoleForm[];
}

export interface LastAiSelections {
  plannerAi: AiSelection;
  leaderAi: AiSelection;
  roleAi: AiSelection | null;
}

export function newTeamId(): string {
  return newGroupId();
}

/** Only the planner is remembered. A lead remembered from an earlier team would reach the new
 * planner as an apparent choice and pull every proposed role toward that provider family. */
export function blankTeamForm(defaults: Pick<LastAiSelections, "plannerAi"> | null = null): TeamForm {
  return {
    name: "", nameSource: "auto", goal: "",
    plannerAi: defaults?.plannerAi ?? null,
    leaderAi: null, leaderAiSource: "inherited",
    leaderInstructions: "",
    limits: { concurrentMembers: String(DEFAULT_TEAM_LIMITS.concurrentMembers), totalMembers: String(DEFAULT_TEAM_LIMITS.totalMembers), delegationDepth: String(DEFAULT_TEAM_LIMITS.delegationDepth) },
    roles: [],
  };
}

/** False while the lead slot only holds the planner's own settings. */
export function isLeaderChosen(composition: TeamComposition): boolean {
  return !isLeaderUnchosen(composition);
}

/** True when a lead or role has an execution mode left for the user to choose (start is refused). */
export function needsModeChoice(composition: Pick<TeamComposition, "leaderAi" | "roles">): boolean {
  return [composition.leaderAi, ...composition.roles.map(role => role.ai)].some(isModeUnselected);
}

/** Fields the server moved to the closest supported value for this role (null: the lead). */
export function aiAdjustmentFields(composition: Pick<TeamComposition, "aiAdjustments">, roleId: string | null): AdjustedAiField[] {
  return composition.aiAdjustments?.find(entry => entry.roleId === roleId)?.fields ?? [];
}

/** Editing the name makes it the user's; clearing it hands naming back to the goal/planner. */
export function teamNamePatch(name: string): Pick<TeamForm, "name" | "nameSource"> {
  return { name, nameSource: name.trim() ? "user" : "auto" };
}

/** The name the draft will be saved with when the user leaves the field blank. */
export function displayedTeamName(form: Pick<TeamForm, "name" | "goal">): string {
  return form.name.trim() || suggestTeamName(form.goal);
}

/** A new role starts from a lead the user or planner actually chose, never from the planner's own
 * placeholder copied into the lead slot. */
export function newRoleAi(form: Pick<TeamForm, "plannerAi" | "leaderAi" | "leaderAiSource">, remembered: AiSelection | null,
  withDefaultMode: (ai: AiSelection | null) => AiSelection | null = ai => ai): AiSelection | null {
  const base = remembered ?? (form.leaderAi && form.leaderAiSource && form.leaderAiSource !== "inherited" ? form.leaderAi : form.plannerAi);
  // A new role stores the team default mode explicitly (null would launch in an asking mode).
  // The user can still pick "provider default" on the role afterwards.
  return withDefaultMode(base);
}

export function roleForm(defaultAi: AiSelection | null): RoleForm {
  // A new role is one member, like a person on a team; "pool" is chosen deliberately.
  return { id: newTeamId(), name: "", instructions: "", ai: defaultAi, permissions: { canDelegate: false, canCreateWorktree: false }, staffing: "single" };
}

const displayLimit = (limit: number | null): string | null => limit === null ? null : String(limit);
export function editTeamForm(stored: TeamComposition): TeamForm {
  // Server corrections are a notice about the stored proposal; a saved edit never carries them.
  const { aiAdjustments: _notice, ...composition } = stored;
  return {
    ...composition,
    // A lead nobody chose is only the planner's own settings. Show it as unchosen so the user (or
    // the planner) picks a lead deliberately; saving still stores the placeholder as "inherited".
    ...(isLeaderUnchosen(composition) ? { leaderAi: null, leaderAiSource: "inherited" as const } : {}),
    limits: {
      concurrentMembers: displayLimit(composition.limits.concurrentMembers),
      totalMembers: displayLimit(composition.limits.totalMembers),
      delegationDepth: displayLimit(composition.limits.delegationDepth),
    },
  };
}

function parseLimit(value: string | null): number | null | undefined {
  if (value === null) return null;
  if (!/^\d+$/.test(value)) return undefined;
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : undefined;
}

/** Draft creation needs a planner profile. The leader defaults to it only until a proposal or
 * explicit leader selection changes the unapproved draft. An approved composition has no blanks. */
export function buildTeamComposition(form: TeamForm): TeamComposition | null {
  const limits = Object.fromEntries(LIMIT_FIELDS.map((key) => [key, parseLimit(form.limits[key])]));
  if (LIMIT_FIELDS.some((key) => limits[key] === undefined)) return null;
  const parsed = TeamCompositionSchema.safeParse({
    ...form,
    name: displayedTeamName(form),
    // Legacy forms (no source) keep whatever name they had; a blank name is always generated.
    ...(form.name.trim() ? form.nameSource ? { nameSource: form.nameSource } : {} : { nameSource: "auto" }),
    goal: form.goal.trim(),
    leaderAi: form.leaderAi ?? form.plannerAi,
    ...(form.leaderAi === null ? { leaderAiSource: "inherited" } : form.leaderAiSource ? { leaderAiSource: form.leaderAiSource } : {}),
    limits: limits as TeamLimits,
  });
  return parsed.success ? parsed.data : null;
}

/** Snapshot and RPC responses may arrive in either order. Teams are persisted and never removed;
 * retain the newest revision of each team and discard records belonging to a foreign host. */
export function mergeTeamRecords(previous: readonly TeamRecord[], incoming: readonly TeamRecord[], hostId: string): TeamRecord[] {
  const records = new Map(previous.filter((team) => team.hostId === hostId).map((team) => [team.id, team]));
  for (const team of incoming) {
    if (team.hostId !== hostId) continue;
    const existing = records.get(team.id);
    if (!existing || existing.revision <= team.revision) records.set(team.id, team);
  }
  return [...records.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
}

export function teamsInScope(teams: readonly TeamRecord[], hostId: string, projectId: string): TeamRecord[] {
  return teams.filter((team) => team.hostId === hostId && team.projectId === projectId);
}

export function sameComposition(left: TeamComposition, right: TeamComposition): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

/** Proposal progress is derived from durable session state, not the editor's local busy flag. */
export function proposalState(team: TeamRecord | null): "proposalStarting" | "proposalAnalyzing" | "proposalBlocked" | "proposalReady" | "proposalMissing" | "proposalFailed" | null {
  if (!team || team.status !== "draft") return null;
  const planner = team.planner;
  if (!planner) return null;
  if (planner.status === "creating") return "proposalStarting";
  if (planner.status === "blocked") return "proposalBlocked";
  if (planner.status === "running" || planner.pendingMessage) return "proposalAnalyzing";
  if (["creation-failed", "failed", "missing", "archived", "removed", "cancelled"].includes(planner.status)) return "proposalFailed";
  return team.composition.roles.length || team.composition.leaderInstructions.trim() ? "proposalReady" : "proposalMissing";
}


/** Durable visual stage; a saved draft with no launch reservation is still at Goal.
 * A revision request stays in Review if an earlier proposal exists, so edits don't disappear. */
export type TeamCreationPhase = "goal" | "composition" | "review";
export function creationPhase(record: TeamRecord | null, requesting = false): TeamCreationPhase {
  if (record?.planner?.agentId && (record.composition.roles.length || record.composition.leaderInstructions.trim())) return "review";
  return requesting || record?.planner ? "composition" : "goal";
}
