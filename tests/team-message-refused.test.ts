// A message Paseo refuses because its ID was used for another one must not leave its recipient
// marked as "sending". The daemon here answers as Paseo 0.22.4 does (helpers/team-messages.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { registerTeamAgentTools, remoteSessionChanged } from "../server/team/tools.ts";
import { CONFLICT, fixture, saved, teamId, used } from "./helpers/team-messages.ts";

for (const remote of [false, true]) test(`a refused message frees its recipient and the next one arrives${remote ? ", on a host without Atrium" : ""}`, async t => {
  const f = await fixture(t, { remote });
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
  assert.deepEqual(await f.report("REPORT THREE", "report-3"), { status: "error", code: "message-unconfirmed" });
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
  const g = await fixture(t, { remote: true });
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
  assert.deepEqual(await f.report("REPORT TWO", "report-2"), { status: "error", code: "message-unconfirmed" });
  assert.deepEqual(await f.operations.sessionCommand(teamId, f.lead.sessionId, "stop"), { status: "error", code: "cli-failed" }, "not while it is idle: a message could still be on its way");
  f.setStatus(f.lead, "running");
  assert.equal(saved(await f.operations.sessionCommand(teamId, f.lead.sessionId, "stop")).leader!.pendingMessage ?? null, null);
  saved(await f.report("REPORT TWO", "report-2"));
});
