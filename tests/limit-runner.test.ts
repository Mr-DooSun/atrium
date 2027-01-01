import { isolatedHome } from "./helpers/isolated-home.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { clearLimits, limitFeatures, readLimit } from "../server/team/external-limits.ts";
import { externalTeamPolicy } from "../server/team/external-policy.ts";
import { allowExternalPrograms, contentDigest, readExternalRecord, serializeExternal, writeExternalRecord } from "../server/team/external-store.ts";
import { continueMessageId } from "../server/team/limit-plan.ts";
import { createLimitRunner, DELAYS, type LimitDependencies } from "../server/team/limit-runner.ts";
import { readLimitFile } from "../server/team/limit-store.ts";
import { createTeamOperations } from "../server/team/operations.ts";
import type { CatalogProvider } from "../server/team/provider-catalog.ts";
import { createTeamSessionAdapter, plannedAgentId, TeamSdkError, type TeamSessionCreate, type TeamSessionTarget } from "../server/team/sessions.ts";
import { createTeamStore, teamStorePath } from "../server/team/store.ts";
import { completedTurnContainsMessage } from "../server/team/turn-message.ts";
import { DEFAULT_TEAM_LIMITS, type AiSelection, type TeamRecord } from "../shared/team/model.ts";
import type { TeamOperationResult } from "../shared/team/operations-rpc.ts";

const hostId = "limit-host", projectId = "project", workspaceId = "workspace", program = "sample";
const ai = (providerId: string): AiSelection => ({ providerId, modelId: "echo", thinkingOptionId: null, modeId: "full-access" });
const catalog: CatalogProvider[] = ["fixture-a", "fixture-b", "fixture-c", "fixture-x"].map(id => ({
  id, label: id, defaultModeId: "auto", modes: [{ id: "auto", label: "Auto" }, { id: "full-access", label: "Full" }],
  models: [{ id: "echo", label: "Echo", family: "other", isDefault: true, thinkingOptionIds: [] }],
}));
const HOUR = 3_600_000;

type Row = { turnId?: string; item: { type: string; text?: string; messageId?: string; callId?: string } };
type Agent = { id: string; sessionId: string; provider: string; mode: string; status: "idle" | "running" | "error"; archivedAt: string | null; rows: Row[]; turnId: string | null };

const saved = (result: TeamOperationResult): TeamRecord => { assert.ok(result.status === "saved", JSON.stringify(result)); return result.team; };

/** A team on a small stand-in for Paseo's daemon: sessions with a history, and profiles that are out of quota. */
async function fixture(t: TestContext, options: { profiles?: string[]; canSwitch?: boolean; human?: boolean; starting?: boolean; concurrentMembers?: number; delays?: LimitDependencies["delays"] } = {}) {
  await mkdir(join(isolatedHome, "atrium"), { recursive: true });
  const teamId = "ext-" + randomUUID().replaceAll("-", "");
  const store = createTeamStore(teamStorePath(isolatedHome, hostId), hostId);
  const agents = new Map<string, Agent>();
  const limited = new Map<string, string>();
  const clock = { now: Date.parse("2026-12-30T12:00:00Z") };
  const events: string[] = [];
  const calls = { switches: [] as AiSelection[], sent: [] as { sessionId: string; messageId: string; message: string }[], started: 0 };
  const faults = { switch: null as (() => void) | null, send: null as (() => void) | null, beforeLook: null as (() => unknown) | null, catalog: null as (() => void) | null };
  const reports = { current: null as unknown };
  let canSwitch = options.canSwitch ?? true, turns = 0, ids = 0;
  const say = (agent: Agent, message: string, messageId: string, teammate = false) => {
    if (agent.rows.some(row => row.item.messageId === messageId)) return;
    agent.turnId = "turn-" + ++turns; agent.status = "running";
    agent.rows.push({ turnId: agent.turnId, item: teammate ? { type: "tool_call", callId: "paseo-agent-message:" + messageId, text: message } : { type: "user_message", text: message, messageId } });
  };
  const bySession = (sessionId: string) => agents.get(plannedAgentId(hostId, teamId, sessionId))!;
  const observe = (agent: Agent) => ({ agentId: agent.id, workspaceId, status: agent.archivedAt ? "archived" as const : agent.status === "error" ? "failed" as const : agent.status });
  const adapter = {
    async ensureTeamWorkspace() { return workspaceId; },
    async createSession(request: TeamSessionCreate) {
      const id = plannedAgentId(hostId, request.teamId, request.sessionId);
      if (!agents.has(id)) {
        const agent: Agent = { id, sessionId: request.sessionId, provider: request.ai.providerId, mode: request.ai.modeId!, status: "idle", archivedAt: null, rows: [], turnId: null };
        agents.set(id, agent);
        if (request.prompt) say(agent, request.prompt, "launch-" + request.sessionId);
        // A first turn that fails at once is over before Atrium has checked that the session runs.
        if (options.starting) agent.status = "error";
      }
      return observe(agents.get(id)!);
    },
    async reconcileSession(target: TeamSessionTarget) { const agent = bySession(target.sessionId); return agent ? observe(agent) : null; },
    async send(target: TeamSessionTarget, message: string, { messageId, sourceAgentId }: { messageId: string; sourceAgentId?: string }) {
      faults.send?.();
      calls.sent.push({ sessionId: target.sessionId, messageId, message });
      say(bySession(target.sessionId), message, messageId, !!sourceAgentId);
    },
    async switchProfile(target: TeamSessionTarget, selection: AiSelection) {
      const agent = bySession(target.sessionId);
      if (agent.status === "running") throw new TeamSdkError("sdk-failed");
      faults.switch?.();
      calls.switches.push(selection);
      agent.provider = selection.providerId; agent.mode = selection.modeId!; agent.status = "idle";
      agent.rows.push({ item: { type: "provider_switch" } });
    },
    async stop(target: TeamSessionTarget) { const agent = bySession(target.sessionId); if (agent.status === "running") agent.status = "idle"; return observe(agent); },
  } as unknown as ReturnType<typeof createTeamSessionAdapter>;
  const paseo = { agents: { ref: (id: string) => ({
    ...(canSwitch ? { switchProvider() { throw new Error("only through the adapter"); } } : {}),
    refresh: async () => { const agent = agents.get(id); return agent && { agent: { id, provider: agent.provider, model: "echo", currentModeId: agent.mode, thinkingOptionId: null, status: agent.status, archivedAt: agent.archivedAt, pendingPermissions: [], activeTurn: null } }; },
    timeline: { refetch: async () => { await faults.beforeLook?.(); return { agentId: id, entries: agents.get(id)!.rows.map((row, index) => ({ ...row, seqStart: index, seqEnd: index, timestamp: new Date(clock.now).toISOString() })) }; } },
  }) } } as never;
  const operations = createTeamOperations({ hostId, store, adapter, async validateScope() {}, async readProviderCatalog() { return catalog; }, newId: () => `s${++ids}`,
    confirmCompletedMessage: (target, turnId, messageId) => completedTurnContainsMessage(paseo, hostId, target, turnId, messageId) });
  const dependencies: LimitDependencies = {
    hostId: async () => hostId, team: async () => ({ store, operations }), policy: externalTeamPolicy, catalog: async () => { faults.catalog?.(); return catalog; }, usage: async () => reports.current,
    async continueStart() {
      calls.started++;
      if (await readLimit(hostId, teamId)) return false;
      const team = (await store.get(teamId))!;
      return (await operations.approve(teamId, team.revision)).status === "saved";
    },
    now: () => clock.now, delays: { settle: 10 * HOUR, retry: 10 * HOUR, retryMax: 10 * HOUR, sweep: 10 * HOUR, ...options.delays },
  };
  const make = () => { const runner = createLimitRunner(dependencies); t.after(() => runner.stop()); runner.wake({ paseo }); return runner; };
  let runner = make();

  await store.create({ id: teamId, projectId, workspaceId, composition: {
    name: "Team", goal: "Fix the sample.", plannerAi: ai("fixture-a"), leaderAi: ai("fixture-a"), leaderAiSource: "user", leaderInstructions: "", limits: { ...DEFAULT_TEAM_LIMITS, concurrentMembers: options.concurrentMembers ?? DEFAULT_TEAM_LIMITS.concurrentMembers },
    roles: ["build", "check"].map(id => ({ id, name: id, instructions: `Do the ${id}.`, ai: ai("fixture-a"), permissions: { canDelegate: false, canCreateWorktree: false }, staffing: "single" as const })),
  } });
  if (!options.human) {
    await allowExternalPrograms(true);
    await writeExternalRecord({ version: 1, teamId, hostId, program, requestId: "request", projectId, name: "Team", digest: contentDigest(teamId), profiles: (options.profiles ?? ["fixture-a", "fixture-b"]).map(id => ({ id })),
      acceptedAt: "2026-12-30T00:00:00.000Z", pending: null, endedAt: null, startProblem: null, cancel: null, close: null, messages: [], reports: 0 });
  }
  const read = async () => (await store.get(teamId))!;
  /** Ends the running turn, as the profile's quota has it, and tells Atrium like Paseo's hooks do. */
  const endTurn = async (sessionId: string, other?: { kind: string; error?: { message: string } }) => {
    const agent = bySession(sessionId), turnId = agent.turnId!;
    const reset = limited.get(agent.provider);
    const outcome = other ?? (reset === undefined ? { kind: "completed" } : { kind: "failed", error: { code: "rate_limit", message: "You've hit your limit" + reset } });
    agent.status = outcome.kind === "failed" ? "error" : "idle"; agent.turnId = null;
    agent.rows.push({ turnId, item: { type: "assistant_message", text: "…" } }, ...(outcome.kind === "failed" ? [{ item: { type: "assistant_message", text: "[System Error] …" } }] : []));
    await operations.refreshTeam(teamId, true, { sessionId, turnId });
    const team = await read();
    const session = [team.leader, ...team.members].find(entry => entry?.id === sessionId)!;
    events.push(`${sessionId}:${agent.provider}:${outcome.kind}`);
    const role = "roleId" in session ? "member" : "leader";
    await runner.turnEnded({ agent: { id: agent.id, workspaceId, provider: agent.provider, title: null,
      metadata: { "atrium.team.session": { version: 1, hostId, teamId, projectId, sessionId, kind: role } } } as never, turnId, outcome }, { paseo });
  };
  if (!options.starting) { saved(await operations.approve(teamId, 0)); }
  return { teamId, store, operations, agents, limited, clock, calls, faults, reports, events, bySession, endTurn, read, say,
    leader: async () => (await read()).leader!.id,
    limit: () => readLimit(hostId, teamId), look: () => runner.run(teamId),
    resets: (hours: number) => ` · resets at ${new Date(clock.now + hours * HOUR).toISOString()}`,
    restart() { runner.stop(); runner = make(); }, setSwitch(value: boolean) { canSwitch = value; } };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
const continues = (f: Fixture) => f.calls.sent.filter(entry => entry.messageId.startsWith("limit-continue-"));

test("a limited lead goes on at the next allowed profile with one word, not its instruction again", async t => {
  const f = await fixture(t), lead = await f.leader();
  f.limited.set("fixture-a", f.resets(3));
  await f.endTurn(lead);
  assert.equal((await f.limit())?.state, "switching");
  await f.look();
  assert.deepEqual(f.calls.switches, [ai("fixture-b")]);
  assert.equal(continues(f).length, 1);
  assert.equal(f.bySession(lead).status, "running");
  assert.equal(await f.limit(), null);
  const launch = f.bySession(lead).rows[0]!.item.text!;
  assert.ok(!continues(f)[0]!.message.includes(launch.slice(0, 80)));
  await f.look(); await f.look();
  assert.equal(continues(f).length, 1, "looking again sends nothing");
  await f.endTurn(lead);
  assert.equal((await f.read()).status, "active");
  assert.deepEqual(Object.keys((await readLimitFile(f.teamId))!.profiles), ["fixture-a"], "still known to be limited");
});

test("a limited member goes on the same way, under the same session", async t => {
  const f = await fixture(t), lead = await f.leader();
  const actor = { teamId: f.teamId, sessionId: lead, agentId: f.bySession(lead).id, kind: "leader" as const };
  const team = saved(await f.operations.requestMember(actor, { requestId: "worker", roleId: "build", task: "Build the part.", placement: { kind: "team" } }));
  const member = team.members[0]!;
  await f.endTurn(lead);
  f.limited.set("fixture-a", f.resets(3));
  await f.endTurn(member.id);
  await f.look();
  assert.deepEqual(f.calls.switches, [ai("fixture-b")]);
  assert.deepEqual(continues(f).map(entry => entry.sessionId), [member.id]);
  await f.endTurn(member.id);
  const after = await f.read();
  assert.deepEqual([after.members.length, after.members[0]!.agentId, after.members[0]!.status, after.leader!.id], [1, member.agentId, "idle", lead]);
});

test("a member whose place was taken meanwhile waits for a free one and goes on once", async t => {
  for (const canSwitch of [true, false]) await t.test(canSwitch ? "after a switch" : "after the reset", async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const f = await fixture(t, { canSwitch, concurrentMembers: 1, delays: DELAYS }), lead = await f.leader();
    /** Only the runner's own timers make it look. Waits until such a look is over. */
    const pass = async (ms: number) => { f.clock.now += ms; t.mock.timers.tick(ms); await serializeExternal("limit-run:" + f.teamId, async () => {}); };
    const actor = { teamId: f.teamId, sessionId: lead, agentId: f.bySession(lead).id, kind: "leader" as const };
    const ask = async (roleId: string) => saved(await f.operations.requestMember(actor, { requestId: roleId, roleId, task: `The ${roleId} task.`, placement: { kind: "team" } })).members.at(-1)!;
    const first = await ask("build"), second = await ask("check");
    assert.deepEqual([first.status, second.status], ["running", "queued"]);
    await f.endTurn(lead);
    f.limited.set("fixture-a", f.resets(1));
    await f.endTurn(first.id);
    assert.equal(f.bySession(second.id).status, "running", "the queued member took the place");
    await pass(DELAYS.settle);
    if (!canSwitch) await pass(HOUR + DELAYS.retryMax);

    // Longer than looks that say nothing are repeated: a full team is no reason to give up.
    for (let minute = 0; minute < 20; minute++) await pass(DELAYS.retryMax);
    const held = (await readLimitFile(f.teamId))!.sessions[0]!;
    assert.deepEqual([held.sessionId, held.step, held.unclear, (await f.limit())?.state], [first.id, "send", 0, canSwitch ? "switching" : "waiting"]);
    assert.deepEqual([f.calls.switches.length, f.calls.sent], [canSwitch ? 1 : 0, []], "nothing is sent while the team is full");
    const waiting = (await f.read()).members[0]!;
    assert.deepEqual([waiting.status, waiting.pendingMessage ?? null, f.bySession(second.id).status], [canSwitch ? "idle" : "failed", null, "running"]);

    await f.endTurn(second.id, { kind: "completed" });
    assert.deepEqual([...f.calls.sent], []);
    await pass(DELAYS.retryMax);
    assert.deepEqual(f.calls.sent.map(entry => [entry.sessionId, entry.messageId]), [[first.id, continueMessageId(held)]]);
    assert.equal(f.bySession(first.id).provider, canSwitch ? "fixture-b" : "fixture-a");
    await f.endTurn(first.id, { kind: "completed" });
    assert.equal(await f.limit(), null);
    for (let minute = 0; minute < 20; minute++) await pass(DELAYS.retryMax);
    assert.equal(f.calls.sent.length, 1, "nothing is sent again");
    const told = f.bySession(first.id).rows.flatMap(row => row.item.type === "user_message" ? row.item.text! : []);
    assert.deepEqual([told.length, told.filter(text => text.includes("The build task.")).length], [2, 1], "its task came once, with the launch");
  });
});

test("a profile outside the list is never used", async t => {
  const f = await fixture(t, { profiles: ["fixture-a"] }), lead = await f.leader();
  f.limited.set("fixture-a", f.resets(3));
  await f.endTurn(lead); await f.look();
  assert.deepEqual([f.calls.switches, continues(f)], [[], []]);
  const limit = await f.limit();
  assert.deepEqual([limit?.state, limit?.sessions[0]?.reason, limit?.resetsAt], ["waiting", "no-allowed-profile", new Date(f.clock.now + 3 * HOUR).toISOString()]);
});

test("a target dropped from the list between the decision and the switch is not used", async t => {
  const f = await fixture(t), lead = await f.leader();
  f.limited.set("fixture-a", f.resets(3));
  await f.endTurn(lead);
  let looks = 0;
  const record = (await readExternalRecord(f.teamId))!;
  // Look 1 decides for fixture-b, look 2 starts the switch.
  f.faults.beforeLook = () => ++looks === 2 ? writeExternalRecord({ ...record, profiles: [{ id: "fixture-a" }, { id: "fixture-c" }] }) : null;
  await f.look();
  assert.deepEqual(f.calls.switches, [ai("fixture-c")], "the list is read when acting");
});

test("with every profile limited the team waits for the first one and then goes on", async t => {
  const f = await fixture(t), lead = await f.leader();
  f.limited.set("fixture-a", f.resets(5)); f.limited.set("fixture-b", f.resets(2));
  await f.endTurn(lead); await f.look();
  assert.equal(continues(f).length, 1);
  await f.endTurn(lead); await f.look();
  const limit = await f.limit();
  assert.deepEqual([limit?.state, limit?.sessions[0]?.reason, limit?.resetsAt], ["waiting", "all-profiles-limited", new Date(f.clock.now + 2 * HOUR).toISOString()]);
  f.clock.now += HOUR; await f.look();
  assert.equal(continues(f).length, 1);
  f.limited.delete("fixture-b"); f.clock.now += 1.1 * HOUR; await f.look();
  assert.equal(continues(f).length, 2);
  assert.notEqual(continues(f)[0]!.messageId, continues(f)[1]!.messageId);
  assert.equal(f.bySession(lead).provider, "fixture-b");
  assert.equal(f.calls.switches.length, 1, "its own profile renewed first");
  await f.endTurn(lead);
  assert.equal(await f.limit(), null);
});

test("without switching it waits and goes on at the same profile; without a time a person is needed", async t => {
  const f = await fixture(t, { canSwitch: false }), lead = await f.leader();
  f.limited.set("fixture-a", f.resets(1));
  await f.endTurn(lead); await f.look();
  let limit = await f.limit();
  assert.deepEqual([limit?.state, limit?.sessions[0]?.reason], ["waiting", "switch-unsupported"]);
  f.clock.now += 1.1 * HOUR; f.limited.set("fixture-a", ""); await f.look();
  assert.equal(continues(f).length, 1);
  assert.match(continues(f)[0]!.message, /has renewed/);
  await f.endTurn(lead); await f.look();
  limit = await f.limit();
  assert.deepEqual([limit?.state, limit?.sessions[0]?.reason, limit?.resetsAt], ["needs-person", "reset-unknown", null]);
  f.clock.now += 0.9 * HOUR; await f.look();
  assert.equal(continues(f).length, 1);
  assert.deepEqual(f.calls.switches, []);
});

const limitNow = async (f: Fixture) => { const limit = await f.limit(); return limit && [limit.state, limit.sessions[0]!.reason, limit.resetsAt]; };
const UNKNOWN = ["needs-person", "reset-unknown", null];
const user = (f: Fixture, sessionId: string) => f.bySession(sessionId).rows.flatMap(row => row.item.type === "user_message" ? [row.item] : []);

test("a limit without a known time is tried after 1, 2, 4 and then every 5 hours, each time once, also across restarts", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = await fixture(t, { canSwitch: false, delays: DELAYS }), lead = await f.leader();
  const over = () => serializeExternal("limit-run:" + f.teamId, async () => {});
  /** Only the runner's own timers make it look, as often as it wants to. */
  const pass = async (ms: number) => { for (let left = ms; left > 0; left -= DELAYS.sweep) { const step = Math.min(left, DELAYS.sweep); f.clock.now += step; t.mock.timers.tick(step); await over(); } };
  const launch = user(f, lead)[0]!.text!;
  f.limited.set("fixture-a", "");
  await f.endTurn(lead); await pass(DELAYS.settle);
  for (const [index, hours] of [1, 2, 4, 5, 5].entries()) {
    assert.deepEqual(await limitNow(f), UNKNOWN);
    await pass(hours * HOUR - 2 * DELAYS.settle);
    assert.equal(continues(f).length, index, `not before ${hours} h`);
    assert.deepEqual(await limitNow(f), UNKNOWN);
    if (index % 2) {
      const before = await readLimitFile(f.teamId);
      let looked = false; f.faults.beforeLook = () => { looked = true; };
      f.restart();
      for (let count = 0; !looked && count < 500; count++) { await new Promise(resolve => setImmediate(resolve)); await pass(1); }
      f.faults.beforeLook = null;
      assert.ok(looked, "it looks again after a restart");
      assert.deepEqual(await readLimitFile(f.teamId), before, "the count and the next time stay");
      assert.equal(continues(f).length, index, "a restart alone is no reason to try");
    }
    await pass(DELAYS.settle + DELAYS.retry);
    assert.equal(continues(f).length, index + 1, `after ${hours} h`);
    assert.equal(await f.limit(), null, "it works");
    await pass(DELAYS.sweep);
    assert.equal(continues(f).length, index + 1, "once");
    await f.endTurn(lead); await pass(DELAYS.settle);
  }
  assert.equal(new Set(continues(f).map(entry => entry.messageId)).size, 5);
  // This time there is room. The next limit starts with an hour again.
  await pass(5 * HOUR + DELAYS.retry); f.limited.clear();
  assert.equal(continues(f).length, 6);
  await f.endTurn(lead);
  assert.equal(await readLimitFile(f.teamId), null);
  f.say(f.bySession(lead), "More work.", "more"); f.limited.set("fixture-a", "");
  await f.endTurn(lead); await pass(HOUR + DELAYS.settle + DELAYS.retry);
  assert.equal(continues(f).length, 7);
  assert.equal(user(f, lead).filter(item => item.text === launch).length, 1, "the first instruction came once");
});

test("a profile left without a known time is tried again when the next one is limited", async t => {
  const f = await fixture(t), lead = await f.leader();
  f.limited.set("fixture-a", "");
  await f.endTurn(lead); await f.look();
  assert.equal(f.bySession(lead).provider, "fixture-b");
  f.clock.now += 72 * HOUR; f.limited.set("fixture-b", f.resets(4));
  await f.endTurn(lead); await f.look();
  assert.deepEqual([f.bySession(lead).provider, continues(f).length], ["fixture-a", 2]);
  // Still limited: now the known time counts, and the next try comes before it.
  await f.endTurn(lead); await f.look();
  const known = new Date(f.clock.now + 4 * HOUR).toISOString();
  assert.deepEqual(await limitNow(f), ["waiting", "all-profiles-limited", known]);
  f.clock.now += 1.9 * HOUR; await f.look();
  assert.equal(continues(f).length, 2);
  f.clock.now += 0.1 * HOUR; await f.look();
  assert.deepEqual([f.bySession(lead).provider, continues(f).length], ["fixture-a", 3]);
  // The next try there is 4 hours away, so the other one renews first.
  await f.endTurn(lead); await f.look();
  assert.deepEqual(await limitNow(f), ["waiting", "all-profiles-limited", known]);
  f.clock.now += 2.1 * HOUR; f.limited.delete("fixture-b"); await f.look();
  assert.deepEqual([f.bySession(lead).provider, continues(f).length], ["fixture-b", 4]);
});

test("a time the usage reports come to know replaces the tries", async t => {
  const report = (id: string, resetsAt: string) => ({ sourceId: id, account: { label: id }, report: { status: "available", windows: [{ id: "weekly", remainingPct: 0, resetsAt }] } });
  const f = await fixture(t, { canSwitch: false }), lead = await f.leader();
  f.limited.set("fixture-a", "");
  await f.endTurn(lead); await f.look();
  assert.deepEqual(await limitNow(f), UNKNOWN);
  const known = new Date(f.clock.now + 6 * HOUR).toISOString();
  f.reports.current = [report("fixture-a", known)];
  f.clock.now += 0.5 * HOUR; await f.look();
  assert.deepEqual(await limitNow(f), ["waiting", "switch-unsupported", known]);
  f.clock.now += 5.5 * HOUR; await f.look();
  assert.equal(continues(f).length, 0, "no try before the known time");
  f.clock.now += 0.1 * HOUR; await f.look();
  assert.equal(continues(f).length, 1);

  // The same for a profile it moved away from, and no failing question to Paseo ends the wait.
  const g = await fixture(t), other = await g.leader();
  g.limited.set("fixture-a", ""); g.limited.set("fixture-b", "");
  await g.endTurn(other); await g.look(); await g.endTurn(other); await g.look();
  assert.deepEqual(await limitNow(g), UNKNOWN);
  const first = new Date(g.clock.now + 0.5 * HOUR).toISOString();
  g.reports.current = [report("fixture-a", first)];
  g.clock.now += 0.2 * HOUR; await g.look();
  assert.deepEqual(await limitNow(g), ["waiting", "all-profiles-limited", first]);
  g.faults.catalog = () => { throw new Error("gone"); };
  for (let count = 0; count < 20; count++) await g.look();
  assert.deepEqual(await limitNow(g), ["waiting", "all-profiles-limited", first]);
  g.faults.catalog = null; g.clock.now += 0.4 * HOUR; await g.look();
  assert.deepEqual([g.bySession(other).provider, continues(g).length], ["fixture-a", 2]);

  // Waiting for one known time, it still hears of an earlier one.
  const h = await fixture(t), third = await h.leader();
  h.limited.set("fixture-a", "");
  await h.endTurn(third); await h.look(); h.limited.set("fixture-b", h.resets(0.9));
  await h.endTurn(third); await h.look();
  assert.deepEqual(await limitNow(h), ["waiting", "all-profiles-limited", new Date(h.clock.now + 0.9 * HOUR).toISOString()]);
  const sooner = new Date(h.clock.now + 0.5 * HOUR).toISOString();
  h.reports.current = [report("fixture-a", sooner)];
  h.clock.now += 0.1 * HOUR; await h.look();
  assert.deepEqual(await limitNow(h), ["waiting", "all-profiles-limited", sooner]);
});

test("nobody tries a session somebody else went on with, and a file of 0.56.0 is gone on with", async t => {
  for (const teammate of [false, true]) {
    const f = await fixture(t, { canSwitch: false }), lead = await f.leader();
    f.limited.set("fixture-a", "");
    await f.endTurn(lead); await f.look();
    f.say(f.bySession(lead), "Continue.", "from-another-tool", teammate);
    f.clock.now += 2 * HOUR; await f.look();
    assert.deepEqual([continues(f), await f.limit()], [[], null]);
  }
  const f = await fixture(t, { canSwitch: false }), lead = await f.leader();
  f.limited.set("fixture-a", "");
  await f.endTurn(lead); await f.look();
  const path = join(isolatedHome, "atrium", "external", "limits", f.teamId + ".json");
  const file = JSON.parse(readFileSync(path, "utf8"));
  delete file.sessions[0].retryAt; delete file.profiles["fixture-a"].tries;
  await writeFile(path, JSON.stringify(file));
  f.restart(); f.clock.now += 0.9 * HOUR; await f.look();
  assert.deepEqual([continues(f).length, await limitNow(f)], [0, UNKNOWN]);
  f.clock.now += 0.1 * HOUR; await f.look();
  assert.equal(continues(f).length, 1);
  assert.match(continues(f)[0]!.message, /may have by now/);
  await f.endTurn(lead);
  assert.equal((await readLimitFile(f.teamId))!.profiles["fixture-a"]!.tries, 2);

  // 0.56.0 was waiting for the other profile's time and knew of no try before it.
  const g = await fixture(t), other = await g.leader();
  g.limited.set("fixture-a", ""); g.limited.set("fixture-b", g.resets(30));
  await g.endTurn(other); await g.look(); await g.endTurn(other); await g.look();
  const waiting = join(isolatedHome, "atrium", "external", "limits", g.teamId + ".json"), old = JSON.parse(readFileSync(waiting, "utf8"));
  assert.deepEqual([old.sessions[0].step, typeof old.sessions[0].retryAt], ["wait", "string"]);
  delete old.sessions[0].retryAt; for (const profile of Object.values<{ tries?: number }>(old.profiles)) delete profile.tries;
  await writeFile(waiting, JSON.stringify(old));
  g.restart(); g.clock.now += 0.9 * HOUR; await g.look();
  assert.equal(continues(g).length, 1);
  g.clock.now += 0.1 * HOUR; await g.look();
  assert.deepEqual([g.bySession(other).provider, continues(g).length], ["fixture-a", 2]);
});

test("a session somebody else resumed first is left alone", async t => {
  for (const teammate of [false, true]) {
    const f = await fixture(t), lead = await f.leader();
    f.limited.set("fixture-a", f.resets(3));
    await f.endTurn(lead);
    f.say(f.bySession(lead), "Continue.", "from-another-tool", teammate);
    await f.look();
    assert.deepEqual([f.calls.switches, continues(f), await f.limit()], [[], [], null]);
  }
});

test("somebody else resuming at the very last moment also goes first", async t => {
  // The second look at the session is the one under the team's lock, right before Paseo is asked.
  for (const at of [3, 6]) {
    const f = await fixture(t), lead = await f.leader();
    f.limited.set("fixture-a", f.resets(3));
    await f.endTurn(lead);
    let looks = 0;
    f.faults.beforeLook = () => { if (++looks === at) f.say(f.bySession(lead), "Continue.", "from-another-tool"); };
    await f.look();
    assert.ok(looks >= at);
    assert.equal(continues(f).length, 0, `resumed at look ${at}`);
    assert.equal(f.calls.switches.length, at === 3 ? 0 : 1);
    await f.look();
    assert.equal(await f.limit(), null);
  }
});

test("a profile the user chose by hand stays", async t => {
  const f = await fixture(t), lead = await f.leader();
  f.limited.set("fixture-a", f.resets(3));
  await f.endTurn(lead);
  Object.assign(f.bySession(lead), { provider: "fixture-x", status: "idle" });
  await f.look();
  assert.deepEqual([f.calls.switches, continues(f), await f.limit(), f.bySession(lead).provider], [[], [], null, "fixture-x"]);
});

test("nothing happens after a cancel, a close, a pause or a withdrawn permission", async t => {
  const ways: Record<string, (f: Fixture) => Promise<unknown>> = {
    clear: f => clearLimits(hostId, f.teamId),
    cancel: async f => writeExternalRecord({ ...(await readExternalRecord(f.teamId))!, cancel: { at: "2026-12-30T12:00:00.000Z", stopped: false } }),
    close: async f => writeExternalRecord({ ...(await readExternalRecord(f.teamId))!, close: { at: "2026-12-30T12:00:00.000Z", reportId: null } }),
    pause: async f => f.operations.command(f.teamId, (await f.read()).revision, "pause"),
    off: () => allowExternalPrograms(false),
  };
  for (const [name, stop] of Object.entries(ways)) for (const waiting of [null, "waiting", "needs-person"]) {
    const f = await fixture(t, { canSwitch: !waiting }), lead = await f.leader();
    f.limited.set("fixture-a", waiting === "needs-person" ? "" : f.resets(1));
    await f.endTurn(lead);
    if (waiting) { await f.look(); assert.equal((await f.limit())?.state, waiting); }
    await stop(f);
    f.clock.now += 2 * HOUR; f.limited.clear();
    await f.look();
    assert.deepEqual([f.calls.switches, continues(f)], [[], []], `${name}, waiting ${waiting}`);
    if (name === "clear") assert.equal(await f.limit(), null);
    if (name === "pause") {
      saved(await f.operations.command(f.teamId, (await f.read()).revision, "resume"));
      await f.look();
      assert.equal(continues(f).length, 1, "the user let the team go on");
    }
  }
});

test("the file of a team the user closed on the screen goes away", async t => {
  for (const waiting of [true, false]) {
    const f = await fixture(t, { canSwitch: !waiting }), lead = await f.leader();
    f.limited.set("fixture-a", f.resets(1));
    await f.endTurn(lead); await f.look();
    // Not waiting: only what is known about the profiles is left.
    if (!waiting) await f.endTurn(lead);
    assert.equal((await readLimitFile(f.teamId))?.sessions.length, waiting ? 1 : 0);
    const archive = <S extends { status: string } | null>(session: S) => session && { ...session, status: "archived" as const, pendingMessage: null };
    await f.store.mutate(f.teamId, (await f.read()).revision, current => ({ ...current, status: "closing" }));
    await f.store.mutate(f.teamId, (await f.read()).revision, current => ({ ...current, status: "closed", planner: archive(current.planner), leader: archive(current.leader) }));
    f.restart();
    f.clock.now += 2 * HOUR; await f.look();
    assert.deepEqual([await readLimitFile(f.teamId), continues(f).length], [null, waiting ? 0 : 1]);
  }
});

test("a team a person made is untouched", async t => {
  const f = await fixture(t, { human: true }), lead = await f.leader();
  f.limited.set("fixture-a", f.resets(1));
  await f.endTurn(lead); f.clock.now += 2 * HOUR; await f.look();
  assert.deepEqual([f.calls.switches, continues(f), await readLimitFile(f.teamId), (await f.read()).leader!.status], [[], [], null, "failed"]);
});

test("another failure is not a limit, and ends what was recorded", async t => {
  const f = await fixture(t), lead = await f.leader();
  await f.endTurn(lead, { kind: "failed", error: { message: "Server is temporarily limiting requests (not your usage limit)" } });
  assert.equal(await f.limit(), null);
});

test("after a restart it goes on from the saved step and sends once", async t => {
  await t.test("while waiting", async t => {
    const f = await fixture(t, { canSwitch: false }), lead = await f.leader();
    f.limited.set("fixture-a", f.resets(1));
    await f.endTurn(lead); await f.look();
    f.restart(); await f.look();
    assert.equal(continues(f).length, 0);
    f.clock.now += 1.1 * HOUR; f.limited.clear(); f.restart(); await f.look();
    assert.equal(continues(f).length, 1);
  });
  await t.test("switched, but the word to go on was not sent", async t => {
    const f = await fixture(t), lead = await f.leader();
    f.limited.set("fixture-a", f.resets(1));
    await f.endTurn(lead);
    f.faults.send = () => { throw new Error("gone"); };
    await f.look();
    assert.deepEqual([f.calls.switches.length, continues(f).length, (await readLimitFile(f.teamId))!.sessions[0]!.step], [1, 0, "send"]);
    f.faults.send = null; f.restart(); await f.look();
    assert.deepEqual([f.calls.switches.length, continues(f).length], [1, 1]);
  });
  await t.test("the switch happened, but not its record", async t => {
    const f = await fixture(t), lead = await f.leader();
    f.limited.set("fixture-a", f.resets(1));
    await f.endTurn(lead);
    const file = join(isolatedHome, "atrium", "external", "limits", f.teamId + ".json");
    let before = "";
    f.faults.switch = () => { before = readFileSync(file, "utf8"); };
    f.faults.send = () => { throw new Error("gone"); };
    await f.look();
    await writeFile(file, before);
    assert.equal((await readLimitFile(f.teamId))!.sessions[0]!.step, "switch");
    f.faults.send = null; f.restart(); await f.look();
    assert.deepEqual([f.calls.switches.length, continues(f).length], [1, 1]);
  });
  await t.test("the word was sent, but no answer came", async t => {
    const f = await fixture(t), lead = await f.leader();
    f.limited.set("fixture-a", f.resets(1));
    await f.endTurn(lead);
    const messageId = continueMessageId((await readLimitFile(f.teamId))!.sessions[0]!);
    f.faults.send = () => { f.say(f.bySession(lead), "…", messageId); throw new Error("reply lost"); };
    await f.look(); f.restart(); await f.look();
    assert.equal(f.bySession(lead).rows.filter(row => row.item.messageId?.startsWith("limit-continue-")).length, 1);
    assert.equal(continues(f).length, 0, "not sent a second time");
    assert.equal(await f.limit(), null);
  });
});

test("a refused switch tries the next profile and never the same one again", async t => {
  const f = await fixture(t, { profiles: ["fixture-a", "fixture-b", "fixture-c"] }), lead = await f.leader();
  f.limited.set("fixture-a", f.resets(3));
  await f.endTurn(lead);
  let tries = 0;
  f.faults.switch = () => { if (++tries === 1) throw new TeamSdkError("sdk-failed"); };
  await f.look();
  assert.deepEqual([tries, f.calls.switches, continues(f).length], [2, [ai("fixture-c")], 1]);
});

test("a lead limited in its first turn keeps the team starting, then the start goes on", async t => {
  for (const canSwitch of [true, false]) {
    const f = await fixture(t, { starting: true, canSwitch });
    f.limited.set("fixture-a", f.resets(1));
    assert.equal((await f.operations.approve(f.teamId, 0)).status, "error");
    const lead = await f.leader();
    await f.endTurn(lead);
    assert.equal((await f.read()).status, "starting");
    await f.look();
    if (!canSwitch) { assert.equal((await f.limit())?.state, "waiting"); f.clock.now += 1.1 * HOUR; f.limited.clear(); await f.look(); }
    const team = await f.read();
    assert.deepEqual([team.status, team.leader!.id, team.previousLeaders.length, continues(f).length, f.calls.started], ["active", lead, 0, 1, 1]);
  }
});

test("a damaged file stops that team's handling only, and is not written over", async t => {
  const f = await fixture(t), lead = await f.leader();
  const file = join(isolatedHome, "atrium", "external", "limits", f.teamId + ".json");
  await mkdir(join(file, ".."), { recursive: true });
  await writeFile(file, "{");
  f.limited.set("fixture-a", f.resets(1));
  await assert.rejects(f.endTurn(lead));
  await f.look();
  await assert.rejects(f.limit());
  assert.deepEqual([f.calls.switches, continues(f)], [[], []]);
});

test("features name what this Paseo can do", () => {
  const paseo = (extra: object) => ({ agents: { ref: () => extra } }) as never;
  assert.deepEqual(limitFeatures(paseo({})), ["limit-resume", "limit-retry"]);
  assert.deepEqual(limitFeatures(paseo({ switchProvider() {} })), ["limit-resume", "limit-retry", "profile-switch"]);
});
