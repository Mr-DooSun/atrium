// The automatic teams of a host (sessions with children, subagents or background work that were not
// made into an Atrium team), shared by the Agent Teams list and its sidebar row so both count the same.
import { useAgents } from "@getpaseo/plugin/client";
import { useExistingSubagents } from "../subagent-feed";
import { autoAgentSnapshot, autoWorkCandidates, detectAutoTeams, type AutoAgent, type AutoTeam } from "./auto-team-logic";
import { useShownBackgroundCounts } from "./background-work";

/** `agents`: every live session of the host outside Atrium teams (lone ones too); `teams`: those that form a team. */
export function useAutoTeams(hostId: string): { agents: AutoAgent[]; teams: AutoTeam[] } {
  const summaries = useExistingSubagents(hostId);
  const groups = useAgents({
    where: agent => agent.hostId === hostId,
    groupBy: agent => {
      const snapshot = autoAgentSnapshot(agent);
      return snapshot ? JSON.stringify(snapshot) : [];
    },
  });
  const agents = groups.map(group => JSON.parse(group.key) as AutoAgent);
  // Heartbeats count in the snapshot too; only shells and monitors make a lone session a team.
  const work = useShownBackgroundCounts(autoWorkCandidates(agents));
  return { agents, teams: detectAutoTeams(agents, summaries, hostId, work) };
}
