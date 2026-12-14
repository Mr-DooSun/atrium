// The AI app's own subagents of a team's live sessions, for the team map. Same stream and setting as
// the sidebar's subagent lines: off there means off here too.
import { useSettings } from "@getpaseo/plugin/client";
import type { ReactNode } from "react";
import type { TeamMember, TeamRecord, TeamSession } from "../../shared/team/model";
import type { SubagentSummary } from "../../shared/subagents/rpc";
import { sidebarSettings } from "../../shared/sidebar/settings";
import { sidebarFeatures } from "../../shared/sidebar/settings-logic";
import { useOwnHost } from "../own-host";
import { useSubagentMap } from "../subagent-feed";
import { summaryForAgent } from "../subagent-rows-logic";

/** `feed` must be mounted for the summaries to arrive. The stream only knows the plugin's own
 * daemon, so a team on another host gets none. */
export function useTeamSubagents(team: TeamRecord): {
  feed: ReactNode;
  subagents: (session: TeamSession | TeamMember) => SubagentSummary | null;
} {
  const { showSubagents } = sidebarFeatures(useSettings(sidebarSettings));
  const ownHost = useOwnHost();
  const enabled = showSubagents && ownHost !== null && ownHost === team.hostId;
  const { map, feed } = useSubagentMap(enabled ? ownHost : null);
  return {
    feed,
    subagents: session => enabled && session.agentId ? summaryForAgent(map, { id: session.agentId, hostId: team.hostId }, ownHost) : null,
  };
}
