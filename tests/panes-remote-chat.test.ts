// Chat panes for another host's agent read and send through getPaseoClient(hostId), not the plugin's
// own-host RPCs (client/panes/remote-chat.ts).
import "./helpers/isolated-home.ts";
import assert from "node:assert/strict";
import { beforeEach, describe, mock, test } from "node:test";
import * as chatRpc from "../shared/chat/rpc.ts";
import { toChatItem } from "../shared/chat/convert.ts";
import * as timeline from "../client/panes/timeline.ts";
import * as remoteChat from "../client/panes/remote-chat.ts";
import { createReact, findAll, loadClient, plain, typeName } from "./helpers/client-sandbox.ts";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const { observeRemoteTimeline, readPage, remoteOlder, remoteSend } = remoteChat;
const flush = async () => { for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve)); };

const entry = (seq: number, text: string, type = "assistant_message") => ({
  provider: "claude", item: { type, text }, timestamp: `t${seq}`, seqStart: seq, seqEnd: seq, sourceSeqRanges: [], collapsed: [],
});
const page = (entries: unknown[], extra: Record<string, unknown> = {}) => ({
  epoch: "e1", reset: false, staleCursor: false, hasOlder: false, window: { minSeq: 0, maxSeq: 10, nextSeq: 11 }, entries, error: null, ...extra,
});

/** A fake host API: one agent's timeline whose subscription the test drives. */
function fakeApi() {
  const state = {
    handlers: [] as ((update: unknown) => void)[],
    stops: 0,
    refetches: [] as Any[],
    answer: async (_options: Any): Promise<unknown> => page([entry(9, "nine"), entry(10, "ten")]),
    ready: Promise.resolve() as Promise<void>,
    refs: [] as string[],
  };
  const api = {
    agents: {
      ref(id: string) {
        state.refs.push(id);
        return {
          timeline: {
            subscribe(handler: (update: unknown) => void) {
              state.handlers.push(handler);
              const stop = Object.assign(() => { state.stops++; }, { ready: state.ready });
              return stop;
            },
            refetch(options: Any) { state.refetches.push(options); return state.answer(options); },
          },
        };
      },
    },
  };
  const live = (update: unknown) => state.handlers[state.handlers.length - 1](update);
  return { api: api as Any, state, live };
}

describe("readPage: another daemon's page, checked", () => {
  test("rows are toChatItem's, ascending, the last `limit`, with hasMore", () => {
    const out = readPage(page([entry(3, "c"), entry(1, "a"), entry(2, "b")]), 2);
    assert.deepEqual(out.items, [toChatItem(entry(2, "b")), toChatItem(entry(3, "c"))]);
    assert.equal(out.hasMore, true);
    assert.equal(out.epoch, "e1");
    assert.equal(out.nextSeq, 11);
  });
  test("an error field, a missing epoch or no page is a failure, not an empty chat", () => {
    assert.throws(() => readPage(page([], { error: "boom" }), 10), /boom/);
    assert.throws(() => readPage(page([], { epoch: undefined }), 10));
    assert.throws(() => readPage(null, 10));
  });
  test("entries without a numeric seq are skipped; missing entries read as none", () => {
    const out = readPage(page([entry(1, "a"), { item: { type: "user_message", text: "x" } }, null]), 10);
    assert.deepEqual(out.items.map((i) => i.text), ["a"]);
    assert.deepEqual(readPage(page([], { entries: undefined }), 10).items, []);
  });
});

describe("observeRemoteTimeline", () => {
  let events: Any[];
  beforeEach(() => { events = []; });

  test("snapshot after the subscription is ready, then live appends in the same epoch", async () => {
    const { api, state, live } = fakeApi();
    const stop = observeRemoteTimeline(() => api, "a1", 100, (event) => events.push(event));
    await flush();
    assert.deepEqual(state.refetches, [{ direction: "tail", limit: 100, projection: "projected" }]);
    assert.deepEqual(plain(events), [{ type: "snapshot", agentId: "a1", epoch: "e1", items: plain([toChatItem(entry(9, "nine")), toChatItem(entry(10, "ten"))]), hasMore: false }]);
    live({ agentId: "a1", event: { type: "timeline", item: { type: "user_message", text: "hi" } }, timestamp: "t11", seq: 11, epoch: "e1" });
    assert.deepEqual(plain(events[1]), { type: "append", agentId: "a1", epoch: "e1", items: [plain(toChatItem({ item: { type: "user_message", text: "hi" }, seqStart: 11, timestamp: "t11" }))] });
    // Other stream events (turn started, status, ...) are not rows.
    live({ agentId: "a1", event: { type: "turn_started" }, timestamp: "t" });
    assert.equal(events.length, 2);
    stop();
  });

  test("live rows during the snapshot read are replayed only past its nextSeq (no duplicates)", async () => {
    let release!: () => void;
    const fake = fakeApi();
    fake.state.answer = () => new Promise((resolve) => { release = () => resolve(page([entry(9, "nine")], { window: { minSeq: 0, maxSeq: 10, nextSeq: 11 } })); });
    observeRemoteTimeline(() => fake.api, "a1", 100, (event) => events.push(event));
    await flush();
    fake.live({ agentId: "a1", event: { type: "timeline", item: { type: "assistant_message", text: "old" } }, timestamp: "t", seq: 10, epoch: "e1" });
    fake.live({ agentId: "a1", event: { type: "timeline", item: { type: "assistant_message", text: "new" } }, timestamp: "t", seq: 11, epoch: "e1" });
    release();
    await flush();
    assert.deepEqual(events.map((e) => e.type), ["snapshot", "append"]);
    assert.deepEqual(events[1].items.map((i: Any) => i.text), ["new"]);
  });

  test("a replacement or restored subscription reads a fresh snapshot", async () => {
    const { api, state, live } = fakeApi();
    observeRemoteTimeline(() => api, "a1", 100, (event) => events.push(event));
    await flush();
    state.answer = async () => page([entry(1, "fresh")], { epoch: "e2" });
    live({ agentId: "a1", event: { type: "replacement", epoch: "e2" } });
    await flush();
    assert.equal(events.at(-1).type, "snapshot");
    assert.equal(events.at(-1).epoch, "e2");
    live({ agentId: "a1", subscriptionId: "s", event: { type: "subscription_restored" } });
    await flush();
    assert.equal(state.refetches.length, 3);
  });

  test("a failed read reports one error and retries by itself; stop releases and silences it", async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      const { api, state } = fakeApi();
      state.answer = async () => { throw new Error("offline"); };
      const stop = observeRemoteTimeline(() => api, "a1", 100, (event) => events.push(event));
      await flush();
      assert.deepEqual(plain(events), [{ type: "error", agentId: "a1", message: "offline" }]);
      mock.timers.tick(1000);
      await flush();
      assert.equal(state.refetches.length, 2);
      assert.equal(events.length, 1, "one error per failure run");
      state.answer = async () => page([entry(1, "back")]);
      mock.timers.tick(2000);
      await flush();
      assert.equal(events.at(-1).type, "snapshot");
      stop();
      assert.equal(state.stops, 1);
      mock.timers.tick(60_000);
      await flush();
      assert.equal(state.refetches.length, 3, "nothing after stop");
    } finally {
      mock.timers.reset();
    }
  });

  test("a host the app can't reach (getPaseoClient throws) is an error, not a crash", async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      const stop = observeRemoteTimeline(() => { throw new Error("unknown host"); }, "a1", 100, (event) => events.push(event));
      assert.deepEqual(plain(events), [{ type: "error", agentId: "a1", message: "unknown host" }]);
      stop();
    } finally {
      mock.timers.reset();
    }
  });

  test("a subscription error event releases the observation and nothing is emitted after stop", async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      const { api, state, live } = fakeApi();
      const stop = observeRemoteTimeline(() => api, "a1", 100, (event) => events.push(event));
      await flush();
      live({ agentId: "a1", event: { type: "error", error: "gone" } });
      assert.equal(state.stops, 1);
      assert.equal(events.at(-1).type, "error");
      stop();
      mock.timers.tick(60_000);
      await flush();
      assert.equal(state.handlers.length, 1, "no resubscribe after stop");
    } finally {
      mock.timers.reset();
    }
  });
});

describe("remoteOlder", () => {
  test("pages back from the cursor pinned to the snapshot's epoch, keeping rows before beforeSeq", async () => {
    const { api, state } = fakeApi();
    state.answer = async () => page([entry(4, "d"), entry(5, "e"), entry(6, "f")], { hasOlder: true });
    const out = await remoteOlder(api, { agentId: "a1", beforeSeq: 6, limit: 100, epoch: "e1" });
    assert.deepEqual(state.refetches, [{ direction: "before", cursor: { epoch: "e1", seq: 6 }, limit: 100, projection: "projected" }]);
    assert.deepEqual(out.items.map((i) => i.text), ["d", "e"]);
    assert.equal(out.hasMore, true);
  });
  test("a changed epoch, stale cursor or reset is an error (the pane keeps its rows)", async () => {
    for (const extra of [{ epoch: "e2" }, { staleCursor: true }, { reset: true }]) {
      const { api, state } = fakeApi();
      state.answer = async () => page([entry(1, "a")], extra);
      await assert.rejects(remoteOlder(api, { agentId: "a1", beforeSeq: 5, limit: 10, epoch: "e1" }), JSON.stringify(extra));
    }
  });
  test("without an epoch it reads the current one first", async () => {
    const { api, state } = fakeApi();
    state.answer = async () => page([entry(1, "a")]);
    await remoteOlder(api, { agentId: "a1", beforeSeq: 50, limit: 10 });
    assert.deepEqual(state.refetches.map((r) => r.direction), ["tail", "before"]);
    assert.deepEqual(state.refetches[1].cursor, { epoch: "e1", seq: 11 });
  });
});

describe("remoteSend: chat.send's checks, against the agent's host", () => {
  function sendApi(over: { agent?: () => Promise<unknown>; workspace?: () => Promise<unknown>; projects?: () => Promise<unknown>; send?: () => Promise<void> } = {}) {
    const sent: unknown[] = [];
    const api = {
      agents: {
        ref: () => ({
          refresh: over.agent ?? (async () => ({ agent: { id: "a1", workspaceId: "w1", archivedAt: null }, project: null })),
          send: async (text: string, options: unknown) => { sent.push([text, options]); await over.send?.(); },
        }),
      },
      workspaces: { ref: () => ({ refresh: over.workspace ?? (async () => ({ id: "w1", projectId: "p1" })) }) },
      projects: { list: over.projects ?? (async () => ({ projects: [{ projectId: "p1" }] })) },
    };
    return { api: api as Any, sent };
  }

  test("ok: plain text, steered, never interrupting", async () => {
    const { api, sent } = sendApi();
    assert.deepEqual(await remoteSend(api, "a1", "hello"), { ok: true });
    assert.deepEqual(sent, [["hello", { activeTurnBehavior: "steer" }]]);
  });
  const cases: [string, Parameters<typeof sendApi>[0], string][] = [
    ["agent_missing", { agent: async () => null }, "agent_missing"],
    ["archived", { agent: async () => ({ agent: { workspaceId: "w1", archivedAt: "2026-01-01" } }) }, "archived"],
    ["no workspace id", { agent: async () => ({ agent: { workspaceId: null } }) }, "workspace_missing"],
    ["workspace gone", { workspace: async () => null }, "workspace_missing"],
    ["project gone", { projects: async () => ({ projects: [{ projectId: "other" }] }) }, "project_missing"],
  ];
  for (const [name, over, reason] of cases) {
    test(`${name}: agent_unavailable (${reason}) and nothing is sent`, async () => {
      const { api, sent } = sendApi(over);
      const answer = await remoteSend(api, "a1", "x");
      assert.equal(answer.ok, false);
      assert.deepEqual(answer.ok ? null : { code: answer.error.code, reason: (answer.error as Any).reason }, { code: "agent_unavailable", reason });
      assert.deepEqual(sent, []);
    });
  }
  test("a failed or unknown-shaped read fails closed (validation_failed) and never sends", async () => {
    for (const over of [
      { agent: async () => { throw new Error("offline"); } },
      { agent: async () => ({ unexpected: true }) },
      { projects: async () => ({ entries: [] }) },
    ]) {
      const { api, sent } = sendApi(over);
      const answer = await remoteSend(api, "a1", "x");
      assert.equal(!answer.ok && answer.error.code, "validation_failed");
      assert.deepEqual(sent, []);
    }
  });
  test("a send that throws is send_failed", async () => {
    const { api } = sendApi({ send: async () => { throw new Error("x"); } });
    const answer = await remoteSend(api, "a1", "x");
    assert.equal(!answer.ok && answer.error.code, "send_failed");
  });
});

describe("pane wiring for another host", () => {
  function load(react: unknown, clients: string[], api: unknown, rpcCalls: string[]) {
    return loadClient<Any>("client/panes/pane.tsx", ["Composer", "PaneBody"], {
      react,
      globals: { console: { warn() {}, error() {}, log() {} } },
      modules: {
        "@getpaseo/plugin/client": {
          getPaseoClient: (hostId: string) => { clients.push(hostId); return api; },
          useRpc: (rpc: { name: string }) => (input: unknown) => { rpcCalls.push(rpc.name); void input; return Promise.resolve({ ok: true }); },
          useSubscription: (contract: { name: string }) => { rpcCalls.push(`subscribe:${contract.name}`); return { status: "live" }; },
          useAgent: () => false,
          useHosts: () => [],
          useTranslation: () => ({ t: (key: string) => key }),
        },
        "@getpaseo/plugin/client/ui": { TextInput: "TextInput", Icon: "Icon", FlatList: "FlatList", useToast: () => ({ error() {} }) },
        "../../shared/chat/rpc": chatRpc,
        "./timeline": timeline,
        "./remote-chat": remoteChat,
      },
    });
  }

  test("the composer sends through the agent's host, not chat.send", async () => {
    const { react, mount } = createReact();
    const clients: string[] = [];
    const rpcCalls: string[] = [];
    const sent: unknown[] = [];
    const api = {
      agents: { ref: () => ({ refresh: async () => ({ agent: { workspaceId: "w1" } }), send: async (text: string) => { sent.push(text); } }) },
      workspaces: { ref: () => ({ refresh: async () => ({ projectId: "p1" }) }) },
      projects: { list: async () => ({ projects: [{ projectId: "p1" }] }) },
    };
    const mod = load(react, clients, api, rpcCalls);
    const view = mount(() => mod.Composer({ agent: { id: "a1", hostId: "srv_b" }, p: {}, remoteHost: "srv_b", onUnavailable() {}, onHostRefused() {} }), undefined);
    findAll(view.tree(), (el) => typeName(el) === "TextInput")[0].props.onChangeText("hi");
    findAll(view.tree(), (el) => typeName(el) === "Pressable" && el.props.accessibilityLabel === "send")[0].props.onPress();
    await flush();
    assert.deepEqual(clients, ["srv_b"]);
    assert.deepEqual(sent, ["hi"]);
    assert.deepEqual(rpcCalls, []);
    assert.equal(findAll(view.tree(), (el) => typeName(el) === "TextInput")[0].props.value, "");
  });

  test("a remote pane body subscribes on that host (no own-host subscription) and stops on unmount", async () => {
    const { react, mount } = createReact({ runEffects: true });
    const clients: string[] = [];
    const rpcCalls: string[] = [];
    const { api, state } = fakeApi();
    const mod = load(react, clients, api, rpcCalls);
    // PaneBody renders a keyed child body; render that child to reach the subscription effect.
    const body = mount(() => {
      const el = mod.PaneBody({ agent: { id: "a1", hostId: "srv_b" }, p: {}, remoteHost: "srv_b", gone: null, onUnavailable() {}, onHostRefused() {} });
      return (el.type as (props: unknown) => unknown)(el.props);
    }, undefined);
    await flush();
    assert.deepEqual(rpcCalls.filter((c) => c.startsWith("subscribe:")), []);
    assert.ok(clients.includes("srv_b"));
    assert.deepEqual(state.refs, ["a1"]);
    assert.equal(state.refetches.length, 1);
    body.unmount();
    assert.equal(state.stops, 1);
  });

  test("an own-host pane body still uses chat.timelines", () => {
    const { react, mount } = createReact();
    const clients: string[] = [];
    const rpcCalls: string[] = [];
    const mod = load(react, clients, {}, rpcCalls);
    mount(() => {
      const el = mod.PaneBody({ agent: { id: "a1", hostId: "srv_a" }, p: {}, remoteHost: null, gone: null, onUnavailable() {}, onHostRefused() {} });
      return (el.type as (props: unknown) => unknown)(el.props);
    }, undefined);
    assert.deepEqual(rpcCalls, ["subscribe:chat.timelines"]);
    assert.deepEqual(clients, []);
  });
});
