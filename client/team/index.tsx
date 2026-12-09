import type { PluginClientContext } from "@getpaseo/plugin/client";
import { onOpenTeamScreen } from "./open-bus";
import { TeamScreen } from "./screen";
import { teamText } from "./strings";

export const TEAM_SCREEN = "team-create";

export function registerTeam(client: PluginClientContext): () => void {
  const removeScreen = client.addScreen({ id: TEAM_SCREEN, title: (params) => teamText.message(params.teamId ? "manageTeam" : "createTeam"), Component: TeamScreen });
  const removeOpen = onOpenTeamScreen(({ hostId, projectId, workspaceId, teamId }) => {
    client.openScreen({ screenId: TEAM_SCREEN, params: {
      hostId, projectId,
      ...(workspaceId ? { workspaceId } : {}),
      ...(teamId ? { teamId } : {}),
    } });
  });
  return () => { removeOpen(); void removeScreen(); };
}
