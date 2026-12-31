import { isModeUnselected } from "../../shared/team/ai-compat";
import { createHash, randomUUID } from "node:crypto";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import { deleteIdSchema } from "../../shared/delete-rpc";
import { AiSelectionSchema, TeamIdSchema, type AiSelection, type TeamSessionStatus } from "../../shared/team/model";
import { agentFamily, hasLocalParentHost } from "../../shared/agent-family";
import { run, failure } from "../core/exec";
import { splitTeamLaunchPrompt, withLaunchNote } from "../../shared/team/launch-prompt";
import { ownHostId } from "../core/host-id";
import { teamTempNote } from "./temp-folder";
import { paseoHomeArgs, resolvePaseoCommand } from "../core/paseo-bin";

type Paseo = PluginHandlerContext["paseo"];
type AgentHandle = ReturnType<Paseo["agents"]["ref"]>;
type AgentSnapshot = NonNullable<ReturnType<AgentHandle["current"]>>;
type WorkspaceHandle = ReturnType<Paseo["workspaces"]["ref"]>;
type WorkspaceSnapshot = NonNullable<ReturnType<WorkspaceHandle["current"]>>;

export type TeamSessionKind = "planner" | "leader" | "member";

export interface TeamSessionTarget {
  teamId: string;
  projectId: string;
  sessionId: string;
  workspaceId: string;
  kind: TeamSessionKind;
  roleId?: string;
  // The saved selection from the session reservation, not the role's current settings.
  ai: AiSelection;
  // When known, check the real creation parent. Reconciliation can verify it against
  // the immutable creation metadata after the logical team leader has been replaced.
  parentAgentId?: string;
}

export interface TeamSessionCreate extends TeamSessionTarget {
  title: string;
  prompt?: string;
  images?: Parameters<WorkspaceHandle["agents"]["create"]>[0]["images"];
}

export interface TeamWorktreeTarget {
  teamId: string;
  projectId: string;
  worktreeId: string;
  baseRef: string;
  branch: string;
}

export interface TeamWorktreeCreate extends TeamWorktreeTarget {
  sourceWorkspaceId: string;
  callerAgentId?: string;
  title?: string;
}

export interface TeamSessionObservation {
  agentId: string;
  workspaceId: string;
  status: TeamSessionStatus;
}

export interface TeamWorktreeObservation {
  workspaceId: string;
  path: string;
}

export type TeamSdkErrorCode = "other-host" | "invalid-target" | "workspace-unavailable" |
  "agent-unavailable" | "ownership-mismatch" | "provider-unavailable" | "invalid-model" |
  "invalid-parent" | "has-descendants" | "cli-failed" | "sdk-failed" | "mode-required" | "message-id-used";

export class TeamSdkError extends Error {
  /** unsent: a message was refused before Paseo was asked to send it, so it cannot have arrived. */
  constructor(readonly code: TeamSdkErrorCode, readonly unsent = false) { super(code); }
}

function refuse(code: TeamSdkErrorCode): never {
  throw new TeamSdkError(code);
}

function hash(hostId: string, teamId: string, kind: "session" | "worktree" | "workspace", reservationId: string): string {
  return createHash("sha256").update(JSON.stringify(["atrium-team", 1, hostId, teamId, kind, reservationId])).digest("hex");
}

export function plannedAgentId(hostId: string, teamId: string, sessionId: string): string {
  const text = hash(hostId, teamId, "session", sessionId);
  // The creation RPC accepts an RFC 4122 UUID; the hash retains the stable reservation identity.
  const variant = ((Number.parseInt(text[16], 16) & 3) | 8).toString(16);
  return [text.slice(0, 8), text.slice(8, 12), "4" + text.slice(13, 16),
    variant + text.slice(17, 20), text.slice(20, 32)].join("-");
}

/** Team-owned execution workspace ID; independent of the creating session or worktree. */
export function plannedTeamWorkspaceId(hostId: string, teamId: string): string {
  return "wks_" + hash(hostId, teamId, "workspace", teamId).slice(0, 16);
}

/** Legacy primary branches are still valid for the original workspace reservation. */
export function plannedTeamBranch(hostId: string, teamId: string): string {
  return "atrium-team/" + plannedTeamWorkspaceId(hostId, teamId).slice(4);
}

const branchSuffixLengths = [6, 8, 10, 12, 14, 16];
function teamBranchSlug(title: string): string {
  return title.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24).replace(/-+$/g, "") || "team";
}

function namedTeamBranch(hostId: string, teamId: string, title: string, length: number): string {
  return "atrium-team/" + teamBranchSlug(title) + "-" + plannedTeamWorkspaceId(hostId, teamId).slice(4, 4 + length);
}

/** What Paseo last said about a team workspace whose making was cut off, say by a daemon that was
 * killed. It keeps the first request under its key and the workspace ID with it, so no later request
 * can make that workspace. unknown: Paseo does not know how the first one ended and never will.
 * conflict: a first request with other content exists (the branch name or the project's commit has
 * changed since); it may still be under way. */
const interruptions = new Map<string, "unknown" | "conflict">();
export const teamWorkspaceInterruption = (hostId: string, teamId: string) => interruptions.get(hostId + "\0" + teamId) ?? null;
export async function noteWorkspaceInterruption<T>(hostId: string, teamId: string, create: () => Promise<T>): Promise<T> {
  const key = hostId + "\0" + teamId;
  interruptions.delete(key);
  try { return await create(); }
  catch (error) {
    const reason = error instanceof Error ? error.message : "";
    if (reason === "workspace_request_outcome_unknown") interruptions.set(key, "unknown");
    if (reason === "workspace_request_key_conflict") interruptions.set(key, "conflict");
    throw error;
  }
}

/** Names may change after the planner starts. Validate the reservation suffix, not the current
 * title, and retain the exact recorded branch when checking its workspace/Git runtime. A name
 * alone is never proof of ownership. */
export function matchesPlannedTeamBranch(hostId: string, teamId: string, branch: string): boolean {
  if (branch === plannedTeamBranch(hostId, teamId)) return true;
  const match = /^atrium-team\/([a-z0-9]+(?:-[a-z0-9]+)*)-([0-9a-f]+)$/.exec(branch);
  return !!match && match[1].length <= 24 && branchSuffixLengths.includes(match[2].length) &&
    plannedTeamWorkspaceId(hostId, teamId).slice(4).startsWith(match[2]);
}

export function plannedTeamWorktreeSlug(hostId: string, teamId: string): string {
  return plannedTeamWorkspaceId(hostId, teamId).replace("_", "-");
}

export function plannedWorktreeWorkspaceId(hostId: string, teamId: string, worktreeId: string): string {
  return "wks_" + hash(hostId, teamId, "worktree", worktreeId).slice(0, 16);
}

/** Paseo normalizes worktree slugs independently of workspace IDs. Its path uses hyphens. */
export function plannedWorktreeSlug(hostId: string, teamId: string, worktreeId: string): string {
  return plannedWorktreeWorkspaceId(hostId, teamId, worktreeId).replace("_", "-");
}

const teamWorkspaceMetadataKey = "atrium.team.workspace";
const sessionMetadataKey = "atrium.team.session";
const worktreeMetadataKey = "atrium.team.worktree";
const teamLabelKey = "atrium.team-id";
const sessionLabelKey = "atrium.team-session-id";
const kindLabelKey = "atrium.team-kind";
const roleLabelKey = "atrium.team-role-id";

const commitIdSchema = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);
const teamWorkspaceIdentity = { hostId: z.string(), teamId: TeamIdSchema, projectId: z.string() };
const teamWorkspaceMetadataSchema = z.discriminatedUnion("version", [
  // Existing dedicated directory bindings (including Git projects) remain unchanged.
  z.strictObject({ version: z.literal(1), ...teamWorkspaceIdentity }),
  z.strictObject({ version: z.literal(2), ...teamWorkspaceIdentity, mode: z.literal("worktree"), branch: z.string(), baseRef: commitIdSchema }),
]);

const sessionMetadataSchema = z.strictObject({
  version: z.literal(1),
  hostId: z.string(),
  teamId: TeamIdSchema,
  projectId: z.string(),
  sessionId: TeamIdSchema,
  kind: z.enum(["planner", "leader", "member"]),
  roleId: TeamIdSchema.nullable(),
  ai: AiSelectionSchema,
  resolvedModelId: z.string().min(1),
  parentAgentId: z.string().nullable(),
});

const worktreeMetadataSchema = z.strictObject({
  version: z.literal(1),
  hostId: z.string(),
  teamId: TeamIdSchema,
  projectId: z.string(),
  worktreeId: TeamIdSchema,
  baseRef: z.string(),
  branch: z.string(),
});

function sessionMetadata(hostId: string, target: TeamSessionTarget, resolvedModelId: string) {
  return {
    version: 1 as const,
    hostId,
    teamId: target.teamId,
    projectId: target.projectId,
    sessionId: target.sessionId,
    kind: target.kind,
    roleId: target.roleId ?? null,
    ai: target.ai,
    resolvedModelId,
    parentAgentId: target.parentAgentId ?? null,
  };
}

function worktreeMetadata(hostId: string, target: TeamWorktreeTarget) {
  return {
    version: 1 as const,
    hostId,
    teamId: target.teamId,
    projectId: target.projectId,
    worktreeId: target.worktreeId,
    baseRef: target.baseRef,
    branch: target.branch,
  };
}

function exactId(value: string): void {
  if (!deleteIdSchema.safeParse(value).success) refuse("invalid-target");
}

function reservationId(value: string): void {
  if (!TeamIdSchema.safeParse(value).success) refuse("invalid-target");
}

function validateSessionTarget(target: TeamSessionTarget): void {
  reservationId(target.teamId);
  reservationId(target.sessionId);
  exactId(target.projectId);
  exactId(target.workspaceId);
  if (!AiSelectionSchema.safeParse(target.ai).success) refuse("invalid-model");
  if (target.parentAgentId) exactId(target.parentAgentId);
  if (target.kind === "member") {
    if (!target.roleId) refuse("invalid-target");
    reservationId(target.roleId);
  } else if (target.roleId !== undefined || target.parentAgentId !== undefined ||
      !["leader", "planner"].includes(target.kind)) {
    refuse("invalid-target");
  }
}

/** A branch/ref here names a Git ref, never a revision expression or option.
 * Match Git's refname restrictions, allowing one-level names (e.g. main or HEAD).
 */
function validGitRef(value: string): boolean {
  if (!deleteIdSchema.safeParse(value).success || value === "@" || value.endsWith(".") ||
      value.includes("..") || value.includes("@{") || /[~^:?*\[\\]/.test(value)) return false;
  return value.split("/").every((part) => part.length > 0 && !part.startsWith(".") && !part.endsWith(".lock"));
}

function validateWorktreeTarget(target: TeamWorktreeTarget): void {
  reservationId(target.teamId);
  reservationId(target.worktreeId);
  exactId(target.projectId);
  if (!validGitRef(target.branch) || target.branch === "HEAD" || !validGitRef(target.baseRef)) {
    refuse("invalid-target");
  }
}

function verifySessionRuntime(agent: AgentSnapshot, metadata: z.infer<typeof sessionMetadataSchema>, forArchive = false): boolean {
  if (!hasLocalParentHost(agent, metadata.hostId)) return false;
  const actualParent = agent.labels["paseo.parent-agent-id"] ?? null;
  // Paseo removes the live parent label when archiving a subagent. The
  // persisted metadata still identifies its original parent. Only accept an
  // absent label for a positively archived, quiescent member; a different
  // non-null parent or any live session still requires the exact relationship.
  const archivedDetachedMember = metadata.kind === "member" && metadata.parentAgentId !== null &&
    actualParent === null && !!agent.archivedAt && !agent.activeTurn &&
    !["running", "initializing"].includes(agent.status) && agent.pendingPermissions.length === 0;
  // Owner-driven archive is safe for a live detached member as well: the deterministic ID,
  // stored ownership metadata and workspace are still checked, and archive separately checks
  // actual descendants. Never treat a detached live session as authenticated for team work.
  const liveDetachedMember = forArchive && metadata.kind === "member" && metadata.parentAgentId !== null && actualParent === null && !agent.archivedAt;
  // The provider profile and model the session currently runs on are configuration, not identity.
  // Paseo lets the user move a running session to another account or model (for example when a
  // usage limit is reached); that must not cut the session off from its team. Identity is the
  // deterministic session ID, the immutable team metadata and the real parent relationship.
  return (metadata.ai.modelId === null || metadata.ai.modelId === metadata.resolvedModelId) &&
    (actualParent === metadata.parentAgentId || archivedDetachedMember || liveDetachedMember) &&
    (metadata.kind === "member" ? metadata.parentAgentId !== null : metadata.parentAgentId === null);
}

function verifySession(hostId: string, target: TeamSessionTarget, agent: AgentSnapshot, forArchive = false): TeamSessionObservation {
  const parsed = sessionMetadataSchema.safeParse(agent.metadata?.[sessionMetadataKey]);
  if (!parsed.success) refuse("ownership-mismatch");
  const actual = parsed.data;
  const expected = sessionMetadata(hostId, target, actual.resolvedModelId);
  if (agent.id !== plannedAgentId(hostId, target.teamId, target.sessionId) ||
      agent.workspaceId !== target.workspaceId ||
      actual.hostId !== expected.hostId || actual.teamId !== expected.teamId ||
      actual.projectId !== expected.projectId || actual.sessionId !== expected.sessionId ||
      actual.kind !== expected.kind || actual.roleId !== expected.roleId ||
      actual.ai.providerId !== expected.ai.providerId || actual.ai.modelId !== expected.ai.modelId ||
      actual.ai.thinkingOptionId !== expected.ai.thinkingOptionId || actual.ai.modeId !== expected.ai.modeId ||
      (target.parentAgentId !== undefined && actual.parentAgentId !== target.parentAgentId) ||
      !verifySessionRuntime(agent, actual, forArchive)) {
    refuse("ownership-mismatch");
  }
  return { agentId: agent.id, workspaceId: agent.workspaceId, status: teamSessionStatus(agent) };
}
/** Fresh workspaces can have a checkout observation before the async Git runtime
 * observer publishes. Fall back only when the available runtime fields do not disagree. */
function isVerifiedOwnedWorktree(workspace: WorkspaceSnapshot, branch: string): boolean {
  const runtime = workspace.gitRuntime;
  if (runtime?.isPaseoOwnedWorktree === false ||
      (runtime?.currentBranch !== undefined && runtime.currentBranch !== branch)) return false;
  if (runtime?.isPaseoOwnedWorktree === true && runtime.currentBranch === branch) return true;
  const checkout = workspace.project?.checkout;
  return checkout?.isGit === true && checkout.isPaseoOwnedWorktree === true &&
    checkout.currentBranch === branch && checkout.worktreeRoot === workspace.workspaceDirectory &&
    checkout.mainRepoRoot === workspace.projectRootPath;
}

/** Read-only exact ownership verification for the persisted primary workspace. */
export function verifyPrimaryWorktree(hostId: string, teamId: string, projectId: string,
  workspace: WorkspaceSnapshot, project: { projectKind: string; projectRootPath: string | null }): { mode: "directory" } | { mode: "worktree"; branch: string; baseRef: string; path: string } {
  const metadata = teamWorkspaceMetadataSchema.safeParse(workspace.metadata?.[teamWorkspaceMetadataKey]);
  if (!metadata.success || metadata.data.hostId !== hostId || metadata.data.teamId !== teamId ||
      metadata.data.projectId !== projectId || workspace.id !== plannedTeamWorkspaceId(hostId, teamId) ||
      workspace.projectId !== projectId || workspace.archivingAt || workspace.background || workspace.internal ||
      !project.projectRootPath || workspace.projectRootPath !== project.projectRootPath ||
      ("archivedAt" in workspace && workspace.archivedAt != null)) refuse("ownership-mismatch");
  if (metadata.data.version === 1) {
    if (workspace.workspaceKind === "worktree" || workspace.workspaceDirectory !== project.projectRootPath) refuse("ownership-mismatch");
    return { mode: "directory" };
  }
  const branch = metadata.data.branch;
  if (project.projectKind !== "git" || workspace.projectKind !== "git" || workspace.workspaceKind !== "worktree" ||
      !matchesPlannedTeamBranch(hostId, teamId, branch) || workspace.worktreeSlug !== plannedTeamWorktreeSlug(hostId, teamId) ||
      !isVerifiedOwnedWorktree(workspace, branch) || !workspace.workspaceDirectory ||
      workspace.workspaceDirectory === project.projectRootPath) refuse("ownership-mismatch");
  return { mode: "worktree", branch, baseRef: metadata.data.baseRef, path: workspace.workspaceDirectory };
}

function verifyWorktree(hostId: string, target: TeamWorktreeTarget, workspace: WorkspaceSnapshot): TeamWorktreeObservation {
  const actual = worktreeMetadataSchema.safeParse(workspace.metadata?.[worktreeMetadataKey]);
  const expected = worktreeMetadata(hostId, target);
  if (workspace.id !== plannedWorktreeWorkspaceId(hostId, target.teamId, target.worktreeId) ||
      workspace.projectId !== target.projectId || workspace.workspaceKind !== "worktree" ||
      !workspace.workspaceDirectory || workspace.archivingAt ||
      !isVerifiedOwnedWorktree(workspace, target.branch) || workspace.worktreeSlug !== plannedWorktreeSlug(hostId, target.teamId, target.worktreeId) ||
      !actual.success || Object.keys(expected).some((key) =>
        actual.data[key as keyof typeof expected] !== expected[key as keyof typeof expected])) {
    refuse("ownership-mismatch");
  }
  return { workspaceId: workspace.id, path: workspace.workspaceDirectory };
}

// SDK's initializing/active turn occupy a slot; closed with an unarchived snapshot can resume.
export function teamSessionStatus(agent: Pick<AgentSnapshot, "status" | "archivedAt" |
  "pendingPermissions" | "attentionReason" | "providerUnavailable" | "activeTurn">): TeamSessionStatus {
  if (agent.archivedAt) return "archived";
  if (agent.pendingPermissions.length || agent.attentionReason === "permission") return "blocked";
  if (agent.status === "running" || agent.status === "initializing" || agent.activeTurn) return "running";
  if (agent.status === "error" || agent.providerUnavailable) return "failed";
  return "idle";
}

/** Paseo 0.23 added this call; the types this plugin builds with are older. */
interface SwitchableHandle {
  switchProvider(options: { provider: string; model?: string; modeId?: string; thinkingOptionId?: string }): Promise<unknown>;
}
function switchable(handle: object): SwitchableHandle | null {
  return typeof (handle as Partial<SwitchableHandle>).switchProvider === "function" ? handle as SwitchableHandle : null;
}
/** Whether this Paseo lets a plugin move a session to another profile. Asks nothing of the daemon. */
export function canSwitchProfile(paseo: Paseo): boolean {
  try { return switchable(paseo.agents.ref("00000000-0000-4000-8000-000000000000")) !== null; }
  catch { return false; }
}

/** A host without Atrium that this plugin drives through its daemon connection. Its sessions get no
 * plugin tools or hooks, its files and Git are out of reach, and Paseo offers no stop command
 * there, so the adapter works in the project folder and appends how to call the team tools. */
export interface RemoteSessions {
  /** Appended to a session's launch prompt: the team tools it may call and how. */
  guide(kind: TeamSessionKind): string;
  /** Kept in the session's own settings: how to read its instructions again after a compaction. */
  systemPrompt?(kind: TeamSessionKind, sessionId: string): string | undefined;
}

interface AdapterDependencies {
  getOwnHostId: typeof ownHostId;
  resolveCommand: typeof resolvePaseoCommand;
  homeArgs: typeof paseoHomeArgs;
  runCommand: typeof run;
  remote: RemoteSessions | null;
  /** The team's own temporary folder while it may be used. Never for a remote host's team. */
  tempFolder(teamId: string): Promise<string | null>;
}

const defaultDependencies: AdapterDependencies = {
  getOwnHostId: ownHostId,
  resolveCommand: resolvePaseoCommand,
  homeArgs: paseoHomeArgs,
  runCommand: run,
  remote: null,
  tempFolder: async () => null,
};

/** Message IDs of re-brief messages. A turn started by one never triggers another re-brief, so
 * team_message and the session message RPC refuse IDs with this prefix (operations.ts). */
export const REBRIEF_MESSAGE_PREFIX = "compaction-rebrief-";
export const STOP_MESSAGE_PREFIX = "atrium-team-stop-";
/** What Atrium sends by itself after a usage limit (limit-runner.ts). */
export const LIMIT_MESSAGE_PREFIX = "limit-continue-";
/** What an interrupted remote session reads instead of Paseo's stop command. */
export const REMOTE_STOP_MESSAGE = "[Atrium team] The user paused this team. Stop working now: do not run more commands or start new work, and end your turn with a one-line note of where you stopped.";

/**
 * Exact-ID access to sessions created through persisted team reservations. The store/controller
 * decides who may create a reservation and whether a team may run; this adapter checks host,
 * project, workspace and explicit ownership again at the daemon boundary.
 */
export function createTeamSessionAdapter(paseo: Paseo, hostId: string, overrides: Partial<AdapterDependencies> = {}) {
  const deps = { ...defaultDependencies, ...overrides };
  /** A deferred launch prompt is sent later as a message; it carries the guide the same way. */
  async function withGuide(text: string, target: TeamSessionTarget): Promise<string> {
    if (!splitTeamLaunchPrompt(text)) return text;
    return deps.remote ? text + "\n\n" + deps.remote.guide(target.kind) : withTempNote(text, target.teamId);
  }
  /** Added when the prompt is sent, so the team record never holds the path. */
  async function withTempNote(prompt: string, teamId: string): Promise<string> {
    const folder = await deps.tempFolder(teamId).catch(() => null);
    return folder ? withLaunchNote(prompt, teamTempNote(folder)) : prompt;
  }

  async function guardHost() {
    exactId(hostId);
    if (await deps.getOwnHostId(paseo) !== hostId) refuse("other-host");
  }

  // SDK exceptions can include provider error output. Return typed codes, never raw error text.
  async function sdk<T>(call: () => Promise<T>): Promise<T> {
    try { return await call(); }
    catch (error) {
      if (error instanceof TeamSdkError) throw error;
      // The caller only sees sdk-failed; keep Paseo's reason in the plugin log for diagnosis.
      console.warn("[atrium] team: Paseo request failed:", error instanceof Error ? error.message : String(error));
      refuse("sdk-failed");
    }
  }

  async function openWorkspace(id: string, projectId: string) {
    exactId(id);
    const handle = paseo.workspaces.ref(id);
    const workspace = await sdk(() => handle.refresh());
    if (!workspace || workspace.id !== id || workspace.projectId !== projectId ||
        !workspace.workspaceDirectory || workspace.archivingAt || workspace.background || workspace.internal) {
      refuse("workspace-unavailable");
    }
    return { handle, workspace };
  }

  /** Read the project's Git data without inheriting a Git hook's repository environment. */
  async function gitRead(path: string, args: string[]) {
    const env = Object.fromEntries(Object.keys(process.env)
      .filter(key => key.startsWith("GIT_") && !["GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM", "GIT_CONFIG_NOSYSTEM"].includes(key))
      .map(key => [key, undefined]));
    return sdk(() => deps.runCommand("git", ["-C", path, ...args], {
      timeoutMs: 10_000, env: { ...env, LC_ALL: "C" },
    }));
  }
  async function readCommittedHead(path: string): Promise<string> {
    const result = await gitRead(path, ["rev-parse", "--verify", "HEAD^{commit}"]);
    const commit = commitIdSchema.safeParse(result.stdout.trim());
    if (failure(result) || !commit.success) refuse("workspace-unavailable");
    return commit.data;
  }

  async function chooseTeamBranch(path: string, teamId: string, title: string): Promise<string> {
    const refs = await gitRead(path, ["for-each-ref", "--format=%(refname)", "refs/heads"]);
    if (failure(refs)) refuse("workspace-unavailable");
    const branches = refs.stdout.split(/\r?\n/).filter(Boolean).map(ref => {
      if (!ref.startsWith("refs/heads/")) refuse("workspace-unavailable");
      return ref.slice("refs/heads/".length).toLowerCase();
    });
    for (const length of branchSuffixLengths) {
      const branch = namedTeamBranch(hostId, teamId, title, length);
      // Do not reuse an occupied ref, including a namespace collision (file vs directory).
      if (!branches.some(other => other === branch || other.startsWith(branch + "/") || branch.startsWith(other + "/"))) return branch;
    }
    refuse("workspace-unavailable");
  }

  /** The team ID is a persisted reservation. Reconcile exact ownership before using
   * an existing workspace, including after an ambiguous create response or store failure.
   * A Git team's primary workspace is intentionally not a member worktree in the cleanup ledger. */
  async function ensureTeamWorkspace(target: { teamId: string; projectId: string; title: string; existingWorkspaceId?: string }): Promise<string> {
    await guardHost();
    reservationId(target.teamId);
    exactId(target.projectId);
    const { projects } = await sdk(() => paseo.projects.list());
    const project = projects.find(project => project.projectId === target.projectId);
    if (!project?.projectRootPath) refuse("workspace-unavailable");
    const id = plannedTeamWorkspaceId(hostId, target.teamId);
    if (target.existingWorkspaceId !== undefined && target.existingWorkspaceId !== id) refuse("ownership-mismatch");
    const slug = plannedTeamWorktreeSlug(hostId, target.teamId);
    const identity = { hostId, teamId: target.teamId, projectId: target.projectId };
    type Metadata = z.infer<typeof teamWorkspaceMetadataSchema>;
    function verify(workspace: WorkspaceSnapshot): Metadata {
      const metadata = teamWorkspaceMetadataSchema.safeParse(workspace.metadata?.[teamWorkspaceMetadataKey]);
      if (!metadata.success || metadata.data.hostId !== hostId || metadata.data.teamId !== target.teamId ||
          metadata.data.projectId !== target.projectId || workspace.id !== id || workspace.projectId !== target.projectId ||
          workspace.archivingAt || workspace.background || workspace.internal ||
          ("archivedAt" in workspace && workspace.archivedAt != null)) {
        refuse("ownership-mismatch");
      }
      if (metadata.data.version === 1) {
        if (workspace.workspaceKind === "worktree" || workspace.workspaceDirectory !== project!.projectRootPath) refuse("ownership-mismatch");
      } else if (project!.projectKind !== "git" || workspace.projectKind !== "git" || workspace.workspaceKind !== "worktree" ||
          !matchesPlannedTeamBranch(hostId, target.teamId, metadata.data.branch) || workspace.worktreeSlug !== slug ||
          !isVerifiedOwnedWorktree(workspace, metadata.data.branch) ||
          !workspace.workspaceDirectory || workspace.workspaceDirectory === project!.projectRootPath) {
        refuse("ownership-mismatch");
      }
      return metadata.data;
    }
    const existing = await sdk(() => paseo.workspaces.ref(id).refresh());
    if (existing) {
      const actual = verify(existing);
      // An unbound worktree has not yet run a planner/leader. Verify the seed commit on
      // an ambiguous-create retry as well; bound worktrees may legitimately advance HEAD.
      if (target.existingWorkspaceId === undefined && actual.version === 2 &&
          await readCommittedHead(existing.workspaceDirectory!) !== actual.baseRef) refuse("ownership-mismatch");
      return id;
    }
    if (target.existingWorkspaceId !== undefined) refuse("workspace-unavailable");
    // A remote host's Git is out of reach, so its team works in the project folder, as for a
    // folder that is not a Git repository.
    const baseRef = project.projectKind === "git" && !deps.remote ? await readCommittedHead(project.projectRootPath) : null;
    const branch = baseRef ? await chooseTeamBranch(project.projectRootPath, target.teamId, target.title) : "";
    const expected = baseRef
      ? { version: 2 as const, ...identity, mode: "worktree" as const, branch, baseRef }
      : { version: 1 as const, ...identity };
    // The branch name depends on existing refs, so a retry after an ambiguous create may choose a
    // longer suffix while the idempotent create returns the first workspace. verify() accepts any
    // branch carrying this team's reservation suffix and checks it is the worktree's own checkout.
    const created = await sdk(() => noteWorkspaceInterruption(hostId, target.teamId, () => paseo.workspaces.create({
      workspaceId: id,
      idempotencyKey: "atrium-team-workspace-" + hash(hostId, target.teamId, "workspace", target.teamId),
      title: target.title,
      source: baseRef ? {
        kind: "worktree", action: "branch-off", projectId: target.projectId, cwd: project.projectRootPath,
        refName: baseRef, baseBranch: baseRef, branchName: branch, worktreeSlug: slug,
      } : { kind: "directory", projectId: target.projectId, path: project.projectRootPath },
      metadata: { [teamWorkspaceMetadataKey]: expected },
    })));
    if (created.id !== id) refuse("ownership-mismatch");
    const snapshot = await sdk(() => created.refresh());
    if (!snapshot) refuse("sdk-failed");
    const actual = verify(snapshot);
    if (actual.version !== expected.version ||
        (actual.version === 2 && (expected.version !== 2 || actual.baseRef !== expected.baseRef ||
          await readCommittedHead(snapshot.workspaceDirectory!) !== actual.baseRef))) refuse("ownership-mismatch");
    return id;
  }

  async function readSession(target: TeamSessionTarget, forArchive = false): Promise<{ handle: AgentHandle; snapshot: AgentSnapshot; observation: TeamSessionObservation } | null> {
    await guardHost();
    validateSessionTarget(target);
    const id = plannedAgentId(hostId, target.teamId, target.sessionId);
    const handle = paseo.agents.ref(id);
    const snapshot = (await sdk(() => handle.refresh()))?.agent;
    if (!snapshot) return null;
    return { handle, snapshot, observation: verifySession(hostId, target, snapshot, forArchive) };
  }

  async function readParent(agentId: string, target: { teamId: string; projectId: string }) {
    exactId(agentId);
    const parent = (await sdk(() => paseo.agents.ref(agentId).refresh()))?.agent;
    const meta = sessionMetadataSchema.safeParse(parent?.metadata?.[sessionMetadataKey]);
    if (!parent || parent.id !== agentId || parent.archivedAt || parent.background || parent.internal ||
        !meta.success || meta.data.hostId !== hostId || meta.data.teamId !== target.teamId ||
        meta.data.projectId !== target.projectId || meta.data.kind === "planner" ||
        parent.id !== plannedAgentId(hostId, target.teamId, meta.data.sessionId) ||
        !verifySessionRuntime(parent, meta.data)) {
      refuse("invalid-parent");
    }
  }

  async function selectConfig(ai: AiSelection, cwd: string) {
    if (!AiSelectionSchema.safeParse(ai).success) refuse("invalid-model");
    // Last line of defense: a mode left for the user to choose is never sent or omitted.
    if (isModeUnselected(ai)) refuse("mode-required");
    const result = await sdk(() => paseo.providers.listModels(ai.providerId, { cwd }));
    if (result.error || result.provider !== ai.providerId) refuse("provider-unavailable");
    const models = (result.models ?? []).filter((item) =>
      item.provider === ai.providerId && item.isSelectable !== false);
    const candidates = models.filter((item) => ai.modelId === null ? item.isDefault : item.id === ai.modelId);
    if (candidates.length !== 1 || !candidates[0].id) refuse("invalid-model");
    const resolvedModelId = candidates[0].id;
    if (!resolvedModelId.trim() || models.filter((item) => item.id === resolvedModelId).length !== 1) refuse("invalid-model");
    return {
      resolvedModelId,
      config: {
        provider: ai.providerId + "/" + resolvedModelId,
        ...(ai.thinkingOptionId === null ? {} : { thinkingOptionId: ai.thinkingOptionId }),
        ...(ai.modeId === null ? {} : { modeId: ai.modeId }),
      },
    };
  }

  async function reconcileSession(target: TeamSessionTarget, forArchive = false): Promise<TeamSessionObservation | null> {
    return (await readSession(target, forArchive))?.observation ?? null;
  }

  /** The provider profile and model a verified team session runs on right now. The user may switch
   * them while it runs (they are not identity), so this is read live for display and never stored. */
  async function readSessionAi(target: TeamSessionTarget): Promise<{ providerId: string; modelId: string | null } | null> {
    const found = await readSession(target);
    // An archived session runs on nothing, although its snapshot keeps the last provider and model.
    if (!found || found.observation.status === "archived") return null;
    return { providerId: found.snapshot.provider, modelId: found.snapshot.model ?? null };
  }

  /** Moves a resting session to another profile without a message, where Paseo offers that (0.23 and
   * later); its next message carries the history over. Paseo refuses while a turn runs. */
  async function switchProfile(target: TeamSessionTarget, ai: AiSelection): Promise<void> {
    const found = await requireSession(target);
    if (found.observation.status === "archived") refuse("agent-unavailable");
    if (isModeUnselected(ai)) refuse("mode-required");
    const handle = switchable(found.handle);
    if (!handle || ai.modelId === null) return refuse("sdk-failed");
    // What is left out goes back to the new profile's default, the execution mode included.
    await sdk(() => handle.switchProvider({ provider: ai.providerId, model: ai.modelId!,
      ...(ai.modeId === null ? {} : { modeId: ai.modeId }), ...(ai.thinkingOptionId === null ? {} : { thinkingOptionId: ai.thinkingOptionId }) }));
  }

  async function createSession(target: TeamSessionCreate): Promise<TeamSessionObservation> {
    // Crash recovery finds the original resource by its preallocated ID, without sending
    // the initial prompt again. An ambiguous SDK error leaves the reservation for reconciliation.
    const existing = await readSession(target);
    if (existing) return existing.observation;
    const { handle, workspace } = await openWorkspace(target.workspaceId, target.projectId);
    if (target.kind === "member") {
      if (!target.parentAgentId) refuse("invalid-parent");
      await readParent(target.parentAgentId, target);
    } else if (target.parentAgentId) refuse("invalid-parent");
    const { config, resolvedModelId } = await selectConfig(target.ai, workspace.workspaceDirectory!);
    const id = plannedAgentId(hostId, target.teamId, target.sessionId);
    // The first prompt is always the launch prompt (the planner's is unmarked).
    const prompt = target.prompt === undefined ? undefined : deps.remote ? target.prompt + "\n\n" + deps.remote.guide(target.kind) : await withTempNote(target.prompt, target.teamId);
    const operationKey = "atrium-team-session-" + hash(hostId, target.teamId, "session", target.sessionId);
    const systemPrompt = deps.remote?.systemPrompt?.(target.kind, target.sessionId);
    const created = await sdk(() => handle.agents.create({
      agentId: id,
      idempotencyKey: operationKey,
      config: systemPrompt ? { ...config, systemPrompt } : config,
      title: target.title,
      ...(target.parentAgentId ? { parent: target.parentAgentId } : {}),
      ...(prompt === undefined ? {} : { prompt, clientMessageId: id }),
      ...(target.images?.length ? { images: target.images } : {}),
      labels: {
        [teamLabelKey]: target.teamId,
        [sessionLabelKey]: target.sessionId,
        [kindLabelKey]: target.kind,
        ...(target.roleId ? { [roleLabelKey]: target.roleId } : {}),
      },
      metadata: { [sessionMetadataKey]: sessionMetadata(hostId, target, resolvedModelId) },
    }));
    if (created.id !== id) refuse("ownership-mismatch");
    const snapshot = created.current() ?? (await sdk(() => created.refresh()))?.agent;
    if (!snapshot) refuse("sdk-failed");
    return verifySession(hostId, target, snapshot);
  }

  async function reconcileWorktree(target: TeamWorktreeTarget): Promise<TeamWorktreeObservation | null> {
    await guardHost();
    validateWorktreeTarget(target);
    const id = plannedWorktreeWorkspaceId(hostId, target.teamId, target.worktreeId);
    const handle = paseo.workspaces.ref(id);
    const workspace = await sdk(() => handle.refresh());
    return workspace === null ? null : verifyWorktree(hostId, target, workspace);
  }

  async function createWorktree(target: TeamWorktreeCreate): Promise<TeamWorktreeObservation> {
    const existing = await reconcileWorktree(target);
    if (existing) return existing;
    // Cleanup could not check a remote worktree's Git state, so a remote team makes none.
    if (deps.remote) refuse("workspace-unavailable");
    const { workspace } = await openWorkspace(target.sourceWorkspaceId, target.projectId);
    if (workspace.projectKind !== "git") refuse("workspace-unavailable");
    if (target.callerAgentId) await readParent(target.callerAgentId, target);
    const id = plannedWorktreeWorkspaceId(hostId, target.teamId, target.worktreeId);
    // Paseo remembers a failed request under its key and refuses the same key with other inputs, so
    // a retry with a corrected branch or base needs its own key. The workspace ID stays the same:
    // a worktree that was created is found by reconcileWorktree above and never requested again.
    const operationKey = "atrium-team-worktree-" + hash(hostId, target.teamId, "worktree", target.worktreeId) +
      "-" + createHash("sha256").update(JSON.stringify([target.branch, target.baseRef])).digest("hex").slice(0, 16);
    const created = await sdk(() => paseo.workspaces.create({
      workspaceId: id,
      idempotencyKey: operationKey,
      ...(target.title ? { title: target.title } : {}),
      ...(target.callerAgentId ? { callerAgentId: target.callerAgentId } : {}),
      metadata: { [worktreeMetadataKey]: worktreeMetadata(hostId, target) },
      source: {
        kind: "worktree",
        action: "branch-off",
        projectId: target.projectId,
        cwd: workspace.workspaceDirectory!,
        refName: target.baseRef,
        baseBranch: target.baseRef,
        branchName: target.branch,
        worktreeSlug: plannedWorktreeSlug(hostId, target.teamId, target.worktreeId),
      },
    }));
    if (created.id !== id) refuse("ownership-mismatch");
    let snapshot = created.current();
    // Git runtime can be observed after creation. Require the authoritative fields from the
    // fresh workspace snapshot, even if the creation response omitted them.
    if (!snapshot?.gitRuntime || !snapshot.worktreeSlug) snapshot = await sdk(() => created.refresh());
    if (!snapshot) refuse("sdk-failed");
    return verifyWorktree(hostId, target, snapshot);
  }

  async function requireSession(target: TeamSessionTarget, forArchive = false) {
    const found = await readSession(target, forArchive);
    if (!found) refuse("agent-unavailable");
    return found;
  }

  async function send(target: TeamSessionTarget, message: string, options: {
    messageId: string;
    sourceAgentId?: string;
  }): Promise<void> {
    let found: Awaited<ReturnType<typeof requireSession>>;
    try {
      found = await requireSession(target);
      if (found.observation.status === "archived") refuse("agent-unavailable");
      if (!message.trim()) refuse("invalid-target");
      exactId(options.messageId);
      if (options.sourceAgentId) await readParent(options.sourceAgentId, target);
    } catch (error) {
      throw error instanceof TeamSdkError ? new TeamSdkError(error.code, true) : error;
    }
    const text = await withGuide(message, target);
    // Any other failure from here on is uncertain: the daemon can report an error after the provider took
    // the message (it answers a retry with agent_request_outcome_unknown), or the reply can be lost.
    await sdk(() => found.handle.send(text, {
      messageId: options.messageId,
      ...(options.sourceAgentId ? { sourceAgentId: options.sourceAgentId, sourceAgentServerId: hostId } : {}),
      activeTurnBehavior: "steer",
    }).catch((error: unknown) => {
      // Paseo compares a message with the earlier one of the same ID before it takes it, so this one
      // was not and will not be delivered. The error carries no code, only exactly this text.
      if (error instanceof Error && error.message === "agent_request_key_conflict") refuse("message-id-used");
      throw error;
    }));
  }

  async function stop(target: TeamSessionTarget): Promise<TeamSessionObservation> {
    const found = await requireSession(target);
    if (found.observation.status === "archived" || found.observation.status === "idle") return found.observation;
    const id = found.observation.agentId;
    if (deps.remote) {
      // No stop command reaches another host; interrupting the turn with a stop request is the
      // closest. The session ends that turn itself.
      await sdk(() => found.handle.send(REMOTE_STOP_MESSAGE, { messageId: STOP_MESSAGE_PREFIX + randomUUID(), activeTurnBehavior: "interrupt" }));
      return (await requireSession(target)).observation;
    }
    const home = deps.homeArgs();
    if (!home.length) refuse("cli-failed");
    const command = await deps.resolveCommand();
    const inspect = await deps.runCommand(command, [...home, "inspect", id, "--json"], { timeoutMs: 30_000 });
    if (failure(inspect)) refuse("cli-failed");
    try {
      const output = z.object({ Id: z.string() }).parse(JSON.parse(inspect.stdout));
      if (output.Id !== id) refuse("ownership-mismatch");
    } catch (error) {
      if (error instanceof TeamSdkError) throw error;
      refuse("cli-failed");
    }
    const stopped = await deps.runCommand(command, [...home, "stop", id, "--json"], { timeoutMs: 30_000 });
    if (failure(stopped)) refuse("cli-failed");
    return (await requireSession(target)).observation;
  }

  async function listAllAgents(): Promise<AgentSnapshot[]> {
    const agents: AgentSnapshot[] = [];
    const ids = new Set<string>();
    const cursors = new Set<string>();
    let cursor: string | undefined;
    do {
      const page = await sdk(() => paseo.agents.list({
        filter: { includeArchived: true, includeBackground: true, includeInternal: true },
        includeBackground: true,
        page: { limit: 200, cursor },
      }));
      for (const { agent } of page.entries) {
        if (ids.has(agent.id)) refuse("sdk-failed");
        ids.add(agent.id);
        agents.push(agent);
      }
      cursor = page.pageInfo.nextCursor ?? undefined;
      if (page.pageInfo.hasMore && !cursor) refuse("sdk-failed");
      if (cursor && cursors.has(cursor)) refuse("sdk-failed");
      if (cursor) cursors.add(cursor);
    } while (cursor);
    return agents;
  }

  async function archive(target: TeamSessionTarget, requireIdle = false): Promise<TeamSessionObservation> {
    const found = await requireSession(target, true);
    if (found.observation.status === "archived") return found.observation;
    // Paseo's archive cascades down the real parent hierarchy. Team coordinators must archive
    // leaf-first; never intentionally archive another team's agent just because its parent is
    // ours. The public archive RPC has no atomic descendant precondition, so an external
    // agent created after this preflight cannot be ruled out by Atrium alone.
    const id = found.observation.agentId;
    const { members: descendants, collision } = agentFamily([id], await listAllAgents(), hostId);
    if (!descendants.some((agent) => agent.id === id)) refuse("agent-unavailable");
    if (collision || descendants.some((agent) => agent.id !== id && !agent.archivedAt)) refuse("has-descendants");
    if (requireIdle) {
      const latest = await requireSession(target, true);
      if (latest.observation.status === "archived") return latest.observation;
      if (latest.observation.status !== "idle" && latest.observation.status !== "failed") refuse("sdk-failed");
    }
    await sdk(() => found.handle.archive());
    const observed = await requireSession(target, true);
    if (observed.observation.status !== "archived") refuse("sdk-failed");
    return observed.observation;
  }

  return { ensureTeamWorkspace, createSession, reconcileSession, readSessionAi, switchProfile, createWorktree, reconcileWorktree, send, archive, stop };
}
