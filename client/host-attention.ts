import type { PluginHostSummary } from "@getpaseo/plugin/client";
import type { TeamHost } from "./team/host-routes";
import { teamAttention } from "./team/status";

export interface AgentAttention {
  requests: readonly string[];
  reply: boolean;
  finished: boolean;
}

export type AgentAttentionState =
  | { status: "ready"; ids?: ReadonlySet<string>; agents: ReadonlyMap<string, AgentAttention> }
  | { status: "loading" | "error"; ids?: ReadonlySet<string> };

export interface HostAttention {
  reply: number;
  finished: number;
  issues: readonly AttentionIssue[];
}

export type AttentionIssue = "offline" | "loading" | "session-error" | "team-error" | "team-unavailable" | "team-not-installed";

export function summarizeHostAttention(
  hosts: readonly PluginHostSummary[],
  agentStates: ReadonlyMap<string, AgentAttentionState>,
  teamStates: readonly TeamHost[],
): { all: HostAttention; byHost: ReadonlyMap<string, HostAttention> } {
  const byHost = new Map<string, HostAttention>();
  const teams = new Map(teamStates.map(state => [state.hostId, state]));
  const allIssues = new Set<AttentionIssue>();
  const all = { reply: 0, finished: 0, issues: [] as readonly AttentionIssue[] };

  for (const { serverId, status } of hosts) {
    const issues: AttentionIssue[] = [];
    const summary = { reply: 0, finished: 0, issues };
    byHost.set(serverId, summary);
    if (status !== "online") {
      issues.push(status === "connecting" ? "loading" : "offline");
    } else {
      const agents = agentStates.get(serverId);
      const team = teams.get(serverId);
      if (!agents || agents.status === "loading") issues.push("loading");
      if (agents?.status === "error") issues.push("session-error");
      if (team?.status === "loading") issues.push("loading");
      if (team?.status === "error") issues.push("team-error");
      if (!team || team.status === "offline" || team.status === "unavailable") issues.push("team-unavailable");
      if (team?.status === "not-installed") issues.push("team-not-installed");

      const fromTeams = teamAttention(team?.status === "ready" ? team.records : [], serverId);
      summary.reply = fromTeams.approvals;
      summary.finished = fromTeams.reports;
      if (agents?.status === "ready") {
        for (const [id, agent] of agents.agents) {
          if (fromTeams.excludedSessions.has(id)) continue;
          // Permission/answer requests have real request IDs. The attention flag is a fallback
          // for providers that signal the wait without exposing a request.
          summary.reply += new Set(agent.requests).size || Number(agent.reply);
          if (agent.finished && !fromTeams.representedFinishes.has(id)) summary.finished++;
        }
      }
    }
    all.reply += summary.reply;
    all.finished += summary.finished;
    for (const issue of issues) allIssues.add(issue);
  }
  all.issues = [...allIssues];
  return { all, byHost };
}
