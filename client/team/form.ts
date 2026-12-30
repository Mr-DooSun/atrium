import { isModeUnselected, type AdjustedAiField } from "../../shared/team/ai-compat";
import { DEFAULT_TEAM_LIMITS, NEW_ROLE_PERMISSIONS, TeamCompositionSchema, isLeaderUnchosen, unconfirmedMessage, type AiSelection, type LeaderAiSource, type TeamComposition, type TeamLimits, type TeamRecord, type TeamRolePermissions, type TeamRoleStaffing } from "../../shared/team/model";
import { newGroupId } from "../../shared/session-groups";
import { hasProposal, openRound, roundMessageId, undeliveredRound } from "../../shared/team/planning";
import { suggestTeamName } from "./team-name";
import { TEAM_GOAL_IMAGE_MAX_BYTES, TEAM_GOAL_IMAGE_MAX_COUNT, TEAM_GOAL_IMAGE_NAME_MAX, TEAM_GOAL_IMAGES_MAX_TOTAL_BYTES, base64ByteLength, checkTeamGoalImageFile, checkTeamGoalImages, isTeamGoalImageMimeType, type TeamGoalImage, type TeamGoalImageMimeType, type TeamGoalImageProblem } from "../../shared/team/attachments";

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
  // A new role is one member, like a person on a team; "pool" is chosen deliberately. It may
  // request team members when it needs them; a lower level is chosen deliberately too.
  return { id: newTeamId(), name: "", instructions: "", ai: defaultAi, permissions: { ...NEW_ROLE_PERMISSIONS }, staffing: "single" };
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
export type ProposalState = "proposalStarting" | "proposalAnalyzing" | "proposalBlocked" | "proposalQuestions" | "proposalUnconfirmed" | "proposalChecking" | "proposalReady" | "proposalMissing" | "proposalFailed";
export function proposalState(team: (TeamRecord & { planningUnknown?: boolean }) | null): ProposalState | null {
  if (!team || team.status !== "draft") return null;
  const planner = team.planner;
  if (!planner) return null;
  if (planner.status === "creating") return "proposalStarting";
  if (planner.status === "blocked") return "proposalBlocked";
  // The planner's turn ended with questions stored for the user ("blocked" above is a session stuck
  // on its own prompt, answered in its conversation). A failed turn leaves them answerable.
  const settled = (planner.status === "idle" || planner.status === "failed") && !planner.pendingMessage;
  if (!hasProposal(team.composition)) {
    if (settled && openRound(team.planning)) return "proposalQuestions";
    // A stored reply not known to have arrived: the reservation of that very message may still be held.
    const unsent = undeliveredRound(team.planning);
    if (unsent && (settled || (planner.pendingMessage?.id === roundMessageId(unsent) && !planner.pendingMessage.acknowledged))) return "proposalQuestions";
  }
  if (unconfirmedMessage(planner)) return "proposalUnconfirmed";
  if (planner.status === "running" || planner.pendingMessage) return "proposalAnalyzing";
  if (["creation-failed", "failed", "missing", "archived", "removed", "cancelled"].includes(planner.status)) return "proposalFailed";
  if (hasProposal(team.composition)) return "proposalReady";
  // Questions may be waiting that could not be read yet; that is not "no proposal".
  return team.planningUnknown ? "proposalChecking" : "proposalMissing";
}


/** Durable visual stage; a saved draft with no launch reservation is still at Goal.
 * A revision request stays in Review if an earlier proposal exists, so edits don't disappear. */
export type TeamCreationPhase = "goal" | "composition" | "review";
export function creationPhase(record: TeamRecord | null, requesting = false): TeamCreationPhase {
  if (record?.planner?.agentId && (record.composition.roles.length || record.composition.leaderInstructions.trim())) return "review";
  return requesting || record?.planner ? "composition" : "goal";
}

/** A goal image held in memory until the team is created. `id` is local (list keys, removal). */
export interface GoalImageDraft extends TeamGoalImage {
  id: string;
  /** Decoded size, shown next to the name. */
  bytes: number;
}
/** Why a picked, pasted or dropped file was left out; `name` is the file's (absent for "too-many"). */
export interface GoalImageNotice { problem: TeamGoalImageProblem | "resized"; name?: string }
export interface GoalImagesState { images: GoalImageDraft[]; notices: GoalImageNotice[] }
/** The browser's view of a file before it is read. */
export interface GoalImageFileInfo { name: string; type: string; size: number }

export function goalImagesTotalBytes(images: readonly Pick<GoalImageDraft, "bytes">[]): number {
  return images.reduce((sum, image) => sum + image.bytes, 0);
}

export function blankGoalImages(): GoalImagesState {
  return { images: [], notices: [] };
}

const GOAL_IMAGE_EXTENSIONS: Record<TeamGoalImageMimeType, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif" };

/** A pasted screenshot often has no name (or a generic one); give it a readable, bounded one. */
export function goalImageName(name: string, mimeType: TeamGoalImageMimeType, index: number): string {
  const trimmed = name.trim();
  if (trimmed) return trimmed.length > TEAM_GOAL_IMAGE_NAME_MAX ? trimmed.slice(0, TEAM_GOAL_IMAGE_NAME_MAX) : trimmed;
  return `image-${index + 1}.${GOAL_IMAGE_EXTENSIONS[mimeType]}`;
}

/** Largest file the screen will try to scale down; bigger ones are refused without decoding. */
export const GOAL_IMAGE_SHRINK_SOURCE_MAX_BYTES = 50 * 1024 * 1024;
/** Tried in order until the image fits. Vision models scale large images down anyway (Claude to
 * about 1568px on the long edge), so 2048px keeps everything they would see. */
export const GOAL_IMAGE_SHRINK_STEPS = [
  { edge: 2048, quality: 0.85 },
  { edge: 1600, quality: 0.8 },
  { edge: 1280, quality: 0.72 },
] as const;

/** Splits files before reading them: which ones fit (type, size, the room left), and notices for the rest.
 * With `canShrink`, a file over the per-image cap (up to GOAL_IMAGE_SHRINK_SOURCE_MAX_BYTES) or one
 * that would pass the total is accepted and listed in `shrink`; its real size is checked after
 * scaling down. */
export function planGoalImageFiles<T extends GoalImageFileInfo>(state: Pick<GoalImagesState, "images">, files: readonly T[], options: { canShrink?: boolean } = {}): { accept: T[]; shrink: T[]; notices: GoalImageNotice[] } {
  const accept: T[] = [];
  const shrink: T[] = [];
  const notices: GoalImageNotice[] = [];
  let overflow = false;
  let total = goalImagesTotalBytes(state.images);
  for (const file of files) {
    const problem = checkTeamGoalImageFile(file);
    const oversized = problem === "too-large" && !!options.canShrink && file.size <= GOAL_IMAGE_SHRINK_SOURCE_MAX_BYTES;
    if (problem && !oversized) { notices.push({ problem, name: file.name }); continue; }
    if (state.images.length + accept.length >= TEAM_GOAL_IMAGE_MAX_COUNT) { overflow = true; continue; }
    if (oversized || total + file.size > TEAM_GOAL_IMAGES_MAX_TOTAL_BYTES) {
      if (!options.canShrink) { notices.push({ problem: "total-too-large", name: file.name }); continue; }
      shrink.push(file);
      accept.push(file);
      continue;
    }
    total += file.size;
    accept.push(file);
  }
  if (overflow) notices.push({ problem: "too-many" });
  return { accept, shrink, notices };
}

/** Size of a scaled-down copy whose long edge is at most `edge`; never enlarges. */
export function goalImageShrinkSize(width: number, height: number, edge: number): { width: number; height: number } {
  const scale = Math.min(1, edge / Math.max(width, height, 1));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** A scaled-down copy keeps the file's name with the new format's extension. */
export function shrunkGoalImageName(name: string, mimeType: TeamGoalImageMimeType): string {
  const stem = name.trim().replace(/\.[A-Za-z0-9]{1,5}$/, "") || "image";
  return `${stem}.${GOAL_IMAGE_EXTENSIONS[mimeType]}`.slice(-TEAM_GOAL_IMAGE_NAME_MAX);
}

/** Strips a `data:<type>;base64,` prefix (FileReader output); anything else is not base64 image data. */
export function base64FromDataUrl(dataUrl: string): string | null {
  const match = /^data:[^;,]*;base64,(.*)$/s.exec(dataUrl);
  return match ? match[1] : null;
}

/** Adds read images, checking them as the server will. Earlier notices (from planning) are kept;
 * the newest batch's notices replace older ones. Applies to the latest state, so batches read in
 * parallel still stop at the limit. */
export function addGoalImages(state: GoalImagesState, read: readonly (TeamGoalImage & { resizedFrom?: string })[], planned: readonly GoalImageNotice[] = []): GoalImagesState {
  const images = [...state.images];
  const notices: GoalImageNotice[] = planned.filter(notice => notice.problem !== "too-many");
  let overflow = planned.some(notice => notice.problem === "too-many");
  let total = goalImagesTotalBytes(images);
  for (const image of read) {
    const name = goalImageName(image.name, image.mimeType, images.length);
    if (!isTeamGoalImageMimeType(image.mimeType)) { notices.push({ problem: "unsupported-type", name }); continue; }
    const bytes = base64ByteLength(image.data);
    if (bytes === null || bytes === 0) { notices.push({ problem: "invalid-data", name }); continue; }
    if (bytes > TEAM_GOAL_IMAGE_MAX_BYTES) { notices.push({ problem: "too-large", name }); continue; }
    if (images.length >= TEAM_GOAL_IMAGE_MAX_COUNT) { overflow = true; continue; }
    if (total + bytes > TEAM_GOAL_IMAGES_MAX_TOTAL_BYTES) { notices.push({ problem: "total-too-large", name }); continue; }
    total += bytes;
    images.push({ id: newTeamId(), name, mimeType: image.mimeType, data: image.data, bytes });
    if (image.resizedFrom !== undefined) notices.push({ problem: "resized", name: image.resizedFrom || name });
  }
  if (overflow) notices.push({ problem: "too-many" });
  return { images, notices };
}

export function removeGoalImage(state: GoalImagesState, id: string): GoalImagesState {
  return { images: state.images.filter(image => image.id !== id), notices: [] };
}

/** Notices for files that were never read (all rejected while planning). */
export function withGoalImageNotices(state: GoalImagesState, notices: readonly GoalImageNotice[]): GoalImagesState {
  return { images: state.images, notices: [...notices] };
}

/** The `team.create` field: omitted when nothing is attached, or when the list would be refused. */
export function goalImagesForRpc(state: Pick<GoalImagesState, "images">): TeamGoalImage[] | undefined {
  if (!state.images.length) return undefined;
  const images = state.images.map(({ name, mimeType, data }) => ({ name, mimeType, data }));
  return checkTeamGoalImages(images) ? undefined : images;
}

/** True when the attached list can be sent as is. */
export function goalImagesSendable(state: Pick<GoalImagesState, "images">): boolean {
  return !state.images.length || goalImagesForRpc(state) !== undefined;
}

/** The translation key of a notice; each takes `{{name}}` and limit placeholders. */
export const GOAL_IMAGE_NOTICE_KEYS = {
  "too-many": "goalImageTooMany",
  "too-large": "goalImageTooLarge",
  "total-too-large": "goalImageTotalTooLarge",
  "unsupported-type": "goalImageUnsupported",
  "invalid-data": "goalImageUnreadable",
  "resized": "goalImageResized",
} as const satisfies Record<GoalImageNotice["problem"], string>;

export function goalImageNoticeKey(problem: GoalImageNotice["problem"]): typeof GOAL_IMAGE_NOTICE_KEYS[GoalImageNotice["problem"]] {
  return GOAL_IMAGE_NOTICE_KEYS[problem];
}

/** "5 MB" style size, rounded to one decimal for MB and whole KB below. A no-break space keeps
 * the number and unit on one line in wrapped hints. */
export function goalImageSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${Math.round(bytes / (1024 * 1024) * 10) / 10}\u00a0MB`;
  return `${Math.max(1, Math.round(bytes / 1024))}\u00a0KB`;
}

/** Thumbnail URL of an in-memory image. */
export function goalImageUri(image: Pick<TeamGoalImage, "mimeType" | "data">): string {
  return `data:${image.mimeType};base64,${image.data}`;
}

/** What the review and refinement stages show for the saved images: the record's references, with
 * the in-memory picture when this editor still holds the same image (same position and name). */
export function savedGoalImages(record: Pick<TeamRecord, "goalImages"> | null, local: readonly GoalImageDraft[]): { key: string; name: string; bytes: number; uri: string | null }[] {
  return (record?.goalImages ?? []).map((ref, index) => {
    const match = local[index]?.name === ref.name && local[index]?.mimeType === ref.mimeType ? local[index] : undefined;
    return { key: `${index}:${ref.name}`, name: ref.name, bytes: ref.bytes, uri: match ? goalImageUri(match) : null };
  });
}
