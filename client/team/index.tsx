import { useTranslation, type PluginClientContext, type PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { Icon, SidebarRow } from "@getpaseo/plugin/client/ui";
import { Text, View } from "react-native";
import { palette } from "../theme";
import { TEAM_ACTIVITY, summarizeTeamActivity, topTeamActivity } from "./status";
import { SPACE, TYPE } from "../tokens";
import { TeamGeneratingIndicator } from "./activity-indicator";
import { StatusRing } from "../marks";
import { useTeamRecords } from "./use-team-records";
import { TeamDirectoryScreen } from "./directory";
import { onOpenTeamScreen } from "./open-bus";
import { onOpenTeamPanel } from "./panel-bus";
import { listTeams } from "../../shared/team/rpc";
import { findManagementTeam } from "./management-logic";
import { TeamManagementPanel } from "./management-panel";
import { TeamScreen, TeamWorkspacePanel } from "./screen";
import { teamText } from "./strings";
import { avoidKeyboard } from "../keyboard";

export const TEAM_SCREEN = "team-create";
export const TEAM_DIRECTORY_SCREEN = "team-directory";
export const TEAM_PANEL = "team-management";
export const TEAM_WORKSPACE_PANEL = "agent-team";

export function TeamDirectorySidebarItem({ currentScreen, openScreen, host, theme }: PluginSidebarItemProps) {
  const { t } = useTranslation(teamText);
  const records = useTeamRecords(host.id);
  const p = palette(theme.colors);
  const disconnected = records.status === "error" || records.stream === "closed" || records.stream === "error";
  const activity = records.status === "ready" && !disconnected ? summarizeTeamActivity(records.records, host.id) : [];
  const top = topTeamActivity(activity);
  // One status and its count (standards §2.1); the full breakdown is read out and lives in the directory.
  const trailing = disconnected ? <View accessible accessibilityLabel={t("updatesUnavailable")}>
    <Icon name="CircleAlert" size={13} color={p.warning} />
  </View> : top ? <View testID="team-sidebar-activity" accessible accessibilityLabel={activity.map(({ activity: kind, count }) => `${t(TEAM_ACTIVITY[kind].label)} ${count}`).join(", ")}
    style={{ maxWidth: 160, flexDirection: "row", alignItems: "center", gap: SPACE.xs, minWidth: 0 }}>
    {top.activity === "generating" ? <TeamGeneratingIndicator color={p[TEAM_ACTIVITY[top.activity].tone]} /> : top.activity === "working" ? <StatusRing color={p[TEAM_ACTIVITY[top.activity].tone]} />
      : <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: p[TEAM_ACTIVITY[top.activity].tone] }} />}
    <Text testID={`team-sidebar-${top.activity}`} numberOfLines={1} style={{ color: p[TEAM_ACTIVITY[top.activity].tone], ...TYPE.caption, flexShrink: 1 }}>{t(TEAM_ACTIVITY[top.activity].label)}</Text>
    <Text numberOfLines={1} style={{ color: p[TEAM_ACTIVITY[top.activity].tone], ...TYPE.caption, fontVariant: ["tabular-nums"] }}>{top.count}</Text>
  </View> : undefined;
  return <SidebarRow trailing={trailing} icon="Users" label={t("agentTeam")} active={currentScreen?.screenId === TEAM_DIRECTORY_SCREEN || currentScreen?.screenId === TEAM_SCREEN}
    onPress={() => openScreen({ screenId: TEAM_DIRECTORY_SCREEN })} />;
}

export function registerTeam(client: PluginClientContext): () => void {
  const removeDirectory = client.addScreen({ id: TEAM_DIRECTORY_SCREEN, title: teamText.message("agentTeam"), Component: avoidKeyboard(TeamDirectoryScreen) });
  const removeDirectoryItem = client.addSidebarHeaderItem({ id: "agent-team", title: teamText.message("agentTeam"), Component: TeamDirectorySidebarItem });
  const removeScreen = client.addScreen({ id: TEAM_SCREEN, title: teamText.message("agentTeam"), Component: avoidKeyboard(TeamScreen) });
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
  const removeWorkspacePanel = client.addWorkspacePanel({ id: TEAM_WORKSPACE_PANEL, title: teamText.message("agentTeam"), icon: "Users", locations: ["workspace"], Component: avoidKeyboard(TeamWorkspacePanel) });
  const removePanel = client.addAgentPanel({ id: TEAM_PANEL, title: teamText.message("manageTeam"), icon: "Users", Component: avoidKeyboard(TeamManagementPanel) });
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
