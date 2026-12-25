import { useEffect, useMemo } from "react";
import { getPaseoClient, useHosts } from "@getpaseo/plugin/client";
import { useKeptState } from "./kept-state";

type AgentHandle = ReturnType<ReturnType<typeof getPaseoClient>["agents"]["ref"]>;
/** One open permission request: a tool to allow, a plan to approve, a question to answer. */
export type PermissionRequest = NonNullable<AgentHandle["pendingPermissions"]>[number];
export type PermissionResponse = Parameters<AgentHandle["respondToPermission"]>[0]["response"];

/** Open requests by host, then by agent id; agents with none are left out. */
export type PermissionRequests = ReadonlyMap<string, ReadonlyMap<string, readonly PermissionRequest[]>>;

const NO_REQUESTS: readonly PermissionRequest[] = [];

/**
 * The open permission requests of every running agent on the online hosts, kept live. The agent
 * directory carries them in full, unlike PluginAgentSnapshot.
 */
export function usePermissionRequests(): PermissionRequests {
  const hosts = useHosts();
  const onlineHosts = JSON.stringify(hosts.filter((host) => host.status === "online").map((host) => host.serverId).sort());
  const [requests, changeRequests] = useKeptState<PermissionRequests>(() => new Map());

  useEffect(() => {
    const lifetime = new AbortController();
    changeRequests((current) => current.size === 0 ? current : new Map());
    // One function per host: the phone (Hermes) runs a loop's `const` as one variable, so the
    // callbacks below would otherwise publish every host's requests under the last host.
    const watch = (hostId: string) => {
      const publish = (change: (previous: ReadonlyMap<string, readonly PermissionRequest[]>) => ReadonlyMap<string, readonly PermissionRequest[]>) => {
        if (lifetime.signal.aborted) return;
        changeRequests((current) => {
          const previous = current.get(hostId) ?? new Map<string, readonly PermissionRequest[]>();
          const next = change(previous);
          if (next === previous || (next.size === 0 && !current.has(hostId))) return current;
          const result = new Map(current);
          if (next.size === 0) result.delete(hostId);
          else result.set(hostId, next);
          return result;
        });
      };

      async function observe() {
        const { subscription } = await getPaseoClient(hostId).agents.list({
          filter: { statuses: ["running", "initializing"] },
          subscribe: {},
          signal: lifetime.signal,
        });
        if (lifetime.signal.aborted) {
          await subscription.release();
          return;
        }
        subscription.subscribe({
          snapshot({ entries }) {
            const next = new Map<string, readonly PermissionRequest[]>();
            for (const { agent } of entries) if (agent.pendingPermissions.length > 0) next.set(agent.id, agent.pendingPermissions);
            publish(() => next);
          },
          update(message) {
            if (message.type !== "agent_update") return;
            const update = message.payload;
            const id = update.kind === "upsert" ? update.agent.id : update.agentId;
            const open = update.kind === "upsert" ? update.agent.pendingPermissions : NO_REQUESTS;
            publish((previous) => {
              const had = previous.get(id) ?? NO_REQUESTS;
              if (had.length === 0 && open.length === 0) return previous;
              if (sameRequests(had, open)) return previous;
              const next = new Map(previous);
              if (open.length > 0) next.set(id, open);
              else next.delete(id);
              return next;
            });
          },
          error() {
            publish(() => new Map());
          },
        });
      }
      void observe().catch(() => publish(() => new Map()));
    };
    for (const hostId of JSON.parse(onlineHosts) as string[]) watch(hostId);

    return () => lifetime.abort();
  }, [onlineHosts, changeRequests]);

  return requests;
}

/** Same requests by id, in the same order: an upsert that changed nothing else keeps the old list. */
export function sameRequests(a: readonly { id: string }[], b: readonly { id: string }[]): boolean {
  return a.length === b.length && a.every((r, i) => r.id === b[i].id);
}

/** Just which agents wait, by host (the sidebar's and the panes' status marks). */
export function waitingAgents(requests: PermissionRequests): ReadonlyMap<string, ReadonlySet<string>> {
  const out = new Map<string, ReadonlySet<string>>();
  for (const [hostId, byAgent] of requests) out.set(hostId, new Set(byAgent.keys()));
  return out;
}

/** The agents with a permission request open, by host. */
export function usePendingPermissions(): ReadonlyMap<string, ReadonlySet<string>> {
  const requests = usePermissionRequests();
  return useMemo(() => waitingAgents(requests), [requests]);
}

/** Answers one of an agent's open requests on its host. */
export function respondToPermission(hostId: string, agentId: string, requestId: string, response: PermissionResponse): Promise<void> {
  return getPaseoClient(hostId).agents.ref(agentId).respondToPermission({ requestId, response });
}
