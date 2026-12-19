// The AI app's own subagents of a team's live sessions, for the team map. Same streams and setting
// as the sidebar's subagent lines: off there means off here too.
import { useSettings } from "@getpaseo/plugin/client";
import { useMemo, type ReactNode } from "react";
import type { TeamMember, TeamRecord, TeamSession } from "../../shared/team/model";
import type { SubagentSummary } from "../../shared/subagents/rpc";
import { sidebarSettings } from "../../shared/sidebar/settings";
import { sidebarFeatures } from "../../shared/sidebar/settings-logic";
import { useOwnHost } from "../own-host";
import { useSubagentMap } from "../subagent-feed";
import { subagentLookup } from "../subagent-rows-logic";
import { useRemoteSubagents } from "./directory-subagents";

/** `feed` must be mounted for the own host's summaries to arrive. A team on another host reads
 * the stream of the Atrium installed there, like the sidebar does. */
export function useTeamSubagents(team: TeamRecord): {
  feed: ReactNode;
  subagents: (session: TeamSession | TeamMember) => SubagentSummary | null;
} {
  const { showSubagents } = sidebarFeatures(useSettings(sidebarSettings));
  const ownHost = useOwnHost();
  const local = showSubagents && ownHost !== null && ownHost === team.hostId;
  const { map, feed } = useSubagentMap(local ? ownHost : null);
  const hostIds = useMemo(() => [team.hostId], [team.hostId]);
  const remote = useRemoteSubagents(hostIds, ownHost ?? "");
  const lookup = useMemo(() => subagentLookup(map, ownHost, remote), [map, ownHost, remote]);
  return {
    feed,
    subagents: session => showSubagents && session.agentId ? lookup({ id: session.agentId, hostId: team.hostId }) : null,
  };
}
