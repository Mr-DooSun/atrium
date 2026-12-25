import { useEffect, useMemo, useRef, useState } from "react";
import { getPaseoClient } from "@getpaseo/plugin/client";
import type { AgentAttention, AgentAttentionState } from "./host-attention";
import { keepSame } from "./keep-same";

type Agents = ReturnType<typeof getPaseoClient>["agents"];
type Snapshot = Awaited<ReturnType<Agents["list"]>>;
type Agent = Snapshot["entries"][number]["agent"];

function attentionOf(agent: Agent): AgentAttention | undefined {
  if (agent.archivedAt || agent.internal || agent.background) return undefined;
  const requests = agent.pendingPermissions.map(request => request.id);
  const reply = requests.length > 0 || (agent.requiresAttention === true && agent.attentionReason === "permission");
  const finished = !requests.length && agent.requiresAttention === true && agent.attentionReason === "finished" &&
    !agent.activeTurn && (agent.status === "idle" || agent.status === "closed");
  if (reply || finished) return { requests, reply, finished };
}

function sameAttention(previous: AgentAttention | undefined, next: AgentAttention | undefined) {
  if (!previous || !next) return previous === next;
  return previous.reply === next.reply && previous.finished === next.finished &&
    previous.requests.length === next.requests.length && previous.requests.every((id, i) => id === next.requests[i]);
}

type Kind = "agents" | "workspaces" | "history";
type WorkspacePage = Awaited<ReturnType<ReturnType<typeof getPaseoClient>["workspaces"]["list"]>>;
type Page = Snapshot | WorkspacePage;
type WorkspaceName = { title: string | null; name: string };
/** `known`: every id this host's directory has listed. An id in `known` but not in `ids` is
 * confirmed gone; an id in neither is simply unknown to this (possibly stale) directory. */
export type DirectoryState = AgentAttentionState & { names?: ReadonlyMap<string, WorkspaceName>; known?: ReadonlySet<string> };
type Placement = { workspaceId: string; archived: boolean };
type Change = { id: string; placement?: Placement; present: boolean; attention?: AgentAttention; name?: WorkspaceName };

function workspaceChange(workspace: WorkspacePage["entries"][number]): Change {
  const { id, title, name, archivingAt, background, internal } = workspace;
  const present = !archivingAt && !background && !internal;
  return { id, present, name: present ? { title: title ?? null, name } : undefined };
}

function agentChange(agent: Agent): Change {
  return { id: agent.id, present: !agent.archivedAt && !agent.internal && !agent.background, attention: attentionOf(agent) };
}

// A workspace can survive an archive initiated outside this sidebar. Keep only the
// host-local session placements, never titles, messages or a second copy of the snapshots.
function historyChange(agent: Agent): Change {
  const archived = !!agent.archivedAt;
  const placement = agent.workspaceId && (!archived || (!agent.internal && !agent.background))
    ? { workspaceId: agent.workspaceId, archived } : undefined;
  return { id: agent.id, present: !!placement, placement };
}

function completedIds(placements: ReadonlyMap<string, Placement>) {
  const history = new Set<string>();
  const active = new Set<string>();
  for (const { workspaceId, archived } of placements.values()) (archived ? history : active).add(workspaceId);
  for (const id of active) history.delete(id);
  return history;
}

function observeHost(hostId: string, kind: Kind, onChange: (state: DirectoryState) => void) {
  let lifetime: AbortController;
  let retry: ReturnType<typeof setTimeout> | undefined;
  // Outlives each attempt, so a failed retry still knows which rows were confirmed gone.
  let known = new Set<string>();
  function remember(present: Iterable<string>) {
    let next: Set<string> | undefined;
    for (const id of present) if (!known.has(id)) (next ??= new Set(known)).add(id);
    if (next) known = next;
  }

  function stop() {
    lifetime?.abort();
    clearTimeout(retry);
  }

  async function observe() {
    stop();
    const attempt = new AbortController();
    lifetime = attempt;
    const { signal } = attempt;
    let version = 0;
    let pending: Change[] = [];
    let ids: Set<string> | undefined;
    let attention = new Map<string, AgentAttention>();
    let names = new Map<string, WorkspaceName>();
    const placements = new Map<string, Placement>();
    let generation: string | undefined;
    let floor = 0;
    const sequences = new Map<string, number>();

    function fail() {
      if (signal.aborted) return;
      attempt.abort();
      onChange({ status: "error" });
      retry = setTimeout(() => void observe(), 10_000);
    }

    function publish(change: Change) {
      if (!ids) {
        pending.push(change);
        return;
      }
      const { id, present } = change;
      if (kind === "history") {
        const previous = placements.get(id);
        if (previous?.workspaceId === change.placement?.workspaceId && previous?.archived === change.placement?.archived) return;
        if (change.placement) placements.set(id, change.placement);
        else placements.delete(id);
        ids = completedIds(placements);
        onChange({ status: "ready", agents: attention, ids, names, known });
        return;
      }
      const previous = names.get(id);
      const renamed = previous?.title !== change.name?.title || previous?.name !== change.name?.name;
      const markChanged = !sameAttention(attention.get(id), change.attention);
      if (ids.has(id) === present && !renamed && !markChanged) return;
      if (renamed) {
        names = new Map(names);
        if (change.name) names.set(id, change.name);
        else names.delete(id);
      }
      if (ids.has(id) !== present) {
        ids = new Set(ids);
        if (present) ids.add(id);
        else ids.delete(id);
      }
      if (present) remember([id]);
      if (markChanged) {
        attention = new Map(attention);
        if (change.attention) attention.set(id, change.attention);
        else attention.delete(id);
      }
      onChange({ status: "ready", agents: attention, ids, names, known });
    }

    try {
      const api = getPaseoClient(hostId);
      // Use the existing agent attention stream for membership too. A workspace can
      // outlive its last agent, so only its own directory can remove that row.
      // Without sync the daemon sends unversioned events. An empty cursor asks for
      // a complete snapshot on every (re)connect, followed by versioned changes.
      const options = { page: { limit: 200 }, sync: {}, subscribe: {}, signal };
      // Filtered history cannot use the active directory's sync cursor.
      const history = { filter: { includeArchived: true, includeBackground: true }, includeBackground: true, signal };
      const { subscription } = kind === "history"
        ? await api.agents.list({ ...history, page: options.page, subscribe: {} })
        : kind === "agents"
          ? await api.agents.list({ ...options, scope: "active" })
          : await api.workspaces.list(options);
      if (signal.aborted) {
        await subscription.release();
        return;
      }
      // Workspace list options on older SDKs do not declare AbortSignal. Always
      // release the owned handle as well (Paseo release is idempotent).
      signal.addEventListener("abort", () => void subscription.release?.().catch(() => {}), { once: true });
      subscription.subscribe({
        snapshot(first: Page) {
          if (signal.aborted) return;
          const current = ++version;
          ids = undefined;
          pending = [];
          sequences.clear();
          const sync = (first as Page & { sync?: { generation: string; headSeq: number } }).sync;
          generation = sync?.generation;
          floor = sync?.headSeq ?? 0;
          void readSnapshot(first, current).catch(() => {
            if (current === version) fail();
          });
        },
        update(message) {
          if (signal.aborted) return;
          let change: Change;
          if (message.type === "agent_update" && kind !== "workspaces") {
            const u = message.payload;
            change = u.kind === "remove" ? { id: u.agentId, present: false }
              : kind === "history" ? historyChange(u.agent) : agentChange(u.agent);
          } else if (message.type === "workspace_update" && kind === "workspaces") {
            const u = message.payload;
            change = u.kind === "upsert" ? workspaceChange(u.workspace) : { id: u.id, present: false };
          } else return;
          // Sequence numbers are optional and need not be contiguous across filtered rows.
          const { seq, generation: incoming } = message.payload;
          if (incoming && generation && incoming !== generation) return void observe();
          generation ??= incoming;
          if (seq !== undefined) {
            if (seq <= (sequences.get(change.id) ?? floor)) return;
            sequences.set(change.id, seq);
          }
          publish(change);
        },
        error: fail,
      });

      async function readSnapshot(first: Page, current: number) {
        const next = new Set<string>();
        const marks = new Map<string, AgentAttention>();
        const titles = new Map<string, WorkspaceName>();
        placements.clear();
        function apply({ id, present, attention, name, placement }: Change) {
          if (kind === "history") {
            if (placement) placements.set(id, placement);
            else placements.delete(id);
            return;
          }
          if (name) titles.set(id, name);
          else titles.delete(id);
          if (present) next.add(id);
          else next.delete(id);
          if (attention) marks.set(id, attention);
          else marks.delete(id);
        }
        const cursors = new Set<string>();
        let page = first;
        while (!signal.aborted && current === version) {
          for (const entry of page.entries) {
            if ("agent" in entry) apply(kind === "history" ? historyChange(entry.agent) : agentChange(entry.agent));
            else apply(workspaceChange(entry));
          }
          if (!page.pageInfo.hasMore) {
            for (const change of pending) apply(change);
            pending = [];
            ids = kind === "history" ? completedIds(placements) : next;
            attention = marks;
            names = titles;
            if (kind !== "history") remember(next);
            onChange({ status: "ready", agents: marks, ids, names, known });
            return;
          }
          const cursor = page.pageInfo.nextCursor;
          if (!cursor || cursors.has(cursor)) throw new Error("Invalid directory cursor");
          cursors.add(cursor);
          const options = { page: { limit: 200, cursor }, signal };
          page = kind === "history" ? await api.agents.list({ ...history, page: options.page })
            : kind === "agents" ? await api.agents.list({ ...options, scope: "active" })
            : await api.workspaces.list(options);
        }
      }
    } catch {
      fail();
    }
  }

  void observe();
  return { stop, refresh: () => void observe() };
}

type Listener = (state: DirectoryState) => void;
type HostObservation = {
  readonly state: DirectoryState;
  listeners: Set<Listener>;
  stop: () => void;
  refresh: () => void;
};

const observations = { history: new Map<string, HostObservation>(), agents: new Map<string, HostObservation>(), workspaces: new Map<string, HostObservation>() };

export function refreshHostDirectories(hostId: string) {
  observations.agents.get(hostId)?.refresh();
  observations.history.get(hostId)?.refresh();
  observations.workspaces.get(hostId)?.refresh();
}

// How long an SDK row may be missing from a complete directory before the directory is re-read.
// A healthy stream delivers the matching upsert well within this window.
export const RECONCILE_DELAY_MS = 1500;
const reconciled = { agents: new Map<string, Set<string>>(), workspaces: new Map<string, Set<string>>() };

/** Paseo lists a row this host's complete directory has never confirmed. Either the directory
 * stream went stale (a mobile app resumed, a relay dropped updates without an error) and the row
 * is new, or the row is a ghost the directory already dropped. After a short grace period re-read
 * the directory once. Each id is checked once per host, so a real ghost cannot cause a loop. */
export function reconcileDirectory(hostId: string, kind: "agents" | "workspaces", id: string) {
  const seen = reconciled[kind].get(hostId) ?? new Set<string>();
  if (seen.has(id)) return;
  seen.add(id);
  reconciled[kind].set(hostId, seen);
  setTimeout(() => {
    const observation = observations[kind].get(hostId);
    const ids = observation?.state.ids;
    if (!observation || !ids || ids.has(id)) return;
    observation.refresh();
  }, RECONCILE_DELAY_MS);
}

function observeSharedHost(hostId: string, kind: Kind): HostObservation {
  const listeners = new Set<Listener>();
  let state: DirectoryState = { status: "loading" };
  const controls = observeHost(hostId, kind, next => {
    // A failed retry is not a restore. Keep confirmed membership and names within
    // this lease, and retire stale attention counts until the next snapshot.
    // Many events (and every re-read) change nothing the sidebar shows: those wake no one.
    const kept = keepSame(state, next.status === "error" ? { ...next, ids: state.ids, names: state.names, known: state.known } : next);
    if (kept === state) return;
    state = kept;
    for (const listener of listeners) listener(state);
  });
  return { get state() { return state; }, listeners, ...controls };
}

function retainHost(hostId: string, kind: Kind, listener: Listener): () => void {
  const pool = observations[kind];
  const observation = pool.get(hostId) ?? observeSharedHost(hostId, kind);
  pool.set(hostId, observation);
  observation.listeners.add(listener);
  listener(observation.state);
  return () => {
    observation.listeners.delete(listener);
    if (observation.listeners.size > 0) return;
    pool.delete(hostId);
    observation.stop();
  };
}

/** Consumers pass online host IDs. Overlapping selections share one owned subscription per host. */
export function useHostAttentionStates(hostIds: readonly string[]) {
  return useDirectoryStates(hostIds, "agents");
}

export function useWorktreeHistory(hostIds: readonly string[]) {
  return useDirectoryStates(hostIds, "history");
}

export function useWorkspaceStates(hostIds: readonly string[]) {
  return useDirectoryStates(hostIds, "workspaces");
}

function useDirectoryStates(hostIds: readonly string[], kind: Kind): ReadonlyMap<string, DirectoryState> {
  const hostKey = JSON.stringify([...new Set(hostIds)].sort());
  const retained = useRef(new Map<string, () => void>());
  const [states, setStates] = useState<ReadonlyMap<string, DirectoryState>>(() => new Map());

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
    // The phone (Hermes) runs a loop's `const` as one variable for the whole function, so a
    // callback made in the loop and called later would store every host's state under the last
    // host. Each host's callback is made by a function that takes the host as an argument.
    const receiver = (hostId: string) => (state: DirectoryState) => setStates(current => {
      if (current.get(hostId) === state) return current;
      return new Map(current).set(hostId, state);
    });
    for (const hostId of hosts) {
      if (retained.current.has(hostId)) continue;
      retained.current.set(hostId, retainHost(hostId, kind, receiver(hostId)));
    }
  }, [hostKey, kind]);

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
