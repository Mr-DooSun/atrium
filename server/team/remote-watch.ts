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

/** A finished turn's ID and the assistant's text in it, or null while one runs or the page is unusable. */
export async function lastTurn(paseo: Paseo, agentId: string): Promise<{ turnId: string; reply: string } | null> {
  const page = await paseo.agents.ref(agentId).timeline.refetch({ direction: "tail", limit: 1, wholeTurns: true, projection: "canonical" });
  if (page.agentId !== agentId || page.error || page.gap || page.staleCursor) return null;
  const turnId = page.entries.at(-1)?.turnId;
  if (!turnId) return null;
  const reply = page.entries
    .filter(entry => entry.turnId === turnId && entry.item.type === "assistant_message")
    .map(entry => (entry.item as { text?: string }).text ?? "").join("\n");
  return { turnId, reply };
}

const settled = (agent: AgentSnapshot) => !agent.activeTurn && agent.status !== "running" && agent.status !== "initializing";

export function createRemoteTeamWatcher(deps: RemoteWatchDependencies) {
  const interval = deps.intervalMs ?? 4_000;
  const lifetime = new AbortController();
  const hosts = new Map<string, ReturnType<typeof setInterval>>();
  const busy = new Set<string>();
  const seen = new Map<string, string>();
  const turns = new Map<string, string>();

  async function observe(hostId: string, paseo: Paseo, agentId: string) {
    const agent = (await paseo.agents.ref(agentId).refresh())?.agent;
    if (!agent || lifetime.signal.aborted) return;
    const state = `${agent.status}:${agent.activeTurn ? "turn" : ""}:${agent.pendingPermissions?.length ?? 0}:${agent.archivedAt ?? ""}`;
    const changed = seen.get(agentId) !== state;
    seen.set(agentId, state);
    if (settled(agent) && !agent.archivedAt) {
      const turn = await lastTurn(paseo, agentId);
      if (turn && turns.get(agentId) !== turn.turnId) {
        turns.set(agentId, turn.turnId);
        const message = await deps.changed(hostId, agent, turn.turnId, turn.reply, lifetime.signal);
        if (message && !lifetime.signal.aborted) {
          const messageId = CALL_RESULTS_PREFIX + createHash("sha256").update(agentId + "\0" + turn.turnId).digest("hex").slice(0, 32);
          await paseo.agents.ref(agentId).send(message, { messageId, activeTurnBehavior: "queue" });
        }
        return;
      }
    }
    if (changed) await deps.changed(hostId, agent, null, null, lifetime.signal);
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
