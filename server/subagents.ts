// Subagent rows for the sidebar. One provider-subagent event stream per plugin server feeds a
// shared store; every `sidebar.subagents` subscriber gets the same snapshot and per-parent updates.
//
// Stream lifetime: started by the first subscriber, using that subscriber's `paseo` (the plugin
// host scopes it to the subscriber, so the stream can't outlive it). When the owner leaves and
// others remain, the stream moves to another subscriber's `paseo`; the old one is released first,
// so the daemon never holds two. When the last subscriber leaves the stream stops and the store is
// dropped: nobody would see the rows, and the stream also carries every subagent's inner timeline
// items (`kind: "timeline"`, the bulk of its traffic), which is not worth receiving for no one.
// The next subscriber seeds from scratch.
//
// Archived or deleted parents: each expiry tick refreshes the parents the store still tracks and
// forgets the gone ones. Those are only parents with a running subagent or a done line from the
// last 30 minutes, so a handful of small reads a minute, through the same 4-at-a-time limit as
// seeding. Listening for agent updates instead would mean an agent-list subscription that streams
// every status change of every agent, far more traffic for this one fact.
import type { PluginServerContext, PluginSubscriptionContext } from "@getpaseo/plugin/server";
import type { z } from "zod";
import { SUBAGENT_DONE_LINE_MS, sidebarSubagents, type SubagentSummary } from "../shared/subagents/rpc";
import { SubagentStore, type ProviderSubagent, type TimelineSeedEntry } from "../shared/subagents/summary";

type Paseo = PluginSubscriptionContext["paseo"];
type Stream = ReturnType<Paseo["observeEvents"]>;
type StreamMessage = Parameters<Parameters<Stream["subscribe"]>[0]["update"]>[0];
type SubagentEvent = z.infer<typeof sidebarSubagents.event>;
type SubscriberContext = Pick<PluginSubscriptionContext<SubagentEvent>, "paseo" | "push" | "signal">;

/** Updates are coalesced over this window. */
const FLUSH_MS = 250;
/** Failed rows fold, done lines expire and parents are checked on this tick. */
const EXPIRE_MS = 60_000;
/** Daemon reads (timeline tails, parent refreshes) in flight at once, across all seeds. */
const READ_CONCURRENCY = 4;
/** Timeline entries read per parent while seeding. */
const SEED_TAIL = 50;
/**
 * Longest wait for the old stream's release before a replacement starts. A release that hangs
 * this long means the connection is gone, and the daemon dropped that stream with it.
 */
const RELEASE_WAIT_MS = 10_000;
const retryDelays = [1000, 2000, 5000, 10_000, 30_000];

type Subscriber = { paseo: Paseo; emit(event: SubagentEvent): void };
type SeedAgent = { id: string; provider?: string };

export type SubagentHubOptions = {
  now?: () => number;
  flushMs?: number;
  expireMs?: number;
  retryDelays?: readonly number[];
  releaseWaitMs?: number;
};

/** Runs at most `limit` tasks at once; the rest wait in order. */
function limiter(limit: number) {
  let active = 0;
  const queue: (() => void)[] = [];
  return async function run<T>(task: () => Promise<T>): Promise<T> {
    if (active >= limit) await new Promise<void>((resolve) => queue.push(resolve));
    active += 1;
    try {
      return await task();
    } finally {
      active -= 1;
      queue.shift()?.();
    }
  };
}

/** Non-archived agents that are running or changed within the done-line window. */
async function recentAgents(paseo: Paseo, now: number): Promise<SeedAgent[]> {
  const out = new Map<string, SeedAgent>();
  const seenCursors = new Set<string>();
  let cursor: string | undefined;
  do {
    const { entries, pageInfo } = await paseo.agents.list({
      filter: { includeArchived: false },
      includeBackground: true,
      page: { limit: 200, cursor },
    });
    for (const { agent } of entries) {
      if (agent.archivedAt) continue;
      const updatedAt = Date.parse(agent.updatedAt);
      const recent = Number.isFinite(updatedAt) && now - updatedAt < SUBAGENT_DONE_LINE_MS;
      if (agent.status === "running" || recent) out.set(agent.id, { id: agent.id, provider: agent.provider });
    }
    cursor = pageInfo.nextCursor ?? undefined;
    if (cursor && seenCursors.has(cursor)) throw new Error("Paseo returned a repeated agent page cursor.");
    if (cursor) seenCursors.add(cursor);
  } while (cursor);
  return [...out.values()];
}

export function createSubagentHub(options: SubagentHubOptions = {}) {
  const now = options.now ?? Date.now;
  const flushMs = options.flushMs ?? FLUSH_MS;
  const expireMs = options.expireMs ?? EXPIRE_MS;
  const delays = options.retryDelays ?? retryDelays;
  const releaseWaitMs = options.releaseWaitMs ?? RELEASE_WAIT_MS;

  const store = new SubagentStore();
  const read = limiter(READ_CONCURRENCY);
  const subscribers = new Set<Subscriber>();
  /** What every subscriber has been told, per parent. */
  const published = new Map<string, { json: string; summary: SubagentSummary }>();
  let dirty = new Set<string>();
  let flushTimer: ReturnType<typeof setTimeout> | undefined;
  let expireTimer: ReturnType<typeof setInterval> | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let retryAttempt = 0;
  let stream: { owner: Subscriber; handle: Stream; generation: number } | undefined;
  /** The previous stream's release; a new stream waits for it. */
  let releasing: Promise<void> | undefined;
  let startQueued = false;
  let generation = 0;
  /** Whether a full seed finished since the store was last empty. */
  let seeded = false;
  let checkingParents = false;
  /** Pending seed-retry waits, ended early when their stream goes. */
  const sleeps = new Set<{ timer: ReturnType<typeof setTimeout>; resolve: () => void }>();

  const live = (gen: number) => stream?.generation === gen;

  function nextDelay(attempt: number): number {
    return delays[Math.min(attempt, delays.length - 1)] ?? 30_000;
  }

  function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const pending = {
        timer: setTimeout(() => {
          sleeps.delete(pending);
          resolve();
        }, ms),
        resolve,
      };
      sleeps.add(pending);
    });
  }

  function cancelSleeps() {
    for (const pending of sleeps) {
      clearTimeout(pending.timer);
      pending.resolve();
    }
    sleeps.clear();
  }

  function emitAll(event: SubagentEvent) {
    for (const subscriber of subscribers) subscriber.emit(event);
  }

  function markDirty(parentId: string) {
    dirty.add(parentId);
    if (!flushTimer && subscribers.size > 0) flushTimer = setTimeout(flush, flushMs);
  }

  function flush() {
    clearTimeout(flushTimer);
    flushTimer = undefined;
    const at = now();
    const parents = dirty;
    dirty = new Set();
    for (const parentId of parents) {
      const summary = store.summarize(parentId, at);
      const json = summary ? JSON.stringify(summary) : undefined;
      if (json === published.get(parentId)?.json) continue;
      if (summary && json) published.set(parentId, { json, summary });
      else published.delete(parentId);
      emitAll({ type: "update", parentId, summary });
    }
  }

  /** Forgets tracked parents that were archived or deleted. */
  async function checkParents(gen: number, paseo: Paseo) {
    if (checkingParents) return;
    checkingParents = true;
    try {
      await Promise.all(store.parentIds().map((parentId) => read(async () => {
        if (!live(gen)) return;
        try {
          const snapshot = await paseo.agents.ref(parentId).refresh();
          if (!live(gen) || (snapshot && !snapshot.agent.archivedAt)) return;
          if (store.forgetParent(parentId)) markDirty(parentId);
        } catch {
          // Unknown is not gone; the next tick asks again.
        }
      })));
    } finally {
      checkingParents = false;
    }
  }

  function expireTick() {
    try {
      store.expire(now());
      // Summaries depend on the clock (failed rows fold, done lines end), so look at every parent.
      for (const parentId of published.keys()) dirty.add(parentId);
      for (const parentId of store.parentIds()) dirty.add(parentId);
      flush();
      if (stream) {
        const { generation: gen, owner } = stream;
        void checkParents(gen, owner.paseo).catch((error) => console.warn("Subagent rows: parent check failed", error));
      }
    } catch (error) {
      console.warn("Subagent rows: expiry failed", error);
    }
  }

  function receive(message: StreamMessage) {
    if (message.type !== "agent.provider_subagents.update") return;
    const payload = message.payload;
    // A subagent's inner timeline: the bulk of this stream and of no use to the sidebar.
    if (payload.kind === "timeline") return;
    let parentId: string | undefined;
    if (payload.kind === "upsert") parentId = store.upsertProvider(payload.subagent as ProviderSubagent, now());
    else if (payload.kind === "remove") parentId = store.removeProvider(payload.parentAgentId, payload.subagentId, now());
    if (parentId) markDirty(parentId);
  }

  /**
   * Reads one parent's tail into the store. With `check`, refreshes the parent first: a gone or
   * archived one is forgotten, and its provider is taken from the refresh.
   */
  function seedParent(gen: number, paseo: Paseo, agent: SeedAgent, check: boolean): Promise<void> {
    return read(async () => {
      if (!live(gen)) return;
      try {
        const ref = paseo.agents.ref(agent.id);
        let provider = agent.provider;
        if (check) {
          const snapshot = await ref.refresh();
          if (!live(gen)) return;
          if (!snapshot || snapshot.agent.archivedAt) {
            if (store.forgetParent(agent.id)) markDirty(agent.id);
            return;
          }
          provider = snapshot.agent.provider || provider;
        }
        const page = await ref.timeline.refetch({ direction: "tail", limit: SEED_TAIL, projection: "projected" });
        if (!live(gen)) return;
        const entries: TimelineSeedEntry[] = page.entries;
        if (store.seedTimeline(agent.id, provider ?? store.providerOf(agent.id), entries, now())) markDirty(agent.id);
      } catch {
        // One unreadable tail must not stop the rest; its next provider event fills it in.
      }
    });
  }

  /** On every (re-)establishment of the stream: a full seed until one finished, else running parents. */
  async function seed(gen: number, paseo: Paseo) {
    const running = store.markStale();
    if (seeded) {
      await Promise.all(running.map((id) => seedParent(gen, paseo, { id }, true)));
      return;
    }
    let agents: SeedAgent[] | undefined;
    for (let attempt = 0; !agents; attempt++) {
      try {
        agents = await recentAgents(paseo, now());
      } catch (error) {
        if (!live(gen)) return;
        if (attempt === 0) console.warn("Subagent rows: listing agents failed, retrying", error);
        await sleep(nextDelay(attempt));
      }
      if (!live(gen)) return;
    }
    // Parents tracked from before (a stream handed over mid-seed) are read again too.
    const ids = new Set(agents.map((agent) => agent.id));
    const work = agents.map((agent) => seedParent(gen, paseo, agent, false));
    for (const id of running) if (!ids.has(id)) work.push(seedParent(gen, paseo, { id }, true));
    await Promise.all(work);
    if (live(gen)) seeded = true;
  }

  function releaseStream() {
    const current = stream;
    stream = undefined;
    generation += 1;
    cancelSleeps();
    if (!current) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const released: Promise<void> = Promise.race([
      current.handle.release().catch(() => {}),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, releaseWaitMs);
      }),
    ]).then(() => {
      clearTimeout(timer);
      if (releasing === released) releasing = undefined;
    });
    releasing = released;
  }

  function scheduleRetry(error: unknown) {
    if (retryTimer || subscribers.size === 0) return;
    if (retryAttempt === 0) console.warn("Subagent rows: event stream failed, retrying", error);
    const delay = nextDelay(retryAttempt);
    retryAttempt += 1;
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      startStream();
    }, delay);
  }

  function startStream() {
    if (stream || retryTimer || startQueued) return;
    if (releasing) {
      // Exactly one daemon stream: the replacement starts once the old one is gone.
      startQueued = true;
      void releasing.then(() => {
        startQueued = false;
        startStream();
      });
      return;
    }
    const owner = subscribers.values().next().value;
    if (!owner) return;
    const gen = ++generation;
    let handle: Stream;
    try {
      handle = owner.paseo.observeEvents(["agent.provider_subagents.update"]);
    } catch (error) {
      scheduleRetry(error);
      return;
    }
    stream = { owner, handle, generation: gen };
    const fail = (error: unknown) => {
      if (!live(gen)) return;
      releaseStream();
      scheduleRetry(error);
    };
    try {
      handle.subscribe({
        // Fires on every (re-)establishment; it carries no state, so read the timelines instead.
        snapshot: () => {
          if (!live(gen)) return;
          retryAttempt = 0;
          void seed(gen, owner.paseo).catch((error) => console.warn("Subagent rows: seeding failed", error));
        },
        update: (message) => {
          if (!live(gen)) return;
          try {
            receive(message);
          } catch (error) {
            console.warn("Subagent rows: an event could not be read", error);
          }
        },
        error: fail,
      });
    } catch (error) {
      fail(error);
    }
  }

  function stopAll() {
    releaseStream();
    clearTimeout(flushTimer);
    clearTimeout(retryTimer);
    clearInterval(expireTimer);
    flushTimer = retryTimer = expireTimer = undefined;
    retryAttempt = 0;
    store.clear();
    published.clear();
    dirty.clear();
    seeded = false;
  }

  function leave(subscriber: Subscriber) {
    if (!subscribers.delete(subscriber)) return;
    if (subscribers.size === 0) {
      stopAll();
      return;
    }
    if (stream?.owner === subscriber) {
      // The owner's paseo goes away with it; carry on with another subscriber's.
      releaseStream();
      startStream();
    }
  }

  function subscribe({ paseo, push, signal }: SubscriberContext) {
    if (signal.aborted) return;
    const subscriber: Subscriber = {
      paseo,
      emit(event) {
        if (!signal.aborted) void push(event).catch(() => {});
      },
    };
    // Bring the others up to date first, so the newcomer starts from the same view.
    if (subscribers.size > 0) flush();
    subscribers.add(subscriber);
    subscriber.emit({ type: "snapshot", summaries: [...published.values()].map(({ summary }) => summary) });
    signal.addEventListener("abort", () => leave(subscriber), { once: true });
    expireTimer ??= setInterval(expireTick, expireMs);
    startStream();
  }

  return { subscribe, stop: stopAll };
}

export function registerSubagents(server: PluginServerContext) {
  const hub = createSubagentHub();
  server.handle(sidebarSubagents, (_input, context) => {
    hub.subscribe(context);
  });
  return hub.stop;
}
