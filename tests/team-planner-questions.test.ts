import "./helpers/isolated-home.ts";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { AgentToolDefinition } from "@getpaseo/plugin/server";
import { z } from "zod";
import { registerTeam, teamStoreFor } from "../server/team/index.ts";
import { clearOwnHostId } from "../server/core/host-id.ts";
import { createTeamOperations, type TeamActor } from "../server/team/operations.ts";
import { recordsForClient } from "../server/team/client-records.ts";
import { plannedAgentId, TeamSdkError, type createTeamSessionAdapter, type TeamSessionCreate, type TeamSessionObservation, type TeamSessionTarget } from "../server/team/sessions.ts";
import { projectProviderCatalog } from "../server/team/provider-catalog.ts";
import { createTeamStore } from "../server/team/store.ts";
import { findTeamMessage } from "../server/team/turn-message.ts";
import { registerTeamAgentTools } from "../server/team/tools.ts";
import * as archiveRpc from "../shared/team/archive-rpc.ts";
import { DEFAULT_TEAM_LIMITS, TeamRecordSchema, type TeamComposition, type TeamRecord } from "../shared/team/model.ts";
import * as operationsRpc from "../shared/team/operations-rpc.ts";
import type { TeamOperationResult } from "../shared/team/operations-rpc.ts";
import * as planningRpc from "../shared/team/planning-rpc.ts";
import { MAX_QUESTION_ROUNDS, answersFit, openRound, questionRoundsLeft, undeliveredRound, type TeamQuestionInput } from "../shared/team/planning.ts";
import * as rpc from "../shared/team/rpc.ts";
import { history } from "./helpers/team-messages.ts";

const hostId = "test-host", projectId = "project", workspaceId = "workspace", teamId = "team";
const ai = { providerId: "example-profile", modelId: "example-model", thinkingOptionId: null, modeId: null };
const role = { id: "developer", name: "Developer", instructions: "Implement it.", ai, permissions: { canDelegate: false, canCreateWorktree: false } };
const composition: TeamComposition = { name: "Team", goal: "Improve the app.", plannerAi: ai, leaderAi: ai, leaderInstructions: "", limits: { ...DEFAULT_TEAM_LIMITS }, roles: [] };
const questions: TeamQuestionInput[] = [
  { question: "Which platforms?", options: [{ label: "Web" }, { label: "iOS", description: "Phone app" }], multiple: true },
  { question: "Who reviews it?" },
];
const answers = [{ choices: [0, 1], text: "" }, { choices: [], text: " The design team " }];
const proposal = { leaderInstructions: "Lead.", roles: [role], leaderAi: ai };

const saved = (result: TeamOperationResult): TeamRecord => {
  assert.ok(result.status === "saved", JSON.stringify(result));
  return result.team;
};
const failed = (code: string) => ({ status: "error", code });

type FindMessage = NonNullable<Parameters<typeof createTeamOperations>[0]["findMessage"]>;
async function fixture(t: TestContext, options: { off?: boolean; findMessage?: FindMessage } = {}) {
  const folder = await mkdtemp(join(tmpdir(), "atrium-planner-questions-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const file = join(folder, "teams.json");
  const agents = new Map<string, TeamSessionObservation>();
  const launched: TeamSessionCreate[] = [];
  const sent: { message: string; messageId: string }[] = [];
  const attempts: string[] = [];
  let sendError: Error | null = null;
  let ids = 0;
  const adapter = {
    async createSession(request: TeamSessionCreate) {
      launched.push(request);
      const observation: TeamSessionObservation = { agentId: plannedAgentId(hostId, request.teamId, request.sessionId), workspaceId: request.workspaceId, status: "running" };
      agents.set(request.sessionId, observation);
      return observation;
    },
    async reconcileSession(target: TeamSessionTarget) { return agents.get(target.sessionId) ?? null; },
    async send(target: TeamSessionTarget, message: string, { messageId }: { messageId: string }) {
      attempts.push(message);
      if (sendError) throw sendError;
      sent.push({ message, messageId });
      agents.set(target.sessionId, { ...agents.get(target.sessionId)!, status: "running" });
    },
    async archive(target: TeamSessionTarget) {
      const observation = { ...agents.get(target.sessionId)!, status: "archived" as const };
      agents.set(target.sessionId, observation);
      return observation;
    },
  } as unknown as ReturnType<typeof createTeamSessionAdapter>;
  /** A new store and new operations over the same file: what a restarted daemon or a reconnect has. */
  const open = () => {
    const store = createTeamStore(file, hostId);
    return { store, operations: createTeamOperations({ hostId, store, adapter, validateScope: async () => {}, ...(options.findMessage ? { findMessage: options.findMessage } : {}),
      readProviderCatalog: async () => projectProviderCatalog([{ provider: ai.providerId, enabled: true, status: "ready", models: [{ provider: ai.providerId, id: ai.modelId, label: "Example", isDefault: true }] }]),
      newId: () => "id-" + ++ids }) };
  };
  const { store, operations } = open();
  await store.create({ id: teamId, projectId, workspaceId, composition, ...(options.off ? { planning: { questions: "off" as const } } : {}) });
  const read = async () => (await store.get(teamId))!;
  const planned = saved(await operations.startPlanner(teamId, 0));
  const plannerId = planned.planner!.id;
  const actor: TeamActor = { teamId, sessionId: plannerId, kind: "planner", agentId: planned.planner!.agentId! };
  const settle = async (status: "idle" | "failed" = "idle") => {
    agents.set(plannerId, { ...agents.get(plannerId)!, status });
    return saved(await operations.refreshTeam(teamId));
  };
  return { store, operations, open, read, file, launched, sent, attempts, actor, settle, plannerId, prompt: planned.planner!.launchPrompt!,
    failSend: (error: Error | null) => { sendError = error; } };
}
async function asked(t: TestContext, options: { findMessage?: FindMessage } = {}) {
  const f = await fixture(t, options);
  saved(await f.operations.askUser(f.actor, questions));
  const team = await f.settle();
  return { ...f, round: openRound(team.planning)! };
}

test("a question round is stored, answered once and followed by a proposal that carries the decisions", async t => {
  const f = await asked(t);
  assert.match(f.prompt, /team_ask_user/);
  assert.match(f.prompt, /propose right away without asking/);
  assert.match(f.prompt, /leaderInstructions and into the instructions of the roles it affects/);
  assert.deepEqual(f.round.questions, questions);
  const answered = saved(await f.operations.answerPlanner(teamId, f.round.id, { kind: "answer", answers }));
  assert.equal(answered.planning!.rounds![0].resolution?.delivered, true);
  assert.equal(answered.planner!.status, "running");
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0].messageId, "planner-answer-" + f.round.id);
  assert.match(f.sent[0].message, /Q: Which platforms\?\nA: Web; iOS\nQ: Who reviews it\?\nA: The design team/);
  assert.match(f.sent[0].message, /leaderInstructions/);
  // The same round again, from another screen.
  assert.deepEqual(await f.operations.answerPlanner(teamId, f.round.id, { kind: "skip" }), failed("already-answered"));
  assert.equal(f.sent.length, 1);

  saved(await f.operations.propose(f.actor, proposal));
  const ready = await f.settle();
  assert.equal(ready.planning!.rounds!.length, 1);
  const active = saved(await f.operations.approve(teamId, ready.revision));
  assert.equal(active.status, "active");
  assert.match(f.launched.at(-1)!.prompt!, /The user's answers while the team was designed:[\s\S]*A: The design team/);
  // Afterwards the record is what an older Atrium can read.
  assert.equal(active.planning, undefined);
  assert.ok(!(await readFile(f.file, "utf8")).includes("planning"));
});

test("a clear goal needs no question, and asking is over once a proposal exists", async t => {
  const f = await fixture(t);
  saved(await f.operations.propose(f.actor, proposal));
  const team = await f.settle();
  assert.equal(team.planning, undefined);
  assert.deepEqual(await f.operations.askUser(f.actor, questions), failed("questions-closed"));
});

test("continuing with assumptions tells the planner so and ends the questions", async t => {
  const f = await asked(t);
  const team = saved(await f.operations.answerPlanner(teamId, f.round.id, { kind: "skip" }));
  assert.match(f.sent[0].message, /continue without answering your questions\. Do not ask again\./);
  assert.match(f.sent[0].message, /not answered; use a reasonable assumption/);
  assert.equal(questionRoundsLeft(team), 0);
  assert.deepEqual(await f.operations.askUser(f.actor, questions), failed("questions-closed"));
  const active = saved(await f.operations.approve(teamId, (saved(await f.operations.propose(f.actor, proposal)), await f.settle()).revision));
  assert.doesNotMatch(active.leader!.launchPrompt!, /answers while the team was designed/);
});

test("off: the planner is told to assume, cannot ask, and the choice outlives a restart", async t => {
  const f = await fixture(t, { off: true });
  assert.match(f.prompt, /Do not ask the user anything before you propose/);
  assert.match(f.prompt, /state each assumption you made in your summary/);
  assert.doesNotMatch(f.prompt, /team_ask_user/);
  assert.deepEqual(await f.operations.askUser(f.actor, questions), failed("questions-closed"));
  assert.deepEqual((await f.open().store.get(teamId))!.planning, { questions: "off" });
});

test("questions are bounded: one open round at a time, two in all", async t => {
  const f = await fixture(t);
  for (let count = 0; count < MAX_QUESTION_ROUNDS; count++) {
    saved(await f.operations.askUser(f.actor, questions));
    assert.deepEqual(await f.operations.askUser(f.actor, questions), failed("questions-pending"));
    const round = openRound((await f.settle()).planning)!;
    saved(await f.operations.answerPlanner(teamId, round.id, { kind: "answer", answers }));
  }
  assert.deepEqual(await f.operations.askUser(f.actor, questions), failed("questions-closed"));
});

test("questions waiting for the user survive a restart and are answerable there", async t => {
  const f = await asked(t);
  const { store, operations } = f.open();
  assert.deepEqual(openRound((await store.get(teamId))!.planning), f.round);
  saved(await operations.answerPlanner(teamId, f.round.id, { kind: "answer", answers }));
  assert.equal(f.sent.length, 1);
});

test("answers that do not fit the questions are refused and the round stays open", async t => {
  const f = await asked(t);
  for (const bad of [[answers[0]], [{ choices: [2], text: "" }, answers[1]], [{ choices: [0, 0], text: "" }, answers[1]], [{ choices: [], text: " " }, { choices: [], text: "" }]])
    assert.deepEqual(await f.operations.answerPlanner(teamId, f.round.id, { kind: "answer", answers: bad }), failed("invalid-answer"));
  assert.equal(answersFit({ questions: [{ ...questions[0], multiple: false }] }, [answers[0]]), false);
  assert.deepEqual(await f.operations.answerPlanner(teamId, "other", { kind: "skip" }), failed("questions-closed"));
  assert.deepEqual(await f.operations.answerPlanner(teamId, f.round.id, { kind: "resend" }), failed("invalid-state"));
  assert.ok(openRound((await f.read()).planning));
});

test("a send refused before Paseo was asked keeps the reply, frees the planner and can be resent", async t => {
  const f = await asked(t);
  f.failSend(new TeamSdkError("agent-unavailable", true));
  assert.equal((await f.operations.answerPlanner(teamId, f.round.id, { kind: "answer", answers })).status, "error");
  const kept = await f.read();
  assert.equal(kept.planner!.status, "idle");
  assert.equal(kept.planner!.pendingMessage ?? null, null);
  assert.deepEqual(undeliveredRound(kept.planning)!.resolution!.answers[0], answers[0]);
  f.failSend(null);
  const team = saved(await f.operations.answerPlanner(teamId, f.round.id, { kind: "resend" }));
  assert.equal(undeliveredRound(team.planning), undefined);
  assert.equal(f.sent.length, 1);
  assert.deepEqual(await f.operations.answerPlanner(teamId, f.round.id, { kind: "resend" }), failed("already-answered"));
});

test("an uncertain send keeps its reservation and the resend is the same message", async t => {
  const f = await asked(t);
  f.failSend(new TeamSdkError("sdk-failed"));
  assert.deepEqual(await f.operations.answerPlanner(teamId, f.round.id, { kind: "answer", answers }), failed("sdk-failed"));
  const held = (await f.read()).planner!.pendingMessage!;
  assert.deepEqual([held.id, held.acknowledged], ["planner-answer-" + f.round.id, false]);
  // A later refusal says nothing about the first attempt, so it must not free the reservation.
  f.failSend(new TeamSdkError("agent-unavailable", true));
  await f.operations.answerPlanner(teamId, f.round.id, { kind: "resend" });
  assert.deepEqual((await f.read()).planner!.pendingMessage, held);
  f.failSend(null);
  saved(await f.operations.answerPlanner(teamId, f.round.id, { kind: "resend" }));
  assert.equal(f.sent[0].messageId, held.id);
});

test("releasing an answer whose delivery is unknown leaves it undelivered, and it can be resent", async t => {
  const f = await asked(t);
  f.failSend(new TeamSdkError("sdk-failed"));
  assert.deepEqual(await f.operations.answerPlanner(teamId, f.round.id, { kind: "answer", answers }), failed("sdk-failed"));
  let team = saved(await f.operations.refreshTeam(teamId));
  const held = team.planner!.pendingMessage!;
  assert.deepEqual([team.planner!.status, held.acknowledged], ["idle", false]);
  team = saved(await f.operations.releaseMessage(teamId, f.plannerId, held, team.revision));
  assert.equal(team.planner!.pendingMessage, null);
  team = saved(await f.operations.refreshTeam(teamId));
  assert.ok(undeliveredRound(team.planning), "nobody said that the answer arrived");
  assert.equal(f.sent.length, 0, "nothing is sent by itself");
  f.failSend(null);
  team = saved(await f.operations.answerPlanner(teamId, f.round.id, { kind: "resend" }));
  assert.equal(undeliveredRound(team.planning), undefined);
  assert.deepEqual(f.sent.map(({ messageId }) => messageId), [held.id]);
});

test("an answer whose turn the provider refused to start stays undelivered", async t => {
  const h = history("planner-history");
  const paseo = { agents: { ref: () => ({ timeline: { refetch: (options: never) => h.refetch(options) } }) } };
  const f = await asked(t, { findMessage: (_target, message) => findTeamMessage(paseo as never, "planner-history", message) });
  f.failSend(new TeamSdkError("sdk-failed"));
  assert.deepEqual(await f.operations.answerPlanner(teamId, f.round.id, { kind: "answer", answers }), failed("sdk-failed"));
  const held = (await f.read()).planner!.pendingMessage!;
  h.refusedStart(held.id, f.attempts[0]);
  h.notice();
  h.fromUser("other", "SOMETHING ELSE");
  h.output("turn-other");
  const team = saved(await f.operations.refreshTeam(teamId));
  assert.ok(h.reads.length > 0);
  assert.deepEqual(team.planner!.pendingMessage, held);
  assert.ok(undeliveredRound(team.planning), "it can still be sent again");
});

test("an uncertain answer that did arrive is settled by the planner's own proposal", async t => {
  const f = await asked(t);
  f.failSend(new TeamSdkError("sdk-failed"));
  await f.operations.answerPlanner(teamId, f.round.id, { kind: "answer", answers });
  const team = saved(await f.operations.propose(f.actor, proposal));
  assert.equal(team.planning!.rounds![0].resolution!.delivered, true);
  assert.equal(team.planner!.pendingMessage ?? null, null);
  assert.equal((await f.settle()).planner!.status, "idle");
});

test("an answer given in the planner conversation closes the round when the planner goes on", async t => {
  const f = await asked(t);
  const team = saved(await f.operations.propose(f.actor, proposal));
  assert.equal(team.planning!.rounds![0].resolution!.kind, "chat");
  assert.equal((await f.operations.answerPlanner(teamId, f.round.id, { kind: "answer", answers })).status, "error");
  assert.equal(f.sent.length, 0);
});

test("a planner whose turn failed after asking can still be answered; one mid-turn cannot", async t => {
  const f = await fixture(t);
  const round = openRound(saved(await f.operations.askUser(f.actor, questions)).planning)!;
  assert.deepEqual(await f.operations.answerPlanner(teamId, round.id, { kind: "skip" }), failed("session-unavailable"));
  await f.settle("failed");
  saved(await f.operations.answerPlanner(teamId, round.id, { kind: "answer", answers }));
  assert.equal(f.sent.length, 1);
});

test("cloning keeps the choice without the questions, and the choice is editable until the planner starts", async t => {
  const f = await asked(t);
  const team = await f.read();
  const clone = await f.store.clone({ id: "clone", sourceId: teamId, expectedRevision: team.revision, projectId });
  assert.ok(clone.status === "saved" && clone.team.planning === undefined);
  await assert.rejects(f.store.saveDraft(teamId, team.revision, composition, "off"));
  const off = await f.store.saveDraft("clone", 0, composition, "off");
  assert.ok(off.status === "saved");
  assert.deepEqual(off.team.planning, { questions: "off" });
  const again = await f.store.clone({ id: "clone-2", sourceId: "clone", expectedRevision: off.team.revision, projectId });
  assert.ok(again.status === "saved");
  assert.deepEqual(again.team.planning, { questions: "off" });
  const on = await f.store.saveDraft("clone", off.team.revision, composition, "on");
  assert.ok(on.status === "saved" && on.team.planning === undefined);
  // Saving other fields leaves the choice alone.
  const kept = await f.store.saveDraft("clone-2", 0, { ...composition, goal: "Other" });
  assert.ok(kept.status === "saved" && kept.team.planning?.questions === "off");
});

test("a file written before planner questions still loads and gains no field by being used", async t => {
  const f = await fixture(t);
  const before = JSON.parse(await readFile(f.file, "utf8")) as { teams: Record<string, unknown>[] };
  assert.ok(before.teams.every(team => !("planning" in team)));
  await writeFile(f.file, JSON.stringify(before));
  const { store } = f.open();
  assert.equal((await store.list()).teams.length, 1);
  await store.mutate(teamId, null, team => ({ ...team, composition: { ...team.composition, name: "Renamed" } }));
  assert.ok(!(await readFile(f.file, "utf8")).includes("planning"));
});

test("team_ask_user is offered only while a question may still be asked", async t => {
  const open = async (f: Awaited<ReturnType<typeof fixture>>) => {
    const hooks = new Map<string, (payload: never, context: never) => Promise<unknown>>();
    registerTeamAgentTools({ addHook(name: string, handler: never) { hooks.set(name, handler); return () => {}; } } as never,
      async () => ({ store: f.store, operations: f.operations }));
    const metadata = { "atrium.team.session": { version: 1, hostId, teamId, projectId, sessionId: f.plannerId, kind: "planner" } };
    const result = await hooks.get("agent.open.before")!({ request: { agentId: f.actor.agentId, workspaceId, metadata, purpose: "interactive", tools: [] } } as never, {} as never) as { tools: AgentToolDefinition[] };
    const context = { agent: { id: f.actor.agentId, workspaceId, metadata }, signal: new AbortController().signal };
    return { ask: result.tools.find(tool => tool.name === "team_ask_user"), context };
  };
  const on = await fixture(t);
  const { ask, context } = await open(on);
  const first = await ask!.execute({ questions }, context as never);
  assert.equal(first.isError, undefined);
  assert.match(JSON.stringify(first.structuredContent), /End your turn now/);
  const second = await ask!.execute({ questions }, context as never);
  assert.equal(second.isError, true);
  assert.match(JSON.stringify(second), /already shown to the user/);
  const off = await fixture(t, { off: true });
  assert.equal((await open(off)).ask, undefined);
});

// --- The RPC boundary -------------------------------------------------------------------------
// Older clients parse records strictly: one `planning` field would cost them the host's whole list.
// A session's `launchPrompt` is only for launch retries here, and close to half of what a record weighs.

type Contract = { name: string; output?: z.ZodType; event?: z.ZodType };
const contracts = [rpc, operationsRpc, archiveRpc, planningRpc].flatMap(module => Object.values(module))
  .filter((value): value is Contract => !!value && typeof value === "object" && typeof (value as Contract).name === "string" && ("output" in value || "event" in value));
const carriesRecord = (contract: Contract) => {
  const schema = JSON.stringify(z.toJSONSchema((contract.output ?? contract.event)!, { unrepresentable: "any" }));
  return schema.includes('"composition"') && schema.includes('"revision"');
};
/** Every team record in a value, however deep. */
function records(value: unknown): Record<string, unknown>[] {
  if (!value || typeof value !== "object") return [];
  if (Array.isArray(value)) return value.flatMap(records);
  return ["composition" in value && "revision" in value ? [value as Record<string, unknown>] : [], ...Object.values(value).map(records)].flat();
}

test("no team RPC or subscription lets `planning` or a `launchPrompt` out with a record", async t => {
  const home = await mkdtemp(join(tmpdir(), "atrium-planning-rpc-"));
  const previous = process.env.PASEO_HOME;
  process.env.PASEO_HOME = home; clearOwnHostId();
  t.after(async () => { if (previous === undefined) delete process.env.PASEO_HOME; else process.env.PASEO_HOME = previous; clearOwnHostId(); await rm(home, { recursive: true, force: true }); });
  const handlers = new Map<string, (input: unknown, context: unknown) => unknown>();
  registerTeam({ handle(contract: Contract, handler: never) { handlers.set(contract.name, handler); }, addHook: () => () => {} } as never);
  const plannerAgent = plannedAgentId(hostId, "draft", "planner");
  const agent = { id: plannerAgent, workspaceId, provider: ai.providerId, model: ai.modelId, status: "idle", archivedAt: null as string | null, labels: {}, pendingPermissions: [], activeTurn: null,
    metadata: { "atrium.team.session": { version: 1, hostId, teamId: "draft", projectId, sessionId: "planner", kind: "planner", roleId: null, ai, resolvedModelId: ai.modelId, parentAgentId: null } } };
  const page = <T>(entries: T[]) => ({ entries, pageInfo: { hasMore: false, nextCursor: null } });
  const paseo = {
    hosts: { list: async () => ({ self: { serverId: hostId } }) },
    projects: { list: async () => ({ projects: [{ projectId }] }) },
    agents: { list: async () => page([{ agent }]), ref: (id: string) => ({ refresh: async () => id === plannerAgent ? { agent } : null, send: async () => {},
      archive: async () => { agent.archivedAt = "2026-12-01T00:00:00Z"; agent.status = "closed"; } }) },
    workspaces: { list: async () => page([{ id: workspaceId, projectId, status: "done", labels: [] }]), ref: () => ({ refresh: async () => ({ id: workspaceId, projectId }) }) },
  };
  const store = await teamStoreFor({ paseo } as never, hostId);
  await store.create({ id: "draft", projectId, workspaceId, composition });
  const plant = await store.mutate("draft", null, team => ({ ...team,
    planner: { id: "planner", agentId: null, workspaceId, ai, status: "creating", createdAt: team.createdAt, launchTitle: "Planner", launchPrompt: "Design the team." },
    planning: { rounds: [{ id: "round", askedAt: team.createdAt, questions }] } }));
  assert.ok(plant.status === "saved");
  await store.mutate("draft", null, team => ({ ...team, planner: { ...team.planner!, agentId: plannerAgent, status: "idle" } }));
  assert.ok((await store.get("draft"))!.planning);

  const at = { hostId, id: "draft" };
  const stale = { ...at, expectedRevision: 0 };
  const plan = async () => {
    // The answer above started a turn; a busy planner cannot be archived.
    await store.mutate("draft", null, team => ({ ...team, planner: { ...team.planner!, status: "idle", pendingMessage: null } }));
    const result = await handlers.get("team.archive.preview")!({ hostId, kind: "team", id: "draft" }, { paseo }) as { status: string; plan: unknown };
    assert.equal(result.status, "ready", JSON.stringify(result));
    return result.plan;
  };
  // A stale revision answers with the current record, which is the simplest way to see one.
  const inputs: Record<string, () => unknown> = {
    "team.list": () => ({ hostId }),
    "team.get": () => at,
    "team.create": () => ({ ...at, projectId, composition }),
    "team.clone": () => ({ hostId, id: "copy", sourceId: "draft", expectedRevision: 0, projectId }),
    "team.draft.save": () => ({ ...stale, composition }),
    "team.snapshots": () => ({ hostId }),
    "team.changes": () => ({ hostId }),
    "team.planner.start": () => stale,
    "team.approve": () => stale,
    "team.composition.update": () => ({ ...stale, composition }),
    "team.command": () => ({ ...stale, command: "cancel" }),
    "team.session.command": () => ({ ...stale, sessionId: "planner", command: "stop" }),
    "team.message.send": () => ({ ...stale, sessionId: "planner", message: "x", messageId: "x" }),
    "team.message.release": async () => {
      const digest = "a".repeat(64);
      await store.mutate("draft", null, team => ({ ...team, planner: { ...team.planner!, status: "idle", pendingMessage: { id: "held", digest, acknowledged: false } } }));
      return { ...at, sessionId: "planner", messageId: "held", digest, expectedRevision: (await store.get("draft"))!.revision };
    },
    "team.refresh": () => at,
    "team.worktree.clean": () => ({ ...stale, worktreeId: "none" }),
    "team.record.delete": () => stale,
    "team.planner.answer": () => ({ ...at, roundId: "round", reply: { kind: "answer", answers } }),
    "team.archive.execute": async () => ({ hostId, kind: "team", id: "draft", plan: await plan() }),
  };
  const carrying = contracts.filter(carriesRecord);
  assert.deepEqual(carrying.map(contract => contract.name).sort(), Object.keys(inputs).sort(), "every RPC that returns a record is walked here");
  // Archiving ends the draft, so it goes last.
  for (const contract of carrying.sort((a, b) => Number(a.name === "team.archive.execute") - Number(b.name === "team.archive.execute"))) {
    let pushed!: (event: unknown) => void;
    const event = new Promise(resolve => { pushed = resolve; });
    const aborter = new AbortController();
    const result = await handlers.get(contract.name)!(await inputs[contract.name](), { paseo, signal: aborter.signal, push: async (value: unknown) => pushed(value) });
    const output = contract.event ? await event : result;
    aborter.abort();
    const found = records(output);
    assert.ok(found.length > 0, contract.name + " returned no record: " + JSON.stringify(output));
    for (const record of found) assert.ok(!("planning" in record), contract.name);
    assert.ok(!JSON.stringify(output).includes("launchPrompt"), contract.name);
    (contract.output ?? contract.event)!.parse(output);
  }

  // The file keeps the prompt: a failed launch is retried with exactly this text.
  assert.equal((await store.get("draft"))!.planner!.launchPrompt, "Design the team.");

  // The questions themselves arrive in their own subscription.
  await store.create({ id: "other", projectId, workspaceId, composition, planning: { questions: "off" } });
  const event = await new Promise(resolve => handlers.get("team.planning.snapshots")!({}, { paseo, signal: new AbortController().signal, push: async (value: unknown) => resolve(value) }));
  const parsed = planningRpc.TeamPlanningEventSchema.parse(event);
  assert.ok(parsed.status === "ready");
  assert.equal(parsed.hostId, hostId);
  assert.deepEqual(parsed.teams, [{ id: "other", planning: { questions: "off" } }]);
});

test("the projection touches records only and copies nothing it does not change", () => {
  const record = { composition: {}, revision: 1, planning: { questions: "off" } };
  assert.deepEqual(recordsForClient({ list: [record], planning: "kept", launchPrompt: "kept" }), { list: [{ composition: {}, revision: 1 }], planning: "kept", launchPrompt: "kept" });
  const session = { id: "lead", launchTitle: "Lead", launchPrompt: "Lead the team." };
  const sent = { id: "lead", launchTitle: "Lead" };
  const stored = { composition: {}, revision: 1, planner: null, leader: session, previousLeaders: [session], members: [session, sent] };
  assert.deepEqual(recordsForClient(stored), { ...stored, leader: sent, previousLeaders: [sent], members: [sent, sent] });
  assert.equal(stored.leader, session);
  assert.equal(session.launchPrompt, "Lead the team.");
  const clean = { teams: [{ composition: {}, revision: 1 }] };
  assert.equal(recordsForClient(clean), clean);
  assert.equal(TeamRecordSchema.safeParse({}).success, false);
});

test("a remote planner's calls in its reply run as that planner; another agent's identity runs nothing", async t => {
  const { remoteSessionChanged } = await import("../server/team/tools.ts");
  const { CALL_OPEN, CALL_CLOSE } = await import("../server/team/remote-protocol.ts");
  const f = await fixture(t);
  const team = await f.read();
  const resolve = async () => f.open();
  const metadata = { "atrium.team.session": { version: 1, hostId, teamId, projectId, sessionId: f.plannerId, kind: "planner" } };
  const agent = { id: f.actor.agentId, workspaceId: team.planner!.workspaceId, metadata };
  const reply = "Reading first.\n" + CALL_OPEN + JSON.stringify({ tool: "team_roster", input: {} }) + CALL_CLOSE + "\n" +
    CALL_OPEN + JSON.stringify({ tool: "team_report_completion", input: { report: "x" } }) + CALL_CLOSE;
  const message = await remoteSessionChanged(agent, {} as never, resolve as never, "turn-1", reply, new AbortController().signal);
  assert.ok(message);
  assert.match(message, /1\. team_roster: \{"status":"saved","result":\{"teamId":"team"/);
  // Lead-only tools are not offered to a planner.
  assert.match(message, /2\. team_report_completion failed: .*unknown-tool/);

  const impostor = { ...agent, id: "someone-else" };
  assert.equal(await remoteSessionChanged(impostor, {} as never, resolve as never, "turn-2", reply, new AbortController().signal), null);
});
