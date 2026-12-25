import { useCallback, useEffect, useRef, useState } from "react";
import { useSubscription, type PluginClientContext, type PluginSubscriptionHandle, type PluginSubscriptionState } from "@getpaseo/plugin/client";
import { keepSame } from "../keep-same";
import type { TeamCollection } from "../../shared/team/model";
import { teamChanges, teamSnapshots, type TeamChangesEvent, type TeamListResult } from "../../shared/team/rpc";
import { isUnsupportedSubscription } from "./unsupported-subscription";

/**
 * One host's teams, live. Paseo keeps up to 128 received events of every open subscription, even
 * after they were handled, so a host that sends its whole list with each change fills the app with
 * copies of it: hundreds of megabytes per subscription. Two things keep that small:
 *
 * - `teamChanges` sends the list once and then only the teams that changed. A host whose Atrium
 *   does not know it answers through `teamSnapshots`, as before.
 * - A subscription that received `MAX_RECEIVED` is replaced by a new one, which frees the old
 *   one's events. This is what bounds an older host, which always sends everything.
 */

/** In characters of JSON; a parsed event takes one or two bytes for each. */
const MAX_RECEIVED = 16_000_000;
/** A list near the limit by itself must not make every event open a new subscription. */
const MIN_EVENTS = 4;
/** How long a replacement may take to send its list before it counts as failed. */
const REPLACE_MS = 30_000;

type FeedEvent = TeamChangesEvent | TeamListResult;

/** What one opened subscription has received. */
interface Opening { live: boolean; sequence: number | null; events: number; received: number; listSize: number }
const newOpening = (): Opening => ({ live: false, sequence: null, events: 0, received: 0, listSize: 0 });
const full = (opening: Opening) => opening.events >= MIN_EVENTS && opening.received > MAX_RECEIVED;

/** The answer a subscriber sees after `event`, `null` when there is nothing new to see, or "gap"
 * when an earlier event is missing. Teams that say the same as before stay the same objects. */
function read(opening: Opening, previous: TeamCollection | null, event: FeedEvent): TeamListResult | "gap" | null {
  opening.events++;
  if (event.status === "error") return event;
  if (event.status === "ready") {
    // A list measured once stands for the next ones: writing out megabytes per event is slow.
    if (!opening.listSize) opening.listSize = JSON.stringify(event).length;
    opening.received += opening.listSize;
    opening.live = true;
    opening.sequence = "sequence" in event ? event.sequence : null;
    const known = new Map(previous?.hostId === event.collection.hostId ? previous.teams.map(team => [team.id, team]) : []);
    const teams = event.collection.teams.map(team => { const last = known.get(team.id); return last ? keepSame(last, team) : team; });
    return { status: "ready", collection: { ...event.collection, teams } };
  }
  opening.received += JSON.stringify(event).length;
  // Left over from a subscription that is being replaced: the new one starts with the whole list.
  if (!opening.live || !previous) return null;
  if (opening.sequence === null || event.sequence !== opening.sequence + 1 || event.hostId !== previous.hostId) return "gap";
  opening.sequence = event.sequence;
  const changed = new Map(event.teams.map(team => [team.id, team]));
  const removed = new Set(event.removed);
  const teams = previous.teams.filter(team => !removed.has(team.id)).map(team => {
    const next = changed.get(team.id);
    changed.delete(team.id);
    return next ?? team;
  });
  return { status: "ready", collection: { ...previous, teams: [...teams, ...changed.values()] } };
}

interface Stream { opening: Opening; whole: boolean; done: boolean; handle?: PluginSubscriptionHandle }

/**
 * Follows a host's teams through an installation's client. `receive` gets complete lists, as from
 * `teamSnapshots`; `onClosed` is called once when no more will come, and the caller opens a new feed.
 *
 * A replacement opens beside the current subscription, which goes on until the new list arrives and
 * is ignored from then on. When the replacement fails, the current one simply stays.
 */
export function openTeamFeed(client: Pick<PluginClientContext, "subscribe">, hostId: string,
  receive: (result: TeamListResult) => void, onClosed: () => void): { release(): Promise<void> } {
  let current: Stream | null = null;
  let next: Stream | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let list: TeamCollection | null = null;
  /** The current subscription missed an event: its later ones cannot be used. */
  let broken = false;
  let ended = false;

  async function drop(stream: Stream | null) {
    if (!stream) return;
    stream.done = true;
    await stream.handle?.release().catch(() => {});
  }
  async function release() {
    ended = true;
    clearTimeout(timer);
    await Promise.all([drop(current), drop(next)]);
  }
  function end() {
    if (ended) return;
    void release();
    onClosed();
  }

  function open(role: "current" | "next", whole: boolean) {
    const stream: Stream = { opening: newOpening(), whole, done: false };
    if (role === "current") current = stream; else next = stream;
    const failed = (error?: unknown) => lost(stream, error);
    try {
      const handle = whole
        ? client.subscribe(teamSnapshots, { hostId }, event => received(stream, event), { onClosed: closed => failed(closed?.error) })
        : client.subscribe(teamChanges, { hostId }, event => received(stream, event), { onClosed: closed => failed(closed?.error) });
      stream.handle = handle;
      void handle.ready.catch(failed);
      if (stream.done) void handle.release().catch(() => {});
    } catch (error) { failed(error); }
  }

  /** Always asks for changes first: the host may have been updated since. */
  function replace() {
    if (next || ended) return;
    clearTimeout(timer);
    timer = setTimeout(() => { if (next) lost(next); }, REPLACE_MS);
    (timer as { unref?: () => void }).unref?.();
    open("next", false);
  }

  function lost(stream: Stream, error?: unknown) {
    if (stream.done || ended) return;
    void drop(stream);
    // Only the host's own "no such subscription" falls back; a lost connection is tried again.
    if (!stream.whole && isUnsupportedSubscription(error, teamChanges.name)) return open(stream === next ? "next" : "current", true);
    if (stream !== next || broken) return end();
    clearTimeout(timer);
    next = null;
    // The current one still works; try again once it has received as much again.
    if (current) Object.assign(current.opening, { events: 0, received: 0 });
  }

  function received(stream: Stream, event: FeedEvent) {
    if (stream.done || ended) return;
    if (stream === next) {
      if (event.status === "error") return lost(stream);
      if (event.status !== "ready") return;
      clearTimeout(timer);
      void drop(current);
      current = stream;
      next = null;
      broken = false;
    }
    const result = read(stream.opening, list, event);
    if (result === "gap") { broken = true; return replace(); }
    if (result) {
      broken = false;
      if (result.status === "ready") list = result.collection;
      receive(result);
    }
    if (full(stream.opening)) replace();
  }

  open("current", false);
  return { release };
}

/** `openTeamFeed` for a component, over the connection of the installation that draws it. A new
 * `attempt` or host starts over; `receive` gets complete lists. */
export function useTeamFeed(hostId: string, attempt: number, receive: (result: TeamListResult) => void): PluginSubscriptionState {
  // Counts the replacements. It only grows, so every opening has its own input.
  const [round, setRound] = useState(0);
  // The attempt in which this host turned out not to know `teamChanges`. The next one asks again.
  const [unsupported, setUnsupported] = useState<string | null>(null);
  const list = useRef<TeamCollection | null>(null);
  const key = `${hostId} ${attempt}`;
  const whole = unsupported === key;
  const route = `${key} ${round} ${whole}`;
  const last = useRef({ route, opening: newOpening() });
  if (last.current.route !== route) last.current = { route, opening: newOpening() };
  const opening = last.current.opening;
  const onEvent = useCallback((event: FeedEvent) => {
    if (list.current?.hostId !== hostId) list.current = null;
    const result = read(opening, list.current, event);
    if (result && result !== "gap") {
      if (result.status === "ready") list.current = result.collection;
      receive(result);
    }
    if (result === "gap" || full(opening)) setRound(round + 1);
  }, [hostId, opening, receive, round]);
  // Both say "ready" the same way; only the first also sends changes.
  const stream = useSubscription((whole ? teamSnapshots : teamChanges) as typeof teamChanges, { hostId, reconnect: attempt + round }, onEvent);
  const old = !whole && stream.status === "error" && isUnsupportedSubscription(stream.error, teamChanges.name);
  useEffect(() => { if (old) setUnsupported(key); }, [old, key]);
  return old ? { status: "connecting" } : stream;
}
