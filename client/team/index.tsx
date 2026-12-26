import { useTranslation, type PluginClientContext, type PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { Icon, SidebarRow } from "@getpaseo/plugin/client/ui";
import { Text, View } from "react-native";
import { palette } from "../theme";
import { sidebarMemberFailures } from "./sidebar-logic";
import { sidebarTeamCounts } from "./status";
import { SPACE, TYPE } from "../tokens";
import { CountRing } from "./count-ring";
import { useDirectoryAutoTeams } from "./use-auto-teams";
import { summarizeAutoCard } from "./directory-logic";
import { getSidebarTeamHost, useTeamHosts } from "./host-routes";
import { TeamDirectoryScreen } from "./directory";
import { newTeamRequest, onOpenTeamDirectory, onOpenTeamScreen } from "./open-bus";
import { onOpenTeamPanel } from "./panel-bus";
import { listTeams } from "../../shared/team/rpc";
import { findManagementTeam } from "./management-logic";
import { TeamManagementPanel } from "./management-panel";
import { TeamScreen, TeamWorkspacePanel } from "./screen";
import { teamText } from "./strings";
import { avoidKeyboard } from "../keyboard";
import { stackedScreen } from "../screen-stack";
import { devLabel } from "../dev-label";
import { useSidebarAutoSelect } from "../sidebar-auto-select";

export const TEAM_SCREEN = "team-create";
export const TEAM_DIRECTORY_SCREEN = "team-directory";
export const TEAM_PANEL = "team-management";
export const TEAM_WORKSPACE_PANEL = "agent-team";

const hostNotice = {
  loading: "loadingTeams",
  error: "updatesUnavailable",
  offline: "hostOffline",
  unavailable: "hostUnavailable",
  "not-installed": "hostNotInstalled",
} as const;

export function TeamDirectorySidebarItem({ currentScreen, openScreen, host, theme }: PluginSidebarItemProps) {
  const { t } = useTranslation(teamText);
  useSidebarAutoSelect();
  const hosts = useTeamHosts();
  const ready = hosts.filter(source => source.status === "ready");
  const autos = useDirectoryAutoTeams(ready.map(source => source.hostId), host.id);
  const p = palette(theme.colors);
  const loading = hosts.some(source => source.status === "loading");
  const unavailable = hosts.some(source => source.status !== "ready" && source.status !== "loading");
  const counts = { working: 0, waiting: 0, failures: 0, done: 0 };
  for (const { hostId, records } of ready) {
    const current = sidebarTeamCounts(records, hostId,
      autos.teams.filter(team => team.leader.hostId === hostId).map(team => summarizeAutoCard(team)),
      autos.agents.filter(agent => agent.hostId === hostId), sidebarMemberFailures(records, hostId));
    counts.working += current.working;
    counts.waiting += current.waiting;
    counts.failures += current.failures;
    counts.done += current.done;
  }
  // Keep completed reports visible even when another team needs a reply.
  const labels = [
    counts.failures ? t("teamsFailed", { n: counts.failures }) : "",
    counts.waiting ? t("waitingCount", { n: counts.waiting }) : "",
    counts.working ? t("teamsWorking", { n: counts.working }) : "",
    counts.done ? t("statusCompletionPending") + " " + counts.done : "",
    ...hosts.map(source => source.status === "ready" ? "" :
      (hosts.length > 1 ? (source.label || source.hostId) + " · " : "") + t(hostNotice[source.status])),
  ].filter(Boolean);
  const mark = (testID: string, icon: string, color: string, n: number) => <View testID={testID} style={{ flexDirection: "row", alignItems: "center", gap: 3, minHeight: 18 }}>
    <Icon name={icon} size={11} color={color} />
    <Text numberOfLines={1} style={{ color, ...TYPE.caption, fontWeight: "700", fontVariant: ["tabular-nums"] }}>{n}</Text>
  </View>;
  const trailing = labels.length ? <View testID="team-sidebar-activity" accessible accessibilityLabel={labels.join(", ")}
    style={{ flexDirection: "row", alignItems: "center", gap: SPACE.xs }}>
    {counts.failures > 0 && mark("team-sidebar-failures", "X", p.danger, counts.failures)}
    {counts.waiting > 0 && mark("team-sidebar-waiting", "MessageCircleQuestion", p.warning, counts.waiting)}
    {counts.working > 0 && <CountRing testID="team-sidebar-working" count={counts.working} color={p.running} />}
    {counts.done > 0 && mark("team-sidebar-done", "CircleCheck", p.success, counts.done)}
    {unavailable ? <Icon name="CircleAlert" size={13} color={p.warning} /> : loading ? <Icon name="Clock" size={13} color={p.muted} /> : null}
  </View> : undefined;
  return <SidebarRow trailing={trailing} icon="Users" label={t(devLabel ? "agentTeamDev" : "agentTeam")} active={currentScreen?.screenId === TEAM_DIRECTORY_SCREEN || currentScreen?.screenId === TEAM_SCREEN}
    onPress={() => openScreen({ screenId: TEAM_DIRECTORY_SCREEN,
      ...(hosts.length > 1 ? { params: { initialHostId: getSidebarTeamHost() ?? "" } } : {}) })} />;
}

export function registerTeam(client: PluginClientContext): () => void {
  const removeDirectory = client.addScreen({ id: TEAM_DIRECTORY_SCREEN, title: teamText.message("agentTeam"), Component: stackedScreen(avoidKeyboard(TeamDirectoryScreen)) });
  const removeDirectoryItem = client.addSidebarHeaderItem({ id: "agent-team", title: teamText.message(devLabel ? "agentTeamDev" : "agentTeam"), Component: TeamDirectorySidebarItem });
  const removeScreen = client.addScreen({ id: TEAM_SCREEN, title: teamText.message("agentTeam"), Component: stackedScreen(avoidKeyboard(TeamScreen)) });
  const removeOpen = onOpenTeamScreen(({ hostId, projectId, workspaceId, teamId, view, originAgentId, clone }) => {
    client.openScreen({ screenId: TEAM_SCREEN, params: {
      hostId, projectId,
      ...(workspaceId ? { workspaceId } : {}),
      ...(teamId ? { teamId } : { request: newTeamRequest() }),
      ...(view ? { view } : {}),
      ...(originAgentId ? { originAgentId } : {}),
      ...(clone ? { clone: "true" } : {}),
    } });
  });
  const removeOpenDirectory = onOpenTeamDirectory((params) => client.openScreen({ screenId: TEAM_DIRECTORY_SCREEN, ...(params ? { params } : {}) }));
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
