import "./helpers/isolated-home.ts";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import {
  compactionBrief, compactionKey, completedTurnCompaction, isNewerCompaction, LEDGER_SOURCE_OF_TRUTH, rebriefAfterCompaction, REBRIEF_MESSAGE_PREFIX,
} from "../server/team/compaction.ts";
import { createTeamOperations } from "../server/team/operations.ts";
import {
  createTeamSessionAdapter, plannedAgentId, type TeamSessionCreate, type TeamSessionObservation, type TeamSessionTarget,
} from "../server/team/sessions.ts";
import { createTeamStore } from "../server/team/store.ts";
import { registerTeamAgentTools } from "../server/team/tools.ts";
import { DEFAULT_TEAM_LIMITS, MAX_TASK_NOTES, MAX_TEAM_TASKS, type TeamComposition, type TeamRecord, type TeamTask } from "../shared/team/model.ts";
import { MAX_SUMMARY_TASKS, summarizeTaskLedger } from "../server/team/ledger.ts";
import type { TeamOperationResult } from "../shared/team/operations-rpc.ts";

const hostId = "test-host";
const projectId = "project";
const workspaceId = "workspace";
const teamId = "team";
const ai = { providerId: "example-profile", modelId: "example-model", thinkingOptionId: null, modeId: null };
const role = { id: "developer", name: "Developer", instructions: "Implement approved application features.", ai, permissions: { canDelegate: false, canCreateWorktree: false } };
const composition: TeamComposition = {
  name: "Project team", goal: "Build the approved application features.",
  plannerAi: ai, leaderAi: ai, leaderInstructions: "Coordinate work.", limits: { ...DEFAULT_TEAM_LIMITS }, roles: [role],
};

type Entry = { turnId?: string; seqStart: number; timestamp: string; item: Record<string, unknown> };
const epoch = "e1";
/** Timeline entries of the fixture are stamped one second per sequence number. */
const stamp = (seq: number, base = Date.UTC(2026, 11, 14)) => new Date(base + seq * 1000).toISOString();
/** The stored mark of the fixture's compaction entry at `seq`. */
const mark = (seq: number) => compactionKey(epoch, seq, stamp(seq));
type Page = { agentId: string; entries: Entry[]; error?: unknown; gap?: boolean; staleCursor?: boolean; epoch?: string };

function saved(result: TeamOperationResult): TeamRecord {
  assert.equal(result.status, "saved", JSON.stringify(result));
  assert.ok(result.status === "saved");
  return result.team;
}

function task(id: string, title: string, assigneeId: string | null, status: TeamTask["status"]): TeamTask {
  const at = "2026-12-14T00:00:00.000Z";
  return { id, title, assigneeId, createdBy: "lead", status, doneCriteria: "", notes: [], artifacts: [], createdAt: at, updatedAt: at };
}

async function fixture(t: TestContext, config: TeamComposition = composition) {
  const folder = await mkdtemp(join(tmpdir(), "atrium-compaction-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const store = createTeamStore(join(folder, "teams.json"), hostId);
  await store.create({ id: teamId, projectId, workspaceId: null, composition: config });
  const agents = new Map<string, TeamSessionObservation>();
  const sent: { sessionId: string; message: string; messageId: string }[] = [];
  const pages = new Map<string, Page>();
  const histories = new Map<string, Page[]>();
  const reads: string[] = [];
  const attempts: string[] = [];
  const script = new Map<string, TeamSessionObservation["status"][]>();
  let failSend = false;
  let delaySend = false;
  let ids = 0;
  const adapter = {
    async ensureTeamWorkspace(request: { existingWorkspaceId?: string }) { return request.existingWorkspaceId ?? workspaceId; },
    async createSession(request: TeamSessionCreate) {
      const observation: TeamSessionObservation = { agentId: plannedAgentId(hostId, request.teamId, request.sessionId), workspaceId: request.workspaceId, status: request.prompt ? "running" : "idle" };
      agents.set(request.sessionId, observation);
      return observation;
    },
    async reconcileSession(target: TeamSessionTarget) {
      // A scripted status is observed once, ahead of the current one (an observation that changes mid-operation).
      const scripted = script.get(target.sessionId)?.shift();
      const current = agents.get(target.sessionId);
      return current && scripted ? { ...current, status: scripted } : current ?? null;
    },
    async send(target: TeamSessionTarget, message: string, options: { messageId: string }) {
      attempts.push(options.messageId);
      if (failSend) throw new Error("send rejected");
      sent.push({ sessionId: target.sessionId, message, messageId: options.messageId });
      if (!delaySend) agents.set(target.sessionId, { ...agents.get(target.sessionId)!, status: "running" });
    },
    async archive(target: TeamSessionTarget) {
      const observation = { ...agents.get(target.sessionId)!, status: "archived" as const };
      agents.set(target.sessionId, observation);
      return observation;
    },
  } as unknown as ReturnType<typeof createTeamSessionAdapter>;
  const operations = createTeamOperations({
    hostId, store, adapter,
    async readProviderCatalog() { return []; },
    async validateScope() {},
    newId: () => "reservation-" + ++ids,
  });
  const paseo = { agents: { ref(agentId: string) {
    return { timeline: { refetch: async (options: { direction: string; cursor?: { seq: number } }) => {
      reads.push(agentId);
      const turns = histories.get(agentId);
      if (!turns) return pages.get(agentId) ?? { agentId, entries: [] };
      // Whole-turn pages: the tail is the latest turn, "before" the turn ending before the cursor.
      const index = options.direction === "tail" ? turns.length - 1
        : turns.findLastIndex(turn => turn.entries[0].seqStart < options.cursor!.seq);
      const page = turns[index];
      return { ...page, hasOlder: index > 0, startCursor: { epoch: "e1", seq: page.entries[0].seqStart } };
    } } };
  } } };
  const hooks = new Map<string, (payload: never, context: never) => Promise<unknown>>();
  registerTeamAgentTools({
    addHook(name: string, handler: (payload: never, context: never) => Promise<unknown>) { hooks.set(name, handler); return () => {}; },
  } as never, async () => ({ store, operations }));
  const read = async () => (await store.get(teamId))!;
  const idle = (id: string) => agents.set(id, { ...agents.get(id)!, status: "idle" });
  const agentId = (sessionId: string) => plannedAgentId(hostId, teamId, sessionId);
  /** Puts this turn on the session's timeline tail, as the daemon would after the turn ends. */
  // Sequence numbers keep growing per agent within the epoch, as on a real timeline.
  const nextSeq = new Map<string, number>();
  const timeline = (sessionId: string, turnId: string, items: Record<string, unknown>[], extra: Partial<Page> = {}) => {
    const first = nextSeq.get(sessionId) ?? 100;
    nextSeq.set(sessionId, first + items.length);
    pages.set(agentId(sessionId), { agentId: agentId(sessionId), epoch, entries: items.map((item, index) => ({ turnId, seqStart: first + index, timestamp: stamp(first + index), item })), ...extra });
  };
  /** Several turns on the session's timeline, oldest first, for paging back from the tail. */
  const history = (sessionId: string, turns: { turnId: string; items: Record<string, unknown>[] }[]) => {
    let seq = 100;
    histories.set(agentId(sessionId), turns.map(turn => ({ agentId: agentId(sessionId), epoch: "e1",
      entries: turn.items.map(item => ({ turnId: turn.turnId, seqStart: seq, timestamp: stamp(seq++), item })) })));
  };
  const turnAfter = (sessionId: string, kind: "planner" | "leader" | "member", turnId: string, overrides: { agentId?: string; teamId?: string } = {}) =>
    hooks.get("agent.turn.after")!({
      agent: { id: overrides.agentId ?? agentId(sessionId), workspaceId, metadata: { "atrium.team.session": { version: 1, hostId, teamId: overrides.teamId ?? teamId, projectId, sessionId, kind } } },
      turnId, outcome: { kind: "completed" },
    } as never, { paseo } as never);
  const event = (name: string, sessionId: string, kind: "leader" | "member") =>
    hooks.get(name)!({
      agent: { id: agentId(sessionId), workspaceId, metadata: { "atrium.team.session": { version: 1, hostId, teamId, projectId, sessionId, kind } } },
    } as never, { paseo } as never);
  /** An active team whose lead and one member have finished their turns and sit idle. */
  async function running() {
    let team = saved(await operations.approve(teamId, (await read()).revision));
    const lead = team.leader!;
    team = saved(await operations.requestMember({ teamId, sessionId: lead.id, kind: "leader", agentId: agentId(lead.id) },
      { requestId: "dev", roleId: role.id, task: "Implement the login form", placement: { kind: "team" } }));
    team = saved(await operations.refreshTeam(teamId));
    const saving = await store.mutate(teamId, team.revision, current => ({ ...current, tasks: [
      task("task-1", "Plan the work", lead.id, "done"),
      task("task-2", "Login form", "dev", "in_progress"),
      task("task-3", "Review", null, "todo"),
    ] }));
    assert.equal(saving.status, "saved");
    idle(lead.id); idle("dev");
    team = saved(await operations.refreshTeam(teamId));
    assert.equal(team.leader!.status, "idle");
    assert.equal(team.members[0].status, "idle");
    return team;
  }
  return { store, operations, paseo, sent, reads, attempts, read, idle, agentId, timeline, history, turnAfter, running, agents,
    failSend: (value: boolean) => { failSend = value; }, event,
    observeNext: (sessionId: string, ...statuses: TeamSessionObservation["status"][]) => script.set(sessionId, statuses), delaySend: (value: boolean) => { delaySend = value; } };
}

const compacting = { type: "compaction", status: "loading" };
const compacted = { type: "compaction", status: "completed", trigger: "auto", preTokens: 180000 };
const user = (messageId: string) => ({ type: "user_message", text: "Continue the work", messageId });

test("a compaction in a lead's completed turn sends one re-brief with role, goal, reports-to and the whole ledger", async t => {
  const f = await fixture(t);
  const team = await f.running();
  const lead = team.leader!.id;
  f.timeline(lead, "turn-1", [user("m1"), { type: "assistant_message", text: "Working" }, compacting, compacted, { type: "assistant_message", text: "Done" }]);
  await f.turnAfter(lead, "leader", "turn-1");
  assert.equal(f.sent.length, 1);
  const [brief] = f.sent;
  assert.equal(brief.sessionId, lead);
  assert.ok(brief.messageId.startsWith(REBRIEF_MESSAGE_PREFIX));
  assert.match(brief.message, /Team goal: Build the approved application features\./);
  assert.match(brief.message, /Your role: lead \(coordinator\)/);
  assert.match(brief.message, /You report to: the user/);
  assert.match(brief.message, /Your tasks:\n- \[done\] task-1 "Plan the work"/);
  // Open tasks come first, so a long ledger keeps what is still to do.
  assert.match(brief.message, /Whole task ledger:\n- \[in_progress\] task-2 "Login form" — assignee: dev\n- \[todo\] task-3 "Review" — assignee: unassigned\n- \[done\] task-1/);
  assert.ok(brief.message.endsWith(LEDGER_SOURCE_OF_TRUTH));
  assert.ok(!brief.message.includes("Working") && !brief.message.includes("Continue the work"), "timeline text is never forwarded");
  const stored = await f.read();
  // The last completed compaction entry (seq 103), not the loading marker, is the dedup key.
  assert.equal(stored.leader!.compactionNotified, mark(103));
  assert.equal(stored.leader!.compactionNotified, `v1:${Date.parse(stamp(103))}:103:e1`);
  assert.equal(stored.leader!.status, "running");
  assert.ok(!JSON.stringify(stored).includes("Working"), "timeline content is not stored");
});

test("a member's re-brief names its role, assignment, lead and only its own tasks", async t => {
  const f = await fixture(t);
  const team = await f.running();
  f.timeline("dev", "turn-7", [user("m1"), compacted]);
  await f.turnAfter("dev", "member", "turn-7");
  assert.equal(f.sent.length, 1);
  const { message, sessionId } = f.sent[0];
  assert.equal(sessionId, "dev");
  assert.match(message, /Your role: Developer \(role developer\), session dev\./);
  assert.match(message, /Role instructions: Implement approved application features\./);
  assert.match(message, /Your first assignment \(later work came as messages and tasks\): Implement the login form/);
  assert.match(message, new RegExp(`You report to: the team lead \\(session ${team.leader!.id}\\)`));
  assert.match(message, /Your tasks \(assigned to you or created by you\):\n- \[in_progress\] task-2 "Login form" — assignee: dev\n/);
  assert.ok(!message.includes("task-1") && !message.includes("task-3") && !message.includes("Whole task ledger"));
  assert.ok(message.endsWith(LEDGER_SOURCE_OF_TRUTH));
});

test("the same compaction is never sent twice, for repeated or concurrent hooks", async t => {
  const f = await fixture(t);
  const team = await f.running();
  const lead = team.leader!.id;
  f.timeline("dev", "turn-2", [user("m1"), compacted]);
  f.timeline(lead, "turn-3", [user("m2"), compacted]);
  // Concurrent deliveries of the same turn.after (for example a retried hook) race on the team lock.
  await Promise.all([f.turnAfter("dev", "member", "turn-2"), f.turnAfter("dev", "member", "turn-2"), f.turnAfter(lead, "leader", "turn-3")]);
  assert.deepEqual(f.sent.map(entry => entry.sessionId).sort(), ["dev", lead].sort());
  // Processed again after the re-brief turns ended: the recorded key stops a second send.
  f.idle("dev"); f.idle(lead);
  await f.turnAfter("dev", "member", "turn-2");
  await f.turnAfter(lead, "leader", "turn-3");
  assert.equal(f.sent.length, 2);
  // The operation itself refuses a recorded key, whatever its caller.
  saved(await f.operations.rebriefCompactions(teamId, { sessionId: "dev", turnId: "turn-2" }, { sessionId: "dev", key: mark(101) },
    isNewerCompaction, () => ({ message: "brief", messageId: "retry-id" })));
  assert.equal((await f.read()).members[0].compactionPending, undefined);
  assert.equal(f.sent.length, 2);
});

test("a turn without a completed compaction sends nothing", async t => {
  const f = await fixture(t);
  const team = await f.running();
  const lead = team.leader!.id;
  f.timeline(lead, "plain", [user("m1"), { type: "assistant_message", text: "Done" }]);
  await f.turnAfter(lead, "leader", "plain");
  // An interrupted compaction never completed: the context was not replaced.
  f.timeline(lead, "interrupted", [user("m2"), compacting]);
  await f.turnAfter(lead, "leader", "interrupted");
  // A compaction that belongs to another turn (a newer turn already started) is not this turn's.
  f.timeline(lead, "newer", [user("m3"), compacted]);
  await f.turnAfter(lead, "leader", "older");
  // An unreliable page (gap, error, stale cursor, foreign agent) is no evidence.
  for (const extra of [{ gap: true }, { error: "failed" }, { staleCursor: true }, { agentId: "foreign" }]) {
    f.timeline(lead, "doubt", [user("m4"), compacted], extra);
    await f.turnAfter(lead, "leader", "doubt");
  }
  assert.equal(f.sent.length, 0);
  assert.equal((await f.read()).leader!.compactionNotified, undefined);
});

test("the re-brief's own turn cannot trigger another re-brief", async t => {
  const f = await fixture(t);
  const team = await f.running();
  const lead = team.leader!.id;
  f.timeline(lead, "turn-1", [user("m1"), compacted]);
  await f.turnAfter(lead, "leader", "turn-1");
  assert.equal(f.sent.length, 1);
  // The re-brief turn compacts again: still no further message, so the hook cannot loop.
  f.idle(lead);
  f.timeline(lead, "turn-2", [user(f.sent[0].messageId), compacting, compacted]);
  await f.turnAfter(lead, "leader", "turn-2");
  f.timeline(lead, "turn-2b", [{ type: "user_message", text: "x", clientMessageId: f.sent[0].messageId }, compacted]);
  await f.turnAfter(lead, "leader", "turn-2b");
  assert.equal(f.sent.length, 1);
  assert.equal(await completedTurnCompaction(f.paseo as never, f.agentId(lead), "turn-2"), null);
  // A later, ordinary turn that compacts is a new compaction and gets its own single re-brief.
  f.timeline(lead, "turn-3", [user("m3"), compacted]);
  await f.turnAfter(lead, "leader", "turn-3");
  assert.equal(f.sent.length, 2);
});

test("archived and ended sessions, ended teams and deleted teams get no re-brief", async t => {
  const f = await fixture(t);
  let team = await f.running();
  const lead = team.leader!.id;
  team = saved(await f.operations.sessionCommand(teamId, "dev", "archive"));
  assert.equal(team.members[0].status, "archived");
  f.timeline("dev", "turn-1", [user("m1"), compacted]);
  await f.turnAfter("dev", "member", "turn-1");
  assert.equal(f.sent.length, 0);
  assert.ok(!f.reads.includes(f.agentId("dev")), "an ineligible session costs no timeline read");

  // A stale snapshot from before the team ended: the operation re-reads the record under its lock.
  const stale = await f.read();
  f.timeline(lead, "turn-2", [user("m2"), compacted]);
  const paused = await f.store.mutate(teamId, null, current => ({ ...current, status: "paused" }));
  assert.equal(paused.status, "saved");
  await rebriefAfterCompaction(f.paseo as never, f.operations, stale, lead, "turn-2");
  await f.turnAfter(lead, "leader", "turn-2");
  assert.equal(f.sent.length, 0);
  assert.equal(compactionBrief((await f.read()), lead), null);

  // Closing: the lead is still live, but the team is ending.
  assert.equal((await f.store.mutate(teamId, null, current => ({ ...current, status: "closing" }))).status, "saved");
  await f.turnAfter(lead, "leader", "turn-2");
  assert.equal(f.sent.length, 0);
  // Closed: every session is archived with it.
  const closing = await f.store.mutate(teamId, null, current => ({
    ...current, status: "closed",
    leader: { ...current.leader!, status: "archived" }, members: current.members.map(member => ({ ...member, status: "archived" as const })),
  }));
  assert.equal(closing.status, "saved");
  await f.turnAfter(lead, "leader", "turn-2");
  await rebriefAfterCompaction(f.paseo as never, f.operations, stale, lead, "turn-2");
  assert.equal(f.sent.length, 0);
  const closed = await f.read();
  const deleted = await f.store.deleteRecord(teamId, closed.revision, async () => true);
  assert.equal(deleted.status, "deleted");
  await rebriefAfterCompaction(f.paseo as never, f.operations, stale, lead, "turn-2");
  await f.turnAfter(lead, "leader", "turn-2");
  assert.equal(f.sent.length, 0);
});

test("sessions outside the team's lead and members are ignored", async t => {
  const f = await fixture(t);
  const team = await f.running();
  const lead = team.leader!.id;
  f.timeline(lead, "turn-1", [user("m1"), compacted]);
  // A foreign agent claiming the lead's session, the lead's session under another team, and the
  // former planner of this team: none is the verified lead or member.
  await f.turnAfter(lead, "leader", "turn-1", { agentId: "someone-else" });
  await f.turnAfter(lead, "leader", "turn-1", { teamId: "other-team" });
  const planner = team.planner?.id ?? "planner";
  f.timeline(planner, "turn-1", [user("m1"), compacted]);
  await f.turnAfter(planner, "planner", "turn-1");
  // An agent without team metadata at all.
  await (async () => {
    const hooks = new Map<string, (payload: never, context: never) => Promise<unknown>>();
    registerTeamAgentTools({ addHook(name: string, handler: (payload: never, context: never) => Promise<unknown>) { hooks.set(name, handler); return () => {}; } } as never,
      async () => ({ store: f.store, operations: f.operations }));
    await hooks.get("agent.turn.after")!({ agent: { id: "plain-agent", workspaceId, metadata: {} }, turnId: "turn-1", outcome: { kind: "completed" } } as never, { paseo: f.paseo } as never);
  })();
  assert.equal(f.sent.length, 0);
  assert.deepEqual(f.reads, [], "no timeline of an unverified session is read");
  // A former lead keeps its record but no longer leads: it gets no re-brief.
  assert.equal(compactionBrief({ ...team, leader: null, previousLeaders: [team.leader!] }, lead), null);
});

test("a compaction is found when a follow-up turn started before the hook read the timeline", async t => {
  const f = await fixture(t);
  const team = await f.running();
  const lead = team.leader!.id;
  f.history(lead, [
    { turnId: "turn-0", items: [user("m0"), compacted] },
    { turnId: "turn-1", items: [user("m1"), { type: "assistant_message", text: "Working" }, compacted] },
    { turnId: "turn-2", items: [user("m2"), { type: "assistant_message", text: "Next" }] },
  ]);
  await f.turnAfter(lead, "leader", "turn-1");
  assert.equal(f.sent.length, 1);
  // turn-1's own compaction (seqs 102..104), not the older turn-0's.
  assert.equal((await f.read()).leader!.compactionNotified, mark(104));
  // Paging is bounded: a turn behind too many newer turns is given up, never guessed.
  f.history("dev", [
    { turnId: "old", items: [user("m1"), compacted] },
    ...[1, 2, 3, 4].map(n => ({ turnId: `later-${n}`, items: [user(`n${n}`)] })),
  ]);
  const before = f.reads.length;
  await f.turnAfter("dev", "member", "old");
  assert.equal(f.reads.length - before, 4);
  assert.equal(f.sent.length, 1);
});

test("a re-brief deferred by the concurrency limit is delivered once a slot frees, exactly once", async t => {
  const f = await fixture(t, { ...composition, limits: { ...composition.limits, concurrentMembers: 1 } });
  const team = await f.running();
  const lead = team.leader!.id;
  // dev compacted and went idle; a competing refresh starts another member in the freed slot first.
  saved(await f.operations.requestMember({ teamId, sessionId: lead, kind: "leader", agentId: f.agentId(lead) },
    { requestId: "next", roleId: role.id, task: "Write the docs", placement: { kind: "team" } }));
  assert.equal((await f.read()).members[1].status, "running");
  f.timeline("dev", "turn-1", [user("m1"), compacted]);
  await f.turnAfter("dev", "member", "turn-1");
  await f.turnAfter("dev", "member", "turn-1");
  await f.turnAfter(lead, "leader", "lead-turn");
  assert.equal(f.attempts.length, 0, "no slot: nothing sent yet");
  let stored = await f.read();
  assert.equal(stored.members[0].compactionPending, mark(101));
  assert.equal(stored.members[0].compactionNotified, undefined);
  // The other member's turn ends: the deferred brief takes the freed slot on that lifecycle event.
  f.idle("next");
  await f.turnAfter("next", "member", "next-turn");
  assert.deepEqual(f.sent.map(entry => entry.sessionId), ["dev"]);
  assert.match(f.sent[0].message, /Your first assignment \(later work came as messages and tasks\): Implement the login form/);
  stored = await f.read();
  assert.equal(stored.members[0].compactionNotified, mark(101));
  assert.equal(stored.members[0].compactionPending, undefined);
  // Later events and the same compaction again never send it a second time.
  f.idle("dev");
  await f.turnAfter("dev", "member", "turn-1");
  await f.turnAfter("next", "member", "next-turn");
  await f.turnAfter(lead, "leader", "lead-turn");
  assert.equal(f.attempts.length, 1);
});

test("a re-brief deferred by an unsettled follow-up message is delivered after that turn, exactly once", async t => {
  const f = await fixture(t);
  await f.running();
  // A follow-up was sent but its turn is not observed yet when the compacted turn's hook runs.
  f.delaySend(true);
  saved(await f.operations.send(teamId, "dev", "Follow-up", "follow-1"));
  f.timeline("dev", "turn-1", [user("m1"), compacted]);
  await f.turnAfter("dev", "member", "turn-1");
  assert.deepEqual(f.attempts, ["follow-1"]);
  assert.equal((await f.read()).members[0].compactionPending, mark(101));
  // The follow-up turn runs and ends; its hook delivers the deferred brief.
  f.delaySend(false);
  f.agents.set("dev", { ...f.agents.get("dev")!, status: "running" });
  saved(await f.operations.refreshTeam(teamId));
  f.idle("dev");
  f.timeline("dev", "turn-2", [user("follow-1"), { type: "assistant_message", text: "Done" }]);
  await f.turnAfter("dev", "member", "turn-2");
  assert.equal(f.attempts.length, 2);
  assert.ok(f.attempts[1].startsWith(REBRIEF_MESSAGE_PREFIX));
  f.idle("dev");
  await f.turnAfter("dev", "member", "turn-2");
  await f.turnAfter("dev", "member", "turn-1");
  assert.equal(f.attempts.length, 2);
});

test("a failed re-brief send releases its reservation and does not block later team messages", async t => {
  const f = await fixture(t, { ...composition, limits: { ...composition.limits, concurrentMembers: 1 } });
  const team = await f.running();
  const lead = team.leader!.id;
  const leader = { teamId, sessionId: lead, kind: "leader" as const, agentId: f.agentId(lead) };
  f.failSend(true);
  f.timeline("dev", "turn-1", [user("m1"), compacted]);
  await f.turnAfter("dev", "member", "turn-1");
  assert.equal(f.attempts.length, 1);
  let stored = await f.read();
  assert.equal(stored.members[0].pendingMessage ?? null, null, "the failed internal reservation is released");
  assert.equal(stored.members[0].status, "idle");
  assert.equal(stored.members[0].compactionNotified, mark(101), "at most one attempt per compaction");
  assert.equal(stored.members[0].compactionPending, undefined);
  f.failSend(false);
  await f.turnAfter("dev", "member", "turn-1");
  assert.equal(f.attempts.length, 1);
  // The slot is free: a new member starts instead of queueing, and team_message still reaches dev.
  stored = saved(await f.operations.requestMember(leader, { requestId: "next", roleId: role.id, task: "Write the docs", placement: { kind: "team" } }));
  assert.equal(stored.members[1].status, "running");
  f.idle("next");
  saved(await f.operations.refreshTeam(teamId));
  saved(await f.operations.communicate(leader, "dev", "Next step", "msg-next"));
  assert.deepEqual(f.sent.map(entry => entry.messageId), ["msg-next"]);
});

test("older or repeated compactions never send again: A, B, A and out-of-order hooks", async t => {
  const f = await fixture(t);
  const team = await f.running();
  const lead = team.leader!.id;
  // Two turns that both compacted; the follow-up turn B started before A's hook read the timeline.
  f.history(lead, [{ turnId: "A", items: [user("a"), compacted] }, { turnId: "B", items: [user("b"), compacted] }]);
  await f.turnAfter(lead, "leader", "A");
  f.idle(lead);
  await f.turnAfter(lead, "leader", "B");
  f.idle(lead);
  await f.turnAfter(lead, "leader", "A");
  // A (seq 101) and B (seq 103) each got one attempt; the replayed A is older than the mark (B).
  assert.equal(f.attempts.length, 2);
  assert.equal(new Set(f.attempts).size, 2);
  assert.equal((await f.read()).leader!.compactionNotified, mark(103));
  // Out of order: B's hook first covers A, so A's late hook sends nothing (1 attempt).
  f.history("dev", [{ turnId: "A", items: [user("a"), compacted] }, { turnId: "B", items: [user("b"), compacted] }]);
  await f.turnAfter("dev", "member", "B");
  f.idle("dev");
  await f.turnAfter("dev", "member", "A");
  await f.turnAfter("dev", "member", "B");
  assert.deepEqual(f.sent.filter(entry => entry.sessionId === "dev").length, 1);
  assert.equal((await f.read()).members[0].compactionNotified, mark(103));
});

test("compaction marks order by seq within an epoch and by time across epochs", () => {
  const later = Date.UTC(2026, 11, 15);
  assert.equal(isNewerCompaction(mark(101), undefined), true);
  assert.equal(isNewerCompaction(mark(103), mark(101)), true);
  assert.equal(isNewerCompaction(mark(101), mark(101)), false);
  assert.equal(isNewerCompaction(mark(101), mark(103)), false);
  // A replaced history restarts seqs in a new epoch: a later compaction there is new even at a lower seq.
  const replaced = compactionKey("e2", 5, stamp(5, later));
  assert.equal(isNewerCompaction(replaced, mark(103)), true);
  // A late hook that still reads the old epoch, or an old entry replayed with its own time, never is.
  assert.equal(isNewerCompaction(mark(200), replaced), false);
  assert.equal(isNewerCompaction(compactionKey("e2", 7, stamp(103)), mark(103)), false);
  // Unparseable input is never newer; a stored mark of an earlier format is superseded.
  assert.equal(isNewerCompaction("garbage", mark(101)), false);
  assert.equal(isNewerCompaction(mark(101), "turn-1:101"), true);
  assert.ok(compactionKey("x".repeat(600), 1, stamp(1)).length <= 512);
});

test("an epoch change counts as new, and an old-epoch replay afterwards cannot re-send", async t => {
  const f = await fixture(t);
  const team = await f.running();
  const lead = team.leader!.id;
  f.timeline(lead, "turn-1", [user("m1"), compacted]);
  await f.turnAfter(lead, "leader", "turn-1");
  f.idle(lead);
  const oldEpoch = { agentId: f.agentId(lead), epoch: "e1", entries: [
    { turnId: "turn-1", seqStart: 100, timestamp: stamp(100), item: user("m1") },
    { turnId: "turn-1", seqStart: 101, timestamp: stamp(101), item: compacted }] };
  // The daemon replaced the history (new epoch, seqs restart); a new compaction a day later.
  const later = Date.UTC(2026, 11, 15);
  f.timeline(lead, "turn-9", [], {
    epoch: "e2", entries: [
      { turnId: "turn-9", seqStart: 1, timestamp: stamp(1, later), item: user("m9") },
      { turnId: "turn-9", seqStart: 2, timestamp: stamp(2, later), item: compacted }],
  });
  await f.turnAfter(lead, "leader", "turn-9");
  assert.equal(f.attempts.length, 2);
  assert.equal((await f.read()).leader!.compactionNotified, compactionKey("e2", 2, stamp(2, later)));
  // A late turn.after that still reads the old epoch's page sends nothing.
  f.idle(lead);
  f.timeline(lead, "turn-1", [], oldEpoch);
  await f.turnAfter(lead, "leader", "turn-1");
  assert.equal(f.attempts.length, 2);
});

test("a pending brief is replaced only by a newer compaction and still sent once", async t => {
  const f = await fixture(t, { ...composition, limits: { ...composition.limits, concurrentMembers: 1 } });
  const team = await f.running();
  const lead = team.leader!.id;
  saved(await f.operations.requestMember({ teamId, sessionId: lead, kind: "leader", agentId: f.agentId(lead) },
    { requestId: "next", roleId: role.id, task: "Write the docs", placement: { kind: "team" } }));
  f.history("dev", [{ turnId: "A", items: [user("a"), compacted] }, { turnId: "B", items: [user("b"), compacted] }]);
  await f.turnAfter("dev", "member", "B");
  assert.equal((await f.read()).members[0].compactionPending, mark(103));
  // The older A arrives late: it does not replace the newer pending B.
  await f.turnAfter("dev", "member", "A");
  assert.equal((await f.read()).members[0].compactionPending, mark(103));
  f.idle("next");
  await f.turnAfter("next", "member", "next-turn");
  assert.equal(f.attempts.length, 1);
  assert.equal((await f.read()).members[0].compactionNotified, mark(103));
});

test("a pending brief is delivered when another session's archive frees the slot", async t => {
  const f = await fixture(t, { ...composition, limits: { ...composition.limits, concurrentMembers: 1 } });
  const team = await f.running();
  const lead = team.leader!.id;
  saved(await f.operations.requestMember({ teamId, sessionId: lead, kind: "leader", agentId: f.agentId(lead) },
    { requestId: "next", roleId: role.id, task: "Write the docs", placement: { kind: "team" } }));
  f.timeline("dev", "A", [user("a"), compacted]);
  await f.turnAfter("dev", "member", "A");
  assert.equal((await f.read()).members[0].compactionPending, mark(101));
  // next is archived outside the team screen; agent.archive.after is the only event that follows.
  f.agents.set("next", { ...f.agents.get("next")!, status: "archived" });
  await f.event("agent.archive.after", "next", "member");
  assert.deepEqual(f.sent.map(entry => entry.sessionId), ["dev"]);
  const stored = await f.read();
  assert.equal(stored.members[1].status, "archived");
  assert.equal(stored.members[0].compactionNotified, mark(101));
  assert.equal(stored.members[0].compactionPending, undefined);
});

test("a capacity refusal inside deliver keeps the brief pending instead of consuming its key", async t => {
  const f = await fixture(t, { ...composition, limits: { ...composition.limits, concurrentMembers: 1 } });
  const team = await f.running();
  const lead = team.leader!.id;
  saved(await f.operations.requestMember({ teamId, sessionId: lead, kind: "leader", agentId: f.agentId(lead) },
    { requestId: "next", roleId: role.id, task: "Write the docs", placement: { kind: "team" } }));
  f.timeline("dev", "A", [user("a"), compacted]);
  await f.turnAfter("dev", "member", "A");
  // next's turn ends, but by deliver's own check it is running again (a competing run).
  f.observeNext("next", "idle");
  await f.turnAfter("next", "member", "next-turn");
  assert.equal(f.attempts.length, 0);
  let stored = await f.read();
  assert.equal(stored.members[0].compactionNotified, undefined, "no key consumed without a send attempt");
  assert.equal(stored.members[0].compactionPending, mark(101));
  f.idle("next");
  await f.turnAfter("next", "member", "next-turn-2");
  assert.equal(f.attempts.length, 1);
  stored = await f.read();
  assert.equal(stored.members[0].compactionNotified, mark(101));
  assert.equal(stored.members[0].compactionPending, undefined);
});

test("a failed session gets no re-brief, and a pending one is dropped when its session fails", async t => {
  const f = await fixture(t);
  await f.running();
  f.agents.set("dev", { ...f.agents.get("dev")!, status: "failed" });
  saved(await f.operations.refreshTeam(teamId));
  f.timeline("dev", "turn-1", [user("m1"), compacted]);
  await f.turnAfter("dev", "member", "turn-1");
  assert.equal(f.sent.length, 0);
  assert.equal((await f.read()).members[0].compactionPending, undefined);

  // A brief deferred while the member was live must not wake it once its run has failed.
  const pending = await f.store.mutate(teamId, null, current => ({
    ...current, members: current.members.map(member => ({ ...member, compactionPending: mark(100) })),
  }));
  assert.equal(pending.status, "saved");
  await f.event("agent.close.after", "dev", "member");
  const lead = (await f.read()).leader!.id;
  f.timeline(lead, "turn-2", [user("m2")]);
  await f.turnAfter(lead, "leader", "turn-2");
  assert.equal(f.sent.length, 0);
  assert.equal((await f.read()).members[0].compactionPending, undefined);
});

test("team messages cannot use the re-brief message ID prefix", async t => {
  const f = await fixture(t);
  const team = await f.running();
  const lead = { teamId, sessionId: team.leader!.id, kind: "leader" as const, agentId: f.agentId(team.leader!.id) };
  const spoofed = REBRIEF_MESSAGE_PREFIX + "0".repeat(40);
  assert.deepEqual(await f.operations.communicate(lead, "dev", "Next step", spoofed), { status: "error", code: "reserved-message-id" });
  assert.deepEqual(await f.operations.send(teamId, "dev", "Next step", spoofed), { status: "error", code: "reserved-message-id" });
  assert.equal(f.attempts.length, 0);
});

test("the ledger is bounded and a brief lists open tasks first, at most MAX_SUMMARY_TASKS", async t => {
  const f = await fixture(t);
  const team = await f.running();
  const lead = { teamId, sessionId: team.leader!.id, kind: "leader" as const, agentId: f.agentId(team.leader!.id) };
  const many = Array.from({ length: MAX_TEAM_TASKS }, (_, index) => task(`task-${index + 1}`, `Task ${index + 1}`, null, index < 5 ? "todo" : "done"));
  assert.equal((await f.store.mutate(teamId, null, current => ({ ...current, tasks: many }))).status, "saved");
  assert.deepEqual(await f.operations.addTask(lead, { title: "One too many" }), { status: "error", code: "task-limit" });

  const summary = summarizeTaskLedger({ tasks: many }).split("\n");
  assert.equal(summary.length, MAX_SUMMARY_TASKS + 1);
  assert.ok(summary.slice(0, 5).every(line => line.startsWith("- [todo]")));
  assert.equal(summary.at(-1), `- …and ${MAX_TEAM_TASKS - MAX_SUMMARY_TASKS} more (0 open); read them with team_tasks.`);

  const noted = { ...many[0], notes: Array.from({ length: MAX_TASK_NOTES }, () => ({ at: many[0].createdAt, by: lead.sessionId, text: "Noted" })) };
  assert.equal((await f.store.mutate(teamId, null, current => ({ ...current, tasks: [noted] }))).status, "saved");
  assert.deepEqual(await f.operations.updateTask(lead, { taskId: noted.id, note: "One more" }), { status: "error", code: "task-limit" });
});
