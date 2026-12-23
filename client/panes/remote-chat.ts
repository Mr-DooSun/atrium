// Chat panes for an agent on another host. The own-host pane reads the plugin's `chatTimelines`,
// `chatOlder` and `chatSend`, which only see the daemon the plugin server runs on. Another host is
// reachable from the app through `getPaseoClient(hostId)` whether or not it runs Atrium, so these
// do the same work against that host's API directly: the same paging, dedupe and checks as
// server/chat.ts, and the same `toChatItem` rows, so a remote pane looks like a local one.
// No React here, so it can be tested with a fake API.
import type { getPaseoClient } from "@getpaseo/plugin/client";
import { toChatItem } from "../../shared/chat/convert";
import type { z } from "zod";
import type { ChatItem, chatSend } from "../../shared/chat/rpc";
import type { TimelineEvent } from "./timeline";

type Api = ReturnType<typeof getPaseoClient>;
type TimelineHandle = ReturnType<Api["agents"]["ref"]>["timeline"];
type Stop = ReturnType<TimelineHandle["subscribe"]>;
type Observation = { stop?: Stop; ready: boolean };

/** Same backoff as the server's observer, so both kinds of pane recover at the same pace. */
const RETRY_DELAYS = [1000, 2000, 5000, 10_000, 30_000];
const MAX_PENDING_ROWS = 2000;

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

interface Page {
  epoch: string;
  nextSeq: number;
  items: ChatItem[];
  hasMore: boolean;
}

/**
 * A fetched page as rows, checked: the answer comes straight from another daemon (possibly an
 * older or newer Paseo), so a missing epoch or an error field is a failure, never an empty chat,
 * and an entry without a numeric seq is skipped rather than breaking the order.
 */
export function readPage(answer: unknown, limit: number, beforeSeq = Infinity): Page {
  const page = record(answer);
  if (!page) throw new Error("The host returned no timeline.");
  if (typeof page.error === "string" && page.error) throw new Error(page.error);
  if (typeof page.epoch !== "string" || !page.epoch) throw new Error("The host returned a timeline without an epoch.");
  const raw = Array.isArray(page.entries) ? page.entries : [];
  const entries = raw
    .map(record)
    .filter((entry): entry is Record<string, unknown> => !!entry && typeof entry.seqStart === "number" && entry.seqStart < beforeSeq)
    .sort((a, b) => (a.seqStart as number) - (b.seqStart as number));
  const nextSeq = record(page.window)?.nextSeq;
  return {
    epoch: page.epoch,
    nextSeq: typeof nextSeq === "number" ? nextSeq : Infinity,
    items: entries.slice(-limit).map((entry) => toChatItem({
      item: record(entry.item) as Parameters<typeof toChatItem>[0]["item"],
      seqStart: entry.seqStart as number,
      timestamp: typeof entry.timestamp === "string" ? entry.timestamp : "",
      ...(typeof entry.seqEnd === "number" ? { seqEnd: entry.seqEnd } : {}),
    })),
    hasMore: page.hasOlder === true || entries.length > limit,
  };
}

/**
 * Streams one agent's timeline from `api` as the events `chatTimelines` sends: a snapshot of the
 * last `tail` rows once the live subscription is ready, then appends; an error event (once per
 * failure run) while it retries on its own. Live rows that arrive while a snapshot is being read
 * are held and replayed past its `nextSeq`, as the server does. Returns the stop function, which
 * releases the subscription and any retry timer; nothing is emitted after it.
 */
export function observeRemoteTimeline(
  api: () => Api,
  agentId: string,
  tail: number,
  emit: (event: TimelineEvent) => void,
): () => void {
  let stopped = false;
  let observation: Observation | undefined;
  let fetching: Observation | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let retryAttempt = 0;
  let generation = 0;
  let epoch: string | undefined;
  let pending: { item: ChatItem; epoch?: string }[] = [];

  const push = (event: TimelineEvent) => {
    if (!stopped) emit(event);
  };

  function invalidate() {
    generation += 1;
    epoch = undefined;
    pending = [];
  }

  function releaseObservation() {
    const previous = observation;
    observation = undefined;
    invalidate();
    try {
      previous?.stop?.();
    } catch {
      // Already released by the client (a subscription error releases it).
    }
  }

  function scheduleRetry(error: unknown, attempt: () => void) {
    if (stopped) return;
    clearTimeout(retryTimer);
    const delay = RETRY_DELAYS[retryAttempt];
    const firstFailure = retryAttempt === 0;
    retryAttempt = Math.min(retryAttempt + 1, RETRY_DELAYS.length - 1);
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      attempt();
    }, delay);
    if (firstFailure) push({ type: "error", agentId, message: error instanceof Error ? error.message : String(error) });
  }

  async function refreshSnapshot(timeline: TimelineHandle, current: Observation) {
    if (stopped || observation !== current || !current.ready || retryTimer || fetching === current) return;
    fetching = current;
    const requestedGeneration = generation;
    try {
      const page = readPage(await timeline.refetch({ direction: "tail", limit: tail, projection: "projected" }), tail);
      if (observation !== current || requestedGeneration !== generation) return;
      epoch = page.epoch;
      retryAttempt = 0;
      push({ type: "snapshot", agentId, epoch, items: page.items, hasMore: page.hasMore });
      // Projected entries already cover merged live chunks before the daemon's next sequence.
      const items = pending
        .filter((row) => (row.epoch === undefined || row.epoch === epoch) && row.item.seq >= page.nextSeq)
        .map(({ item }) => item)
        .sort((a, b) => a.seq - b.seq);
      pending = [];
      if (items.length) push({ type: "append", agentId, epoch, items });
    } catch (error) {
      if (observation === current && requestedGeneration === generation) {
        pending = [];
        scheduleRetry(error, () => void refreshSnapshot(timeline, current));
      }
    } finally {
      if (fetching === current) fetching = undefined;
      if (observation === current && requestedGeneration !== generation) void refreshSnapshot(timeline, current);
    }
  }

  function subscribe() {
    if (stopped) return;
    const current: Observation = { ready: false };
    observation = current;

    function fail(error: unknown) {
      if (observation !== current) return;
      releaseObservation();
      scheduleRetry(error, subscribe);
    }

    try {
      const timeline = api().agents.ref(agentId).timeline;
      const stop = timeline.subscribe((update) => {
        if (observation !== current) return;
        const event = record(update?.event);
        switch (event?.type) {
          case "error":
            fail(event.error);
            return;
          case "replacement":
          case "subscription_restored":
          // A rewind retires rows already shown; a fresh snapshot is the simple correct answer.
          case "rewind":
            invalidate();
            void refreshSnapshot(timeline, current);
            return;
          case "timeline": {
            const live = update as { seq?: unknown; epoch?: unknown; timestamp?: unknown };
            if (typeof live.seq !== "number") return;
            const rowEpoch = typeof live.epoch === "string" ? live.epoch : undefined;
            const item = toChatItem({
              item: record(event.item) as Parameters<typeof toChatItem>[0]["item"],
              seqStart: live.seq,
              timestamp: typeof live.timestamp === "string" ? live.timestamp : "",
            });
            if (epoch !== undefined && rowEpoch !== undefined && epoch !== rowEpoch) {
              invalidate();
              void refreshSnapshot(timeline, current);
            }
            if (epoch !== undefined) {
              push({ type: "append", agentId, epoch, items: [item] });
            } else {
              if (pending.length === MAX_PENDING_ROWS) {
                // The next snapshot must cover the rows discarded during this read.
                invalidate();
                void refreshSnapshot(timeline, current);
              }
              pending.push({ item, epoch: rowEpoch });
            }
          }
        }
      });
      current.stop = stop;
      // Setup can report an error before the handle is returned.
      if (observation !== current) stop();
      void Promise.resolve(stop.ready).then(() => {
        current.ready = true;
        return refreshSnapshot(timeline, current);
      }).catch(fail);
    } catch (error) {
      fail(error);
    }
  }

  subscribe();
  return () => {
    if (stopped) return;
    stopped = true;
    clearTimeout(retryTimer);
    retryTimer = undefined;
    releaseObservation();
  };
}

/** `chatOlder` against another host: rows before `beforeSeq`, pinned to the snapshot's epoch. */
export async function remoteOlder(
  api: Api,
  { agentId, beforeSeq, limit, epoch }: { agentId: string; beforeSeq: number; limit: number; epoch?: string },
): Promise<{ items: ChatItem[]; hasMore: boolean }> {
  if (epoch === undefined && beforeSeq <= 0) return { items: [], hasMore: false };
  const timeline = api.agents.ref(agentId).timeline;
  let seq = Math.max(0, Math.min(Math.ceil(beforeSeq), Number.MAX_SAFE_INTEGER));
  if (epoch === undefined) {
    const current = readPage(await timeline.refetch({ direction: "tail", limit: 1, projection: "projected" }), 1);
    epoch = current.epoch;
    seq = Math.min(seq, current.nextSeq);
  }
  const answer = await timeline.refetch({ direction: "before", cursor: { epoch, seq }, limit, projection: "projected" });
  const before = record(answer);
  if (before?.epoch !== epoch || before?.staleCursor === true || before?.reset === true) {
    throw new Error("The timeline changed while loading older history.");
  }
  const { items, hasMore } = readPage(answer, limit, beforeSeq);
  return { items, hasMore };
}

type Unavailable = "archived" | "agent_missing" | "workspace_missing" | "project_missing";
/** The `chatSend` answer shape, so the composer handles both kinds of pane the same way. */
export type SendAnswer = z.infer<typeof chatSend.output>;

/**
 * `chatSend` against another host: the same checks (the agent exists and is not archived, its
 * workspace and project still exist) before steering plain text into it. A read that fails or
 * answers in a shape this version doesn't know cannot show that sending is safe, so it never
 * falls through to the send.
 */
export async function remoteSend(api: Api, agentId: string, text: string): Promise<SendAnswer> {
  const unavailable = (reason: Unavailable): SendAnswer => ({
    ok: false, error: { code: "agent_unavailable", reason, message: "This session is no longer available for messages." },
  });
  const agent = api.agents.ref(agentId);
  try {
    const snapshot = record(await agent.refresh());
    if (!snapshot) return unavailable("agent_missing");
    const info = record(snapshot.agent);
    if (!info) throw new Error("no agent");
    if (info.archivedAt) return unavailable("archived");
    if (typeof info.workspaceId !== "string" || !info.workspaceId) return unavailable("workspace_missing");
    const workspace = record(await api.workspaces.ref(info.workspaceId).refresh());
    if (!workspace) return unavailable("workspace_missing");
    const projects = record(await api.projects.list())?.projects;
    if (!Array.isArray(projects)) throw new Error("no project list");
    if (!projects.some((project) => record(project)?.projectId === workspace.projectId)) return unavailable("project_missing");
  } catch {
    return { ok: false, error: { code: "validation_failed", message: "The session could not be checked. Try again after reconnecting." } };
  }
  try {
    // Steer, never interrupt: a side pane must not cut off a running turn.
    await agent.send(text, { activeTurnBehavior: "steer" });
    return { ok: true };
  } catch {
    return { ok: false, error: { code: "send_failed", message: "The message could not be sent." } };
  }
}
