import { test } from "node:test";
import assert from "node:assert/strict";
import { createSubagentHub } from "../server/subagents.ts";
import { SUBAGENT_PROVIDER_QUIET_MS } from "../shared/subagents/summary.ts";

const T0 = Date.parse("2026-12-05T10:00:00.000Z");
const at = (ms: number) => new Date(ms).toISOString();
const tick = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Retries `check` every few ms until it passes, then rethrows its last failure after `timeoutMs`.
 * For things that must arrive (an event, a read, a stream); a busy machine only makes them later.
 * Checks that something did NOT happen keep a real `tick` instead.
 */
async function eventually(check: () => void, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      check();
      return;
    } catch (error) {
      if (Date.now() >= deadline) throw error;
    }
    await tick(2);
  }
}

type Observer = { snapshot(value: unknown): void; update(message: unknown): void; error?(error: unknown): void };
type AgentState = { provider: string; archivedAt?: string | null } | null;

/** Counts shared by every fake paseo in a test: daemon streams and reads in flight. */
function daemon() {
  return { activeStreams: 0, peakStreams: 0, activeReads: 0, peakReads: 0 };
}

function fakePaseo(options: {
  counters?: ReturnType<typeof daemon>;
  agents?: { id: string; provider: string; status: string; updatedAt: string; archivedAt?: string | null }[];
  tails?: Record<string, unknown[]>;
  state?: Record<string, AgentState>;
  releaseMs?: number;
  releaseError?: Error;
  readMs?: number;
  listError?: Error;
  /** Agent list pages to serve (the agents all come on the first). */
  pages?: number;
  /** A release that settles only when the test says so. */
  releaseGate?: Promise<void>;
  /** Per-parent tail answers, one per read, each after its own delay. */
  tailQueue?: Record<string, { delayMs: number; items: unknown[]; error?: Error }[]>;
} = {}) {
  const counters = options.counters ?? daemon();
  const streams: { observer?: Observer; released: boolean }[] = [];
  const refetched: string[] = [];
  let listCalls = 0;
  const reading = async <T>(work: () => T): Promise<T> => {
    counters.activeReads += 1;
    counters.peakReads = Math.max(counters.peakReads, counters.activeReads);
    try {
      if (options.readMs) await tick(options.readMs);
      return work();
    } finally {
      counters.activeReads -= 1;
    }
  };
  const paseo = {
    observeEvents(events: string[]) {
      assert.deepEqual(events, ["agent.provider_subagents.update"]);
      const stream: { observer?: Observer; released: boolean } = { released: false };
      streams.push(stream);
      counters.activeStreams += 1;
      counters.peakStreams = Math.max(counters.peakStreams, counters.activeStreams);
      return {
        subscriptionId: null,
        ready: new Promise(() => {}),
        subscribe(observer: Observer) {
          stream.observer = observer;
          return () => {};
        },
        async release() {
          if (options.releaseMs) await tick(options.releaseMs);
          if (options.releaseGate) await options.releaseGate;
          // A failed release ends the connection, and the daemon's stream with it.
          if (!stream.released) counters.activeStreams -= 1;
          stream.released = true;
          if (options.releaseError) throw options.releaseError;
        },
      };
    },
    agents: {
      list: (request?: { page?: { cursor?: string } }) => reading(() => {
        listCalls += 1;
        if (options.listError) throw options.listError;
        const index = Number(request?.page?.cursor ?? 0);
        const last = index + 1 >= (options.pages ?? 1);
        return {
          entries: index === 0 ? (options.agents ?? []).map((agent) => ({ agent })) : [],
          pageInfo: { nextCursor: last ? null : String(index + 1) },
        };
      }),
      ref(id: string) {
        return {
          refresh: () => reading(() => {
            const state = options.state?.[id] === undefined ? { provider: "claude" } : options.state[id];
            return state ? { agent: { id, provider: state.provider, archivedAt: state.archivedAt ?? null } } : null;
          }),
          timeline: {
            refetch: async () => {
              const queued = options.tailQueue?.[id]?.shift();
              if (queued) await tick(queued.delayMs);
              return reading(() => {
                refetched.push(id);
                if (queued?.error) throw queued.error;
                const items = queued?.items ?? options.tails?.[id] ?? [];
                return { entries: items.map((item, i) => ({ item, timestamp: at(T0 + i), seqStart: i })) };
              });
            },
          },
        };
      },
    },
  };
  return { paseo, streams, refetched, counters, listCalls: () => listCalls };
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

test("snapshot first, seed from recent agents, then coalesced per-parent updates; inner timeline items never reach the sidebar", async () => {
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
    await eventually(() => {
      assert.deepEqual(fake.refetched, ["p1"]);
      assert.equal(a.events.length, 2);
    });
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
    await eventually(() => assert.equal(a.events.length, 3, "two upserts within the window give one update"));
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

test("M5: on owner handover the old stream is released before the new one starts (never two)", async () => {
  const counters = daemon();
  const first = fakePaseo({ counters, releaseMs: 30 });
  const second = fakePaseo({ counters, releaseMs: 30 });
  const hub = createSubagentHub({ now: () => T0, flushMs: 5, retryDelays: [1] });
  const a = subscriber(first.paseo);
  const b = subscriber(second.paseo);
  try {
    hub.subscribe(a.context);
    hub.subscribe(b.context);
    assert.equal(first.streams.length, 1);
    assert.equal(second.streams.length, 0, "one stream per plugin server");
    a.controller.abort();
    assert.equal(second.streams.length, 0, "the replacement waits for the release");
    await eventually(() => {
      assert.equal(first.streams[0]!.released, true);
      assert.equal(second.streams.length, 1);
    });
    assert.equal(counters.peakStreams, 1);
    b.controller.abort();
    await eventually(() => {
      assert.equal(second.streams[0]!.released, true);
      assert.equal(counters.activeStreams, 0);
    });
    await tick();
    assert.equal(first.streams.length + second.streams.length, 2, "nothing starts after the last subscriber left");
  } finally {
    a.controller.abort();
    b.controller.abort();
    hub.stop();
  }
});

test("a failed stream is retried, and events from the released one are ignored", async () => {
  const fake = fakePaseo();
  const hub = createSubagentHub({ now: () => T0, flushMs: 5, retryDelays: [1] });
  const a = subscriber(fake.paseo);
  try {
    hub.subscribe(a.context);
    const dead = fake.streams[0]!.observer!;
    dead.error?.(new Error("socket closed"));
    await eventually(() => {
      assert.equal(fake.streams[0]!.released, true);
      assert.equal(fake.streams.length, 2);
    });
    assert.equal(fake.counters.peakStreams, 1);
    dead.update(upsert("toolu_late", "running"));
    await tick();
    assert.equal(a.events.length, 1, "only the snapshot");
    fake.streams[1]!.observer!.update(upsert("toolu_live", "running"));
    await eventually(() => assert.equal(a.events.length, 2));
  } finally {
    a.controller.abort();
    hub.stop();
  }
});

test("M2: the expiry tick forgets parents that were archived or deleted", async () => {
  const state: Record<string, AgentState> = {};
  const fake = fakePaseo({ state });
  const hub = createSubagentHub({ now: () => T0, flushMs: 5, expireMs: 20, retryDelays: [1] });
  const a = subscriber(fake.paseo);
  try {
    hub.subscribe(a.context);
    const observer = fake.streams[0]!.observer!;
    observer.snapshot({});
    observer.update(upsert("toolu_a", "running"));
    observer.update(upsert("toolu_b", "running", { parentAgentId: "p2" }));
    await eventually(() => assert.equal(a.events.filter((event) => event.type === "update" && event.summary).length, 2));
    state.p1 = { provider: "claude", archivedAt: at(T0) };
    state.p2 = null;
    await eventually(() => {
      const cleared = a.events.filter((event) => event.type === "update" && event.summary === null).map((event) => event.parentId);
      assert.deepEqual(cleared.sort(), ["p1", "p2"]);
    });
  } finally {
    a.controller.abort();
    hub.stop();
  }
});

test("M1 + S3: a reconnect reseeds running parents with the parent's provider and finishes what the tail lost", async () => {
  const tails: Record<string, unknown[]> = {};
  const fake = fakePaseo({ tails, state: { p1: { provider: "codex" } } });
  let clock = T0 + 1000;
  const hub = createSubagentHub({ now: () => clock, flushMs: 5, retryDelays: [1], expireMs: 3_600_000 });
  const a = subscriber(fake.paseo);
  try {
    hub.subscribe(a.context);
    const observer = fake.streams[0]!.observer!;
    observer.snapshot({});
    await tick();
    observer.update(upsert("call_lost", "running", { provider: "codex", title: "Lost one", description: "lost_one" }));
    await eventually(() => assert.equal(a.events.at(-1).summary?.runningTotal, 1));
    // While the stream was down call_lost finished out of the tail and call_new started.
    tails.p1 = [{
      type: "tool_call", callId: "call_new", name: "Sub-agent", status: "running",
      detail: { type: "sub_agent", subAgentType: "Count f1", description: "count_f1" },
    }];
    clock += SUBAGENT_PROVIDER_QUIET_MS; // and the provider has said nothing since
    observer.snapshot({});
    await eventually(() => {
      const last = a.events.at(-1);
      assert.equal(last.parentId, "p1");
      assert.deepEqual(last.summary?.running.map((row: { label: string }) => row.label), ["Count f1"]);
      assert.equal(last.summary.done.completed, 1);
    });
  } finally {
    a.controller.abort();
    hub.stop();
  }
});

test("S4: at most four daemon reads at once, even across overlapping seeds", async () => {
  const agents = Array.from({ length: 12 }, (_, i) => ({ id: `p${i}`, provider: "claude", status: "running", updatedAt: at(T0) }));
  const fake = fakePaseo({ agents, readMs: 15 });
  const hub = createSubagentHub({ now: () => T0, flushMs: 5, retryDelays: [1] });
  const a = subscriber(fake.paseo);
  try {
    hub.subscribe(a.context);
    const observer = fake.streams[0]!.observer!;
    observer.snapshot({});
    await tick(5);
    observer.snapshot({});
    await tick(5);
    observer.snapshot({});
    // Every read has landed, so the peak below covers all of them.
    await eventually(() => {
      assert.ok(fake.refetched.length >= 12);
      assert.equal(fake.counters.activeReads, 0);
    });
    await tick();
    assert.equal(fake.counters.activeReads, 0);
    assert.ok(fake.counters.peakReads <= 4, `peak ${fake.counters.peakReads}`);
  } finally {
    a.controller.abort();
    hub.stop();
  }
});

test("N3: stopping clears the pending seed retry timer", async () => {
  const timers = () => process.getActiveResourcesInfo().filter((name) => name === "Timeout").length;
  const fake = fakePaseo({ listError: new Error("daemon busy") });
  const hub = createSubagentHub({ now: () => T0, flushMs: 5, expireMs: 3_600_000, retryDelays: [3_600_000] });
  const a = subscriber(fake.paseo);
  const warn = console.warn;
  console.warn = () => {};
  try {
    const before = timers();
    hub.subscribe(a.context);
    fake.streams[0]!.observer!.snapshot({});
    await eventually(() => {
      assert.equal(fake.listCalls(), 1);
      // The expiry interval and the hour-long retry wait.
      assert.equal(timers(), before + 2);
    });
    a.controller.abort();
    await tick();
    assert.equal(timers(), before + 1, "only the grace timer is left; the retry wait is gone");
    assert.equal(fake.listCalls(), 1);
    hub.stop();
    assert.equal(timers(), before);
  } finally {
    console.warn = warn;
    a.controller.abort();
    hub.stop();
  }
});

test("R2-M1: seeds run one at a time, so an older tail read can't land after a newer one", async () => {
  const tailQueue: Record<string, { delayMs: number; items: unknown[] }[]> = {};
  const fake = fakePaseo({ tailQueue });
  let clock = T0 + 1000;
  const hub = createSubagentHub({ now: () => clock, flushMs: 5, retryDelays: [1], expireMs: 3_600_000 });
  const a = subscriber(fake.paseo);
  try {
    hub.subscribe(a.context);
    const observer = fake.streams[0]!.observer!;
    observer.snapshot({});
    await tick();
    observer.update(upsert("toolu_a", "running"));
    await eventually(() => assert.equal(a.events.at(-1).summary?.runningTotal, 1));
    clock += SUBAGENT_PROVIDER_QUIET_MS;
    const item = (status: string) => ({
      type: "tool_call", callId: "toolu_a", name: "Agent", status,
      detail: { type: "sub_agent", subAgentType: "Explore", description: "task toolu_a" },
    });
    // The first reconnect's read is slow and stale (running); the second's is quick (completed).
    tailQueue.p1 = [{ delayMs: 60, items: [item("running")] }, { delayMs: 1, items: [item("completed")] }];
    observer.snapshot({});
    // The second reconnect comes while the first one's slow read is out.
    await eventually(() => assert.equal(tailQueue.p1!.length, 1));
    observer.snapshot({});
    // Both reads must have landed before the outcome counts: polling for it alone could catch the
    // quick read's result before a stale one lands after it.
    await eventually(() => assert.deepEqual(fake.refetched, ["p1", "p1"]));
    await tick();
    await eventually(() => {
      const last = a.events.at(-1);
      assert.equal(last.parentId, "p1");
      assert.equal(last.summary?.runningTotal, 0);
      assert.equal(last.summary.done.completed, 1);
    });
  } finally {
    a.controller.abort();
    hub.stop();
  }
});

test("R2-M2: a slow release holds the replacement back until it settles, resolved or rejected", async () => {
  for (const releaseError of [undefined, new Error("release timed out")]) {
    const counters = daemon();
    const first = fakePaseo({ counters, releaseMs: 200, releaseError });
    const second = fakePaseo({ counters });
    const hub = createSubagentHub({ now: () => T0, flushMs: 5, retryDelays: [1] });
    const a = subscriber(first.paseo);
    const b = subscriber(second.paseo);
    try {
      hub.subscribe(a.context);
      hub.subscribe(b.context);
      a.controller.abort();
      await tick(150);
      assert.equal(second.streams.length, 0, "still waiting for the release");
      await eventually(() => assert.equal(second.streams.length, 1));
      assert.equal(counters.peakStreams, 1);
      // The new stream's snapshot reseeds as usual.
      second.streams[0]!.observer!.snapshot({});
      await eventually(() => assert.equal(second.listCalls(), 1));
    } finally {
      a.controller.abort();
      b.controller.abort();
      hub.stop();
    }
  }
});

test("R2-M3: a snapshot storm gives one agent listing, and listing shares the read limit", async () => {
  const agents = Array.from({ length: 12 }, (_, i) => ({ id: `p${i}`, provider: "claude", status: "running", updatedAt: at(T0) }));
  const fake = fakePaseo({ agents, readMs: 10 });
  const hub = createSubagentHub({ now: () => T0, flushMs: 5, retryDelays: [1] });
  const a = subscriber(fake.paseo);
  try {
    hub.subscribe(a.context);
    const observer = fake.streams[0]!.observer!;
    for (let i = 0; i < 10; i++) observer.snapshot({});
    await eventually(() => {
      assert.ok(fake.refetched.length >= 12);
      assert.equal(fake.counters.activeReads, 0);
    });
    // Then a real wait: no second listing or extra read may follow.
    await tick(50);
    assert.equal(fake.listCalls(), 1);
    assert.equal(fake.refetched.length, 12, "one coalesced rerun reads only unconfirmed running parents (none)");
    assert.ok(fake.counters.peakReads <= 4, `peak ${fake.counters.peakReads}`);
  } finally {
    a.controller.abort();
    hub.stop();
  }
});

test("R3-M1: a reconnect during a slow reseed still gets its own reseed", async () => {
  const item = (status: string) => ({
    type: "tool_call", callId: "toolu_fg", name: "Agent", status,
    detail: { type: "sub_agent", subAgentType: "Explore", description: "foreground" },
  });
  const tailQueue: Record<string, { delayMs: number; items: unknown[] }[]> = {
    p1: [
      { delayMs: 1, items: [item("running")] }, // initial seed
      { delayMs: 60, items: [item("running")] }, // first reconnect, slow and already out of date
      { delayMs: 1, items: [item("completed")] }, // second reconnect
    ],
  };
  const fake = fakePaseo({ tailQueue, agents: [{ id: "p1", provider: "claude", status: "running", updatedAt: at(T0) }] });
  const hub = createSubagentHub({ now: () => T0 + 1000, flushMs: 5, retryDelays: [1] });
  const a = subscriber(fake.paseo);
  try {
    hub.subscribe(a.context);
    const observer = fake.streams[0]!.observer!;
    observer.snapshot({});
    await eventually(() => assert.equal(a.events.at(-1).summary?.runningTotal, 1));
    observer.snapshot({});
    // The next reconnect comes while this one's slow read is out.
    await eventually(() => assert.equal(tailQueue.p1!.length, 1));
    observer.snapshot({});
    // All three reads land before the outcome counts (see R2-M1).
    await eventually(() => assert.deepEqual(fake.refetched, ["p1", "p1", "p1"]));
    await tick();
    await eventually(() => {
      assert.equal(a.events.at(-1).summary?.runningTotal, 0);
      assert.equal(a.events.at(-1).summary.done.completed, 1);
    });
  } finally {
    a.controller.abort();
    hub.stop();
  }
});

test("R3-S2: a superseded listing stops between pages", async () => {
  const first = fakePaseo({ pages: 6, readMs: 20 });
  const second = fakePaseo();
  const hub = createSubagentHub({ now: () => T0, flushMs: 5, retryDelays: [1] });
  const a = subscriber(first.paseo);
  const b = subscriber(second.paseo);
  try {
    hub.subscribe(a.context);
    hub.subscribe(b.context);
    first.streams[0]!.observer!.snapshot({});
    await tick(5);
    a.controller.abort(); // the owner leaves while page 1 is out
    await tick(200);
    assert.equal(first.listCalls(), 1, "no page after the stream was replaced");
    assert.equal(second.streams.length, 1);
  } finally {
    a.controller.abort();
    b.controller.abort();
    hub.stop();
  }
});

test("R3-S3: the replacement waits for the old release however long it takes (no timeout fallback)", async (t) => {
  let open!: () => void;
  const releaseGate = new Promise<void>((resolve) => {
    open = resolve;
  });
  const counters = daemon();
  const first = fakePaseo({ counters, releaseGate });
  const second = fakePaseo({ counters });
  const settle = async () => {
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
  };
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const hub = createSubagentHub({ now: () => T0, flushMs: 5, retryDelays: [1] });
  const a = subscriber(first.paseo);
  const b = subscriber(second.paseo);
  try {
    hub.subscribe(a.context);
    hub.subscribe(b.context);
    a.controller.abort();
    // Ten minutes, far beyond the SDK's 60 s request timeout or any fallback.
    for (let i = 0; i < 600; i++) {
      t.mock.timers.tick(1000);
      await settle();
    }
    assert.equal(second.streams.length, 0);
    assert.equal(counters.peakStreams, 1);
    open();
    await settle();
    assert.equal(second.streams.length, 1);
    assert.equal(counters.peakStreams, 1);
  } finally {
    a.controller.abort();
    b.controller.abort();
    hub.stop();
    t.mock.timers.reset();
  }
});

const seedItem = {
  type: "tool_call", callId: "toolu_s", name: "Agent", status: "completed",
  detail: { type: "sub_agent", subAgentType: "Explore", description: "seeded" },
};

test("R4: a parent whose initial tail read failed is read again on the next reconnect", async () => {
  const fake = fakePaseo({
    agents: [{ id: "p1", provider: "claude", status: "idle", updatedAt: at(T0) }],
    tailQueue: { p1: [{ delayMs: 1, items: [], error: new Error("connection dropped") }, { delayMs: 1, items: [seedItem] }] },
  });
  const hub = createSubagentHub({ now: () => T0 + 1000, flushMs: 5, expireMs: 3_600_000, retryDelays: [1] });
  const a = subscriber(fake.paseo);
  try {
    hub.subscribe(a.context);
    const observer = fake.streams[0]!.observer!;
    observer.snapshot({});
    await eventually(() => assert.deepEqual(fake.refetched, ["p1"]));
    await tick(30);
    assert.deepEqual(fake.refetched, ["p1"]);
    assert.equal(a.events.length, 1, "nothing seeded yet");
    observer.snapshot({}); // the connection came back
    await eventually(() => {
      assert.deepEqual(fake.refetched, ["p1", "p1"]);
      assert.deepEqual(a.events.at(-1).summary?.done, { completed: 1, failed: 0, lastAt: at(T0) });
    });
    observer.snapshot({});
    await tick(30);
    assert.deepEqual(fake.refetched, ["p1", "p1"], "a parent read once is not read again");
  } finally {
    a.controller.abort();
    hub.stop();
  }
});

test("R4: without a reconnect, the expiry tick retries a failed tail read", async () => {
  const fake = fakePaseo({
    agents: [{ id: "p1", provider: "claude", status: "idle", updatedAt: at(T0) }],
    tailQueue: { p1: [{ delayMs: 1, items: [], error: new Error("daemon busy") }, { delayMs: 1, items: [seedItem] }] },
  });
  const hub = createSubagentHub({ now: () => T0 + 1000, flushMs: 5, expireMs: 40, retryDelays: [1] });
  const a = subscriber(fake.paseo);
  try {
    hub.subscribe(a.context);
    fake.streams[0]!.observer!.snapshot({});
    await eventually(() => {
      assert.deepEqual(fake.refetched, ["p1", "p1"]);
      assert.equal(a.events.at(-1).summary?.done.completed, 1);
    });
  } finally {
    a.controller.abort();
    hub.stop();
  }
});

const backgroundTail = (ids: string[]) => ids.map((id) => ({
  type: "tool_call", callId: id, name: "Agent", status: "completed",
  detail: { type: "sub_agent", subAgentType: "general-purpose", description: `sleep ${id}` },
}));

test("QA reload: a new subscriber within the grace period keeps background subagents running", async () => {
  const ids = ["toolu_1", "toolu_2", "toolu_3"];
  const fake = fakePaseo({
    agents: [{ id: "p1", provider: "claude", status: "idle", updatedAt: at(T0) }],
    tails: { p1: backgroundTail(ids) }, // the timeline says completed a second after launch
  });
  let clock = T0 + 1000;
  const hub = createSubagentHub({ now: () => clock, flushMs: 5, retryDelays: [1], graceMs: 3_600_000 });
  const a = subscriber(fake.paseo);
  const b = subscriber(fake.paseo);
  try {
    hub.subscribe(a.context);
    fake.streams[0]!.observer!.snapshot({});
    await eventually(() => assert.deepEqual(fake.refetched, ["p1"]));
    for (const id of ids) fake.streams[0]!.observer!.update(upsert(id, "running", { description: `sleep ${id}` }));
    await eventually(() => assert.equal(a.events.at(-1).summary?.runningTotal, 3));
    a.controller.abort(); // the web UI reloads: the only subscriber leaves
    await tick();
    assert.equal(fake.streams[0]!.released, true, "the stream does not outlive its subscriber");
    clock += 30_000;
    hub.subscribe(b.context);
    assert.equal(b.events[0].type, "snapshot");
    assert.equal(b.events[0].summaries[0].runningTotal, 3, "the kept store answers the snapshot");
    assert.equal(fake.streams.length, 2);
    fake.streams[1]!.observer!.snapshot({});
    await eventually(() => assert.ok(fake.refetched.length >= 2, "the new stream reseeds"));
    await tick(); // then a real wait for any update the reseed might wrongly send
    const updates = b.events.filter((event) => event.type === "update");
    assert.equal(updates.length, 0, "the reseed's completed timeline changes nothing");
  } finally {
    a.controller.abort();
    b.controller.abort();
    hub.stop();
  }
});

test("QA reload: after the grace period the store is cleared and the next subscriber starts cold", async () => {
  const fake = fakePaseo();
  const hub = createSubagentHub({ now: () => T0, flushMs: 5, retryDelays: [1], graceMs: 30 });
  const a = subscriber(fake.paseo);
  const b = subscriber(fake.paseo);
  try {
    hub.subscribe(a.context);
    fake.streams[0]!.observer!.snapshot({});
    fake.streams[0]!.observer!.update(upsert("toolu_x", "running"));
    await tick();
    a.controller.abort();
    await tick(60);
    hub.subscribe(b.context);
    assert.deepEqual(b.events[0], { type: "snapshot", summaries: [] });
  } finally {
    a.controller.abort();
    b.controller.abort();
    hub.stop();
  }
});

test("QA rule 2: the expiry tick reseeds once the provider has been quiet, and the timeline then settles it", async () => {
  const fake = fakePaseo({ tails: { p1: backgroundTail(["toolu_q"]) } });
  let clock = T0 + 1000;
  const hub = createSubagentHub({ now: () => clock, flushMs: 5, expireMs: 30, retryDelays: [1] });
  const a = subscriber(fake.paseo);
  try {
    hub.subscribe(a.context);
    const observer = fake.streams[0]!.observer!;
    observer.snapshot({});
    await tick();
    observer.update(upsert("toolu_q", "running", { description: "sleep toolu_q" }));
    await eventually(() => assert.equal(a.events.at(-1).summary?.runningTotal, 1));
    observer.snapshot({}); // a reconnect: toolu_q is now in doubt
    // The reconnect's read lands, and still the row stays running.
    await eventually(() => assert.deepEqual(fake.refetched, ["p1"]));
    await tick(20);
    assert.equal(a.events.at(-1).summary.runningTotal, 1, "too soon to believe the timeline");
    const reads = fake.refetched.length;
    clock += SUBAGENT_PROVIDER_QUIET_MS;
    await eventually(() => {
      assert.ok(fake.refetched.length > reads, "the tick read the tail again");
      assert.equal(a.events.at(-1).summary?.runningTotal, 0);
      assert.equal(a.events.at(-1).summary.done.completed, 1);
    });
  } finally {
    a.controller.abort();
    hub.stop();
  }
});

test("R5: hub.stop() before the subscriber's abort leaves no grace timer behind", async () => {
  const timers = () => process.getActiveResourcesInfo().filter((name) => name === "Timeout").length;
  const fake = fakePaseo();
  const hub = createSubagentHub({ now: () => T0, flushMs: 5, retryDelays: [1] });
  const a = subscriber(fake.paseo);
  const before = timers();
  hub.subscribe(a.context);
  fake.streams[0]!.observer!.snapshot({});
  await tick();
  hub.stop();
  a.controller.abort();
  await tick();
  assert.equal(timers(), before);
  assert.equal(fake.streams.length, 1, "nothing restarts");
});

const timeline = (subagentId: string, seq: number, item: unknown, epoch = "e1", parentAgentId = "p1") => ({
  type: "agent.provider_subagents.update",
  payload: { kind: "timeline", parentAgentId, subagentId, provider: "claude", item, seq, epoch },
});

test("subagent panel: kept rows come as a snapshot, then live appends and status changes", async () => {
  const fake = fakePaseo();
  let now = T0;
  const hub = createSubagentHub({ now: () => now, flushMs: 5, retryDelays: [1] });
  const sidebar = subscriber(fake.paseo);
  const panel = subscriber(fake.paseo);
  try {
    hub.subscribe(sidebar.context);
    const observer = fake.streams[0]!.observer!;
    observer.update(upsert("toolu_a", "running"));
    observer.update(timeline("toolu_a", 1, { type: "user_message", text: "find the parser" }));
    observer.update(timeline("toolu_a", 2, { type: "assistant_message", text: "Look" }));
    observer.update(timeline("toolu_a", 3, { type: "assistant_message", text: "ing now" }));
    // Another subagent's rows never reach this panel.
    observer.update(timeline("toolu_b", 1, { type: "user_message", text: "other" }));

    hub.watch(panel.context as never, { parentId: "p1", id: "toolu_a" });
    assert.equal(fake.streams.length, 1, "the panel shares the one daemon stream");
    assert.equal(panel.events.length, 1);
    const snapshot = panel.events[0];
    assert.equal(snapshot.type, "snapshot");
    assert.equal(snapshot.status, "running");
    assert.equal(snapshot.fromStart, true);
    assert.deepEqual(snapshot.items.map((i: any) => [i.kind, i.text]), [["user", "find the parser"], ["assistant", "Looking now"]]);

    observer.update(timeline("toolu_a", 4, { type: "tool_call", callId: "c1", name: "Read", status: "running" }));
    observer.update(timeline("toolu_a", 5, { type: "tool_call", callId: "c1", name: "Read", status: "completed" }));
    assert.equal(panel.events.length, 3);
    assert.deepEqual(panel.events[2], { type: "append", items: [{ ...panel.events[1].items[0], text: "Read (completed)", status: "completed" }] });
    assert.equal(panel.events[2].items[0].seq, 4, "a tool call's update keeps its first place");

    now += 1000;
    observer.update(upsert("toolu_a", "completed", { updatedAt: at(now) }));
    await eventually(() => assert.deepEqual(panel.events.at(-1), { type: "status", status: "completed" }));

    // A new epoch: the subagent's timeline started over, the panel gets a fresh snapshot.
    observer.update(timeline("toolu_a", 1, { type: "user_message", text: "again" }, "e2"));
    assert.equal(panel.events.at(-1).type, "snapshot");
    assert.deepEqual(panel.events.at(-1).items.map((i: any) => i.text), ["again"]);

    // The panel alone keeps a stream: the sidebar (its owner) leaving hands it over, not ends it.
    sidebar.controller.abort();
    await eventually(() => {
      assert.equal(fake.streams.length, 2);
      assert.equal(fake.counters.activeStreams, 1);
    });
    panel.controller.abort();
    await eventually(() => assert.equal(fake.counters.activeStreams, 0));
  } finally {
    sidebar.controller.abort();
    panel.controller.abort();
    hub.stop();
  }
});

test("subagent panel: Codex rows are found by callId though the stream names the provider id", async () => {
  const fake = fakePaseo();
  const hub = createSubagentHub({ now: () => T0, flushMs: 5, retryDelays: [1] });
  const panel = subscriber(fake.paseo);
  try {
    hub.watch(panel.context as never, { parentId: "p1", id: "call_1" });
    assert.deepEqual(panel.events[0], { type: "snapshot", items: [], fromStart: false, status: "unknown" });
    const observer = fake.streams[0]!.observer!;
    observer.update({
      type: "agent.provider_subagents.update",
      payload: { kind: "upsert", subagent: { id: "codex-sub-1", toolCallId: "call_1", parentAgentId: "p1", provider: "codex", title: "Sleep one", description: "sleep_one", status: "running", createdAt: at(T0), updatedAt: at(T0), parentSubagentId: null } },
    });
    await eventually(() => assert.deepEqual(panel.events.at(-1), { type: "status", status: "running" }));
    observer.update(timeline("codex-sub-1", 1, { type: "assistant_message", text: "sleeping" }));
    assert.equal(panel.events.at(-1).type, "append");
    assert.equal(panel.events.at(-1).items[0].text, "sleeping");

    // A second panel opened later finds the kept rows by the callId too.
    const late = subscriber(fake.paseo);
    hub.watch(late.context as never, { parentId: "p1", id: "call_1" });
    assert.deepEqual(late.events[0].items.map((i: any) => i.text), ["sleeping"]);
    late.controller.abort();
  } finally {
    panel.controller.abort();
    hub.stop();
  }
});
