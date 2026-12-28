// A message Paseo refuses because its ID was used for another one must not leave its recipient
// marked as "sending". The daemon here answers as Paseo 0.22.4 does: a request is compared with the
// earlier one of the same ID before it is taken, and the refusal is an error with only this text.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createTeamOperations, type TeamActor } from "../server/team/operations.ts";
import { createTeamSessionAdapter, plannedAgentId } from "../server/team/sessions.ts";
import { createTeamStore } from "../server/team/store.ts";
import { registerTeamAgentTools, remoteSessionChanged } from "../server/team/tools.ts";
import { DEFAULT_TEAM_LIMITS, type TeamComposition, type TeamRecord } from "../shared/team/model.ts";
import type { TeamOperationResult } from "../shared/team/operations-rpc.ts";

const hostId = "host", teamId = "team", projectId = "project", workspaceId = "workspace";
const ai = { providerId: "profile", modelId: "model", thinkingOptionId: null, modeId: null };
const role = { id: "developer", name: "Developer", instructions: "Implement.", ai, permissions: { canDelegate: false, canCreateWorktree: false } };
const composition: TeamComposition = { name: "Team", goal: "Build.", plannerAi: ai, leaderAi: ai, leaderInstructions: "Coordinate.", limits: { ...DEFAULT_TEAM_LIMITS }, roles: [role] };
const CONFLICT = "agent_request_key_conflict";
const used = { status: "error", code: "message-id-used" };

function saved(result: TeamOperationResult): TeamRecord {
  assert.ok(result.status === "saved", JSON.stringify(result));
  return result.team;
}

async function fixture(t: TestContext, remote = false) {
  const folder = await mkdtemp(join(tmpdir(), "atrium-refused-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const store = createTeamStore(join(folder, "teams.json"), hostId);
  await store.create({ id: teamId, projectId, workspaceId: null, composition });
  type Agent = { id: string; workspaceId: string; status: string; labels: Record<string, string>; pendingPermissions: never[]; metadata: Record<string, unknown>; provider: string; model: string };
  const agents = new Map<string, Agent>();
  const receipts = new Map<string, string>();
  const attempts: string[] = [], delivered: { id: string; text: string }[] = [];
  /** What happens inside Paseo while a message is being sent. */
  let during: ((id: string) => Promise<void> | void) | null = null;
  const ref = (id: string) => ({
    id, current: () => agents.get(id) ?? null,
    refresh: async () => agents.has(id) ? { agent: agents.get(id)!, project: null } : null,
    send: async (text: string, options: { messageId: string; sourceAgentId?: string }) => {
      attempts.push(options.messageId);
      await during?.(id);
      const key = JSON.stringify([id, options.messageId]), request = JSON.stringify([text, options]);
      const earlier = receipts.get(key);
      if (earlier !== undefined && earlier !== request) throw new Error(CONFLICT);
      // The same request again is accepted without a second delivery.
      if (earlier !== undefined) return;
      receipts.set(key, request);
      delivered.push({ id, text });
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
    confirmCompletedMessage: async (_target, turnId, messageId) => turns.get(turnId) === messageId });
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
    return saved(await operations.refreshTeam(teamId, true, { sessionId: actor.sessionId, turnId: "turn-" + messageId }));
  };
  const report = (message: string, messageId: string) => operations.communicate(dev, lead.sessionId, message, messageId);
  const context = (actor: TeamActor) => ({ id: actor.agentId, workspaceId, metadata: agents.get(actor.agentId)!.metadata });
  return { store, operations, paseo, lead, dev, read, setStatus, finish, report, context, attempts, delivered, during: (run: typeof during) => { during = run; },
    /** The lead got REPORT ONE as "report" and finished with it. */
    async reported() { saved(await report("REPORT ONE", "report")); const done = await finish(lead, "report"); assert.equal(done.leader!.pendingMessage ?? null, null); assert.equal(done.leader!.status, "idle"); } };
}

for (const remote of [false, true]) test(`a refused message frees its recipient and the next one arrives${remote ? ", on a host without Atrium" : ""}`, async t => {
  const f = await fixture(t, remote);
  await f.reported();
  const refused = await f.report("REPORT TWO", "report");
  const { leader } = await f.read();
  assert.deepEqual({ status: leader!.status, pendingMessage: leader!.pendingMessage ?? null }, { status: "idle", pendingMessage: null });
  assert.deepEqual(refused, used);
  assert.deepEqual(f.attempts, ["report", "report"], "nothing is sent again by itself");
  const next = saved(await f.report("REPORT TWO", "report-2"));
  assert.equal(next.leader!.status, "running");
  assert.deepEqual(f.delivered.map(({ text }) => text), ["REPORT ONE", "REPORT TWO"]);
  // The user's own message takes the same way.
  await f.finish(f.lead, "report-2");
  saved(await f.operations.send(teamId, f.lead.sessionId, "Thanks", "from-user"));
});

test("the status after a refusal is the session's real one, whatever it did meanwhile", async t => {
  const f = await fixture(t);
  await f.reported();
  // Idle when the message was reserved; the user starts it in Paseo while the message is refused.
  f.during(() => f.setStatus(f.lead, "running"));
  assert.deepEqual(await f.report("REPORT TWO", "report"), used);
  assert.deepEqual([(await f.read()).leader!.status, (await f.read()).leader!.pendingMessage ?? null], ["running", null]);
  // Running when it was reserved, and finished since.
  f.during(() => f.setStatus(f.lead, "idle"));
  assert.deepEqual(await f.report("REPORT THREE", "report"), used);
  assert.deepEqual([(await f.read()).leader!.status, (await f.read()).leader!.pendingMessage ?? null], ["idle", null]);
});

test("the same message under the same ID is not delivered twice", async t => {
  const f = await fixture(t);
  await f.reported();
  saved(await f.report("REPORT ONE", "report"));
  assert.equal(f.delivered.length, 1);
});

for (const reason of ["agent_request_outcome_unknown", "Request timed out", "Connection closed", `provider said: ${CONFLICT}`]) test(`an uncertain failure keeps the mark: ${reason}`, async t => {
  const f = await fixture(t);
  await f.reported();
  f.during(() => { throw new Error(reason); });
  assert.deepEqual(await f.report("REPORT TWO", "report-2"), { status: "error", code: "sdk-failed" });
  const { leader } = await f.read();
  assert.deepEqual([leader!.status, leader!.pendingMessage?.id, leader!.pendingMessage?.acknowledged], ["running", "report-2", false]);
  f.during(null);
  assert.deepEqual(await f.report("REPORT THREE", "report-3"), { status: "error", code: "request-conflict" });
});

test("a mark that was there before the call stays, and so does one that replaced it meanwhile", async t => {
  const f = await fixture(t);
  await f.reported();
  // An earlier attempt whose outcome is unknown; the retry is refused.
  f.during(() => { throw new Error("Request timed out"); });
  await f.report("REPORT TWO", "report");
  const before = (await f.read()).leader!.pendingMessage;
  assert.equal(before?.id, "report");
  f.during(null);
  assert.deepEqual(await f.report("REPORT TWO", "report"), used);
  assert.deepEqual((await f.read()).leader!.pendingMessage, before);
  // The mark is no longer this call's when the refusal arrives.
  const g = await fixture(t);
  await g.reported();
  const other = { id: "other", digest: "a".repeat(64), acknowledged: false };
  g.during(async () => { await g.store.mutate(teamId, null, team => ({ ...team, leader: { ...team.leader!, pendingMessage: other } })); });
  assert.deepEqual(await g.report("REPORT TWO", "report"), used);
  assert.deepEqual((await g.read()).leader!.pendingMessage, other);
});

test("the sender is told that the ID was used and the message did not arrive", async t => {
  const f = await fixture(t);
  await f.reported();
  const hooks = new Map<string, (payload: never, context: never) => Promise<unknown>>();
  const resolve = async () => ({ store: f.store, operations: f.operations });
  registerTeamAgentTools({ addHook(name: string, handler: never) { hooks.set(name, handler); return () => {}; } } as never, resolve as never);
  const { id: agentId, ...agent } = f.context(f.dev);
  const opened = await hooks.get("agent.open.before")!({ request: { agentId, ...agent, purpose: "interactive", tools: [] } } as never, {} as never) as { tools: { name: string; execute(input: unknown, context: unknown): Promise<{ isError?: boolean; structuredContent: unknown }> }[] };
  const answer = await opened.tools.find(tool => tool.name === "team_message")!.execute({ sessionId: f.lead.sessionId, message: "REPORT TWO", messageId: "report" },
    { agent: f.context(f.dev), signal: new AbortController().signal });
  assert.equal(answer.isError, true);
  assert.match(JSON.stringify(answer.structuredContent), /message-id-used.*already used for another message.*was not delivered.*new messageId.*check whether that one arrived/);
  // On a host without Atrium the same answer comes as text.
  const g = await fixture(t, true);
  await g.reported();
  const text = await remoteSessionChanged(g.context(g.dev) as never, g.paseo as never, (async () => ({ store: g.store, operations: g.operations })) as never, null,
    `<atrium-team-call>${JSON.stringify({ tool: "team_message", input: { sessionId: g.lead.sessionId, message: "REPORT TWO", messageId: "report" } })}</atrium-team-call>`, new AbortController().signal);
  assert.match(text!, /message-id-used.*was not delivered/s);
  assert.equal((await g.read()).leader!.pendingMessage ?? null, null);
});

test("a refused re-brief is not tried again and holds nothing", async t => {
  const f = await fixture(t);
  await f.reported();
  await f.operations.rebriefCompactions(teamId, null, { sessionId: f.lead.sessionId, key: "k1" }, (key, than) => key !== than, () => ({ message: "BRIEF", messageId: "report" }));
  const { leader } = await f.read();
  assert.deepEqual([leader!.status, leader!.pendingMessage ?? null, leader!.compactionNotified, leader!.compactionPending], ["idle", null, "k1", undefined]);
  saved(await f.report("REPORT TWO", "report-2"));
});

test("a mark left by an earlier version goes when the session is stopped while it runs", async t => {
  const f = await fixture(t);
  await f.reported();
  await f.store.mutate(teamId, null, team => ({ ...team, leader: { ...team.leader!, status: "running", pendingMessage: { id: "report", digest: "a".repeat(64), acknowledged: false } } }));
  assert.deepEqual(await f.report("REPORT TWO", "report-2"), { status: "error", code: "request-conflict" });
  assert.deepEqual(await f.operations.sessionCommand(teamId, f.lead.sessionId, "stop"), { status: "error", code: "cli-failed" }, "not while it is idle: a message could still be on its way");
  f.setStatus(f.lead, "running");
  assert.equal(saved(await f.operations.sessionCommand(teamId, f.lead.sessionId, "stop")).leader!.pendingMessage ?? null, null);
  saved(await f.report("REPORT TWO", "report-2"));
});
