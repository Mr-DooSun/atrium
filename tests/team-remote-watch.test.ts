import { test } from "node:test";
import assert from "node:assert/strict";
import { createRemoteTeamWatcher, watchedAgents } from "../server/team/remote-watch.ts";
import { CALL_RESULTS_PREFIX } from "../server/team/remote-protocol.ts";

type Agent = { id: string; status: string; activeTurn: unknown; pendingPermissions: unknown[]; archivedAt: string | null; workspaceId: string; metadata: object };

function fakeHost() {
  const agents = new Map<string, Agent>();
  const turns = new Map<string, { turnId: string; reply: string }>();
  const sent: { id: string; text: string; options: { messageId: string; activeTurnBehavior: string } }[] = [];
  const paseo = { agents: { ref: (id: string) => ({
    refresh: async () => agents.has(id) ? { agent: agents.get(id) } : null,
    timeline: { refetch: async () => {
      const turn = turns.get(id);
      return { agentId: id, entries: turn ? [
        { turnId: turn.turnId, item: { type: "user_message", text: "go" } },
        { turnId: turn.turnId, item: { type: "assistant_message", text: turn.reply } },
      ] : [] };
    } },
    send: async (text: string, options: never) => { sent.push({ id, text, options }); },
  }) } };
  return { agents, turns, sent, paseo };
}

const team = (status: string, agentIds: string[]) => ({
  status, planner: null, leader: { agentId: agentIds[0], status: "running" },
  members: agentIds.slice(1).map(agentId => ({ agentId, status: "idle" })),
}) as never;

test("only live teams' sessions with an agent are watched", () => {
  assert.deepEqual(watchedAgents(team("active", ["a", "b"])), ["a", "b"]);
  assert.deepEqual(watchedAgents(team("closed", ["a"])), []);
  assert.deepEqual(watchedAgents({ status: "draft", planner: null, leader: null, members: [] } as never), []);
  assert.deepEqual(watchedAgents({ status: "draft", planner: { agentId: "p", status: "running" }, leader: null, members: [] } as never), ["p"]);
});

test("a finished turn is handled once, its results go back as a queued message", async () => {
  const host = fakeHost();
  const calls: [string, string | null, string | null][] = [];
  const watcher = createRemoteTeamWatcher({
    teams: async () => [team("active", ["lead"])],
    paseo: async () => host.paseo as never,
    changed: async (_host, agent, turnId, reply) => { calls.push([agent.id, turnId, reply]); return turnId ? "results" : null; },
  });
  host.agents.set("lead", { id: "lead", status: "running", activeTurn: { turnId: "t1" }, pendingPermissions: [], archivedAt: null, workspaceId: "w", metadata: {} });
  await watcher.tick("B");
  assert.deepEqual(calls, [["lead", null, null]]);

  host.agents.set("lead", { ...host.agents.get("lead")!, status: "idle", activeTurn: null });
  host.turns.set("lead", { turnId: "t1", reply: "done" });
  await watcher.tick("B");
  assert.deepEqual(calls.at(-1), ["lead", "t1", "done"]);
  assert.equal(host.sent.length, 1);
  assert.equal(host.sent[0].text, "results");
  assert.equal(host.sent[0].options.activeTurnBehavior, "queue");
  assert.ok(host.sent[0].options.messageId.startsWith(CALL_RESULTS_PREFIX));

  // Same turn, same state: nothing again.
  await watcher.tick("B");
  assert.equal(calls.length, 2);
  assert.equal(host.sent.length, 1);
  watcher.stop();
});

test("a session that cannot be read does not stop the others", async () => {
  const host = fakeHost();
  const seen: string[] = [];
  const paseo = { agents: { ref: (id: string) => id === "bad"
    ? { refresh: async () => { throw new Error("offline"); } }
    : host.paseo.agents.ref(id) } };
  host.agents.set("good", { id: "good", status: "running", activeTurn: {}, pendingPermissions: [], archivedAt: null, workspaceId: "w", metadata: {} });
  const watcher = createRemoteTeamWatcher({
    teams: async () => [team("active", ["bad", "good"])],
    paseo: async () => paseo as never,
    changed: async (_host, agent) => { seen.push(agent.id); return null; },
  });
  await watcher.tick("B");
  assert.deepEqual(seen, ["good"]);
  watcher.stop();
});

test("every finished turn since the last handled one runs, oldest first; a failed send is retried", async () => {
  const pages = new Map<string, { turnId: string; reply: string }[]>();
  const sent: string[] = [];
  let failSend = true;
  const agent = { id: "lead", status: "idle", activeTurn: null, pendingPermissions: [], archivedAt: null, workspaceId: "w", metadata: {} };
  const page = (turns: { turnId: string; reply: string }[], index: number) => ({
    agentId: "lead", hasOlder: index > 0, startCursor: index > 0 ? String(index) : null,
    entries: [{ turnId: turns[index].turnId, item: { type: "assistant_message", text: turns[index].reply } }],
  });
  const paseo = { agents: { ref: () => ({
    refresh: async () => ({ agent }),
    timeline: { refetch: async (options: { direction: string; cursor?: string }) => {
      const turns = pages.get("lead")!;
      return page(turns, options.direction === "tail" ? turns.length - 1 : Number(options.cursor) - 1);
    } },
    send: async (text: string) => { if (failSend) throw new Error("offline"); sent.push(text); },
  }) } };
  const ran: string[] = [];
  const watcher = createRemoteTeamWatcher({
    teams: async () => [team("active", ["lead"])],
    paseo: async () => paseo as never,
    changed: async (_host, _agent, turnId) => { if (turnId) ran.push(turnId); return turnId ? "results " + turnId : null; },
  });
  pages.set("lead", [{ turnId: "t1", reply: "" }]);
  await watcher.tick("B");
  assert.deepEqual(ran, ["t1"]);
  assert.deepEqual(sent, []);
  // The send failed, so t1 is not marked: it runs again, and now its results go out.
  failSend = false;
  await watcher.tick("B");
  assert.deepEqual(ran, ["t1", "t1"]);
  assert.deepEqual(sent, ["results t1"]);
  // Two turns finished between polls: both run, in order.
  pages.set("lead", [{ turnId: "t1", reply: "" }, { turnId: "t2", reply: "" }, { turnId: "t3", reply: "" }]);
  await watcher.tick("B");
  assert.deepEqual(ran.slice(2), ["t2", "t3"]);
  assert.deepEqual(sent.slice(1), ["results t2", "results t3"]);
  watcher.stop();
});
