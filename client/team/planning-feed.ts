import { useCallback, useEffect, useState } from "react";
import { useSubscription, type PluginClientContext, type PluginSubscriptionHandle } from "@getpaseo/plugin/client";
import { keepSame } from "../keep-same";
import type { TeamPlanning } from "../../shared/team/planning";
import { teamPlanningSnapshots, type TeamPlanningEvent } from "../../shared/team/planning-rpc";
import type { TeamRecord } from "../../shared/team/model";

/** Planner questions travel apart from the team records (shared/team/planning-rpc.ts).
 * "unsupported": this host's Atrium has no such subscription, so its planners never ask.
 * "error": it could not be read now; what was last known is kept, and nothing is concluded from it. */
export type PlanningStatus = "loading" | "ready" | "error" | "unsupported";
export interface PlanningFeed { status: PlanningStatus; teams: ReadonlyMap<string, TeamPlanning> }
/** A record as the screens read it. `planningUnknown`: whether its planner asked something is not known yet. */
export type PlannedTeamRecord = TeamRecord & { planningUnknown?: true };

const NONE: ReadonlyMap<string, TeamPlanning> = new Map();
const retryMs = 10_000;

/** Paseo has no error code for this, only text. The daemon answers "Plugin <id> does not contribute
 * subscription <name>" from the installed plugin's catalog; its plugin process, if ever asked, says
 * "Unknown subscription: <name>". Anything else ("Plugin is not available", a lost connection) is a failure. */
export function isPlanningUnsupported(error: unknown): boolean {
  const message = (error as { message?: unknown } | null | undefined)?.message;
  return typeof message === "string" && ["does not contribute subscription ", "Unknown subscription: "].some(text => message.includes(text + teamPlanningSnapshots.name));
}

export function withPlanning(records: readonly TeamRecord[], feed: PlanningFeed | null): PlannedTeamRecord[] {
  return records.map(team => {
    const planning = feed?.status === "unsupported" ? undefined : feed?.teams.get(team.id);
    if (planning && team.status === "draft") return { ...team, planning };
    const unknown = team.status === "draft" && (feed?.status === "loading" || feed?.status === "error");
    return unknown ? { ...team, planningUnknown: true as const } : team;
  });
}

const teamsOf = (event: Extract<TeamPlanningEvent, { status: "ready" }>) => new Map(event.teams.map(team => [team.id, team.planning]));

/** The feed of the host this surface runs on. It never affects how the team list itself loads. */
export function usePlanningFeed(hostId: string): PlanningFeed {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{ hostId: string; attempt: number; failed: boolean; teams: PlanningFeed["teams"] } | null>(null);
  const receive = useCallback((event: TeamPlanningEvent) => {
    setState(previous => keepSame(previous, event.status === "ready" && event.hostId === hostId
      ? { hostId, attempt, failed: false, teams: teamsOf(event) }
      : { hostId, attempt, failed: true, teams: previous?.hostId === hostId ? previous.teams : NONE }));
  }, [hostId, attempt]);
  const stream = useSubscription(teamPlanningSnapshots, { hostId, reconnect: attempt }, receive);
  const known = state?.hostId === hostId ? state : null;
  const unsupported = stream.status === "error" && isPlanningUnsupported(stream.error);
  const lost = !unsupported && (stream.status === "error" || stream.status === "closed" || (known?.attempt === attempt && known.failed));
  useEffect(() => {
    if (!lost) return;
    const timer = setTimeout(() => setAttempt(value => value + 1), retryMs);
    return () => clearTimeout(timer);
  }, [lost, attempt, hostId]);
  const status = unsupported ? "unsupported" : lost ? "error" : known?.attempt === attempt ? "ready" : "loading";
  return { status, teams: known?.teams ?? NONE };
}

/** The feeds of every Atrium installation in this app, for the screens that show all hosts. Each
 * daemon names itself in its events, so a feed is never assigned to a host by guessing. */
export function createPlanningRegistry() {
  type Source = { hostId: string | null; feed: PlanningFeed };
  const sources = new Set<Source>();
  const listeners = new Set<() => void>();
  let revision = 0;
  const notify = () => { revision++; for (const listener of listeners) listener(); };

  function install(client: PluginClientContext): () => void {
    const source: Source = { hostId: null, feed: { status: "loading", teams: NONE } };
    sources.add(source);
    let generation = 0;
    let removed = false;
    let stream: PluginSubscriptionHandle | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const set = (feed: PlanningFeed, hostId = source.hostId) => {
      const kept = keepSame(source.feed, feed);
      if (kept === source.feed && hostId === source.hostId) return;
      source.feed = kept;
      source.hostId = hostId;
      notify();
    };
    function connect() {
      const attempt = ++generation;
      const active = () => !removed && attempt === generation;
      const fail = (error?: unknown) => {
        if (!active()) return;
        generation++;
        void stream?.release().catch(() => {});
        stream = undefined;
        if (isPlanningUnsupported(error)) return set({ status: "unsupported", teams: NONE });
        set({ status: "error", teams: source.feed.teams });
        retry = setTimeout(connect, retryMs);
      };
      try {
        const handle = client.subscribe(teamPlanningSnapshots, {}, event => {
          if (!active()) return;
          if (event.status !== "ready") return fail();
          set({ status: "ready", teams: teamsOf(event) }, event.hostId);
        }, { onClosed: ({ error }) => fail(error) });
        void handle.ready.catch(fail);
        if (active()) stream = handle;
        else void handle.release().catch(() => {});
      } catch (error) { fail(error); }
    }
    connect();
    notify();
    return () => {
      removed = true;
      clearTimeout(retry);
      void stream?.release().catch(() => {});
      sources.delete(source);
      notify();
    };
  }

  return {
    install,
    read: () => revision,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    /** The newest installation that named this host. Without one: null when every installation has
     * settled (an older Atrium never installs a feed here), otherwise "loading". */
    feed(hostId: string): PlanningFeed | null {
      const own = [...sources].filter(source => source.hostId === hostId).at(-1);
      if (own) return own.feed;
      return [...sources].some(source => source.hostId === null && source.feed.status !== "unsupported") ? { status: "loading", teams: NONE } : null;
    },
  };
}
