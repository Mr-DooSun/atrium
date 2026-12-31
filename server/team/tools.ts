import { defineAgentTool, type AgentToolContext, type AgentToolDefinition, type AgentToolResult,
  type PluginHandlerContext, type PluginServerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import { AiSelectionSchema, ProposedTeamRoleSchema, TeamIdSchema, isLeaderUnchosen, leaderAiSource, liveSingleRoleMember, reservationParentReplaced, roleStaffing, roleSubwork, type ProposedTeamRole, type TeamMember, type TeamRecord } from "../../shared/team/model";
import type { TeamOperationResult } from "../../shared/team/operations-rpc";
import { findTeamActor, operationFailure, type TeamActor, type createTeamOperations } from "./operations";
import type { TeamStore } from "./store";
import { MAX_QUESTION_ROUNDS, MAX_ROUND_QUESTIONS, TeamQuestionsInputSchema, questionRoundsLeft } from "../../shared/team/planning";
import { TaskAddInputSchema, TaskUpdateInputSchema } from "./ledger";
import { plannedAgentId } from "./sessions";
import { BRIEFING_DESCRIPTION, BRIEFING_TOOL, BriefingInputSchema, briefingNote, readBriefing, wholeBriefing } from "./briefing";
import { rebriefAfterCompaction, type BriefPlace } from "./compaction";
import { tooManyCalls, turnsLeft } from "./briefing-log";
import { extractTeamCalls, formatTeamCallResults, runTeamCalls, shortTeamCallGuide, teamCallGuide } from "./remote-protocol";

type OperationContext = { store: TeamStore; operations: ReturnType<typeof createTeamOperations> };
type ResolveOperations = (context: PluginHandlerContext) => Promise<OperationContext>;
type Paseo = PluginHandlerContext["paseo"];
type ObservedAgent = { id: string; workspaceId: string | null; metadata: Metadata };
const message = z.string().trim().min(1);
const placement = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("inherit") }), z.strictObject({ kind: z.literal("team") }),
  z.strictObject({ kind: z.literal("owned"), workspaceId: z.string().min(1) }),
  z.strictObject({ kind: z.literal("new-worktree"), branch: z.string().min(1), baseRef: z.string().min(1) }),
]);

// Read only the identifiers which may be verified against the reserved session and hook identity.
// The SDK stores additional provider/parent metadata; ignore those keys here.
const identity = z.object({
  version: z.literal(1), hostId: z.string(), teamId: TeamIdSchema, projectId: z.string(),
  sessionId: TeamIdSchema, kind: z.enum(["planner", "leader", "member"]),
});
type Metadata = Readonly<Record<string, unknown>>;

function scopedActor(teams: readonly TeamRecord[], agentId: string, workspaceId: string | null, metadata: Metadata): TeamActor | null {
  const parsed = identity.safeParse(metadata["atrium.team.session"]);
  if (!parsed.success) return null;
  const data = parsed.data;
  const team = teams.find(candidate => candidate.id === data.teamId && candidate.hostId === data.hostId && candidate.projectId === data.projectId);
  if (!team) return null;
  const actor = findTeamActor([team], agentId, workspaceId);
  return actor && actor.sessionId === data.sessionId && actor.kind === data.kind ? actor : null;
}

/** Extra fields on an error tell the agent what to do next (for example which session to message). */
type ErrorDetails = { sessionId?: string; pendingRequestId?: string; guidance?: string };

function answer(result: TeamOperationResult, project: (team: TeamRecord) => unknown = team => ({ teamId: team.id }), details: ErrorDetails = {}): AgentToolResult {
  if (result.status === "saved") {
    return { structuredContent: { status: "saved", result: project(result.team) } };
  }
  if (result.status !== "error") return { isError: true, structuredContent: { status: result.status } };

  const { status, code, remainingTasks } = result;
  const { sessionId, pendingRequestId, guidance } = details;
  return {
    isError: true,
    structuredContent: {
      status,
      code,
      ...(code === "tasks-remaining" && remainingTasks !== undefined ? { remainingTasks } : {}),
      ...(sessionId !== undefined ? { sessionId } : {}),
      ...(pendingRequestId !== undefined ? { pendingRequestId } : {}),
      ...(guidance !== undefined ? { guidance } : {}),
    },
  };
}

const ROLE_HAS_MEMBER_GUIDANCE = "This role keeps one member. Send the work to sessionId with team_message instead of requesting a new member.";

/** What an agent can actually do about a member: message it once it has a session, otherwise
 * wait for the queue or retry its own request. A pending member is never offered as a sessionId. */
function memberGuidance(team: TeamRecord, member: TeamMember, single: boolean): ErrorDetails {
  const prefix = single ? "This role keeps one member. " : "";
  if (member.agentId && ["running", "blocked", "idle"].includes(member.status)) return { sessionId: member.id, guidance: ROLE_HAS_MEMBER_GUIDANCE };
  // Its requester was replaced: the launch is never retried under a new parent, so neither the
  // same requestId nor waiting helps. Only cancelling it (which reconciles any created agent) does.
  if (reservationParentReplaced(team, member)) return { pendingRequestId: member.id, guidance: member.status === "queued"
    ? `${prefix}Request ${member.id} was queued by a requester that has since been replaced, so it will never start. Ask the user to cancel (archive) it in the team screen if it is still listed, and request the work again with a new requestId.`
    : `${prefix}Request ${member.id} has not started and its requester was replaced before its creation was confirmed, so it cannot be retried from here. Ask the user to cancel (archive) it in the team screen, then request the work again with a new requestId.` };
  if (member.status === "queued") return { pendingRequestId: member.id, guidance: `${prefix}Request ${member.id} has not started yet: it is queued until a concurrency slot frees and then starts on its own. After it starts, send work to session ${member.id} with team_message. Retrying team_request_member with the same requestId and task only re-checks the queue.` };
  return { pendingRequestId: member.id, guidance: `${prefix}Request ${member.id} has not started yet: its creation failed or is still in progress. Retry team_request_member with the same requestId and task to start it, then send work to session ${member.id} with team_message.` };
}
const MESSAGE_ID_USED_GUIDANCE = "This messageId was already used for another message to this session, and this one was not delivered. If it is a new message, send it with a new messageId. If you were repeating an earlier message, first check whether that one arrived.";
/** An acknowledged one settles by itself; only the other kind can be released in the team screen. */
const messageUnconfirmedGuidance = (acknowledged: boolean) => "An earlier message to this session is still waiting for confirmation that it arrived, so this one was not delivered. Nothing is wrong with your messageId: send this message again a little later with the same messageId and the same text." +
  (acknowledged ? "" : " If it is still refused then, tell the user: the team screen shows the unconfirmed message, and the user can check that conversation and release it there.");
const CONCURRENT_LIMIT_GUIDANCE = "The approved concurrency limit is reached. Retry with the same messageId after a running member finishes.";

const QUEUED_GUIDANCE = "The approved concurrency limit is reached. This request starts by itself when a running member finishes; do not request it again. Continue with your own part, or end your turn if only this result is left.";

type ActualAi = { providerId: string; modelId: string | null } | null;

/** actualAi is the AI a live session runs on now (the user may switch account or model while it
 * runs), next to the approved selection (leaderAi, roles[].ai). It is always present so every
 * session has the same shape to compare; null means no live session or an unreadable snapshot. */
function roster(team: TeamRecord, actual: ReadonlyMap<string, ActualAi> = new Map()) {
  return {
    teamId: team.id, revision: team.revision, name: team.composition.name, nameSource: team.composition.nameSource ?? "user",
    goal: team.composition.goal, status: team.status, limits: team.composition.limits,
    // The planner's own selection is omitted: it is not a team member and only anchors role choices.
    // An unchosen lead is the planner's selection copied into the slot, so it is omitted as well.
    leaderAi: isLeaderUnchosen(team.composition) ? null : team.composition.leaderAi, leaderAiSource: leaderAiSource(team.composition),
    leaderInstructions: team.composition.leaderInstructions,
    roles: team.composition.roles.map(role => ({ id: role.id, name: role.name, instructions: role.instructions, ai: role.ai, permissions: role.permissions, staffing: roleStaffing(role) })),
    leader: team.leader ? { id: team.leader.id, status: team.leader.status, workspaceId: team.leader.workspaceId, actualAi: actual.get(team.leader.id) ?? null } : null,
    members: team.members.map(member => ({
      id: member.id, roleId: member.roleId, parentMemberId: member.parentMemberId, status: member.status,
      task: member.task, workspaceId: member.workspaceId, actualAi: actual.get(member.id) ?? null,
    })),
  };
}

/** Existing roles whose sent permissions were not used: the draft's own (perhaps the user's) stand. */
function keptPermissions(team: TeamRecord, sent: readonly ProposedTeamRole[]): { keptPermissions?: string[] } {
  const kept = sent.filter(({ id, permissions }) => {
    const stored = team.composition.roles.find(role => role.id === id)?.permissions;
    return permissions && stored && (roleSubwork({ ...stored, ...permissions }) !== roleSubwork(stored)
      || (permissions.canCreateWorktree ?? stored.canCreateWorktree) !== stored.canCreateWorktree);
  });
  return kept.length ? { keptPermissions: kept.map(role => role.id) } : {};
}

/** What a member can do itself when the user's limits or its role refuse a new team member. */
const CREATION_GUIDANCE: Record<string, string> = {
  "delegation-denied": "Your role may not request team members. Do the work within your role's own limits, or tell the session you report to that a part needs its own session.",
  "worktree-denied": "Your role may not create worktrees. Request the member without a new worktree if it will not edit the same files as another session, or do the part yourself.",
  "depth-limit": "The user's delegation depth limit is reached, so no member can be requested from here. Retrying will not help: do the part yourself, or tell the session you report to if you cannot finish it.",
  "total-limit": "The user's limit on the total number of members is reached. Retrying will not help: do the part yourself or give it to an existing member with team_message, and tell the session you report to if you cannot finish it.",
};

const ASK_GUIDANCE: Record<string, string> = {
  "questions-pending": "Your questions are already shown to the user. If the user answered or told you to go on in this conversation, save the proposal with team_propose now. Otherwise end your turn and wait.",
  "questions-closed": "No more questions can be asked for this draft. Propose the team now with team_propose, use reasonable assumptions for what is still open, and state them in your summary.",
};

function scopedTools(expected: TeamActor, resolveOperations: ResolveOperations, mayAsk = false,
  place: { remote?: boolean; tempFolder?: TempFolderOf } = {}): AgentToolDefinition[] {
  async function call(
    context: AgentToolContext,
    operation: (operations: OperationContext["operations"], actor: TeamActor) => Promise<TeamOperationResult>,
    project?: (team: TeamRecord, operations: OperationContext["operations"]) => unknown | Promise<unknown>,
    explain?: (code: string, store: TeamStore, actor: TeamActor) => Promise<ErrorDetails>,
  ): Promise<AgentToolResult> {
    if (context.signal.aborted || context.agent.id !== expected.agentId)
      return answer({ status: "error", code: "session-unavailable" });
    try {
      const { store, operations } = await resolveOperations(context);
      const actor = scopedActor((await store.list()).teams, context.agent.id, context.agent.workspaceId, context.agent.metadata);
      if (!actor || actor.teamId !== expected.teamId || actor.sessionId !== expected.sessionId || actor.kind !== expected.kind)
        return answer({ status: "error", code: "session-unavailable" });
      if (context.signal.aborted) return answer({ status: "error", code: "session-unavailable" });
      const result = await operation(operations, actor);
      if (result.status === "saved" && project) {
        const projected = await project(result.team, operations);
        return answer(result, () => projected);
      }
      if (result.status === "error" && explain) return answer(result, undefined, await explain(result.code, store, actor));
      return answer(result);
    } catch (error) { return answer(operationFailure(error)); }
  }

  const readRoster = defineAgentTool({
    name: "team_roster",
    description: "Read this team's current draft or approved roles, limits, session IDs and status. In planner sessions this also includes the current available provider/account-profile/model catalog for proposing suitable AI selections. IDs are used for team messages. leader.actualAi and members[].actualAi give the provider profile and model a live session actually runs on now (the user may switch them while it runs); compare them with leaderAi and roles[].ai, the approved selections. null means no live session or an unreadable one.",
    input: z.strictObject({}),
    execute: (_, context) => call(context, (operations, actor) => operations.roster(actor),
      async (team, operations) => expected.kind === "planner"
        ? { ...roster(team), providerCatalog: await operations.providerCatalog(team) }
        : roster(team, await operations.actualAi(team))),
  });
  if (expected.kind === "planner") {
    return [
      readRoster,
      defineAgentTool({
        name: "team_propose",
        description: "Save proposed roles and coordinator instructions for review. leaderAi is required while team_roster shows leaderAi null (lead not chosen yet): choose a lead suited to the goal. Otherwise supply it only when the user requests a lead change. teamName sets a short team name only while nameSource is \"auto\". Size the roles to the work; there is no fixed role template. A new role without staffing is saved as \"single\" (one member); give \"pool\" only for requests that must be judged independently of one another. A role you send back without staffing keeps its current staffing. Leave permissions out for a new role unless there is a reason to lower it: it is saved with canDelegate true and canCreateWorktree false, and its member decides when to use subagents or request team members. A role already in the draft keeps its stored permissions whatever you send, unless you list its ID in permissionChanges; do that only when the user asked to change that role's permissions. keptPermissions in the result names the roles whose sent permissions were not used. Use each group's teamDefaultModeId as the mode for the lead and roles unless the user asks otherwise. A profile-only change keeps model, effort and mode. Use exact provider/model IDs from team_roster. By default mix Claude and GPT when both are available and roles fit; prefer profiles with the largest usable quota headroom and distribute equivalent healthy profiles rather than copying the planner. Set preserveProfileAssignments only for explicit user-requested account profiles. For a single-family proposal, give singleFamilyReason only when explicitly requested by the user or justified by the actual tasks. If mixed-provider-required is returned, select complementary available models or explain the justified exception. Call this on the first proposal and on user-requested revisions. Chat text alone does not save a proposal. This only saves a draft and cannot start team sessions.",
        input: z.strictObject({ leaderInstructions: z.string(), roles: z.array(ProposedTeamRoleSchema), permissionChanges: z.array(TeamIdSchema).optional(), leaderAi: AiSelectionSchema.optional(), teamName: z.string().trim().min(1).max(80).optional(), singleFamilyReason: z.string().trim().min(1).max(1000).optional(), preserveProfileAssignments: z.boolean().optional() }),
        // Report the server's closest-value corrections so the planner can tell the user about them.
        execute: (input, context) => call(context, (operations, actor) => operations.propose(actor, input), team => ({
          revision: team.revision, ...keptPermissions(team, input.roles), ...(team.composition.aiAdjustments ? { adjusted: team.composition.aiAdjustments } : {}),
        })),
      }),
      ...(mayAsk ? [defineAgentTool({
        name: "team_ask_user",
        description: `Ask the user up to ${MAX_ROUND_QUESTIONS} short questions before the first proposal, only when the answers would change the team itself. Ask everything in one call; at most ${MAX_QUESTION_ROUNDS} calls per draft. Give each question 2 to 4 options when you can name them; the user can always type another answer, so never add an "Other" option. multiple lets the user pick several options. The questions appear on the team screen. After this succeeds, end your turn without proposing; the answers arrive as your next message.`,
        input: z.strictObject({ questions: TeamQuestionsInputSchema }),
        execute: (input, context) => call(context, (operations, actor) => operations.askUser(actor, input.questions),
          () => ({ shown: true, guidance: "The questions are shown to the user. End your turn now; the answers arrive as your next message." }),
          async code => ASK_GUIDANCE[code] ? { guidance: ASK_GUIDANCE[code] } : {}),
      })] : []),
    ];
  }
  const tools: AgentToolDefinition[] = [
    readRoster,
    defineAgentTool({
      name: BRIEFING_TOOL,
      description: BRIEFING_DESCRIPTION,
      input: BriefingInputSchema,
      execute: async (input, context) => {
        let text = "";
        const result = await call(context, (operations, actor) => operations.readTasks(actor), async team => {
          text = await readBriefing({
            team, sessionId: expected.sessionId, paseo: context.paseo, tempFolder: await place.tempFolder?.(context, team) ?? null,
            ...(place.remote ? { remoteGuide: shortRemoteGuide(expected.kind, resolveOperations) } : {}),
          }, input);
        });
        // As text only: Codex prints structured content next to a text copy of it, twice the length.
        return result.isError ? result : { text };
      },
    }),
    defineAgentTool({
      name: "team_task_add",
      description: "Record a new task in the team ledger. It starts in todo and the server assigns its task ID. assigneeId is a team session ID from team_roster, or null for unassigned.",
      input: TaskAddInputSchema,
      execute: (input, context) => call(context, (operations, actor) => operations.addTask(actor, input),
        team => ({ task: team.tasks.at(-1) })),
    }),
    defineAgentTool({
      name: "team_task_update",
      description: "Update a task by its taskId. Members may edit tasks assigned to them or created by them. The lead may edit every task. Supply note to append a decision or memo, artifacts to replace the artifact list, and a non-empty dropReason when dropping a task. Use null to clear the assignee.",
      input: TaskUpdateInputSchema,
      execute: (input, context) => call(context, (operations, actor) => operations.updateTask(actor, input),
        team => ({ task: team.tasks.find(task => task.id === input.taskId) })),
    }),
    defineAgentTool({
      name: "team_tasks",
      description: "Read the team task ledger. Omit assigneeId to see all tasks, give a team session ID to see its tasks, or give null to see unassigned tasks.",
      input: z.strictObject({ assigneeId: TeamIdSchema.nullable().optional() }),
      execute: (input, context) => call(context, (operations, actor) => operations.readTasks(actor),
        team => ({ tasks: input.assigneeId === undefined ? team.tasks : team.tasks.filter(task => task.assigneeId === input.assigneeId) })),
    }),
    defineAgentTool({
      name: "team_request_member",
      description: "Request a new member of an approved role for a task within the authorized software project. Each request starts a new agent with fresh context; use it for work that must be judged independently or run in parallel. For follow-up work on something a member already did, send team_message to that member's session ID (members[].id in team_roster) instead. Reuse a request ID only to retry the same request, never for new work. A role whose staffing is \"single\" keeps one live member; a request for it returns role-has-member with that member's session ID, or with pendingRequestId and guidance while that member has not started. A member allowed to delegate may request its own role for a helper that reports back to it; that request is not refused as role-has-member. A request may be queued while the approved concurrency limit is reached.",
      input: z.strictObject({
        requestId: TeamIdSchema, roleId: TeamIdSchema, task: message,
        placement: placement.default({ kind: "inherit" }),
      }),
      execute: (input, context) => call(context,
        (operations, actor) => operations.requestMember(actor, input),
        team => {
          const member = team.members.find(candidate => candidate.id === input.requestId)!;
          return { id: member.id, status: member.status, ...(member.status === "queued" ? { guidance: QUEUED_GUIDANCE } : {}) };
        },
        async (code, store, actor) => {
          if (code !== "role-has-member") return CREATION_GUIDANCE[code] ? { guidance: CREATION_GUIDANCE[code] } : {};
          const team = await store.get(actor.teamId);
          const holder = team && liveSingleRoleMember(team, input.roleId);
          return holder ? memberGuidance(team, holder, true) : { guidance: ROLE_HAS_MEMBER_GUIDANCE };
        }),
    }),
    defineAgentTool({
      name: "team_message",
      description: "Send a collaboration message to a session in this same team. sessionId is the team session ID from team_roster (leader.id or members[].id). An agent ID of a session in this team is also accepted. Use a unique message ID for each message and the same ID for its retry.",
      input: z.strictObject({ sessionId: TeamIdSchema, message, messageId: TeamIdSchema }),
      execute: (input, context) => call(context, (operations, actor) => operations.communicate(actor, input.sessionId, input.message, input.messageId),
        undefined, async (code, store, actor) => {
          if (code === "concurrent-limit") return { guidance: CONCURRENT_LIMIT_GUIDANCE };
          if (code === "message-id-used") return { guidance: MESSAGE_ID_USED_GUIDANCE };
          if (code !== "role-has-member" && code !== "session-unavailable" && code !== "message-unconfirmed") return {};
          const team = await store.get(actor.teamId);
          if (code === "message-unconfirmed") {
            const held = team && [team.leader, ...team.previousLeaders, ...team.members].find(session => session && (session.id === input.sessionId || session.agentId === input.sessionId));
            return { guidance: messageUnconfirmedGuidance(held?.pendingMessage?.acknowledged !== false) };
          }
          const recipient = team?.members.find(member => member.id === input.sessionId || (member.agentId !== null && member.agentId === input.sessionId));
          if (!team || !recipient) return {};
          // A replaced or returned member of a one-member role: point at the member that holds it now.
          if (code === "role-has-member") {
            const holder = liveSingleRoleMember(team, recipient.roleId);
            return holder ? memberGuidance(team, holder, true) : {};
          }
          // A member without a session yet cannot receive messages; say what will make it reachable.
          return !recipient.agentId && ["queued", "creating", "creation-failed"].includes(recipient.status)
            ? memberGuidance(team, recipient, roleStaffing(team.composition.roles.find(role => role.id === recipient.roleId) ?? {}) === "single") : {};
        }),
    }),
  ];
  if (expected.kind === "leader") {
    tools.push(defineAgentTool({
      name: "team_report_completion",
      description: "Report the final result to the user for completion confirmation. Submit after verification and temporary-work cleanup, then finish your turn. All tasks must be done or dropped with a reason. If tasks remain, the tool returns them for follow-up. This does not close sessions or delete files.",
      input: z.strictObject({ report: message }),
      execute: (input, context) => call(context, (operations, actor) => operations.completion(actor, input.report)),
    }));
  }
  return tools;
}

/** Environment for a team session about to open, or null to leave its environment alone. */
export type ResolveSessionEnv = (context: PluginHandlerContext, session: { teamId: string; hostId: string }) => Promise<Record<string, string> | null>;

/** The team's temporary folder while it can be used. */
type TempFolderOf = (context: PluginHandlerContext, team: TeamRecord) => Promise<string | null>;

/** Any session the record names, unlike findTeamActor: a replaced lead still runs in the team. */
function recordedSession(teams: readonly TeamRecord[], agentId: string, metadata: Metadata): TeamRecord | null {
  const parsed = identity.safeParse(metadata["atrium.team.session"]);
  if (!parsed.success) return null;
  const { hostId, teamId, projectId, sessionId } = parsed.data;
  const team = teams.find(candidate => candidate.id === teamId && candidate.hostId === hostId && candidate.projectId === projectId);
  return team && plannedAgentId(hostId, teamId, sessionId) === agentId &&
    [team.planner, team.leader, ...team.previousLeaders, ...team.members].some(session => session?.id === sessionId) ? team : null;
}

export function registerTeamAgentTools(server: PluginServerContext, resolveOperations: ResolveOperations, resolveEnv?: ResolveSessionEnv,
  extend: (team: TeamRecord, tools: AgentToolDefinition[]) => AgentToolDefinition[] = (_team, tools) => tools): () => void {
  // Set on every open and kept nowhere: a session restored after the folder is gone gets the
  // system's own temporary directory instead of a path that no longer exists.
  async function sessionEnv(request: { agentId: string; metadata: Metadata }, context: PluginHandlerContext): Promise<Record<string, string> | null> {
    if (!resolveEnv) return null;
    try {
      const { store } = await resolveOperations(context);
      const team = recordedSession((await store.list()).teams, request.agentId, request.metadata);
      return team && await resolveEnv(context, { teamId: team.id, hostId: team.hostId });
    } catch { return null; }
  }
  const tempFolder: TempFolderOf = async (context, team) => {
    try { return (await resolveEnv?.(context, { teamId: team.id, hostId: team.hostId }))?.TMPDIR ?? null; }
    catch { return null; }
  };
  const remove = [
    server.addHook("agent.open.before", async ({ request: original }, context) => {
      if (original.purpose === "history" || !original.metadata["atrium.team.session"]) return;
      // The environment and the tools do not depend on each other: either may fail alone.
      const env = await sessionEnv(original, context);
      const request = env ? { ...original, env: { ...original.env, ...env } } : original;
      const unchanged = env ? request : undefined;
      try {
        const { store } = await resolveOperations(context);
        const { teams } = await store.list();
        const actor = scopedActor(teams, request.agentId, request.workspaceId, request.metadata);
        if (!actor) return unchanged;
        const team = teams.find(candidate => candidate.id === actor.teamId);
        const own = scopedTools(actor, resolveOperations, !!team && questionRoundsLeft(team) > 0, { tempFolder });
        const tools = team ? extend(team, own) : own;
        // Only a session that can call the tool is told to; an older Paseo names no capabilities.
        const { capabilities } = request;
        const note = actor.kind !== "planner" && capabilities?.appendSystemPrompt === true && capabilities.tools && !capabilities.disabledTools.includes(BRIEFING_TOOL)
          ? briefingNote({ kind: actor.kind, sessionId: actor.sessionId }) : null;
        return { ...request, tools: [...request.tools, ...tools.filter(tool => !request.tools.some(existing => existing.name === tool.name))],
          ...(note ? { appendSystemPrompt: [...request.appendSystemPrompt ?? [], note] } : {}) };
      } catch {
        // Local storage/host problems must never introduce an unscoped tool or block ordinary agents.
        return unchanged;
      }
    }),
  ];
  async function onChange(agent: ObservedAgent, context: PluginHandlerContext, completedTurnId?: string | null) {
    if (!agent.metadata["atrium.team.session"]) return;
    try { await sessionChanged(agent, context.paseo, await resolveOperations(context), completedTurnId ?? null,
      async team => ({ tempFolder: await tempFolder(context, team) })); }
    catch { /* Lifecycle notifications are best-effort; explicit refresh is always available. */ }
  }
  remove.push(server.addHook("agent.create.after", async ({ agent }, context) => onChange(agent, context)));
  remove.push(server.addHook("agent.turn.before", async ({ agent }, context) => onChange(agent, context)));
  remove.push(server.addHook("agent.turn.after", async ({ agent, turnId }, context) => onChange(agent, context, turnId)));
  remove.push(server.addHook("agent.permission.before", async ({ agent }, context) => onChange(agent, context)));
  remove.push(server.addHook("agent.permission.after", async ({ agent }, context) => onChange(agent, context)));
  remove.push(server.addHook("agent.archive.after", async ({ agent }, context) => onChange(agent, context)));
  remove.push(server.addHook("agent.close.after", async ({ agent }, context) => onChange(agent, context)));
  return () => { for (const dispose of remove) dispose(); };
}

/** The team session an observed agent is, checked against its reservation, or null. */
export async function verifiedSession(agent: ObservedAgent, store: TeamStore) {
  if (!agent.metadata["atrium.team.session"]) return null;
  const parsed = identity.safeParse(agent.metadata["atrium.team.session"]);
  if (!parsed.success) return null;
  const team = await store.get(parsed.data.teamId);
  if (!team || team.hostId !== parsed.data.hostId || team.projectId !== parsed.data.projectId) return null;
  // Terminal and former-leader sessions still need to reconcile on their final lifecycle events.
  const sessions = [team.planner, team.leader, ...team.previousLeaders, ...team.members];
  const session = sessions.find(candidate => candidate?.id === parsed.data.sessionId);
  if (!session || session.workspaceId !== agent.workspaceId || (session.agentId !== null && session.agentId !== agent.id)) return null;
  // A stale observation never admits queued work when identity cannot be independently verified.
  if (plannedAgentId(team.hostId, team.id, session.id) !== agent.id) return null;
  return { team, session };
}

async function sessionChanged(agent: ObservedAgent, paseo: Paseo, { store, operations }: OperationContext, completedTurnId: string | null,
  readPlace: (team: TeamRecord) => Promise<BriefPlace>) {
  const found = await verifiedSession(agent, store);
  if (!found) return;
  await rebriefAfterCompaction(paseo, operations, found.team, found.session.id, completedTurnId, () => readPlace(found.team));
  await operations.refreshTeam(found.team.id, true, completedTurnId ? { sessionId: found.session.id, turnId: completedTurnId } : undefined);
}

/** What a remote session of this kind is told about its team tools. The tools are only described. */
export function remoteTeamGuide(kind: TeamActor["kind"], resolveOperations: ResolveOperations): string {
  return teamCallGuide(describedTools(kind, resolveOperations));
}
const shortRemoteGuide = (kind: TeamActor["kind"], resolveOperations: ResolveOperations) => shortTeamCallGuide(describedTools(kind, resolveOperations));
function describedTools(kind: TeamActor["kind"], resolveOperations: ResolveOperations): AgentToolDefinition[] {
  return scopedTools({ teamId: "", sessionId: "", agentId: "", kind }, resolveOperations, kind === "planner", { remote: true });
}

/**
 * A session on a host without Atrium changed. After a finished turn, its own reply's team calls
 * run as that session (scoped exactly as plugin tools are), then the team refreshes as after
 * agent.turn.after. Returns the results message to send back, or null when there were no calls.
 */
export async function remoteSessionChanged(agent: ObservedAgent, paseo: Paseo, resolveOperations: ResolveOperations,
  completedTurnId: string | null, reply: string | null, signal: AbortSignal): Promise<string | null> {
  let message: string | null = null;
  let reading: string | undefined;
  const context = { paseo } as PluginHandlerContext;
  const resolved = await resolveOperations(context);
  const calls = reply ? extractTeamCalls(reply) : [];
  if (calls.length) {
    const actor = scopedActor((await resolved.store.list()).teams, agent.id, agent.workspaceId, agent.metadata);
    if (actor) {
      const team = await resolved.store.get(actor.teamId);
      const tools = scopedTools(actor, resolveOperations, !!team && questionRoundsLeft(team) > 0, { remote: true });
      const toolContext = { agent, paseo, signal } as unknown as AgentToolContext;
      const results = await runTeamCalls(calls, tools, toolContext);
      message = formatTeamCallResults(results);
      const whole = (input: unknown) => { const { read, messageId } = input as { read?: unknown; messageId?: unknown }; return read === undefined && messageId === undefined; };
      if (calls.some((call, index) => "tool" in call && call.tool === BRIEFING_TOOL && !results[index].result.isError && whole(call.input))) reading = actor.sessionId;
      // Each answer starts a turn. A session that only keeps asking for its briefing gets no more of them.
      if (calls.every(call => "tool" in call && call.tool === BRIEFING_TOOL) && tooManyCalls(agent.id)) message = null;
    }
  }
  await sessionChanged(agent, paseo, resolved, completedTurnId, async team => ({ remote: true, reading, whole: async sessionId => {
    const kind = team.leader?.id === sessionId ? "leader" : "member";
    return wholeBriefing({ team, sessionId, paseo, tempFolder: null, remoteGuide: shortRemoteGuide(kind, resolveOperations) });
  } }));
  // The calls above ran in any case; what ends is the answering, and with it the next turn.
  const left = turnsLeft(agent.id);
  if (message && left <= 0) return left < 0 ? null
    : message + "\nThis is the last automatic answer until the user or the team writes to you. Finish without team tools and end your turn.";
  return message;
}
