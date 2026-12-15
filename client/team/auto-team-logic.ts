import type { PluginAgentSnapshot } from "@getpaseo/plugin";
import { backgroundCount, runningSubagentCount, summaryForAgent, type SubagentMap } from "../subagent-rows-logic";

type Snapshot = Pick<PluginAgentSnapshot, "id" | "hostId" | "workspaceId" | "title" | "labels" | "metadata" |
  "status" | "attentionReason" | "background" | "backgroundWork" | "updatedAt" | "parentAgentId"> & Partial<Pick<PluginAgentSnapshot, "provider">> & {
    parentAgent: { hostId: string; id: string } | null;
    archivedAt?: string | null; // useAgents already omits archived sessions.
  };

/** Project only fields that affect the directory. A changed group key updates even stable refs. */
export function autoAgentSnapshot(agent: Snapshot) {
  const { hostId, id, workspaceId, labels, metadata, parentAgent, updatedAt } = agent;
  if (agent.status === "closed" || agent.background || agent.archivedAt || "atrium.team.session" in labels ||
      "atrium.team-session-id" in labels || "atrium.team.session" in metadata) return null;
  // An unresolved parent is not a root. Never infer a link from a bare id, role or workspace.
  if (parentAgent ? parentAgent.hostId !== hostId : agent.parentAgentId || labels["paseo.parent-agent-id"]) return null;
  const title = agent.title?.trim() || "";
  const status = agent.attentionReason === "permission" ? "blocked" : agent.status === "error" ? "failed" :
    agent.status === "running" || agent.status === "initializing" ? "running" : "idle";
  // The provider profile, for its mark on the map; absent on snapshots that do not say.
  const provider: string | undefined = agent.provider || undefined;
  return { hostId, id, workspaceId, title, role: labels.role?.trim() || title, parentId: parentAgent?.id ?? null,
    status, updatedAt, backgroundCount: backgroundCount(agent), ...(provider ? { provider } : {}) } as const;
}

export type AutoAgent = NonNullable<ReturnType<typeof autoAgentSnapshot>>;
export type AutoSession = AutoAgent & { depth: number; subagentCount: number };
export type AutoTeam = { id: string; leader: AutoSession; members: AutoSession[] };

const key = (host: string, id: string) => JSON.stringify([host, id]);

/** Sessions whose snapshot counts background work, to confirm what kind it is (see `detectAutoTeams`). */
export function autoWorkCandidates(agents: readonly (AutoAgent | null)[]): AutoAgent[] {
  return agents.flatMap(agent => agent && agent.backgroundCount > 0 ? [agent] : []);
}

/** Key for `work` in `detectAutoTeams`. */
export const autoWorkKey = (agent: Pick<AutoAgent, "hostId" | "id">) => JSON.stringify([agent.hostId, agent.id]);

/** Walk only from real roots. Detached branches and cycles cannot be reached from a root.
 * `work` holds the shells and monitors each session's background list showed (keyed by
 * `autoWorkKey`). The snapshot's count also counts heartbeats, so with `work` a session's background
 * count is only what was confirmed there, and an unconfirmed one counts none: a lone session with
 * only a heartbeat is not a team. Without `work` the snapshot count is used as is. */
export function detectAutoTeams(agents: readonly (AutoAgent | null)[], summaries: SubagentMap, ownHost: string | null,
  work?: ReadonlyMap<string, number>): AutoTeam[] {
  const children = new Map<string, AutoAgent[]>();
  const roots: AutoAgent[] = [];
  for (const agent of agents) {
    if (!agent) continue;
    if (agent.parentId === null) roots.push(agent);
    else {
      const parent = key(agent.hostId, agent.parentId);
      const list = children.get(parent) ?? [];
      list.push(agent);
      children.set(parent, list);
    }
  }
  const session = (agent: AutoAgent, depth: number): AutoSession => ({
    ...agent, depth, subagentCount: runningSubagentCount(summaryForAgent(summaries, agent, ownHost)),
    backgroundCount: work ? Math.min(agent.backgroundCount, work.get(autoWorkKey(agent)) ?? 0) : agent.backgroundCount,
  });
  const teams: AutoTeam[] = [];
  for (const root of roots) {
    const leader = session(root, 0);
    const rootKey = key(root.hostId, root.id);
    if (!children.has(rootKey) && !leader.subagentCount && !leader.backgroundCount) continue;
    const queue = [leader];
    for (const parent of queue) {
      for (const child of children.get(key(parent.hostId, parent.id)) ?? []) queue.push(session(child, parent.depth + 1));
    }
    teams.push({ id: "auto:" + rootKey, leader, members: queue.slice(1) });
  }
  return teams;
}
