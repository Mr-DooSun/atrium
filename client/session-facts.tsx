// What the sidebar's rows say about the sessions and workspaces around them: is one below still
// running, does one need an answer, does a team own it. Each row used to ask the SDK that itself, and
// an SDK list hook goes through every session, so one event cost rows × sessions. Here two hooks go
// through them once, and a row reads only its own few from the result and redraws only when its own
// answer changes.
import { createContext, useContext, useLayoutEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { useAgents, useWorkspaces, type AgentRef, type WorkspaceRef } from "@getpaseo/plugin/client";
import type { PluginAgentSnapshot, PluginWorkspaceSnapshot } from "@getpaseo/plugin";
import { hasTeamOwnershipHint } from "../shared/team/archive-rpc";
import type { Bucket } from "./look";
import { agentBucket, isAgentBusy, isAgentTurnActive, URGENT, workspaceBucket } from "./marks";
import { OwnHostContext } from "./own-host";

export interface AgentFact {
  ref: AgentRef;
  workspaceId: string;
  title: string | null;
  /** Its own state, before a permission request the host's directory knows of (see `bucketOf`). */
  bucket: Bucket;
  /** A turn is running. */
  active: boolean;
  /** A turn or background work is running. */
  busy: boolean;
  /** A helper session, not one with background work. */
  background: boolean;
  /** Its labels say a team owns it. */
  team: boolean;
}
export interface WorkspaceFact {
  ref: WorkspaceRef;
  project: string | null;
  bucket: Bucket;
  /** In the background or being archived: not a state to surface. */
  hidden: boolean;
  worktree: boolean;
  team: boolean;
}
/** Keyed by the refs' own keys, which name the host too: the same id on two hosts is two entries. */
export interface SessionFacts {
  agents: ReadonlyMap<string, AgentFact>;
  workspaces: ReadonlyMap<string, WorkspaceFact>;
}

// The hooks hand out refs only; the facts travel in the group keys, so a list changes (and the facts
// are read again) exactly when one of them does, not on every sign of life of a session.
type AgentKey = [string, string | null, Bucket, boolean, boolean, boolean, boolean];
export const agentFactKey = (a: PluginAgentSnapshot): string =>
  JSON.stringify([a.workspaceId, a.title, agentBucket(a), isAgentTurnActive(a.status), isAgentBusy(a), !!a.background, hasTeamOwnershipHint(a)] satisfies AgentKey);
type WorkspaceKey = [string | null, Bucket, boolean, boolean, boolean];
export const workspaceFactKey = (w: PluginWorkspaceSnapshot): string =>
  JSON.stringify([w.project?.key ?? null, workspaceBucket(w.indicator), !!w.background || !!w.archivingAt, w.kind === "worktree", hasTeamOwnershipHint(w)] satisfies WorkspaceKey);

type Groups<Ref> = readonly { key: string; items: readonly Ref[] }[];
export function sessionFacts(agentGroups: Groups<AgentRef>, workspaceGroups: Groups<WorkspaceRef>): SessionFacts {
  const agents = new Map<string, AgentFact>();
  for (const { key, items } of agentGroups) {
    const [workspaceId, title, bucket, active, busy, background, team] = JSON.parse(key) as AgentKey;
    for (const ref of items) agents.set(ref.key, { ref, workspaceId, title, bucket, active, busy, background, team });
  }
  const workspaces = new Map<string, WorkspaceFact>();
  for (const { key, items } of workspaceGroups) {
    const [project, bucket, hidden, worktree, team] = JSON.parse(key) as WorkspaceKey;
    for (const ref of items) workspaces.set(ref.key, { ref, project, bucket, hidden, worktree, team });
  }
  return { agents, workspaces };
}

// ── What rows ask ──────────────────────────────────────────────────────

type Pending = (ref: AgentRef) => boolean;
/** The same answer as `agentBucket(agent, pending)`: a failure outranks an open permission request. */
const bucketOf = (agent: AgentFact, pending: Pending): Bucket =>
  agent.bucket !== "failed" && pending(agent.ref) ? "needs_input" : agent.bucket;

/** How many of these agents are running now (the same "running" the rows' own marks show). */
export function runningAmong(facts: SessionFacts, keys: Iterable<string>, pending: Pending): number {
  let count = 0;
  for (const key of keys) {
    const agent = facts.agents.get(key);
    if (agent && bucketOf(agent, pending) === "running") count++;
  }
  return count;
}

/** Whether one of them still works, so that nothing above it is offered for archiving or deletion. */
export function anyBusy(facts: SessionFacts, keys: Iterable<string>): boolean {
  for (const key of keys) if (facts.agents.get(key)?.busy) return true;
  return false;
}

const moreUrgent = (a: number, b: Bucket): number => {
  const level = URGENT.indexOf(b);
  return level >= 0 && level < a ? level : a;
};

/** The most urgent state among these agents; "done" when none is urgent. */
export function urgentAmong(facts: SessionFacts, keys: Iterable<string>, pending: Pending): Bucket {
  let level = URGENT.length;
  for (const key of keys) {
    const agent = facts.agents.get(key);
    if (agent && !agent.background) level = moreUrgent(level, bucketOf(agent, pending));
  }
  return URGENT[level] ?? "done";
}

/** The same over the workspaces of these projects, by Paseo's own state of each. */
export function urgentInProjects(facts: SessionFacts, projects: ReadonlySet<string>, live: (ref: WorkspaceRef) => boolean): Bucket {
  let level = URGENT.length;
  for (const workspace of facts.workspaces.values()) {
    if (!workspace.hidden && workspace.project !== null && projects.has(workspace.project) && live(workspace.ref)) level = moreUrgent(level, workspace.bucket);
  }
  return URGENT[level] ?? "done";
}

export function workspacesAmong(facts: SessionFacts, keys: Iterable<string>): { refs: WorkspaceRef[]; worktrees: number } {
  const found = [...keys].flatMap(key => facts.workspaces.get(key) ?? []);
  return { refs: found.map(workspace => workspace.ref), worktrees: found.filter(workspace => workspace.worktree).length };
}

type Target = { kind: "agent" | "workspace" | "team"; ref: { hostId: string; id: string }; emptied: { refs: readonly WorkspaceRef[] } };

/** The agents among `keys` on the archive target's host. */
export function agentsOnHost(facts: SessionFacts, hostId: string, keys: Iterable<string>): AgentFact[] {
  return [...keys].flatMap(key => { const agent = facts.agents.get(key); return agent?.ref.hostId === hostId ? [agent] : []; });
}

/** Whether anything the archive would take says a team owns it. */
export function teamOwned(facts: SessionFacts, target: Target | null, affected?: ReadonlySet<string>): boolean {
  if (!target) return false;
  const { hostId, id } = target.ref;
  if (affected && agentsOnHost(facts, hostId, affected).some(agent => agent.team)) return true;
  if (target.emptied.refs.some(ref => ref.hostId === hostId && facts.workspaces.get(ref.key)?.team)) return true;
  if (target.kind === "team") return false;
  for (const agent of facts.agents.values()) {
    if (agent.team && agent.ref.hostId === hostId && (target.kind === "agent" ? agent.ref.id : agent.workspaceId) === id) return true;
  }
  if (target.kind === "workspace") for (const workspace of facts.workspaces.values()) {
    if (workspace.team && workspace.ref.hostId === hostId && workspace.ref.id === id) return true;
  }
  return false;
}

// ── Sharing them with the rows ─────────────────────────────────────────

export interface FactsStore { read(): SessionFacts; set(next: SessionFacts): void; subscribe(listener: () => void): () => void }
export function createFactsStore(initial: SessionFacts): FactsStore {
  let facts = initial;
  const listeners = new Set<() => void>();
  return {
    read: () => facts,
    set(next) {
      if (next === facts) return;
      facts = next;
      for (const listener of [...listeners]) listener();
    },
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
}

const FactsContext = createContext<FactsStore>(createFactsStore({ agents: new Map(), workspaces: new Map() }));

/** Around everything the sidebar draws. Only this component redraws when a fact changes: `children`
 * stay the same elements, and the rows are told through the store before the screen is painted. */
export function SessionFactsProvider({ ownHost, children }: { ownHost: string | null; children: ReactNode }) {
  const agents = useAgents({ groupBy: agentFactKey });
  const workspaces = useWorkspaces({ groupBy: workspaceFactKey });
  const facts = useMemo(() => sessionFacts(agents, workspaces), [agents, workspaces]);
  const [store] = useState(() => createFactsStore(facts));
  useLayoutEffect(() => store.set(facts), [store, facts]);
  return <OwnHostContext.Provider value={ownHost}><FactsContext.Provider value={store}>{children}</FactsContext.Provider></OwnHostContext.Provider>;
}

/** The store itself, to read the newest facts at the moment something is done rather than drawn. */
export const useFactsStore = (): FactsStore => useContext(FactsContext);

/** One answer from the facts. It must be a plain value: the row redraws when it is not the same as before. */
export function useSessionFacts<T extends string | number | boolean>(ask: (facts: SessionFacts) => T): T {
  const store = useFactsStore();
  const answer = () => ask(store.read());
  return useSyncExternalStore(store.subscribe, answer, answer);
}
