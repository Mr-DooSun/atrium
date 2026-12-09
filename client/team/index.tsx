import type { PluginClientContext } from "@getpaseo/plugin/client";
import { onOpenTeamScreen } from "./open-bus";
import { onOpenTeamPanel } from "./panel-bus";
import { listTeams } from "../../shared/team/rpc";
import { findManagementTeam } from "./management-logic";
import { TeamManagementPanel } from "./management-panel";
import { TeamScreen } from "./screen";
import { teamText } from "./strings";

export const TEAM_SCREEN = "team-create";
export const TEAM_PANEL = "team-management";

export function registerTeam(client: PluginClientContext): () => void {
  const removeScreen = client.addScreen({ id: TEAM_SCREEN, title: (params) => teamText.message(params.teamId ? "manageTeam" : "createTeam"), Component: TeamScreen });
  const removeOpen = onOpenTeamScreen(({ hostId, projectId, workspaceId, teamId }) => {
    client.openScreen({ screenId: TEAM_SCREEN, params: {
      hostId, projectId,
      ...(workspaceId ? { workspaceId } : {}),
      ...(teamId ? { teamId } : {}),
    } });
  });
  const removePanel = client.addAgentPanel({ id: TEAM_PANEL, title: teamText.message("manageTeam"), icon: "Users", Component: TeamManagementPanel });
  let alive = true;
  let generation = 0;
  const removeOpenPanel = onOpenTeamPanel(({ hostId, workspaceId, agentId }) => {
    // Plugin openPanel has no host argument. Verify that this installation's RPC host owns the
    // requested session; a matching agent ID on another host is not sufficient.
    const requested = ++generation;
    void client.rpc(listTeams, { hostId }).then((result) => {
      if (alive && requested === generation && result.status === "ready" && result.collection.hostId === hostId &&
          findManagementTeam(result.collection.teams, hostId, workspaceId, agentId)) {
        client.openPanel(TEAM_PANEL, { workspaceId, agentId, location: "workspace" });
      }
    }).catch(() => { /* The selected screen remains available when the host or session is gone. */ });
  });
  return () => { alive = false; removeOpenPanel(); removeOpen(); void removePanel(); void removeScreen(); };
}
