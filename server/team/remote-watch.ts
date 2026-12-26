// Plugin hooks fire only for this daemon's agents. For teams this plugin runs on another host,
// a poll of each live session stands in for agent.*.after: a changed status refreshes the team,
// and a newly finished turn also runs that turn's team calls.
import { createHash } from "node:crypto";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type { TeamRecord } from "../../shared/team/model";
import { CALL_RESULTS_PREFIX } from "./remote-protocol";

type Paseo = PluginHandlerContext["paseo"];
type AgentSnapshot = NonNullable<ReturnType<ReturnType<Paseo["agents"]["ref"]>["current"]>>;

export interface RemoteWatchDependencies {
  teams(hostId: string): Promise<readonly TeamRecord[]>;
  paseo(hostId: string): Promise<Paseo>;
  /** Returns the message answering the turn's team calls, or null. */
  changed(hostId: string, agent: AgentSnapshot, completedTurnId: string | null, reply: string | null, signal: AbortSignal): Promise<string | null>;
  intervalMs?: number;
}

const LIVE = new Set(["active", "paused", "starting", "completion-pending", "closing"]);

/** The agent IDs of a team's sessions that can still change. */
export function watchedAgents(team: TeamRecord): string[] {
  if (!LIVE.has(team.status) && !(team.status === "draft" && team.planner)) return [];
  return [team.planner, team.leader, ...team.members]
    .filter(session => !!session?.agentId && session.status !== "archived")
    .map(session => session!.agentId!);
}

type Turn = { turnId: string; reply: string };
const MAX_TURN_PAGES = 6;

function turnOf(entries: readonly { turnId?: string | null; item: { type: string } }[], turnId: string): Turn {
  const reply = entries
    .filter(entry => entry.turnId === turnId && entry.item.type === "assistant_message")
    .map(entry => (entry.item as { text?: string }).text ?? "").join("\n");
  return { turnId, reply };
}

/**
 * The turns after `since`, oldest first, paging back one whole turn at a time (bounded). Without
 * `since` (first sight of this session) only the latest turn. Null when a page is unusable.
 */
export async function turnsSince(paseo: Paseo, agentId: string, since: string | undefined): Promise<Turn[] | null> {
  const timeline = paseo.agents.ref(agentId).timeline;
  const found: Turn[] = [];
  let page = await timeline.refetch({ direction: "tail", limit: 1, wholeTurns: true, projection: "canonical" });
  for (let pages = 1; ; pages++) {
    if (page.agentId !== agentId || page.error || page.gap || page.staleCursor) return null;
    const ids = [...new Set(page.entries.map(entry => entry.turnId).filter((id): id is string => !!id))].reverse();
    for (const id of ids) {
      if (id === since) return found.reverse();
      found.push(turnOf(page.entries, id));
      if (since === undefined) return found;
    }
    if (pages >= MAX_TURN_PAGES || !page.hasOlder || !page.startCursor) return found.reverse();
    page = await timeline.refetch({ direction: "before", cursor: page.startCursor, limit: 1, wholeTurns: true, projection: "canonical" });
  }
}

/** Read a session's timeline at least this often (in polls), whatever its snapshot says. */
const FULL_READ_EVERY = 15;

const settled = (agent: AgentSnapshot) => !agent.activeTurn && agent.status !== "running" && agent.status !== "initializing";

export function createRemoteTeamWatcher(deps: RemoteWatchDependencies) {
  const interval = deps.intervalMs ?? 4_000;
  const lifetime = new AbortController();
  const hosts = new Map<string, ReturnType<typeof setInterval>>();
  const busy = new Set<string>();
  const seen = new Map<string, string>();
  const turns = new Map<string, string>();
  // Per session, the snapshot whose finished turns are all handled, and the polls that relied on it.
  const handledAt = new Map<string, { mark: string; polls: number }>();

  /**
   * What must change in a session's snapshot before its timeline can hold another finished turn.
   * A settled session: updatedAt, which Paseo moves forward for every turn start and every timeline
   * event, never to the same value twice (AgentManager.touchUpdatedAt). A running one: the turn it
   * is on, however much that turn writes. Null when the snapshot does not say.
   */
  function markOf(agent: AgentSnapshot, state: string): string | null {
    if (settled(agent)) return agent.updatedAt ? state + "|at " + agent.updatedAt : null;
    return agent.activeTurn?.turnId ? state + "|on " + agent.activeTurn.turnId : null;
  }

  async function observe(hostId: string, paseo: Paseo, agentId: string) {
    const agent = (await paseo.agents.ref(agentId).refresh())?.agent;
    if (!agent || lifetime.signal.aborted) return;
    const state = `${agent.status}:${agent.activeTurn ? "turn" : ""}:${agent.pendingPermissions?.length ?? 0}:${agent.archivedAt ?? ""}`;
    const changed = seen.get(agentId) !== state;
    seen.set(agentId, state);
    let handled = false;
    // A whole turn can be megabytes, so it is read only when there can be a new one. The regular
    // full read stays in case the other host's Paseo treats updatedAt differently: a turn is then
    // handled late (turnsSince pages back to it), not lost.
    const mark = markOf(agent, state);
    const before = handledAt.get(agentId);
    const nothingNew = mark !== null && before?.mark === mark && ++before.polls < FULL_READ_EVERY;
    if (!agent.archivedAt && !nothingNew) {
      handledAt.delete(agentId);
      const found = await turnsSince(paseo, agentId, turns.get(agentId));
      // Re-read after the timeline: a turn that started in between is still being written, so
      // the latest turn counts as finished only while the session is still settled.
      const after = found?.length ? (await paseo.agents.ref(agentId).refresh())?.agent : null;
      const finished = !found?.length || !after ? [] : settled(after) ? found : found.slice(0, -1);
      for (const turn of finished) {
        if (lifetime.signal.aborted) return;
        const message = await deps.changed(hostId, agent, turn.turnId, turn.reply, lifetime.signal);
        if (message) {
          const messageId = CALL_RESULTS_PREFIX + createHash("sha256").update(agentId + "\0" + turn.turnId).digest("hex").slice(0, 32);
          await paseo.agents.ref(agentId).send(message, { messageId, activeTurnBehavior: "queue" });
        }
        // Only now: a failure above leaves the turn for the next poll (the results message ID is
        // fixed per turn, and each tool input carries its own request or message ID).
        turns.set(agentId, turn.turnId);
        handled = true;
      }
      // Reached only when every finished turn above was handled. For a running session its own turn
      // must be what was left out; otherwise the last finished one was, and the next poll takes it.
      const leftOut = found && found.length > finished.length ? found.at(-1)!.turnId : null;
      const complete = found !== null && (leftOut === null || (!settled(agent) && leftOut === agent.activeTurn?.turnId));
      if (mark !== null && complete) handledAt.set(agentId, { mark, polls: 0 });
    }
    if (changed && !handled) await deps.changed(hostId, agent, null, null, lifetime.signal);
  }

  async function tick(hostId: string) {
    if (busy.has(hostId) || lifetime.signal.aborted) return;
    busy.add(hostId);
    try {
      const agents = (await deps.teams(hostId)).flatMap(watchedAgents);
      if (!agents.length) return;
      const paseo = await deps.paseo(hostId);
      for (const agentId of agents) {
        try { await observe(hostId, paseo, agentId); }
        catch { /* One unreadable session must not hold up the others; the next tick retries. */ }
      }
    } catch { /* The host may be offline; the next tick asks again. */ }
    finally { busy.delete(hostId); }
  }

  return {
    /** Idempotent: the first call for a host starts its poll, which lasts for the process. */
    watch(hostId: string) {
      if (hosts.has(hostId) || lifetime.signal.aborted) return;
      const timer = setInterval(() => { void tick(hostId); }, interval);
      (timer as { unref?: () => void }).unref?.();
      hosts.set(hostId, timer);
      void tick(hostId);
    },
    /** For tests: run one poll now. */
    tick,
    stop() {
      lifetime.abort();
      for (const timer of hosts.values()) clearInterval(timer);
      hosts.clear();
    },
  };
}
