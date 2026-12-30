// A team whose Paseo daemon is played by this file, for tests about messages between its sessions.
// It answers as Paseo 0.22.4 does: a request is compared with the earlier one of the same ID before
// it is taken, and a delivered message becomes a row of the recipient's history.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { createTeamOperations, type TeamActor } from "../../server/team/operations.ts";
import { createTeamSessionAdapter, plannedAgentId } from "../../server/team/sessions.ts";
import { createTeamStore } from "../../server/team/store.ts";
import * as turnMessage from "../../server/team/turn-message.ts";
import { DEFAULT_TEAM_LIMITS, type TeamComposition, type TeamRecord } from "../../shared/team/model.ts";
import type { TeamOperationResult } from "../../shared/team/operations-rpc.ts";

export const hostId = "host", teamId = "team", projectId = "project", workspaceId = "workspace";
const ai = { providerId: "profile", modelId: "model", thinkingOptionId: null, modeId: null };
export const role = { id: "developer", name: "Developer", instructions: "Implement.", ai, permissions: { canDelegate: false, canCreateWorktree: false } };
export const composition: TeamComposition = { name: "Team", goal: "Build.", plannerAi: ai, leaderAi: ai, leaderInstructions: "Coordinate.", limits: { ...DEFAULT_TEAM_LIMITS }, roles: [role] };
export const CONFLICT = "agent_request_key_conflict";
export const used = { status: "error", code: "message-id-used" };

export function saved(result: TeamOperationResult): TeamRecord {
  assert.ok(result.status === "saved", JSON.stringify(result));
  return result.team;
}

export type Row = { item: Record<string, unknown>; timestamp: string; seqStart: number; seqEnd: number; turnId?: string };
/** Which turn a row belongs to: by default the one the message of that ID started. null: none. */
type Written = { timestamp?: string; turnId?: string | null };
export const turnOf = (messageId: string) => "turn-" + messageId;
/** A session's history, read in pages from its end. The rows are those Paseo 0.22.4 writes
 * (packages/server/src/server/agent: agent-manager.ts, agent-messages/envelope.ts). */
export function history(agentId: string) {
  const rows: Row[] = [];
  const reads: unknown[] = [];
  const state = { epoch: "epoch", fault: null as null | (() => Record<string, unknown> | Promise<Record<string, unknown>>) };
  const add = (item: Record<string, unknown>, { timestamp = new Date().toISOString(), turnId }: Written = {}) => {
    rows.push({ item, timestamp, seqStart: rows.length + 1, seqEnd: rows.length + 1, ...(turnId ? { turnId } : {}) });
  };
  const fromUser = (id: string, text: string, written: Written = {}) => add({ type: "user_message", messageId: id, clientMessageId: id, text }, { turnId: turnOf(id), ...written });
  /** A failed turn or a refused start. It has no turn, also when the turn that failed had one. */
  const systemError = (reason: string) => add({ type: "assistant_message", text: "[System Error] " + reason });
  return { rows, reads, state, add,
    fromAgent: (id: string, text: string, written: Written = {}) => add({ type: "tool_call", callId: "paseo-agent-message:" + id, name: "agent_message", status: "completed", agentMessage: { event: "message", sender: { id: "sender" }, text }, detail: { type: "plain_text", text, icon: "bot" } }, { turnId: turnOf(id), ...written }),
    fromUser, systemError,
    /** The provider refused to start a turn with the user's message. Another session's leaves only the error. */
    refusedStart(id: string, text: string) { fromUser(id, text, { turnId: null }); systemError("Failed to start turn"); },
    /** A notice is a turn of its own while none is open. */
    notice: (turnId = "notice") => add({ type: "notification", level: "info", message: "Plugin updated" }, { turnId }),
    output: (turnId: string | null = null) => add({ type: "assistant_message", text: "Done." }, { turnId }),
    async refetch(options: { direction: string; limit: number; cursor?: { seq: number } }) {
      reads.push(options);
      const older = options.direction === "before" ? rows.filter(row => row.seqStart < options.cursor!.seq) : rows;
      const entries = older.slice(-options.limit);
      return { agentId, epoch: state.epoch, error: null, gap: false, staleCursor: false, entries, hasOlder: older.length > entries.length,
        startCursor: entries.length ? { epoch: state.epoch, seq: entries[0].seqStart } : null, ...await state.fault?.() };
    } };
}

/** reads: whether Atrium can look at the sessions' histories. */
export async function fixture(t: TestContext, { remote = false, reads = false, limits = {}, staffing }: { remote?: boolean; reads?: boolean; limits?: Partial<typeof DEFAULT_TEAM_LIMITS>; staffing?: "single" | "pool" } = {}) {
  const folder = await mkdtemp(join(tmpdir(), "atrium-refused-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const store = createTeamStore(join(folder, "teams.json"), hostId);
  await store.create({ id: teamId, projectId, workspaceId: null, composition: { ...composition, limits: { ...composition.limits, ...limits }, roles: [{ ...role, ...(staffing ? { staffing } : {}) }] } });
  type Agent = { id: string; workspaceId: string; status: string; labels: Record<string, string>; pendingPermissions: never[]; metadata: Record<string, unknown>; provider: string; model: string };
  const agents = new Map<string, Agent>();
  const histories = new Map<string, ReturnType<typeof history>>();
  const historyOf = (id: string) => { if (!histories.has(id)) histories.set(id, history(id)); return histories.get(id)!; };
  const receipts = new Map<string, string>();
  const attempts: string[] = [], delivered: { id: string; text: string }[] = [];
  /** Looks at a session's state and reads of its history, in order. */
  const observed: { agentId: string; read: boolean }[] = [];
  /** Paseo takes messages but holds them in the sessions' queues. */
  let holding = false;
  /** What happens inside Paseo while a message is being sent. */
  let during: ((id: string) => Promise<void> | void) | null = null;
  const ref = (id: string) => ({
    id, current: () => agents.get(id) ?? null,
    timeline: { refetch: (options: never) => { observed.push({ agentId: id, read: true }); return historyOf(id).refetch(options); } },
    refresh: async () => { observed.push({ agentId: id, read: false }); return agents.has(id) ? { agent: agents.get(id)!, project: null } : null; },
    send: async (text: string, options: { messageId: string; sourceAgentId?: string }) => {
      attempts.push(options.messageId);
      await during?.(id);
      const key = JSON.stringify([id, options.messageId]), request = JSON.stringify([text, options]);
      const earlier = receipts.get(key);
      if (earlier !== undefined && earlier !== request) throw new Error(CONFLICT);
      // The same request again is accepted without a second delivery.
      if (earlier !== undefined) return;
      // It gets a receipt and a row only when it leaves the queue.
      if (holding) return;
      receipts.set(key, request);
      delivered.push({ id, text });
      historyOf(id)[options.sourceAgentId ? "fromAgent" : "fromUser"](options.messageId, text);
      agents.set(id, { ...agents.get(id)!, status: "running" });
    },
  });
  const paseo = {
    projects: { list: async () => ({ projects: [{ projectId, projectRootPath: "/test/project", projectKind: "git" }] }) },
    providers: { snapshot: async () => ({ entries: [] }) },
    agents: { ref, list: async () => ({ entries: [...agents.values()].map(agent => ({ agent })), pageInfo: { hasMore: false } }) },
    workspaces: { ref: (id: string) => ({ id, current: () => null, refresh: async () => ({ id, projectId, projectRootPath: "/test/project", workspaceDirectory: "/test/project", workspaceKind: "checkout", projectKind: "git" }) }) },
  };
  const real = createTeamSessionAdapter(paseo as never, hostId, {
    getOwnHostId: async () => hostId, resolveCommand: async () => "/test/paseo", homeArgs: () => ["--home", "/test/home"],
    runCommand: async (_command: string, args: readonly string[]) => {
      const id = args.find(arg => agents.has(arg))!;
      if (args.includes("stop")) agents.set(id, { ...agents.get(id)!, status: "idle" });
      return { code: 0, stdout: JSON.stringify({ Id: id }), stderr: "", timedOut: false, spawnError: null, truncated: false };
    },
    ...(remote ? { remote: { guide: () => "GUIDE" } } : {}),
  } as never);
  const adapter = { ...real, ensureTeamWorkspace: async () => workspaceId,
    createSession: async (request: Parameters<typeof real.createSession>[0]) => {
      const id = plannedAgentId(hostId, request.teamId, request.sessionId);
      agents.set(id, { id, workspaceId: request.workspaceId, status: "idle", pendingPermissions: [], provider: ai.providerId, model: ai.modelId,
        labels: request.parentAgentId ? { "paseo.parent-agent-id": request.parentAgentId } : {},
        metadata: { "atrium.team.session": { version: 1, hostId, teamId, projectId, sessionId: request.sessionId, kind: request.kind,
          roleId: request.roleId ?? null, ai: request.ai, resolvedModelId: ai.modelId, parentAgentId: request.parentAgentId ?? null } } });
      return (await real.reconcileSession(request))!;
    } } as typeof real;
  const turns = new Map<string, string>();
  const operations = createTeamOperations({ hostId, store, adapter, async readProviderCatalog() { return []; }, async validateScope() {},
    confirmCompletedMessage: async (_target, turnId, messageId) => turns.get(turnId) === messageId,
    ...(reads ? { findMessage: (target: { teamId: string; sessionId: string }, message: { id: string; digest: string }) =>
      turnMessage.findTeamMessage(paseo as never, plannedAgentId(hostId, target.teamId, target.sessionId), message) } : {}) });
  const team = saved(await operations.approve(teamId, 0));
  const lead: TeamActor = { teamId, sessionId: team.leader!.id, kind: "leader", agentId: plannedAgentId(hostId, teamId, team.leader!.id) };
  saved(await operations.requestMember(lead, { requestId: "dev", roleId: role.id, task: "Work", placement: { kind: "inherit" } }));
  const dev: TeamActor = { teamId, sessionId: "dev", kind: "member", agentId: plannedAgentId(hostId, teamId, "dev") };
  const read = async () => (await store.get(teamId))!;
  const setStatus = (actor: TeamActor, status: string) => { agents.set(actor.agentId, { ...agents.get(actor.agentId)!, status }); };
  /** The turn a message started ends, and Atrium hears of it. */
  const finish = async (actor: TeamActor, messageId: string) => {
    setStatus(actor, "idle");
    turns.set("turn-" + messageId, messageId);
    historyOf(actor.agentId).output(turnOf(messageId));
    return saved(await operations.refreshTeam(teamId, true, { sessionId: actor.sessionId, turnId: "turn-" + messageId }));
  };
  const report = (message: string, messageId: string) => operations.communicate(dev, lead.sessionId, message, messageId);
  const context = (actor: TeamActor) => ({ id: actor.agentId, workspaceId, metadata: agents.get(actor.agentId)!.metadata });
  /** The user releases what the screen shows now, or what it showed at that revision. */
  const release = async (sessionId: string, message: { id: string; digest: string }, revision?: number) =>
    operations.releaseMessage(teamId, sessionId, message, revision ?? (await read()).revision);
  return { store, operations, paseo, agents, historyOf, observed, release, hold: (value: boolean) => { holding = value; }, lead, dev, read, setStatus, finish, report, context, attempts, delivered, during: (run: typeof during) => { during = run; },
    /** The lead got REPORT ONE as "report" and finished with it. */
    async reported() { saved(await report("REPORT ONE", "report")); const done = await finish(lead, "report"); assert.equal(done.leader!.pendingMessage ?? null, null); assert.equal(done.leader!.status, "idle"); } };
}
