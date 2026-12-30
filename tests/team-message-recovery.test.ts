// A message whose sending got no clear answer, or that an earlier version left marked as "sending",
// is settled by what the recipient's own history shows, or by the user. Never by a guess.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test, type TestContext } from "node:test";
import { calculateTeamArchive } from "../server/team/archive.ts";
import { registerTeamAgentTools, remoteSessionChanged } from "../server/team/tools.ts";
import * as turnMessage from "../server/team/turn-message.ts";
import * as model from "../shared/team/model.ts";
import { completionActivity, onlyUnconfirmed, teamDisplayState, teamListCategory } from "../shared/team/view.ts";
import { formatTeamLaunchPrompt, withLaunchNote } from "../shared/team/launch-prompt.ts";
import { fixture, history, hostId, saved, teamId, turnOf, used, workspaceId } from "./helpers/team-messages.ts";

const DAY = 24 * 60 * 60_000;
const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const error = (code: string) => ({ status: "error", code });
type Fixture = Awaited<ReturnType<typeof fixture>>;
type Side = "lead" | "dev";
const SIDES: Side[] = ["lead", "dev"];

/** The record as an earlier version left it: running, with a reservation nothing settles. */
async function stuck(f: Fixture, side: Side, id: string, text: string, acknowledged = false) {
  const pendingMessage = { id, digest: digest(text), acknowledged };
  const mark = <T extends { id: string }>(session: T) => session.id === f[side].sessionId ? { ...session, status: "running" as const, pendingMessage } : session;
  await f.store.mutate(teamId, null, team => ({ ...team, leader: mark(team.leader!), members: team.members.map(mark) }));
  return pendingMessage;
}
const of = (team: model.TeamRecord, side: Side) => side === "lead" ? team.leader! : team.members[0];
const state = async (f: Fixture, side: Side) => { const { status, pendingMessage } = of(await f.read(), side); return [status, pendingMessage ?? null]; };
/** To that side, from the other one. */
const say = (f: Fixture, side: Side, text: string, id: string) => side === "lead" ? f.operations.communicate(f.dev, f.lead.sessionId, text, id) : f.operations.communicate(f.lead, f.dev.sessionId, text, id);
const archivePlan = async (f: Fixture) => calculateTeamArchive({ hostId, kind: "team", id: teamId }, [await f.read()], [...f.agents.values()] as never, [{ id: workspaceId, status: "idle", labels: [] }] as never);
async function reportDone(f: Fixture) { await f.store.mutate(teamId, null, team => ({ ...team, status: "completion-pending", completionReport: "Done" })); }
/** Paseo's own log lines and ours, kept out of the test output. */
function logged(t: TestContext) { const lines: string[] = []; t.mock.method(console, "warn", (...args: unknown[]) => { lines.push(args.join(" ")); }); return lines; }

for (const side of SIDES) for (const [name, text, fate] of [["had another text under its ID", "SECOND", "refused"], ["arrived", "FIRST", "delivered"]] as const)
  test(`a mark left by an earlier version goes when its message ${name}: to the ${side}`, async t => {
    const lines = logged(t);
    const f = await fixture(t, { reads: true });
    saved(await say(f, side, "FIRST", "m"));
    await f.finish(f[side], "m");
    await stuck(f, side, "m", text);
    await reportDone(f);
    assert.equal(completionActivity(await f.read()), "running");
    assert.equal((await archivePlan(f)).blockedReason, "busy");
    const team = saved(await f.operations.refreshTeam(teamId));
    assert.deepEqual(await state(f, side), ["idle", null]);
    assert.equal(completionActivity(team), null);
    assert.equal((await archivePlan(f)).blockedReason, null);
    // Only a message that did not arrive is reported, without its text.
    assert.deepEqual(lines, fate === "refused" ? [`[atrium] team: message was not delivered: team ${teamId}, session ${f[side].sessionId}, message m`] : []);
    assert.equal(f.delivered.length, 1, "nothing is sent by itself");
    // The approval itself gets there too, without a refresh of its own before it.
    await stuck(f, side, "m", text);
    assert.equal(saved(await f.operations.command(teamId, (await f.read()).revision, "close")).status, "closing");
  });

for (const side of SIDES) test(`the next message settles the mark on its way: to the ${side}`, async t => {
  logged(t);
  const f = await fixture(t, { reads: true });
  saved(await say(f, side, "FIRST", "m"));
  await f.finish(f[side], "m");
  await stuck(f, side, "m", "SECOND");
  saved(await say(f, side, "SECOND", "m-2"));
  assert.deepEqual(f.delivered.map(({ text }) => text), ["FIRST", "SECOND"]);
});

for (const side of SIDES) test(`a refused message frees its recipient, whichever side it is: ${side}`, async t => {
  logged(t);
  const f = await fixture(t);
  saved(await say(f, side, "FIRST", "m"));
  await f.finish(f[side], "m");
  assert.deepEqual(await say(f, side, "SECOND", "m"), used);
  assert.deepEqual(await state(f, side), ["idle", null]);
  saved(await say(f, side, "SECOND", "m-2"));
});

for (const side of SIDES) test(`while the session really works, nothing is released, approved or archived: ${side}`, async t => {
  logged(t);
  const f = await fixture(t, { reads: true });
  saved(await say(f, side, "FIRST", "m"));
  await f.finish(f[side], "m");
  const mark = await stuck(f, side, "m", "SECOND");
  await reportDone(f);
  f.setStatus(f[side], "running");
  const team = saved(await f.operations.refreshTeam(teamId));
  assert.deepEqual(await state(f, side), ["running", mark]);
  assert.equal(completionActivity(team), "running");
  assert.equal(f.historyOf(f[side].agentId).reads.length, 0, "a session at work is not even looked up");
  assert.deepEqual(await f.release(f[side].sessionId, mark), error("session-unavailable"));
  assert.deepEqual(await f.operations.command(teamId, team.revision, "close"), error("invalid-state"));
  assert.equal((await archivePlan(f)).blockedReason, "busy");
  assert.deepEqual(await state(f, side), ["running", mark]);
});

for (const side of SIDES) test(`a message its history does not show stays, says so, and only the user releases it: ${side}`, async t => {
  logged(t);
  const f = await fixture(t, { reads: true });
  const mark = await stuck(f, side, "lost", "LOST");
  let team = saved(await f.operations.refreshTeam(teamId));
  assert.deepEqual(await state(f, side), ["idle", mark]);
  assert.equal(teamDisplayState(team), "unconfirmed");
  const { revision } = team;
  assert.equal(saved(await f.operations.refreshTeam(teamId)).revision, revision, "nothing changed, nothing saved");
  assert.deepEqual(await say(f, side, "NEXT", "next"), error("message-unconfirmed"));
  await reportDone(f);
  team = await f.read();
  assert.deepEqual([completionActivity(team), teamDisplayState(team), teamListCategory(team), onlyUnconfirmed(team)], ["unconfirmed", "unconfirmed", "operating", true]);
  assert.deepEqual(await f.operations.command(teamId, team.revision, "close"), error("invalid-state"));
  assert.equal((await archivePlan(f)).blockedReason, "busy");
  // Only the very message the user was shown.
  assert.deepEqual(await f.release(f[side].sessionId, { ...mark, id: "other" }), error("request-conflict"));
  assert.deepEqual(await f.release(f[side].sessionId, { ...mark, digest: digest("OTHER") }), error("request-conflict"));
  team = saved(await f.release(f[side].sessionId, mark));
  assert.deepEqual(await state(f, side), ["idle", null]);
  assert.equal(f.attempts.length, 0, "nothing is sent by itself");
  assert.equal((await archivePlan(f)).blockedReason, null);
  assert.equal(saved(await f.operations.command(teamId, team.revision, "close")).status, "closing");
});

test("the user cannot release a message Paseo has taken", async t => {
  const f = await fixture(t, { reads: true });
  const mark = await stuck(f, "lead", "taken", "TAKEN", true);
  // Not even when an older row has the same ID: this way out is for unacknowledged messages only.
  f.historyOf(f.lead.agentId).fromAgent("taken", "OTHER");
  f.historyOf(f.lead.agentId).output(turnOf("taken"));
  const team = saved(await f.operations.refreshTeam(teamId));
  assert.deepEqual(await state(f, "lead"), ["running", mark]);
  assert.equal(completionActivity({ ...team, status: "completion-pending" }), "running");
  assert.deepEqual(await f.release(f.lead.sessionId, mark), error("request-conflict"));
  assert.equal(f.historyOf(f.lead.agentId).reads.length, 0);
});

test("an unclear failure keeps the mark, and the same message under the same ID arrives once", async t => {
  logged(t);
  for (const taken of [false, true]) {
    const f = await fixture(t, { reads: true });
    f.during(() => { throw new Error("Request timed out"); });
    assert.deepEqual(await f.report("REPORT", "r"), error("sdk-failed"));
    assert.equal(of(await f.read(), "lead").pendingMessage?.acknowledged, false);
    f.during(null);
    // Paseo may have taken it although the answer was lost.
    if (taken) f.historyOf(f.lead.agentId).fromAgent("r", "REPORT");
    const team = saved(await f.report("REPORT", "r"));
    assert.equal(team.leader!.status, "running");
    assert.deepEqual(f.delivered.map(({ text }) => text), ["REPORT"]);
  }
});

test("a mark that changes while the history is read stays", async t => {
  logged(t);
  const f = await fixture(t, { reads: true });
  saved(await f.report("FIRST", "m"));
  await f.finish(f.lead, "m");
  await stuck(f, "lead", "m", "SECOND");
  const other = { id: "other", digest: digest("OTHER"), acknowledged: false };
  f.historyOf(f.lead.agentId).state.fault = async () => {
    f.historyOf(f.lead.agentId).state.fault = null;
    await f.store.mutate(teamId, null, team => ({ ...team, leader: { ...team.leader!, pendingMessage: other } }));
    return {};
  };
  assert.deepEqual(await f.operations.refreshTeam(teamId), error("request-conflict"));
  assert.deepEqual((await f.read()).leader!.pendingMessage, other);
});

for (const [name, text] of [["refused", "SECOND"], ["delivered", "FIRST"]]) test(`a session that starts working while its history is read keeps the mark of a ${name} message`, async t => {
  const lines = logged(t);
  const f = await fixture(t, { reads: true });
  saved(await f.report("FIRST", "m"));
  await f.finish(f.lead, "m");
  const mark = await stuck(f, "lead", "m", text);
  const { state: page, reads } = f.historyOf(f.lead.agentId);
  page.fault = () => { f.setStatus(f.lead, "running"); return {}; };
  saved(await f.operations.refreshTeam(teamId));
  assert.equal(reads.length, 1);
  assert.deepEqual(await state(f, "lead"), ["running", mark]);
  assert.deepEqual(lines, []);
  // Settled once it rests again.
  page.fault = null;
  f.setStatus(f.lead, "idle");
  saved(await f.operations.refreshTeam(teamId));
  assert.deepEqual(await state(f, "lead"), ["idle", null]);
});

test("a message Paseo has taken stays taken when sending it again fails", async t => {
  logged(t);
  const f = await fixture(t, { reads: true, limits: { concurrentMembers: 1 } });
  // In the queue of the member's session, which rests.
  f.hold(true);
  saved(await say(f, "dev", "WORK", "w"));
  const mark = { id: "w", digest: digest("WORK"), acknowledged: true };
  assert.deepEqual((await state(f, "dev"))[1], mark);
  let team = saved(await f.operations.requestMember(f.lead, { requestId: "dev-2", roleId: "developer", task: "More", placement: { kind: "inherit" } }));
  assert.equal(team.members[1].status, "queued");
  const during: unknown[] = [];
  f.during(async () => { during.push((await state(f, "dev"))[1]); throw new Error("Connection closed"); });
  assert.deepEqual(await say(f, "dev", "WORK", "w"), error("sdk-failed"));
  assert.deepEqual([...during, (await state(f, "dev"))[1]], [mark, mark]);
  // So it cannot be released, and the waiting member does not start beside it.
  assert.deepEqual(await f.release("dev", mark), error("request-conflict"));
  team = saved(await f.operations.refreshTeam(teamId));
  assert.deepEqual([team.members[0].pendingMessage, team.members[1].status], [mark, "queued"]);
});

test("a message the provider refused to start is not taken for delivered, whatever follows it", async t => {
  const lines = logged(t);
  const f = await fixture(t, { reads: true });
  const h = f.historyOf(f.lead.agentId);
  f.during(() => { h.refusedStart("u", "PLEASE"); throw new Error("Failed to start turn"); });
  assert.deepEqual(await f.operations.send(teamId, f.lead.sessionId, "PLEASE", "u"), error("sdk-failed"));
  f.during(null);
  const mark = { id: "u", digest: digest("PLEASE"), acknowledged: false };
  saved(await f.operations.refreshTeam(teamId));
  assert.deepEqual(await state(f, "lead"), ["idle", mark]);
  h.notice();
  h.fromUser("other", "SOMETHING ELSE");
  h.output(turnOf("other"));
  const { length } = h.reads;
  saved(await f.operations.refreshTeam(teamId));
  assert.deepEqual(await state(f, "lead"), ["idle", mark]);
  assert.equal(h.reads.length, length + 1);
  assert.ok(!lines.some(line => line.includes("not delivered")));
  saved(await f.release(f.lead.sessionId, mark));
});

test("a completion is not approved when a session went to work while another's history was read", async t => {
  logged(t);
  const f = await fixture(t, { reads: true });
  saved(await say(f, "dev", "FIRST", "m"));
  await f.finish(f.dev, "m");
  await stuck(f, "dev", "m", "SECOND");
  await reportDone(f);
  f.historyOf(f.dev.agentId).state.fault = () => { f.setStatus(f.lead, "running"); return {}; };
  assert.deepEqual(await f.operations.command(teamId, (await f.read()).revision, "close"), error("invalid-state"));
  const team = await f.read();
  assert.deepEqual([team.status, team.leader!.status, completionActivity(team)], ["completion-pending", "running", "running"]);
  // At rest: every session is looked at again after the last history was read.
  await stuck(f, "dev", "m", "SECOND");
  f.historyOf(f.dev.agentId).state.fault = null;
  f.setStatus(f.lead, "idle");
  f.observed.length = 0;
  assert.equal(saved(await f.operations.command(teamId, team.revision + 1, "close")).status, "closing");
  const last = f.observed.findLastIndex(({ read }) => read);
  assert.ok(last >= 0);
  assert.deepEqual(new Set(f.observed.slice(last + 1).map(({ agentId }) => agentId)), new Set([f.lead.agentId, f.dev.agentId]));
});

test("a confirmation from before does not release the same message sent again since", async t => {
  logged(t);
  const f = await fixture(t, { reads: true });
  const mark = await stuck(f, "lead", "r", "REPORT");
  const { revision } = saved(await f.operations.refreshTeam(teamId));
  saved(await f.release(f.lead.sessionId, mark, revision));
  f.during(() => { throw new Error("Connection closed"); });
  assert.deepEqual(await f.report("REPORT", "r"), error("sdk-failed"));
  assert.equal(saved(await f.operations.refreshTeam(teamId)).leader!.status, "idle");
  assert.deepEqual((await state(f, "lead"))[1], mark, "the same ID and text, yet another attempt");
  const second = await f.release(f.lead.sessionId, mark, revision);
  assert.equal(second.status, "conflict");
  assert.deepEqual((await state(f, "lead"))[1], mark);
});

test("a session recorded as missing that is back keeps its message in the way of archiving", async t => {
  const f = await fixture(t, { reads: true });
  await stuck(f, "dev", "w", "WORK");
  await f.store.mutate(teamId, null, team => ({ ...team, members: team.members.map(member => ({ ...member, status: "missing" as const })) }));
  assert.equal((await archivePlan(f)).blockedReason, "busy");
  f.agents.delete(f.dev.agentId);
  assert.equal((await archivePlan(f)).blockedReason, null);
});

test("a message that got a guide on its way is not taken for another one", async t => {
  const lines = logged(t);
  const f = await fixture(t, { reads: true, remote: true });
  const prompt = formatTeamLaunchPrompt(["Rules."], ["Do this."]);
  saved(await say(f, "dev", prompt, "m"));
  assert.match(f.delivered[0].text, /GUIDE$/);
  await f.finish(f.dev, "m");
  const mark = await stuck(f, "dev", "m", prompt);
  saved(await f.operations.refreshTeam(teamId));
  assert.deepEqual(await state(f, "dev"), ["idle", mark]);
  assert.deepEqual(lines, []);
});

test("a member whose message is unconfirmed keeps its slot, and may still retry that message itself", async t => {
  logged(t);
  const f = await fixture(t, { reads: true, limits: { concurrentMembers: 1 } });
  f.during(() => { throw new Error("Connection closed"); });
  assert.deepEqual(await say(f, "dev", "WORK", "w"), error("sdk-failed"));
  f.during(null);
  let team = saved(await f.operations.requestMember(f.lead, { requestId: "dev-2", roleId: "developer", task: "More", placement: { kind: "inherit" } }));
  assert.deepEqual([team.members[0].status, team.members[0].pendingMessage?.id, team.members[1].status], ["idle", "w", "queued"]);
  assert.equal(saved(await f.operations.refreshTeam(teamId)).members[1].status, "queued");
  saved(await say(f, "dev", "WORK", "w"));
  assert.equal(f.delivered.length, 1);
  await f.finish(f.dev, "w");
  // Released by the user instead, the slot goes to the member that waits.
  const g = await fixture(t, { reads: true, limits: { concurrentMembers: 1 } });
  const mark = await stuck(g, "dev", "w", "WORK");
  team = saved(await g.operations.requestMember(g.lead, { requestId: "dev-2", roleId: "developer", task: "More", placement: { kind: "inherit" } }));
  assert.equal(team.members[1].status, "queued");
  team = saved(await g.release("dev", mark));
  assert.notEqual(team.members[1].status, "queued");
});

test("a mark on a session that is gone takes no slot and blocks neither archive nor approval", async t => {
  const f = await fixture(t, { reads: true });
  const pendingMessage = await stuck(f, "dev", "w", "WORK");
  const member = (await f.read()).members[0];
  for (const status of ["archived", "removed", "cancelled"] as const) assert.equal(model.countsTowardConcurrentLimit({ ...member, status }), false, status);
  for (const status of ["idle", "failed"] as const) {
    assert.equal(model.countsTowardConcurrentLimit({ ...member, status }), true, status);
    assert.equal(model.countsTowardConcurrentLimit({ ...member, status, pendingMessage: null }), false, status);
  }
  // A missing member keeps a slot with or without a message, as before.
  assert.equal(model.countsTowardConcurrentLimit({ ...member, status: "missing", pendingMessage: null }), true);
  f.agents.delete(f.dev.agentId);
  await reportDone(f);
  const team = saved(await f.operations.refreshTeam(teamId));
  assert.deepEqual([team.members[0].status, team.members[0].pendingMessage], ["missing", pendingMessage]);
  assert.equal(completionActivity(team), null);
  assert.equal((await archivePlan(f)).blockedReason, null);
  assert.equal(saved(await f.operations.command(teamId, team.revision, "close")).status, "closing");
});

test("a lead that is gone, or whose message its history settles, can be replaced", async t => {
  logged(t);
  const gone = await fixture(t, { reads: true });
  await stuck(gone, "lead", "m", "SECOND");
  gone.agents.delete(gone.lead.agentId);
  assert.notEqual(saved(await gone.operations.command(teamId, (await gone.read()).revision, "replace-leader")).leader!.id, gone.lead.sessionId);
  const f = await fixture(t, { reads: true });
  saved(await f.report("FIRST", "m"));
  await f.finish(f.lead, "m");
  await stuck(f, "lead", "m", "SECOND");
  assert.notEqual(saved(await f.operations.command(teamId, (await f.read()).revision, "replace-leader")).leader!.id, f.lead.sessionId);
  // One that nothing settles: pausing and replacing stay refused until the user releases it, also while paused.
  const g = await fixture(t, { reads: true });
  const mark = await stuck(g, "lead", "lost", "LOST");
  assert.deepEqual(await g.operations.command(teamId, (await g.read()).revision, "pause"), error("cli-failed"));
  assert.deepEqual(await g.operations.command(teamId, (await g.read()).revision, "replace-leader"), error("cli-failed"));
  const released = saved(await g.release(g.lead.sessionId, mark));
  assert.equal(released.status, "paused");
  assert.notEqual(saved(await g.operations.command(teamId, released.revision, "replace-leader")).leader!.id, g.lead.sessionId);
});

test("a failed single member that may still get a message keeps its role", async t => {
  const f = await fixture(t, { reads: true, staffing: "single" });
  const mark = await stuck(f, "dev", "w", "WORK");
  f.setStatus(f.dev, "error");
  const team = saved(await f.operations.refreshTeam(teamId));
  assert.equal(team.members[0].status, "failed");
  assert.equal(model.liveSingleRoleMember(team, "developer")?.id, "dev");
  assert.equal(model.liveSingleRoleMember(saved(await f.release("dev", mark)), "developer"), undefined);
});

test("the sender learns that an earlier message is in the way and what to do, also as text", async t => {
  logged(t);
  for (const acknowledged of [false, true]) {
    const f = await fixture(t);
    await stuck(f, "lead", "earlier", "EARLIER", acknowledged);
    const hooks = new Map<string, (payload: never, context: never) => Promise<unknown>>();
    const resolve = async () => ({ store: f.store, operations: f.operations });
    registerTeamAgentTools({ addHook(name: string, handler: never) { hooks.set(name, handler); return () => {}; } } as never, resolve as never);
    const { id: agentId, ...agent } = f.context(f.dev);
    const opened = await hooks.get("agent.open.before")!({ request: { agentId, ...agent, purpose: "interactive", tools: [] } } as never, {} as never) as { tools: { name: string; execute(input: unknown, context: unknown): Promise<{ isError?: boolean; structuredContent: unknown }> }[] };
    const input = { sessionId: f.lead.sessionId, message: "NEXT", messageId: "next" };
    const answer = await opened.tools.find(tool => tool.name === "team_message")!.execute(input, { agent: f.context(f.dev), signal: new AbortController().signal });
    const g = await fixture(t, { remote: true });
    await stuck(g, "lead", "earlier", "EARLIER", acknowledged);
    const text = await remoteSessionChanged(g.context(g.dev) as never, g.paseo as never, (async () => ({ store: g.store, operations: g.operations })) as never, null,
      `<atrium-team-call>${JSON.stringify({ tool: "team_message", input: { ...input, sessionId: g.lead.sessionId } })}</atrium-team-call>`, new AbortController().signal);
    for (const said of [JSON.stringify(answer.structuredContent), text!]) {
      assert.match(said, /message-unconfirmed.*this one was not delivered.*same messageId and the same text/s);
      // The user can release only a message Paseo never confirmed.
      assert.equal(/team screen/.test(said), !acknowledged);
    }
  }
  // The same ID with another text while the first is unsettled: a new ID is what helps.
  const f = await fixture(t);
  await stuck(f, "lead", "earlier", "EARLIER");
  assert.deepEqual(await f.report("ANOTHER", "earlier"), used);
});

// What the history proves (server/team/turn-message.ts), on its own.
let agents = 0;
function look(text = "TEXT", id = "m") {
  const agentId = "history-" + ++agents;
  const h = history(agentId);
  const asked: string[] = [];
  let now = Date.now();
  const paseo = { agents: { ref: (ref: string) => { asked.push(ref); return { timeline: { refetch: (options: never) => h.refetch(options) } }; } } };
  return { h, wait: (ms: number) => { now += ms; }, find: () => turnMessage.findTeamMessage(paseo as never, agentId, { id, digest: digest(text) }, () => now) };
}

test("history: the same text arrived once the session answered in the turn that took it", async () => {
  for (const from of ["fromAgent", "fromUser"] as const) {
    const { h, find } = look();
    h[from]("m", "TEXT");
    assert.equal(await find(), null, "its turn may be about to start");
    // None of these is an answer, also when it carries the turn.
    h.fromAgent("another", "MORE", { turnId: turnOf("m") });
    h.notice(turnOf("m"));
    h.add({ type: "provider_switch", fromProvider: "a", toProvider: "b", context: {} }, { turnId: turnOf("m") });
    h.add({ type: "plugin", id: "x", pluginId: "x", kind: "x", version: 1, data: {} }, { turnId: turnOf("m") });
    h.add({ type: "tool_call", callId: "paseo-system:x", name: "heartbeat", detail: { type: "plain_text", text: "x" } }, { turnId: turnOf("m") });
    h.add({ type: "assistant_message", text: "[System Error] It failed" }, { turnId: turnOf("m") });
    h.systemError("It failed");
    h.output(turnOf("another"));
    h.output();
    assert.equal(await find(), null, from);
    h.output(turnOf("m"));
    assert.equal(await find(), "delivered", from);
    // Read in one go as well.
    const once = look();
    once.h[from]("m", "TEXT");
    once.h.add({ type: "tool_call", callId: "call-1", name: "Bash", detail: { type: "unknown" } }, { turnId: turnOf("m") });
    once.h.notice();
    assert.equal(await once.find(), "delivered", from);
  }
});

test("history: a message without a turn never counts as delivered and is not read again", async () => {
  const { h, find } = look();
  for (let i = 0; i < 450; i++) h.output("before");
  h.refusedStart("m", "TEXT");
  assert.equal(await find(), null);
  for (let i = 0; i < 250; i++) h.output("later");
  const { length } = h.reads;
  assert.equal(await find(), null);
  assert.equal(h.reads.length, length + 2, "only what is new");
  assert.equal(await find(), null);
  assert.equal(h.reads.length, length + 3);
});

test("history: only another session's message with another text proves a refusal", async () => {
  const other = look();
  other.h.fromAgent("m", "OTHER");
  assert.equal(await other.find(), "refused");
  // A user's row may carry what Atrium or Paseo added to it.
  const user = look();
  user.h.fromUser("m", "TEXT\n\nA note that was added");
  user.h.output(turnOf("m"));
  assert.equal(await user.find(), null);
  const trimmed = look();
  trimmed.h.fromUser("m", "  TEXT\n");
  trimmed.h.output(turnOf("m"));
  assert.equal(await trimmed.find(), "delivered");
  const notice = look();
  notice.h.add({ type: "tool_call", callId: "paseo-agent-message:m", name: "agent_finished", detail: { type: "plain_text", text: "OTHER" } });
  assert.equal(await notice.find(), null);
  // So may a launch prompt from a session, on either kind of host, and Paseo cuts a long text.
  const prompt = formatTeamLaunchPrompt(["Rules."], ["Do this."]);
  for (const [sent, recorded] of [[prompt, prompt + "\n\nGUIDE"], [prompt, withLaunchNote(prompt, "Temporary files: here.")], ["x".repeat(40_000), "x".repeat(32_000) + "…[truncated 7.8 KB]"]]) {
    const changed = look(sent);
    changed.h.fromAgent("m", recorded);
    changed.h.output(turnOf("m"));
    assert.equal(await changed.find(), null, recorded.slice(-30));
  }
});

for (const from of ["fromAgent", "fromUser"] as const) test(`history: a text equal to what Paseo left of a longer one is not that message: ${from}`, async () => {
  // Copied from the history and sent under the same ID: Paseo compares it with the whole text and refuses it.
  const cut = "x".repeat(1_000) + "…[truncated 56.1 KB]";
  const { h, find } = look(cut);
  h[from]("m", cut);
  h.output(turnOf("m"));
  assert.equal(await find(), null);
});

test("history: a missing ID, an old row and a broken read prove nothing", async () => {
  const absent = look();
  absent.h.fromAgent("another", "TEXT");
  absent.h.output(turnOf("another"));
  assert.equal(await absent.find(), null);
  for (const text of ["TEXT", "OTHER"]) {
    const old = look();
    old.h.fromAgent("m", text, { timestamp: ago(13 * DAY + 60_000) });
    old.h.output(turnOf("m"));
    assert.equal(await old.find(), null, "Paseo may have forgotten the ID since");
    const recent = look();
    recent.h.fromAgent("m", text, { timestamp: ago(12 * DAY) });
    recent.h.output(turnOf("m"));
    assert.notEqual(await recent.find(), null);
  }
  const late = look();
  late.h.fromAgent("m", "TEXT");
  assert.equal(await late.find(), null);
  late.h.output(turnOf("m"));
  late.wait(14 * DAY);
  assert.equal(await late.find(), null, "the row found earlier is too old by now");
  for (const fault of [{ gap: true }, { staleCursor: true }, { error: "broken" }, { agentId: "foreign" }]) {
    const { h, find } = look();
    h.fromAgent("m", "OTHER");
    h.state.fault = () => fault;
    assert.equal(await find(), null, JSON.stringify(fault));
  }
});

test("history: a long one is read once, and only what is new after that", async () => {
  const { h, find } = look();
  for (let i = 0; i < 1_000; i++) h.output();
  assert.equal(await find(), null);
  assert.equal(h.reads.length, 5);
  assert.equal(await find(), null);
  assert.equal(h.reads.length, 6);
  h.fromAgent("m", "OTHER");
  for (let i = 0; i < 250; i++) h.output();
  assert.equal(await find(), "refused");
  assert.equal(h.reads.length, 8);
  // The answer may come many pages after the message, over several looks.
  const slow = look();
  slow.h.fromAgent("m", "TEXT");
  assert.equal(await slow.find(), null);
  for (let i = 0; i < 300; i++) slow.h.notice();
  assert.equal(await slow.find(), null);
  slow.h.output(turnOf("m"));
  assert.equal(await slow.find(), "delivered");
  assert.equal(slow.h.reads.length, 4);
  // Rewritten history: what was read before says nothing about it.
  const again = look();
  for (let i = 0; i < 300; i++) again.h.output();
  await again.find();
  again.h.rows.length = 0;
  again.h.state.epoch = "rewritten";
  again.h.fromAgent("m", "OTHER");
  again.h.output();
  assert.equal(await again.find(), "refused");
  // At most 50 pages, once.
  const endless = look();
  endless.h.fromAgent("m", "OTHER");
  for (let i = 0; i < 10_100; i++) endless.h.output();
  assert.equal(await endless.find(), null);
  assert.equal(await endless.find(), null);
  assert.equal(endless.h.reads.length, 51);
});

test("history: a read that fails or hangs is not repeated for a minute and holds nothing for long", async t => {
  const failing = look();
  failing.h.fromAgent("m", "OTHER");
  failing.h.state.fault = () => { throw new Error("Connection closed"); };
  assert.equal(await failing.find(), null);
  failing.h.state.fault = null;
  assert.equal(await failing.find(), null);
  assert.equal(failing.h.reads.length, 1);
  failing.wait(60_000);
  assert.equal(await failing.find(), "refused");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const hanging = look();
  hanging.h.state.fault = () => new Promise(() => {});
  const found = hanging.find();
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(5_000);
  assert.equal(await found, null);
  assert.equal(await hanging.find(), null);
  assert.equal(hanging.h.reads.length, 1);
});

test("the user's release does not wait for a history that cannot be read", async t => {
  const f = await fixture(t, { reads: true });
  const mark = await stuck(f, "lead", "lost", "LOST");
  f.historyOf(f.lead.agentId).state.fault = () => { throw new Error("Connection closed"); };
  assert.deepEqual([saved(await f.operations.refreshTeam(teamId)).leader!.status, (await f.read()).leader!.pendingMessage], ["idle", mark]);
  const { length } = f.historyOf(f.lead.agentId).reads;
  assert.equal(saved(await f.release(f.lead.sessionId, mark)).leader!.pendingMessage, null);
  assert.equal(f.historyOf(f.lead.agentId).reads.length, length);
});
