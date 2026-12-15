import { useTranslation, type PluginClientContext, type PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { Icon, SidebarRow } from "@getpaseo/plugin/client/ui";
import { Text, View } from "react-native";
import { palette } from "../theme";
import { sidebarMemberFailures } from "./sidebar-logic";
import { sidebarTeamCounts } from "./status";
import { SPACE, TYPE } from "../tokens";
import { CountRing } from "./count-ring";
import { useAutoTeams } from "./use-auto-teams";
import { summarizeAutoCard } from "./directory-logic";
import { useTeamRecords } from "./use-team-records";
import { TeamDirectoryScreen } from "./directory";
import { onOpenTeamDirectory, onOpenTeamScreen } from "./open-bus";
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
  const autos = useAutoTeams(host.id);
  const p = palette(theme.colors);
  const disconnected = records.status === "error" || records.stream === "closed" || records.stream === "error";
  const teams = records.status === "ready" && !disconnected ? records.records : [];
  const counts = sidebarTeamCounts(teams, host.id, autos.teams.map(team => summarizeAutoCard(team)), autos.agents, sidebarMemberFailures(teams, host.id));
  // Each count gets its own mark, most urgent first: failures, answers the user owes, teams at work;
  // a lead's report shows only when nothing else does. The full sentence is read out.
  const labels = [
    counts.failures ? t("teamsFailed", { n: counts.failures }) : "",
    counts.waiting ? t("waitingCount", { n: counts.waiting }) : "",
    counts.working ? t("teamsWorking", { n: counts.working }) : "",
    counts.done ? t("statusCompletionPending") + " " + counts.done : "",
  ].filter(Boolean);
  const mark = (testID: string, icon: string, color: string, n: number) => <View testID={testID} style={{ flexDirection: "row", alignItems: "center", gap: 3,
    paddingHorizontal: 5, minHeight: 18, borderRadius: 9, backgroundColor: /^#[0-9a-f]{6}$/i.test(color) ? color + "24" : "transparent" }}>
    <Icon name={icon} size={11} color={color} />
    <Text numberOfLines={1} style={{ color, ...TYPE.caption, fontWeight: "700", fontVariant: ["tabular-nums"] }}>{n}</Text>
  </View>;
  const quiet = !counts.failures && !counts.waiting && !counts.working;
  const trailing = disconnected ? <View accessible accessibilityLabel={t("updatesUnavailable")}>
    <Icon name="CircleAlert" size={13} color={p.warning} />
  </View> : labels.length ? <View testID="team-sidebar-activity" accessible accessibilityLabel={labels.join(", ")}
    style={{ flexDirection: "row", alignItems: "center", gap: SPACE.xs }}>
    {counts.failures > 0 && mark("team-sidebar-failures", "X", p.danger, counts.failures)}
    {counts.waiting > 0 && mark("team-sidebar-waiting", "MessageCircleQuestion", p.warning, counts.waiting)}
    {counts.working > 0 && <CountRing testID="team-sidebar-working" count={counts.working} color={p.running} />}
    {quiet && counts.done > 0 && mark("team-sidebar-done", "CircleCheck", p.success, counts.done)}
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
  const removeOpenDirectory = onOpenTeamDirectory(() => client.openScreen({ screenId: TEAM_DIRECTORY_SCREEN }));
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
  return () => { alive = false; removeOpenPanel(); removeOpen(); removeOpenDirectory(); void removePanel(); void removeWorkspacePanel(); void removeScreen(); void removeDirectoryItem(); void removeDirectory(); };
}
