// The automatic teams of the selected hosts (sessions with children, subagents or background work that were not
// made into an Atrium team), shared by the Agent Teams list and its sidebar row so both count the same.
import { useAgents } from "@getpaseo/plugin/client";
import { useHostAttentionStates } from "../host-attention-feed";
import { useRemoteSubagents } from "./directory-subagents";
import { useExistingSubagents } from "../subagent-feed";
import { subagentLookup, type SubagentLookup } from "../subagent-rows-logic";
import { autoAgentSnapshot, autoWorkCandidates, detectAutoTeams, type AutoAgent, type AutoTeam } from "./auto-team-logic";
import { useShownBackgroundCounts } from "./background-work";

/** Core sessions are host-scoped. The sidebar's existing subagent stream only covers this installation. */
export function useDirectoryAutoTeams(hostIds: readonly string[], ownHostId: string): { agents: AutoAgent[]; teams: AutoTeam[]; subagents: SubagentLookup } {
  const summaries = useExistingSubagents(ownHostId);
  const remote = useRemoteSubagents(hostIds, ownHostId);
  const groups = useAgents({
    hosts: hostIds,
    groupBy: agent => {
      const snapshot = autoAgentSnapshot(agent);
      return snapshot ? JSON.stringify(snapshot) : [];
    },
  });
  // The lightweight agent snapshot can still say running while the provider has a pending
  // permission. Read that request from the same host-specific feed as the filter.
  const attention = useHostAttentionStates(hostIds);
  const agents = groups.map(group => JSON.parse(group.key) as AutoAgent).filter(agent =>
    attention.get(agent.hostId)?.ids?.has(agent.id) ?? true,
  ).map(agent => {
    const state = attention.get(agent.hostId);
    const pending = state?.status === "ready" && state.agents.get(agent.id);
    return pending && (pending.requests.length || pending.reply) ? { ...agent, status: "blocked" as const } : agent;
  });
  // Heartbeats count in the snapshot too; only shells and monitors make a lone session a team.
  const work = useShownBackgroundCounts(autoWorkCandidates(agents));
  const teams = hostIds.flatMap(id => detectAutoTeams(
    agents.filter(agent => agent.hostId === id), id === ownHostId ? summaries : remote(id), id, work,
  ));
  return { agents, teams, subagents: subagentLookup(summaries, ownHostId, remote) };
}
