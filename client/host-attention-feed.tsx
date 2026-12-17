import { useEffect, useMemo, useRef, useState } from "react";
import { getPaseoClient } from "@getpaseo/plugin/client";
import type { AgentAttention, AgentAttentionState } from "./host-attention";

type Agents = ReturnType<typeof getPaseoClient>["agents"];
type Snapshot = Awaited<ReturnType<Agents["list"]>>;
type Agent = Snapshot["entries"][number]["agent"];
type AgentUpdate = Parameters<Parameters<Agents["subscribe"]>[0]>[0];

function attentionOf(agent: Agent): AgentAttention | undefined {
  if (agent.archivedAt || agent.internal || agent.background) return undefined;
  const requests = agent.pendingPermissions.map(request => request.id);
  const reply = requests.length > 0 || (agent.requiresAttention === true && agent.attentionReason === "permission");
  const finished = !requests.length && agent.requiresAttention === true && agent.attentionReason === "finished" &&
    !agent.activeTurn && (agent.status === "idle" || agent.status === "closed");
  if (reply || finished) return { requests, reply, finished };
}

function readUpdate(update: AgentUpdate): [string, AgentAttention | undefined] {
  return update.kind === "upsert" ? [update.agent.id, attentionOf(update.agent)] : [update.agentId, undefined];
}

function writeAttention(agents: Map<string, AgentAttention>, id: string, attention: AgentAttention | undefined) {
  if (attention) agents.set(id, attention);
  else agents.delete(id);
}

function sameAttention(previous: AgentAttention | undefined, next: AgentAttention | undefined) {
  if (!previous || !next) return previous === next;
  return previous.reply === next.reply && previous.finished === next.finished &&
    previous.requests.length === next.requests.length && previous.requests.every((id, i) => id === next.requests[i]);
}

function observeHost(hostId: string, onChange: (state: AgentAttentionState) => void) {
  let lifetime: AbortController;
  let retry: ReturnType<typeof setTimeout> | undefined;

  async function observe() {
    const attempt = new AbortController();
    lifetime = attempt;
    let agents: Map<string, AgentAttention> | null = null;
    let snapshotVersion = 0;
    let pending: AgentUpdate[] = [];
    onChange({ status: "loading" });

    function fail() {
      if (attempt.signal.aborted) return;
      attempt.abort();
      onChange({ status: "error" });
      retry = setTimeout(() => void observe(), 10_000);
    }

    try {
      const api = getPaseoClient(hostId).agents;
      const { subscription } = await api.list({ subscribe: {}, signal: attempt.signal });
      if (attempt.signal.aborted) {
        await subscription.release();
        return;
      }
      subscription.subscribe({
        snapshot(first) {
          if (attempt.signal.aborted) return;
          const version = ++snapshotVersion;
          agents = null;
          pending = [];
          if (first.pageInfo.hasMore) onChange({ status: "loading" });
          void readSnapshot(first, version).catch(() => {
            if (version === snapshotVersion) fail();
          });
        },
        update(message) {
          if (attempt.signal.aborted || message.type !== "agent_update") return;
          if (!agents) {
            pending.push(message.payload);
            return;
          }
          const [id, attention] = readUpdate(message.payload);
          if (sameAttention(agents.get(id), attention)) return;
          agents = new Map(agents);
          writeAttention(agents, id, attention);
          onChange({ status: "ready", agents });
        },
        error: fail,
      });

      async function readSnapshot(first: Snapshot, version: number) {
        const next = new Map<string, AgentAttention>();
        const cursors = new Set<string>();
        let page = first;
        while (!attempt.signal.aborted && version === snapshotVersion) {
          for (const { agent } of page.entries) writeAttention(next, agent.id, attentionOf(agent));
          if (!page.pageInfo.hasMore) {
            for (const update of pending) writeAttention(next, ...readUpdate(update));
            pending = [];
            agents = next;
            onChange({ status: "ready", agents });
            return;
          }
          const cursor = page.pageInfo.nextCursor;
          if (!cursor || cursors.has(cursor)) throw new Error("Invalid agent directory cursor");
          cursors.add(cursor);
          page = await api.list({ page: { limit: 200, cursor }, signal: attempt.signal });
        }
      }
    } catch {
      fail();
    }
  }

  void observe();
  return () => {
    lifetime.abort();
    clearTimeout(retry);
  };
}

type Listener = (state: AgentAttentionState) => void;
type HostObservation = {
  readonly state: AgentAttentionState;
  listeners: Set<Listener>;
  stop: () => void;
};

const observations = new Map<string, HostObservation>();

function observeSharedHost(hostId: string): HostObservation {
  const listeners = new Set<Listener>();
  let state: AgentAttentionState = { status: "loading" };
  const stop = observeHost(hostId, next => {
    state = next;
    for (const listener of listeners) listener(next);
  });
  return { get state() { return state; }, listeners, stop };
}

function retainHost(hostId: string, listener: Listener): () => void {
  const observation = observations.get(hostId) ?? observeSharedHost(hostId);
  observations.set(hostId, observation);
  observation.listeners.add(listener);
  listener(observation.state);
  return () => {
    observation.listeners.delete(listener);
    if (observation.listeners.size > 0) return;
    observations.delete(hostId);
    observation.stop();
  };
}

/** Consumers pass online host IDs. Overlapping selections share one owned subscription per host. */
export function useHostAttentionStates(hostIds: readonly string[]): ReadonlyMap<string, AgentAttentionState> {
  const hostKey = JSON.stringify([...new Set(hostIds)].sort());
  const retained = useRef(new Map<string, () => void>());
  const [states, setStates] = useState<ReadonlyMap<string, AgentAttentionState>>(() => new Map());

  useEffect(() => {
    const hosts = new Set(JSON.parse(hostKey) as string[]);
    for (const [hostId, release] of retained.current) {
      if (hosts.has(hostId)) continue;
      retained.current.delete(hostId);
      release();
    }
    setStates(current => {
      const scoped = new Map([...current].filter(([hostId]) => hosts.has(hostId)));
      return scoped.size === current.size ? current : scoped;
    });
    for (const hostId of hosts) {
      if (retained.current.has(hostId)) continue;
      const release = retainHost(hostId, state => {
        setStates(current => {
          if (current.get(hostId) === state) return current;
          return new Map(current).set(hostId, state);
        });
      });
      retained.current.set(hostId, release);
    }
  }, [hostKey]);

  useEffect(() => {
    const active = retained.current;
    return () => {
      for (const release of active.values()) release();
      active.clear();
    };
  }, []);

  // Omit disconnected hosts in the first render, before the effects release their leases.
  return useMemo(() => {
    const hosts = new Set(JSON.parse(hostKey) as string[]);
    return new Map([...states].filter(([hostId]) => hosts.has(hostId)));
  }, [hostKey, states]);
}
