// Subagent rows for the sidebar. One provider-subagent event stream per plugin server feeds a
// shared store; every `sidebar.subagents` subscriber gets the same snapshot and per-parent updates.
//
// Stream lifetime: started by the first subscriber, using that subscriber's `paseo` (the plugin
// host scopes it to the subscriber, so the stream can't outlive it). When the owner leaves and
// others remain, the stream moves to another subscriber's `paseo`. The replacement starts only once
// the old release has settled, so the daemon never holds two. A release always settles: the SDK
// times its request out after 60 s, and a failed release disposes the whole connection, which
// ends the stream on the daemon (`@getpaseo/client` daemon-client.js, DEFAULT_SESSION_RPC_TIMEOUT_MS
// and the `release` handler of `ConnectionSubscriptions`). Events in the gap are caught up by the
// reseed that follows the new stream's snapshot.
//
// Seeding: one seed run at a time. A snapshot during a run asks for one more run after it, however
// many arrive; a run for a stream that was replaced stops writing. Every daemon read (agent list
// pages, timeline tails, parent refreshes) goes through one 4-at-a-time limit. When the last subscriber leaves the stream stops and the store is
// kept for a grace period (GRACE_MS). The stream can't stay: the SDK gives a plugin server no
// `paseo` of its own (PluginServerContext has none, and hook contexts last one event), and it also
// carries every subagent's inner timeline items (`kind: "timeline"`, the bulk of its traffic).
// A subscriber back within the grace period (an app reload) finds the store as it was and gets a
// new stream treated as a reconnect: running subagents are marked stale and reseeded, and the
// provider's `running` stands against the timeline (see SUBAGENT_PROVIDER_QUIET_MS). After the
// grace period the store is cleared and the next subscriber starts cold.
//
// Archived or deleted parents: each expiry tick refreshes the parents the store still tracks and
// forgets the gone ones. Those are only parents with a running subagent or a done line from the
// last 30 minutes, so a handful of small reads a minute, through the same 4-at-a-time limit as
// seeding. Listening for agent updates instead would mean an agent-list subscription that streams
// every status change of every agent, far more traffic for this one fact.
import type { PluginServerContext, PluginSubscriptionContext } from "@getpaseo/plugin/server";
import type { z } from "zod";
import { SUBAGENT_DONE_LINE_MS, sidebarSubagents, subagentTranscript, type SubagentPanelStatus, type SubagentSummary } from "../shared/subagents/rpc";
import { SubagentStore, type ProviderSubagent, type TimelineSeedEntry } from "../shared/subagents/summary";
import { TranscriptBuffer } from "../shared/subagents/transcript";

type Paseo = PluginSubscriptionContext["paseo"];
type Stream = ReturnType<Paseo["observeEvents"]>;
type StreamMessage = Parameters<Parameters<Stream["subscribe"]>[0]["update"]>[0];
type SubagentEvent = z.infer<typeof sidebarSubagents.event>;
type SubscriberContext = Pick<PluginSubscriptionContext<SubagentEvent>, "paseo" | "push" | "signal">;
type TranscriptEventOut = z.infer<typeof subagentTranscript.event>;
type WatcherContext = Pick<PluginSubscriptionContext<TranscriptEventOut>, "paseo" | "push" | "signal">;
/** One open read-only subagent panel. */
type Watcher = { parentId: string; id: string; status: SubagentPanelStatus; emit(event: TranscriptEventOut): void };

/** Updates are coalesced over this window. */
const FLUSH_MS = 250;
/** Failed rows fold, done lines expire and parents are checked on this tick. */
const EXPIRE_MS = 60_000;
/** Daemon reads (timeline tails, parent refreshes) in flight at once, across all seeds. */
const READ_CONCURRENCY = 4;
/** Timeline entries read per parent while seeding. */
const SEED_TAIL = 50;
const retryDelays = [1000, 2000, 5000, 10_000, 30_000];
/** How long the store outlives the last subscriber. */
const GRACE_MS = 10 * 60_000;

type Subscriber = { paseo: Paseo; emit(event: SubagentEvent): void };
type SeedAgent = { id: string; provider?: string };

export type SubagentHubOptions = {
  now?: () => number;
  flushMs?: number;
  expireMs?: number;
  retryDelays?: readonly number[];
  graceMs?: number;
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
/** Undefined when `live` turns false between pages: the seed was superseded. */
async function recentAgents(
  paseo: Paseo,
  now: number,
  read: <T>(task: () => Promise<T>) => Promise<T>,
  live: () => boolean,
): Promise<SeedAgent[] | undefined> {
  const out = new Map<string, SeedAgent>();
  const seenCursors = new Set<string>();
  let cursor: string | undefined;
  do {
    if (!live()) return undefined;
    const page = { limit: 200, cursor };
    const { entries, pageInfo } = await read(() => paseo.agents.list({
      filter: { includeArchived: false },
      includeBackground: true,
      page,
    }));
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
  const graceMs = options.graceMs ?? GRACE_MS;
  let graceTimer: ReturnType<typeof setTimeout> | undefined;

  const store = new SubagentStore();
  /** What each subagent said, kept for the read-only panels (see shared/subagents/transcript.ts). */
  const transcripts = new TranscriptBuffer();
  const watchers = new Set<Watcher>();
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
  /**
   * Parents whose tail read hasn't landed: it failed, or its stream was replaced first. The next
   * reseed reads them again, and the expiry tick starts one while any are left.
   */
  const unread = new Map<string, SeedAgent>();
  let checkingParents = false;
  let seedRunning = false;
  let seedPending = false;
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
    for (const watcher of watchers) {
      if (!parents.has(watcher.parentId)) continue;
      const status = statusOf(watcher.parentId, watcher.id);
      if (status === watcher.status) continue;
      watcher.status = status;
      watcher.emit({ type: "status", status });
    }
  }

  function statusOf(parentId: string, id: string): SubagentPanelStatus {
    return store.find(parentId, id)?.status ?? "unknown";
  }

  /** The kept rows of a subagent, found by its row id (callId) or its provider id. */
  function transcriptOf(parentId: string, id: string) {
    const found = store.find(parentId, id);
    return transcripts.get(parentId, found?.providerId ?? id) ?? (found ? transcripts.get(parentId, found.key) : undefined);
  }

  function snapshotFor(watcher: Watcher): TranscriptEventOut {
    const transcript = transcriptOf(watcher.parentId, watcher.id);
    watcher.status = statusOf(watcher.parentId, watcher.id);
    return { type: "snapshot", items: transcript ? [...transcript.items] : [], fromStart: transcript?.fromStart ?? false, status: watcher.status };
  }

  /** A parent is gone: its subagents and what they said. */
  function forgetParent(parentId: string) {
    transcripts.forgetParent(parentId);
    if (store.forgetParent(parentId)) markDirty(parentId);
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
          forgetParent(parentId);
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
      // Kept while the subagent runs or a panel shows it.
      transcripts.expire(now(), (parentId, subagentId) => {
        const found = store.find(parentId, subagentId);
        if (found?.status === "running") return true;
        for (const watcher of watchers) {
          if (watcher.parentId === parentId && (watcher.id === subagentId || watcher.id === found?.key)) return true;
        }
        return false;
      });
      // Summaries depend on the clock (failed rows fold, done lines end), so look at every parent.
      for (const parentId of published.keys()) dirty.add(parentId);
      for (const parentId of store.parentIds()) dirty.add(parentId);
      flush();
      // Reads left unread, or stale subagents the provider has now been quiet on, get a reseed.
      if (stream && !seedRunning && (unread.size > 0 || store.quietStaleParentIds(now()).length > 0)) void runSeeds();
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
    // A subagent's inner timeline: the bulk of this stream. The sidebar has no use for it; the
    // read-only panels do, and nothing else can read it back later, so it is kept.
    if (payload.kind === "timeline") {
      receiveTimeline(payload);
      return;
    }
    let parentId: string | undefined;
    if (payload.kind === "upsert") parentId = store.upsertProvider(payload.subagent as ProviderSubagent, now());
    else if (payload.kind === "remove") parentId = store.removeProvider(payload.parentAgentId, payload.subagentId, now());
    if (parentId) markDirty(parentId);
  }

  function receiveTimeline(payload: { parentAgentId: string; subagentId: string; item: unknown; seq: number; epoch?: string | null }) {
    const { parentAgentId: parentId, subagentId } = payload;
    const { reset, rows } = transcripts.append(parentId, subagentId, { item: payload.item, seq: payload.seq, epoch: payload.epoch }, now());
    if (watchers.size === 0 || (!reset && rows.length === 0)) return;
    const callId = store.find(parentId, subagentId)?.key;
    for (const watcher of watchers) {
      if (watcher.parentId !== parentId || (watcher.id !== subagentId && watcher.id !== callId)) continue;
      watcher.emit(reset ? snapshotFor(watcher) : { type: "append", items: rows });
    }
  }

  /**
   * Reads one parent's tail into the store. With `check`, refreshes the parent first: a gone or
   * archived one is forgotten, and its provider is taken from the refresh.
   */
  function seedParent(gen: number, paseo: Paseo, agent: SeedAgent, check: boolean): Promise<void> {
    if (!unread.has(agent.id) || agent.provider) unread.set(agent.id, agent);
    return read(async () => {
      if (!live(gen)) return;
      try {
        const ref = paseo.agents.ref(agent.id);
        let provider = agent.provider;
        if (check) {
          const snapshot = await ref.refresh();
          if (!live(gen)) return;
          if (!snapshot || snapshot.agent.archivedAt) {
            unread.delete(agent.id);
            forgetParent(agent.id);
            return;
          }
          provider = snapshot.agent.provider || provider;
        }
        const readTick = store.tick();
        const page = await ref.timeline.refetch({ direction: "tail", limit: SEED_TAIL, projection: "projected" });
        if (!live(gen)) return;
        const entries: TimelineSeedEntry[] = page.entries;
        unread.delete(agent.id);
        if (store.seedTimeline(agent.id, provider ?? store.providerOf(agent.id), entries, now(), readTick)) markDirty(agent.id);
      } catch {
        // One unreadable tail must not stop the rest; it stays in `unread` for the next reseed.
      }
    });
  }

  /**
   * One seed: a full one until one finished, else the parents with unconfirmed running subagents
   * plus those whose earlier read never landed.
   */
  async function seed(gen: number, paseo: Paseo) {
    const again = new Map<string, SeedAgent>(store.staleParentIds().map((id) => [id, { id }]));
    for (const [id, agent] of unread) again.set(id, agent);
    if (seeded) {
      await Promise.all([...again.values()].map((agent) => seedParent(gen, paseo, agent, true)));
      return;
    }
    let agents: SeedAgent[] | undefined;
    for (let attempt = 0; !agents; attempt++) {
      try {
        agents = await recentAgents(paseo, now(), read, () => live(gen));
        if (!agents) return;
      } catch (error) {
        if (!live(gen)) return;
        if (attempt === 0) console.warn("Subagent rows: listing agents failed, retrying", error);
        await sleep(nextDelay(attempt));
      }
      if (!live(gen)) return;
    }
    // Parents tracked from before (a stream handed over mid-seed), or left unread, are read too.
    const ids = new Set(agents.map((agent) => agent.id));
    const work = agents.map((agent) => seedParent(gen, paseo, agent, false));
    for (const agent of again.values()) if (!ids.has(agent.id)) work.push(seedParent(gen, paseo, agent, true));
    await Promise.all(work);
    if (live(gen)) seeded = true;
  }

  /** Runs seeds one at a time; a request during a run becomes one more run after it. */
  async function runSeeds() {
    seedPending = true;
    if (seedRunning) return;
    seedRunning = true;
    try {
      while (seedPending && stream) {
        seedPending = false;
        const { generation: gen, owner } = stream;
        try {
          await seed(gen, owner.paseo);
        } catch (error) {
          console.warn("Subagent rows: seeding failed", error);
        }
      }
    } finally {
      seedRunning = false;
    }
  }

  function releaseStream() {
    const current = stream;
    stream = undefined;
    generation += 1;
    cancelSleeps();
    if (!current) return;
    // Settles within the SDK's request timeout either way (see the top of this file).
    const released: Promise<void> = current.handle.release().then(
      () => {},
      () => {},
    ).then(() => {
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
          // Events may have been missed: running subagents are unconfirmed until news or a reseed.
          store.markStale();
          void runSeeds();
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
    // Subscribers still attached are dropped too, so their later aborts can't start a grace timer.
    subscribers.clear();
    releaseStream();
    clearTimeout(graceTimer);
    graceTimer = undefined;
    clearTimeout(flushTimer);
    clearTimeout(retryTimer);
    clearInterval(expireTimer);
    flushTimer = retryTimer = expireTimer = undefined;
    retryAttempt = 0;
    seedPending = false;
    store.clear();
    transcripts.clear();
    watchers.clear();
    published.clear();
    dirty.clear();
    seeded = false;
    unread.clear();
  }

  /** No subscriber left: drop the stream and timers, keep the store for GRACE_MS. */
  function pause() {
    releaseStream();
    clearTimeout(flushTimer);
    clearTimeout(retryTimer);
    clearInterval(expireTimer);
    flushTimer = retryTimer = expireTimer = undefined;
    retryAttempt = 0;
    seedPending = false;
    // Parents that started subagents during the gap are only found by a full seed.
    seeded = false;
    clearTimeout(graceTimer);
    graceTimer = setTimeout(stopAll, graceMs);
  }

  function leave(subscriber: Subscriber) {
    if (!subscribers.delete(subscriber)) return;
    if (subscribers.size === 0) {
      pause();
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
    join(subscriber, signal, () =>
      subscriber.emit({ type: "snapshot", summaries: [...published.values()].map(({ summary }) => summary) }));
  }

  /**
   * One read-only subagent panel. It holds the event stream like a sidebar subscriber does (the
   * panes screen can be open without the sidebar, as on phones), but takes no sidebar events.
   */
  function watch({ paseo, push, signal }: WatcherContext, input: { parentId: string; id: string }) {
    if (signal.aborted) return;
    const watcher: Watcher = {
      parentId: input.parentId,
      id: input.id,
      status: "unknown",
      emit(event) {
        if (!signal.aborted) void push(event).catch(() => {});
      },
    };
    const subscriber: Subscriber = { paseo, emit() {} };
    signal.addEventListener("abort", () => watchers.delete(watcher), { once: true });
    join(subscriber, signal, () => {
      watchers.add(watcher);
      watcher.emit(snapshotFor(watcher));
    });
  }

  /** Adds a subscriber: brings the kept view up to date, holds the stream while it stays. */
  function join(subscriber: Subscriber, signal: AbortSignal, welcome: () => void) {
    if (subscribers.size === 0) {
      // Back within the grace period: bring the kept view up to the present.
      clearTimeout(graceTimer);
      graceTimer = undefined;
      store.expire(now());
      for (const parentId of published.keys()) dirty.add(parentId);
      for (const parentId of store.parentIds()) dirty.add(parentId);
    }
    // Bring the others up to date first, so the newcomer starts from the same view.
    flush();
    subscribers.add(subscriber);
    welcome();
    signal.addEventListener("abort", () => leave(subscriber), { once: true });
    expireTimer ??= setInterval(expireTick, expireMs);
    startStream();
  }

  return { subscribe, watch, stop: stopAll };
}

export function registerSubagents(server: PluginServerContext) {
  const hub = createSubagentHub();
  server.handle(sidebarSubagents, (_input, context) => {
    hub.subscribe(context);
  });
  server.handle(subagentTranscript, (input, context) => {
    hub.watch(context, input);
  });
  return hub.stop;
}
