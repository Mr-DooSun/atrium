import { test } from "node:test";
import assert from "node:assert/strict";
import { createSubagentHub } from "../server/subagents.ts";

const T0 = Date.parse("2026-12-05T10:00:00.000Z");
const at = (ms: number) => new Date(ms).toISOString();
const tick = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));

type Observer = { snapshot(value: unknown): void; update(message: unknown): void; error?(error: unknown): void };

function fakePaseo(options: {
  agents?: { id: string; provider: string; status: string; updatedAt: string; archivedAt?: string | null }[];
  tails?: Record<string, unknown[]>;
} = {}) {
  const streams: { observer?: Observer; released: boolean }[] = [];
  const refetched: string[] = [];
  const paseo = {
    observeEvents(events: string[]) {
      assert.deepEqual(events, ["agent.provider_subagents.update"]);
      const stream: { observer?: Observer; released: boolean } = { released: false };
      streams.push(stream);
      return {
        subscriptionId: null,
        ready: new Promise(() => {}),
        subscribe(observer: Observer) {
          stream.observer = observer;
          return () => {};
        },
        async release() {
          stream.released = true;
        },
      };
    },
    agents: {
      async list() {
        return { entries: (options.agents ?? []).map((agent) => ({ agent })), pageInfo: { nextCursor: null } };
      },
      ref(id: string) {
        return {
          async refresh() {
            return { agent: { id, archivedAt: null } };
          },
          timeline: {
            async refetch() {
              refetched.push(id);
              return { entries: (options.tails?.[id] ?? []).map((item, i) => ({ item, timestamp: at(T0 + i), seqStart: i })) };
            },
          },
        };
      },
    },
  };
  return { paseo, streams, refetched };
}

function subscriber(paseo: unknown) {
  const events: any[] = [];
  const controller = new AbortController();
  return {
    events,
    controller,
    context: {
      paseo: paseo as never,
      signal: controller.signal,
      push: async (event: unknown) => {
        events.push(event);
      },
    },
  };
}

const upsert = (id: string, status: string, extra: Record<string, unknown> = {}) => ({
  type: "agent.provider_subagents.update",
  payload: {
    kind: "upsert",
    subagent: {
      id, toolCallId: id, parentAgentId: "p1", provider: "claude", title: "Explore", description: `task ${id}`,
      status, createdAt: at(T0), updatedAt: at(T0), parentSubagentId: null, ...extra,
    },
  },
});

test("snapshot first, seed from recent agents, then coalesced per-parent updates; inner timeline items are dropped", async () => {
  const fake = fakePaseo({
    agents: [
      { id: "p1", provider: "claude", status: "idle", updatedAt: at(T0) },
      { id: "old", provider: "claude", status: "idle", updatedAt: at(T0 - 3 * 3600_000) },
    ],
    tails: {
      p1: [{ type: "tool_call", callId: "toolu_seed", name: "Agent", status: "completed", detail: { type: "sub_agent", subAgentType: "Explore", description: "seeded" } }],
    },
  });
  const hub = createSubagentHub({ now: () => T0 + 1000, flushMs: 5, retryDelays: [1] });
  const a = subscriber(fake.paseo);
  try {
    hub.subscribe(a.context);
    assert.equal(a.events.length, 1);
    assert.deepEqual(a.events[0], { type: "snapshot", summaries: [] });
    assert.equal(fake.streams.length, 1);
    fake.streams[0]!.observer!.snapshot({ subscriptionId: "s1" });
    await tick();
    assert.deepEqual(fake.refetched, ["p1"]);
    assert.equal(a.events.length, 2);
    assert.equal(a.events[1].type, "update");
    assert.equal(a.events[1].parentId, "p1");
    assert.deepEqual(a.events[1].summary.done, { completed: 1, failed: 0, lastAt: at(T0) });

    const observer = fake.streams[0]!.observer!;
    observer.update({
      type: "agent.provider_subagents.update",
      payload: { kind: "timeline", parentAgentId: "p1", subagentId: "toolu_x", provider: "claude", item: { type: "user_message", text: "x" }, timestamp: at(T0), seq: 1, epoch: "e" },
    });
    observer.update(upsert("toolu_x", "running"));
    observer.update(upsert("toolu_x", "running", { subtitle: "Explore · 31.4k tokens" }));
    await tick();
    assert.equal(a.events.length, 3, "two upserts within the window give one update");
    assert.equal(a.events[2].summary.runningTotal, 1);

    observer.update(upsert("toolu_x", "running", { subtitle: "Explore · 40k tokens" }));
    await tick();
    assert.equal(a.events.length, 3, "an unchanged summary is not sent again");

    // A late subscriber gets the current view as its snapshot.
    const b = subscriber(fake.paseo);
    hub.subscribe(b.context);
    assert.equal(b.events.length, 1);
    assert.equal(b.events[0].type, "snapshot");
    assert.equal(b.events[0].summaries.length, 1);
    assert.equal(b.events[0].summaries[0].runningTotal, 1);
    b.controller.abort();
  } finally {
    a.controller.abort();
    hub.stop();
  }
});

test("the stream moves to another subscriber when its owner leaves and stops with the last one", async () => {
  const first = fakePaseo();
  const second = fakePaseo();
  const hub = createSubagentHub({ now: () => T0, flushMs: 5, retryDelays: [1] });
  const a = subscriber(first.paseo);
  const b = subscriber(second.paseo);
  hub.subscribe(a.context);
  hub.subscribe(b.context);
  assert.equal(first.streams.length, 1);
  assert.equal(second.streams.length, 0, "one stream per plugin server");
  a.controller.abort();
  assert.equal(first.streams[0]!.released, true);
  assert.equal(second.streams.length, 1);
  b.controller.abort();
  assert.equal(second.streams[0]!.released, true);
  await tick();
  assert.equal(first.streams.length + second.streams.length, 2);
  hub.stop();
});

test("a failed stream is retried, and events from the released one are ignored", async () => {
  const fake = fakePaseo();
  const hub = createSubagentHub({ now: () => T0, flushMs: 5, retryDelays: [1] });
  const a = subscriber(fake.paseo);
  try {
    hub.subscribe(a.context);
    const dead = fake.streams[0]!.observer!;
    dead.error?.(new Error("socket closed"));
    assert.equal(fake.streams[0]!.released, true);
    await tick();
    assert.equal(fake.streams.length, 2);
    dead.update(upsert("toolu_late", "running"));
    await tick();
    assert.equal(a.events.length, 1, "only the snapshot");
    fake.streams[1]!.observer!.update(upsert("toolu_live", "running"));
    await tick();
    assert.equal(a.events.length, 2);
  } finally {
    a.controller.abort();
    hub.stop();
  }
});
