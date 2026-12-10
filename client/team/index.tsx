import { useTranslation, type PluginClientContext, type PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { TeamDirectoryScreen } from "./directory";
import { onOpenTeamScreen } from "./open-bus";
import { onOpenTeamPanel } from "./panel-bus";
import { listTeams } from "../../shared/team/rpc";
import { findManagementTeam } from "./management-logic";
import { TeamManagementPanel } from "./management-panel";
import { TeamScreen, TeamWorkspacePanel } from "./screen";
import { teamText } from "./strings";

export const TEAM_SCREEN = "team-create";
export const TEAM_DIRECTORY_SCREEN = "team-directory";
export const TEAM_PANEL = "team-management";
export const TEAM_WORKSPACE_PANEL = "agent-team";

export function TeamDirectorySidebarItem({ currentScreen, openScreen }: PluginSidebarItemProps) {
  const { t } = useTranslation(teamText);
  return <SidebarRow icon="Users" label={t("agentTeam")} active={currentScreen?.screenId === TEAM_DIRECTORY_SCREEN || currentScreen?.screenId === TEAM_SCREEN}
    onPress={() => openScreen({ screenId: TEAM_DIRECTORY_SCREEN })} />;
}

export function registerTeam(client: PluginClientContext): () => void {
  const removeDirectory = client.addScreen({ id: TEAM_DIRECTORY_SCREEN, title: teamText.message("agentTeam"), Component: TeamDirectoryScreen });
  const removeDirectoryItem = client.addSidebarHeaderItem({ id: "agent-team", title: teamText.message("agentTeam"), Component: TeamDirectorySidebarItem });
  const removeScreen = client.addScreen({ id: TEAM_SCREEN, title: (params) => teamText.message(params.teamId ? "manageTeam" : "createTeam"), Component: TeamScreen });
  const removeOpen = onOpenTeamScreen(({ hostId, projectId, workspaceId, teamId, view, originAgentId, clone }) => {
    client.openScreen({ screenId: TEAM_SCREEN, params: {
      hostId, projectId,
      ...(workspaceId ? { workspaceId } : {}),
      ...(teamId ? { teamId } : {}),
      ...(view ? { view } : {}),
      ...(originAgentId ? { originAgentId } : {}),
      ...(clone ? { clone: "true" } : {}),
    } });
  });
  const removeWorkspacePanel = client.addWorkspacePanel({ id: TEAM_WORKSPACE_PANEL, title: teamText.message("agentTeam"), icon: "Users", locations: ["workspace"], Component: TeamWorkspacePanel });
  const removePanel = client.addAgentPanel({ id: TEAM_PANEL, title: teamText.message("manageTeam"), icon: "Users", Component: TeamManagementPanel });
  let alive = true;
  let generation = 0;
  const removeOpenPanel = onOpenTeamPanel(({ hostId, workspaceId, agentId, fallback }) => {
    // Plugin openPanel has no host argument. Verify that this installation's RPC host owns the
    // requested session; a matching agent ID on another host is not sufficient.
    const requested = ++generation;
    const openFallback = () => {
      if (alive && requested === generation && fallback) client.openScreen({
        screenId: TEAM_SCREEN, params: { hostId, projectId: fallback.projectId, teamId: fallback.teamId,
          ...(fallback.workspaceId ? { workspaceId: fallback.workspaceId } : {}) },
      });
    };
    void client.rpc(listTeams, { hostId }).then((result) => {
      if (!alive || requested !== generation) return;
      if (result.status === "ready" && result.collection.hostId === hostId &&
          findManagementTeam(result.collection.teams, hostId, workspaceId, agentId)) {
        client.openPanel(TEAM_PANEL, { workspaceId, agentId, location: "workspace" });
      } else openFallback();
    }).catch(openFallback);
  });
  return () => { alive = false; removeOpenPanel(); removeOpen(); void removePanel(); void removeWorkspacePanel(); void removeScreen(); void removeDirectoryItem(); void removeDirectory(); };
}
