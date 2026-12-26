import { type ReactNode, useEffect, useRef, useState } from "react";
import { Pressable, Text, View, type ScrollView as NativeScrollView } from "react-native";
import { useProjects, useWorkspaces, useSettings, useTranslation, type PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon, Modal, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import { teamMemberFailures, teamClosedAt, teamListCategory, teamDisplayState } from "../../shared/team/view";
import { type TeamRecord } from "../../shared/team/model";
import { CHAT_DIR_NAME, isChatFolder } from "../../shared/chat/folder";
import { chatText } from "../chat-strings";
import { useHoldScreen, useScreenScroll, useScreenState } from "../screen-stack";
import { teamSessions } from "./management-logic";
import { autoWorkKey, type AutoAgent } from "./auto-team-logic";
import { sidebarText } from "../sidebar-strings";
import { palette, roleColors } from "../theme";
import { projectColor } from "../look";
import { teamDirectorySettings } from "./settings";
import { CountPill, DirectorySummary, DirectoryViewToggle, PanelCount, ProjectMark, ProjectPanel, TeamDirectoryCard, tint, type DirectoryView } from "./directory-views";
import { RADIUS, SPACE, TOUCH_TARGET, TYPE } from "../tokens";
import { ActionMenu, TeamCompactContext } from "./menu";
import { AutoTeamView } from "./auto-team-view";
import { autoWaitingCount, directoryTotals, summarizeAutoCard, teamWaitingCount, directoryMeta, directoryStatusNeedsWords, relativeTime, summarizeTeamCard, type CardDot } from "./directory-logic";
import { Action, Field, Note } from "./controls";
import { getTeamRoute, useTeamHosts, type TeamHost, type TeamRoute } from "./host-routes";
import { newTeamRequest } from "./open-bus";
import { TEAM_DISPLAY_STATUS, TEAM_SESSION_STATUS, TEAM_WORKTREE_STATUS, TEAM_ACTIVITY, plannerAsks, teamActivity, teamCreationStatus } from "./status";
import { teamText } from "./strings";
import { useTempFolders } from "./use-temp-folders";
import { TempConfirmDialog, TempFolderSection } from "./temp-folder-view";
import { blocksRecordDelete, showsTempFolder } from "./temp-folder-logic";
import { useDiskUsage } from "./use-disk-usage";
import { DiskUsageSection } from "./disk-usage-view";
import { LiveDot, TeamGeneratingIndicator, useMotionAllowed } from "./activity-indicator";
import { MOTION_BUDGET, pickAnimated } from "./dashboard-logic";
import { NodeGraph } from "./team-map-view";
import { projectMapItems, projectMapTeamOf, type ProjectMapItem } from "./project-map-logic";
import { TeamBackgroundWorkCount } from "./background-work";
import { proposalState } from "./form";
import { activeTeamMembers } from "./sidebar-logic";
import { useDirectoryAutoTeams } from "./use-auto-teams";
import { useSubagentMap } from "../subagent-feed";
import { sidebarSettings } from "../../shared/sidebar/settings";
import { sidebarFeatures } from "../../shared/sidebar/settings-logic";
import { providerCounts, ProviderStack } from "./map-look";

const categories = ["all", "ended"] as const;
type Filter = typeof categories[number];
const categoryLabels = { all: "directoryCurrent", ended: "directoryEnded" } as const;
const inspectionLabels = { safe: "inspectionSafe", dirty: "inspectionDirty", unmerged: "inspectionUnmerged", "in-use": "inspectionInUse", unknown: "inspectionUnknown", deleted: "worktreeDeleted", "not-applicable": "inspectionNotApplicable" } as const;
type Inspection = keyof typeof inspectionLabels;
type InspectionRow = { id: string; kind: "primary" | "member"; state: Inspection; branch?: string; path?: string };
type Confirmation = { route: TeamRoute; team: TeamRecord; worktree?: InspectionRow };
function canClean(team: TeamRecord, row: InspectionRow | undefined): row is InspectionRow {
  if (!row || teamListCategory(team) !== "ended") return false;
  if (row.kind === "primary") {
    return row.id === team.id && team.workspaceOwnership === "dedicated" &&
      team.primaryWorktreeCleanup?.status !== "deleted" &&
      (row.state === "safe" || row.state === "unmerged" || (row.state === "deleted" && team.primaryWorktreeCleanup?.status === "cleaning"));
  }
  // An unmerged branch can be cleaned too: Paseo removes the folder and keeps the branch,
  // and the dialog says so. Uncommitted changes are never cleaned from here.
  return team.worktrees.some(tree => tree.id === row.id && tree.status === "retained" &&
    (row.state === "safe" || row.state === "unmerged" || row.state === "deleted"));
}

const inspectionKey = (kind: InspectionRow["kind"], id: string) => JSON.stringify([kind, id]);

export function TeamDirectoryScreen(props: PluginScreenProps) {
  return <TeamCompactContext.Provider value={!!props.layout?.compact}>
    <Directory key={JSON.stringify([props.host.id, props.params.projectId, props.params.initialHostId])} {...props} />
  </TeamCompactContext.Provider>;
}

function Directory(props: PluginScreenProps) {
  const { t, locale } = useTranslation(teamText);
  const p = palette(props.theme.colors);
  const { t: sidebar } = useTranslation(sidebarText);
  const { t: chat } = useTranslation(chatText);
  const hosts = useTeamHosts();
  const all = sidebar("hostFilterAll");
  const labelCounts = new Map<string, number>();
  for (const { label, hostId } of hosts) labelCounts.set(label || hostId, (labelCounts.get(label || hostId) ?? 0) + 1);
  const labelOf = (host: TeamHost) => {
    const label = host.label || host.hostId;
    return label === all || (labelCounts.get(label) ?? 0) > 1
      ? label + " · " + host.hostId : label;
  };
  // The host whose Atrium runs a host that has none (its teams are kept and driven there).
  const managerLabel = (hostId: string) => {
    const manager = hosts.find(host => host.hostId === hostId);
    return manager ? labelOf(manager) : hostId;
  };
  const [picker, setPicker] = useState<"filter" | "create" | null>(null);
  const [hostQuery, setHostQuery] = useState("");
  const [selection, select] = useScreenState("host", props.params.initialHostId || null);
  const selected = hosts.find(host => host.hostId === selection && host.status !== "offline");
  // Forget a lost selection even when the host later reconnects. Never write to the sidebar here.
  useEffect(() => { if (selection && !selected) select(null); }, [selection, selected]);
  const scoped = selected ? [selected] : hosts;
  const ready = scoped.filter(host => host.status === "ready");
  const multiple = hosts.length > 1;
  const grouped = multiple && !selected;
  const projects = useProjects({ groupBy: project => JSON.stringify({ label: project.displayName, path: project.rootPath }) });
  const options = projects.flatMap(group => group.items.map(ref => ({ hostId: ref.hostId, id: ref.id, ...JSON.parse(group.key) as { label: string; path: string } })));
  const projectOf = (hostId: string, id: string) => {
    const matches = options.filter(option => option.hostId === hostId && option.id === id);
    return matches.length === 1 ? matches[0] : undefined;
  };
  const distinctName = (option: typeof options[number]) => options.some(item => item.hostId === option.hostId && item !== option && item.label === option.label)
    ? option.label + " · " + option.path : option.label;
  const projectName = (hostId: string, id: string) => {
    const option = projectOf(hostId, id);
    return option ? distinctName(option) : t("directoryProjectUnavailable");
  };
  const workspaceGroups = useWorkspaces({
    groupBy: workspace => JSON.stringify({ branch: workspace.branch, path: workspace.directory, kind: workspace.projectKind, projectId: workspace.projectId }) });
  const workspaceInfo = workspaceGroups.flatMap(group => group.items.map(ref => ({
    hostId: ref.hostId, id: ref.id, ...JSON.parse(group.key) as { branch: string | null; path: string; kind: string | null; projectId: string | null },
  })));
  const [target, setTarget] = useState<{ hostId: string; route: TeamRoute } | null>(null);
  const [projectId, setProjectId] = useState("");
  const targetReady = target && ready.some(host => host.hostId === target.hostId) && target.route === getTeamRoute(target.hostId);
  const targetProjects = targetReady ? options.filter(option => option.hostId === target.hostId) : [];
  const [creating, setCreating] = useState(false);
  const [projectQuery, setProjectQuery] = useState("");
  const visibleProjects = targetProjects.filter(option => distinctName(option).toLocaleLowerCase().includes(projectQuery.trim().toLocaleLowerCase()));
  const [filter, setFilter] = useScreenState<Filter>("filter", "all");
  const [query, setQuery] = useScreenState("query", "");
  const [searchFocused, setSearchFocused] = useState(false);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [inspection, setInspection] = useScreenState<{ route: TeamRoute; hostId: string; id: string; revision: number; states: Record<string, InspectionRow> } | null>("inspection", null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useScreenState("error", false);
  const [routeError, setRouteError] = useScreenState("route-error", false);
  const locked = busy || !ready.length;
  const [autoId, setAutoId] = useScreenState<string | null>("auto-team", null);
  // Temporary folders are read only while the ended teams are on screen.
  const temp = useTempFolders(filter !== "ended" ? [] : ready.flatMap(({ hostId, records }) => {
    const teamIds = records.filter(team => team.hostId === hostId && teamListCategory(team) === "ended").map(team => team.id);
    return teamIds.length ? [{ hostId, teamIds }] : [];
  }), getTeamRoute);
  // Sizes are read only while the current teams are on screen, and only for hosts that have some.
  const diskOf = useDiskUsage(filter === "ended" ? [] : ready.filter(({ hostId, records }) =>
    records.some(team => team.hostId === hostId && teamListCategory(team) !== "ended")).map(host => host.hostId), getTeamRoute);
  useHoldScreen(busy || creating || picker !== null || confirmation !== null || temp.active);
  const scrollRef = useRef<NativeScrollView>(null);
  const scroll = useScreenScroll("scroll", y => scrollRef.current?.scrollTo({ y, animated: false }));
  // Core chats remain accessible even when this installation cannot verify the host's Atrium RPCs.
  const online = new Set(scoped.filter(host => host.status !== "offline").map(host => host.hostId));
  // This screen's own feed of the own host's subagents: on a phone the sidebar that holds one is not
  // mounted while the list is open. Other hosts come from their own Atrium's stream.
  const { showSubagents } = sidebarFeatures(useSettings(sidebarSettings));
  const { feed: subagentFeed } = useSubagentMap(showSubagents ? props.host.id : null);
  const { agents, teams, subagents } = useDirectoryAutoTeams([...online], props.host.id);
  const represented = new Set<string>();
  for (const { hostId, records } of ready) for (const team of records) {
    if (team.hostId !== hostId) continue;
    for (const { session } of teamSessions(team)) {
      if (session.agentId) represented.add(autoWorkKey({ hostId, id: session.agentId }));
    }
  }
  const automatic = teams.filter(({ leader }) => online.has(leader.hostId) && !represented.has(autoWorkKey(leader)));
  for (const { leader } of automatic) represented.add(autoWorkKey(leader));
  const standalone = agents.filter(agent => online.has(agent.hostId) && agent.parentId === null && !represented.has(autoWorkKey(agent)));
  const workspaces = new Map(workspaceInfo.map(workspace => [autoWorkKey(workspace), workspace]));
  const agentProject = (agent: AutoAgent) => {
    const workspace = agent.workspaceId && workspaces.get(autoWorkKey({ hostId: agent.hostId, id: agent.workspaceId }));
    const projectKey = workspace ? workspace.projectId ?? "" : "";
    const path = projectOf(agent.hostId, projectKey)?.path;
    const general = isChatFolder(path, null) || !!workspace && (workspace.projectId === null || isChatFolder(workspace.path, null));
    // Distinct workspace/project refs can point to the same host's General chat folder, and a
    // workspace with no project is a General chat too.
    if (general) return { projectKey: null, project: chat("title") };
    return { projectKey, project: projectKey ? projectName(agent.hostId, projectKey) : "" };
  };
  const rows = [
    ...ready.flatMap(({ hostId, records }) => records.filter(team => team.hostId === hostId).map(team => {
      const activity = teamActivity(team);
      return {
        hostId, key: JSON.stringify([hostId, "team", team.id]),
        team, auto: null, session: null, id: team.id, name: team.composition.name, project: projectName(hostId, team.projectId), projectKey: team.projectId,
        ended: teamListCategory(team) === "ended", activity, updatedAt: team.updatedAt,
        waiting: teamWaitingCount(team) + (activity === "approval" || plannerAsks(team) ? 1 : 0), running: activeTeamMembers(team).running + (team.leader?.status === "running" ? 1 : 0),
        done: team.status === "completion-pending",
      };
    })),
    ...automatic.map(auto => {
      const hostId = auto.leader.hostId;
      return { hostId, key: JSON.stringify([hostId, "auto", auto.id]), team: null, auto, session: null, id: auto.id, name: auto.leader.title || auto.leader.role || t("archiveUntitledSession"),
        ...agentProject(auto.leader), ended: false, ...summarizeAutoCard(auto), updatedAt: auto.leader.updatedAt,
        waiting: autoWaitingCount(auto), running: [auto.leader, ...auto.members].filter(session => session.status === "running").length, done: false };
    }),
    ...standalone.map(session => ({
      hostId: session.hostId, key: JSON.stringify([session.hostId, "session", session.id]),
      team: null, auto: null, session, id: session.id, name: session.title || t("archiveUntitledSession"),
      ...agentProject(session), ended: false, updatedAt: session.updatedAt, card: null, failures: 0,
      activity: ({ running: "working", blocked: "reply", failed: "error", idle: "idle" } as const)[session.status],
      waiting: Number(session.status === "blocked"), running: Number(session.status === "running"), done: false,
    })),
  ];
  const needle = query.trim().toLocaleLowerCase();
  const matching = rows.filter(row => [row.name, row.project].some(value => value.toLocaleLowerCase().includes(needle)));
  const inCategory = (row: typeof rows[number], category: Filter) => row.ended === (category === "ended");
  // The same blocked sessions and plans awaiting approval as the sidebar item.
  const [waitingOnly, setWaitingOnly] = useScreenState("waiting-only", false);
  const visible = matching.filter(row => inCategory(row, filter) && (filter === "ended" || !waitingOnly || row.waiting > 0));
  const totals = directoryTotals(matching.filter(row => inCategory(row, "all")));
  const viewSettings = useSettings(teamDirectorySettings);
  const [chosenView, setChosenView] = useScreenState<DirectoryView | null>("view", null);
  const dirView: DirectoryView = chosenView ?? (viewSettings.status === "ready" ? viewSettings.values.view : "map");
  const chooseView = (next: DirectoryView) => {
    setChosenView(next);
    if (viewSettings.status === "ready") void viewSettings.save({ ...viewSettings.values, view: next }, viewSettings.revision);
  };
  // Only so many running rings turn at once (and none with reduce motion); the others stand still.
  const allowed = useMotionAllowed();
  const animatedRef = useRef<Set<string>>(new Set());
  const animated = pickAnimated(visible.map(row => ({ id: row.key, running: row.activity === "working", changedAt: Date.parse(row.updatedAt) || undefined })),
    { budget: MOTION_BUDGET.directory, keep: animatedRef.current, reduced: !allowed });
  useEffect(() => { animatedRef.current = animated; });
  const activeAuto = automatic.find(team => team.id === autoId);
  useEffect(() => { if (autoId && !activeAuto) setAutoId(null); }, [autoId, activeAuto]);
  if (activeAuto) return <AutoTeamView key={autoId} team={activeAuto}
    navigation={props.navigation} p={p} onBack={() => setAutoId(null)} />;
  const run = async (task: () => Promise<void>) => {
    if (busyRef.current || locked) return;
    busyRef.current = true; setBusy(true); setError(false);
    try { await task(); } catch { setError(true); }
    finally { busyRef.current = false; setBusy(false); }
  };
  const open = (hostId: string, projectId: string, team?: TeamRecord, clone = false) => {
    const route = getTeamRoute(hostId);
    const host = ready.find(item => item.hostId === hostId);
    if (!route || !host || !projectOf(hostId, projectId) || (team && !host.records.includes(team))) {
      setRouteError(true);
      return;
    }
    try {
      route.open({ hostId, projectId, returnHostId: selected?.hostId ?? "",
        ...(team ? { teamId: team.id } : { request: newTeamRequest() }), ...(team?.workspaceId ? { workspaceId: team.workspaceId } : {}),
        ...(clone ? { clone: "true" } : {}) });
      setCreating(false);
    } catch { setRouteError(true); }
  };
  const viewTeam = (team: TeamRecord, clone = false) => open(team.hostId, team.projectId, team, clone);
  const confirmedHost = ready.find(host => host.hostId === confirmation?.team.hostId);
  const confirmedTree = confirmation?.worktree;
  const inspectedTree = confirmedTree && inspection?.states[inspectionKey(confirmedTree.kind, confirmedTree.id)];
  const confirmValid = !!confirmation && confirmation.route === getTeamRoute(confirmation.team.hostId)
    && (!confirmedTree || (inspection?.route === confirmation.route && inspection.hostId === confirmation.team.hostId
      && inspection.id === confirmation.team.id && inspection.revision === confirmation.team.revision
      && inspectedTree?.state === confirmedTree.state && canClean(confirmation.team, inspectedTree)))
    && confirmedHost?.records.some(team => team.hostId === confirmation.team.hostId && team.projectId === confirmation.team.projectId
      && team.id === confirmation.team.id && team.revision === confirmation.team.revision && teamListCategory(team) === "ended");
  // The server refuses to delete a record while the team's temporary folder is still there.
  const folderStays = !!confirmation && !confirmation.worktree &&
    blocksRecordDelete(temp.host(confirmation.team.hostId)?.folders.get(confirmation.team.id));
  const confirmAction = () => {
    if (!confirmation || !confirmValid || folderStays) return;
    const { team, worktree, route } = confirmation;
    const { hostId } = team;
    if (getTeamRoute(hostId) !== route) return setRouteError(true);
    void run(async () => {
      const input = { hostId, id: team.id, expectedRevision: team.revision };
      const result = worktree ? await route.clean({ ...input, worktreeId: worktree.id, kind: worktree.kind, ...(worktree.state === "unmerged" ? { allowUnmerged: true } : {}) }) : await route.remove(input);
      const matchingRecord = "team" in result && result.team.id === team.id &&
        result.team.hostId === hostId && result.team.projectId === team.projectId;
      if (getTeamRoute(hostId) !== route) return;
      route.refresh();
      const success = (worktree && result.status === "saved" && matchingRecord) || (!worktree && result.status === "deleted");
      if (success) setConfirmation(null);
      else setError(true);
      setInspection(null);
    });
  };
  const confirmLabel = confirmation?.worktree ? confirmation.worktree.state === "deleted" ? "directoryReconcile" : "directoryClean" : "directoryDelete";
  const heading = (value: string) => <Text style={{ color: p.foreground, ...TYPE.heading }}>{value}</Text>;
  const compact = !!props.layout?.compact;
  const now = Date.now();
  const tabCount = (category: Filter) => ready.length || category === "all" && rows.length ? matching.filter(team => inCategory(team, category)).length : "—";
  const tabs = <View accessibilityRole="tablist" style={{ flexDirection: "row", gap: SPACE.lg }}>
    {categories.map(category => <Pressable key={category} accessibilityRole="tab" accessibilityLabel={t(categoryLabels[category]) + " (" + tabCount(category) + ")"} aria-selected={filter === category} accessibilityState={{ selected: filter === category }}
      onPress={() => { setFilter(category); setInspection(null); }} style={({ pressed }) => ({ minHeight: TOUCH_TARGET, justifyContent: "center", borderBottomWidth: 2, borderBottomColor: filter === category ? p.foreground : "transparent", opacity: pressed ? 0.7 : 1 })}>
      <Text style={{ color: filter === category ? p.foreground : p.muted, ...TYPE.body, fontWeight: filter === category ? "600" : "400" }}>{t(categoryLabels[category])}  {tabCount(category)}</Text>
    </Pressable>)}
  </View>;
  // A search box without a separate label line: the placeholder shows, the label is read out.
  // Compact: a full-width row of its own (no flex-basis: in a column it would set the height).
  const search = <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm, minWidth: 0, ...(compact ? {} : { flexBasis: 280 }),
    paddingHorizontal: SPACE.md, minHeight: 36, borderRadius: RADIUS.md, borderWidth: 1, borderColor: searchFocused ? p.running : p.guide, backgroundColor: p.hover }}>
    <Icon name="Search" size={14} color={p.muted} />
    <TextInput accessibilityLabel={t("directorySearch")} placeholder={t("directorySearch")} placeholderTextColor={p.muted} value={query} onChangeText={setQuery}
      onFocus={() => setSearchFocused(true)} onBlur={() => setSearchFocused(false)}
      style={{ flex: 1, minWidth: 0, color: p.foreground, ...TYPE.body, paddingVertical: SPACE.xs }} />
  </View>;
  const openRow = (row: typeof rows[number]) => {
    if (row.team) return viewTeam(row.team);
    if (row.auto) return setAutoId(row.id);
    if (!props.navigation || !online.has(row.hostId)) return setRouteError(true);
    try { props.navigation.openAgent({ serverId: row.hostId, agentId: row.session.id }); }
    catch { setRouteError(true); }
  };
  // A team can be drawn on its project's map once its project can be opened (the team screen needs it).
  const projectMapped = (row: typeof rows[number]) => !row.ended && (!row.team || !!projectOf(row.hostId, row.team.projectId));
  const mapColors = roleColors(p);
  const mapWords = {
    teamName: ({ name }: { name: string }) => name, role: t("role"), waiting: t("waitingRole"),
    chat: t("directoryChat"),
    subagent: sidebar("subagentTag"), moreSubagents: (n: number) => sidebar("subagentMoreRunning", { n }),
    status: (status: string) => status === "blocked" ? t("waitingNode")
      : status in TEAM_SESSION_STATUS ? t(TEAM_SESSION_STATUS[status as keyof typeof TEAM_SESSION_STATUS]) : status,
  };
  const projectGroups: { hostId: string; key: string; name: string; color: string; rows: (typeof rows[number])[]; items: ProjectMapItem[] }[] = [];
  for (const row of visible) {
    const { hostId } = row;
    const key = JSON.stringify(row.projectKey);
    let group = projectGroups.find(candidate => candidate.hostId === hostId && candidate.key === key);
    const path = row.projectKey === null ? CHAT_DIR_NAME : projectOf(hostId, row.projectKey)?.path;
    if (!group) projectGroups.push(group = { hostId, key, name: row.project, color: path ? projectColor(p, hostId, path) : p.muted, rows: [], items: [] });
    group.rows.push(row);
  }
  const colorOf = (row: typeof rows[number]) => projectGroups.find(group => group.hostId === row.hostId && group.key === JSON.stringify(row.projectKey))?.color ?? p.muted;
  for (const group of projectGroups) {
    const mapped = group.rows.filter(projectMapped);
    group.items = projectMapItems(
      mapped.flatMap(row => row.team ? [{ team: row.team, name: row.name }] : []),
      mapped.flatMap(row => row.auto ? [{ auto: row.auto, name: row.name }] : []),
      mapColors, mapWords,
      mapped.flatMap(row => row.session ? [{ session: row.session, name: row.name }] : []),
      subagents);
  }
  const renderRow = (row: typeof rows[number]) => {
      const { hostId, team, auto, id, name, project, ended, activity } = row;
      const route = getTeamRoute(hostId);
      const confirm = (worktree?: InspectionRow) => {
        if (!team || !route || route !== getTeamRoute(hostId)) return setRouteError(true);
        setConfirmation({ team, route, worktree });
      };
      const states = team && inspection && inspection.route === route && inspection.hostId === hostId && inspection.id === team.id && inspection.revision === team.revision ? inspection.states : null;
      const primaryRow = states?.[inspectionKey("primary", id)];
      const evidence = team?.primaryWorktreeCleanup;
      const primary = team && workspaceInfo.find(workspace => workspace.hostId === hostId && workspace.id === team.workspaceId && workspace.projectId === team.projectId);
      const canOpen = team ? !!route && !!projectOf(hostId, team.projectId) : !row.session || !!props.navigation;
      const state = team ? teamDisplayState(team) : "idle";
      const folder = team && ended ? temp.host(hostId)?.folders.get(id) : undefined;
      const tempRun = team ? temp.run(hostId, id) : null;
      const failures = row.team ? teamMemberFailures(row.team) : row.failures;
      const warning = failures ? t("memberFailures", { n: failures }) : null;
      const statusKey = activity && (!team || activity === "working" || activity === "reply")
        ? TEAM_ACTIVITY[activity].label : TEAM_DISPLAY_STATUS[state];
      const creation = team ? teamCreationStatus(team) : null;
      const statusLabel = t(creation?.label ?? statusKey);
      const proposal = team ? proposalState(team) : null;
      const accessibleStatus = proposal && creation?.activity !== "generating" ? t(proposal) : statusLabel;
      const tone = activity ? p[TEAM_ACTIVITY[activity].tone] : state === "closed" ? p.success : p.muted;
      // A waiting team says so in its badge; the same words again on the right would repeat it.
      const showWaitingBadge = row.waiting > 0;
      const words = (creation !== null || directoryStatusNeedsWords(activity, ended, team?.status === "cancelled")) && !(showWaitingBadge && activity === "reply");
      const card = row.team ? ended ? null : summarizeTeamCard(row.team) : row.card;
      const running = team ? activeTeamMembers(team).running + (team.leader?.status === "running" ? 1 : 0) : card?.runningCount ?? 0;
      const at = team ? teamClosedAt(team) ?? team.updatedAt ?? team.createdAt : row.updatedAt;
      const timestamp = Number.isFinite(Date.parse(at)) ? new Date(at).toLocaleString(locale) : "";
      const timeLabel = auto && timestamp ? t("autoLeaderUpdated", { time: timestamp }) : timestamp;
      const open = () => openRow(row);
      const progress = card?.progress ? t("directoryTasksProgress", { done: card.progress.done, total: card.progress.total }) : "";
      // Current teams sit under their project's heading, so their cards leave the project out.
      const meta = [...directoryMeta(project, relativeTime(at, now, locale), 0, ""), progress].filter(Boolean);
      const solo = auto && !auto.members.length ? auto.leader : null;
      const work = [solo?.subagentCount ? t("mapSubagentsRunning", { n: solo.subagentCount }) : "",
        solo?.backgroundCount ? t("backgroundWork") + " " + solo.backgroundCount : ""].filter(Boolean).join(" · ");
      const dotColor: Record<CardDot, string> = { error: p.danger, blocked: p.warning, running: p.running, idle: p.muted };
      const dotLabel = card && card.memberCount > 0 ? [t("directoryMembers", { n: card.memberCount }),
        ...(["error", "blocked", "running", "idle"] as const).filter(kind => card.counts[kind] > 0)
          .map(kind => card.counts[kind] + " " + t(({ error: "sessionFailed", blocked: "sessionBlocked", running: "sessionRunning", idle: "sessionIdle" } as const)[kind]))].join(" · ") : "";
      const accent = ended ? null : colorOf(row);
      return <View key={row.key} testID="team-directory-row" accessibilityRole="none" style={ended ? { borderBottomWidth: 1, borderBottomColor: p.guide }
        : { borderWidth: 1, borderColor: row.waiting ? tint(p.warning, "66") : p.guide, borderRadius: RADIUS.lg, backgroundColor: p.panel, minWidth: 0, overflow: "hidden" }}>
        {/* Its project's color down the left edge. */}
        {accent && <View pointerEvents="none" style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: 3, backgroundColor: accent }} />}
        <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.xs, paddingVertical: SPACE.xs }}>
          <Pressable accessibilityRole="button" accessibilityLabel={[name, row.session ? t("directoryChat") : auto && t("directoryAuto"), project, team?.status === "active" && t("statusCreated"), accessibleStatus, row.waiting ? t("waitingCount", { n: row.waiting }) : "", warning, dotLabel, work, card?.recent ? (card.recent.role ? card.recent.role + ": " : "") + card.recent.text : "", progress, timeLabel].filter(Boolean).join(" · ")} accessibilityState={{ disabled: !canOpen || busy }} disabled={!canOpen || busy}
            onPress={open} style={({ pressed }) => ({ flex: 1, minWidth: 0, minHeight: TOUCH_TARGET + SPACE.sm, flexDirection: "row", alignItems: "center", gap: SPACE.md,
              paddingHorizontal: SPACE.sm, borderRadius: RADIUS.md, backgroundColor: pressed ? p.pressed : "transparent" })}>
            <View style={{ width: 16, alignItems: "center" }}>
              {activity === "generating" ? <TeamGeneratingIndicator color={tone} animate={allowed} /> : activity === "working" ? <LiveDot color={tone} running animate={animated.has(row.key)} />
                : ended ? <Icon name="Archive" size={14} color={p.muted} /> : <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: tone }} />}
            </View>
            <View style={{ flex: 1, minWidth: 0, gap: SPACE.xxs }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm, minWidth: 0 }}>
                <Text numberOfLines={1} style={{ color: p.foreground, ...TYPE.body, fontWeight: "600", flexShrink: 1 }}>{name}</Text>
                {showWaitingBadge && <CountPill label={t("waitingCount", { n: row.waiting })} color={p.warning} p={p} icon="MessageCircleQuestion" />}
                {(auto || row.session) && <View style={{ backgroundColor: p.hover, borderRadius: RADIUS.sm, paddingHorizontal: SPACE.sm, paddingVertical: SPACE.xxs }}>
                  <Text numberOfLines={1} style={{ color: p.foreground, ...TYPE.caption }}>{t(row.session ? "directoryChat" : "directoryAuto")}</Text>
                </View>}
                {/* The status keeps its words; the title gives way first. */}
                {words && !compact && <Text numberOfLines={1} style={{ color: tone === p.muted ? p.muted : tone, ...TYPE.meta, flexShrink: 0, maxWidth: "60%", marginLeft: "auto" }}>{statusLabel}</Text>}
              </View>
              <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: SPACE.xs, minWidth: 0 }}>
                {team?.status === "active" && <CountPill label={t("statusCreated")} color={p.success} p={p} icon="CircleCheck" />}
                {/* Narrow: the title keeps the whole first line and the status leads the meta line. */}
                <Text numberOfLines={1} style={{ color: p.muted, ...TYPE.meta, flexShrink: 1 }}>
                  {words && compact ? <Text style={{ color: tone }}>{statusLabel + " · "}</Text> : null}
                  {warning && ended && <Text style={{ color: p.warning }}>{warning + " · "}</Text>}{meta.join(" · ")}
                </Text>
                {team && !ended && <TeamBackgroundWorkCount team={team} p={p} />}
              </View>
              {card && card.memberCount > 0 && <View testID="team-card-members" style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: SPACE.xs, minWidth: 0 }}>
                {card.dots.map((kind, index) => kind === "error" ? <Icon key={index} name="X" size={10} color={dotColor.error} />
                  : <View key={index} style={{ width: 8, height: 8, borderRadius: 4, ...(kind === "idle" ? { borderWidth: 1.5, borderColor: dotColor.idle } : { backgroundColor: dotColor[kind] }) }} />)}
                {card.hidden > 0 && <Text style={{ color: p.muted, ...TYPE.meta }}>{"+" + card.hidden}</Text>}
                <Text numberOfLines={1} style={{ color: p.muted, ...TYPE.meta, flexShrink: 1, marginLeft: SPACE.xs }}>{t("directoryMembers", { n: card.memberCount }) + (running > 0 ? " · " + t("runningCount", { n: running }) : "") + (work ? " · " + work : "")}</Text>
              </View>}
              {card?.recent && <Text numberOfLines={1} style={{ color: p.muted, ...TYPE.meta, minWidth: 0 }}>
                {(card.recent.role ? card.recent.role + ": " : "") + card.recent.text}</Text>}
              {warning && card && <View testID="team-card-warning" style={{ flexDirection: "row", alignItems: "center", gap: SPACE.xs, minWidth: 0 }}>
                <Icon name="X" size={12} color={p.danger} />
                <Text numberOfLines={1} style={{ color: p.danger, ...TYPE.meta, flexShrink: 1 }}>{warning}</Text>
              </View>}
            </View>
          </Pressable>
          {team && <ActionMenu p={p} label={t("moreActions") + " · " + team.composition.name} items={[
            { label: t("cloneTeam"), icon: "Copy", disabled: !canOpen || locked, onPress: () => viewTeam(team, true) },
            ended && { label: t("directoryInspect"), icon: "SearchCheck", disabled: locked, onPress: () => void run(async () => {
              setInspection(null);
              if (!route || route !== getTeamRoute(hostId)) return setRouteError(true);
              const result = await route.inspect({ hostId, id: team.id });
              if (route !== getTeamRoute(hostId)) return;
              if (result.status !== "ready") throw new Error("Inspection failed");
              setInspection({ route, hostId, id: team.id, revision: team.revision, states: Object.fromEntries(result.worktrees.map(tree => [inspectionKey(tree.kind, tree.id), tree])) });
            }) },
            ended && { label: t("directoryDelete"), icon: "Trash2", danger: true, disabled: locked, onPress: () => confirm() },
          ]} />}
        </View>
        {/* Worktree cleanup: only for an ended team someone asked to inspect. */}
        {team && ended && states && <View style={{ marginLeft: 36, marginBottom: SPACE.md, padding: SPACE.md, gap: SPACE.sm, borderRadius: RADIUS.md, backgroundColor: p.hover }}>
          <Note p={p}>{t("directoryPrimary") + ": " + (evidence ? evidence.branch + " · " + t(evidence.status === "deleted" ? "worktreeDeleted" : "inspectionUnknown")
            : primary ? (primary.kind === "git" ? primary.branch ?? t("inspectionUnknown") : t("directoryNonGit"))
            : primaryRow?.branch ?? (team.workspaceId ? t("inspectionUnknown") : t("workspaceUnassigned"))) + (primaryRow ? " · " + t(inspectionLabels[primaryRow.state]) : "")}</Note>
          {canClean(team, primaryRow) && <Action p={p} compact danger label={t(primaryRow.state === "deleted" ? "directoryReconcile" : "directoryClean")} disabled={locked} onPress={() => confirm(primaryRow)} />}
          {!team.workspaceId && !team.worktrees.length && <Note p={p}>{t("noWorktrees")}</Note>}
          {team.worktrees.map(tree => {
            const row = states[inspectionKey("member", tree.id)];
            return <View key={tree.id} style={{ gap: SPACE.xs }}>
              <Note p={p}>{tree.branch + " · " + t(TEAM_WORKTREE_STATUS[tree.status]) + " · " + t(inspectionLabels[row?.state ?? "unknown"])}</Note>
              {canClean(team, row) && <Action p={p} compact danger label={t(row.state === "deleted" ? "directoryReconcile" : "directoryClean")} disabled={locked}
                onPress={() => confirm({ ...row, branch: tree.branch, path: tree.path ?? undefined })} />}
            </View>;
          })}
        </View>}
        {showsTempFolder(folder, tempRun !== null) && <TempFolderSection folder={folder} run={tempRun} disabled={locked} p={p}
          onClean={() => temp.clean(hostId, id)} onResume={() => temp.askResume(hostId, id)} />}
      </View>;
  };
  const statusKeys = { loading: "loadingTeams", offline: "hostOffline", "not-installed": "hostNotInstalled",
    unavailable: "hostUnavailable", error: "teamsLoadFailed" } as const;
  const chooseTarget = (host?: TeamHost) => {
    const route = host && getTeamRoute(host.hostId);
    setProjectQuery("");
    setProjectId("");
    setTarget(host && route ? { hostId: host.hostId, route } : null);
    setRouteError(!!host && !route);
    if (!grouped && host) {
      const local = options.filter(option => option.hostId === host.hostId);
      setProjectId((props.host.id === host.hostId && props.params.projectId) || (local.length === 1 ? local[0].id : ""));
    }
  };
  const hostPicker = (mode: "filter" | "create") => {
    const creation = mode === "create";
    const title = creation ? t("chooseHost") : sidebar("hostFilterTitle");
    const current = creation ? hosts.find(h => h.hostId === target?.hostId) : selected;
    const value = current ? labelOf(current) : creation ? title : all;
    const expanded = picker === mode;
    const toggle = (open: boolean) => { setHostQuery(""); setPicker(open ? mode : null); };
    const needle = hostQuery.trim().toLocaleLowerCase();
    const choices = !expanded ? [] : (creation ? hosts : [undefined, ...hosts]).filter(host =>
      (host ? labelOf(host) : all).toLocaleLowerCase().includes(needle));
    const list = expanded && <View style={{ gap: SPACE.sm, flexShrink: 1 }}>
      <TextInput accessibilityLabel={t("directoryHostSearch")} placeholder={t("directoryHostSearch")}
        placeholderTextColor={p.muted} value={hostQuery} onChangeText={setHostQuery}
        style={{ ...TYPE.body, color: p.foreground, backgroundColor: p.hover, minHeight: TOUCH_TARGET,
          paddingHorizontal: SPACE.md, borderRadius: RADIUS.md, borderColor: p.guide, borderWidth: 1 }} />
      <ScrollView style={{ maxHeight: creation ? 200 : 320, flexGrow: 0, flexShrink: 1 }}>
        <View accessibilityRole="radiogroup" accessibilityLabel={title}>
          {choices.map(host => {
            const label = host ? labelOf(host) : all;
            const checked = current?.hostId === host?.hostId;
            const disabled = creation ? host?.status !== "ready" : host?.status === "offline";
            const reason = host && host.status !== "ready" ? t(statusKeys[host.status]) : "";
            return <Pressable key={JSON.stringify(host?.hostId ?? null)} accessibilityRole="radio"
              accessibilityLabel={[label, reason].filter(Boolean).join(" · ")}
              aria-checked={checked} accessibilityState={{ checked, disabled }} disabled={disabled} onPress={() => {
                toggle(false);
                if (creation) return chooseTarget(host);
                select(host?.hostId ?? null);
                setInspection(null); setRouteError(false); setError(false);
              }} style={({ pressed }) => ({ minHeight: TOUCH_TARGET, flexDirection: "row", alignItems: "center",
                gap: SPACE.sm, padding: SPACE.sm, borderRadius: RADIUS.md, backgroundColor: pressed || checked ? p.hover : "transparent" })}>
              <Icon name="Server" size={15} color={checked ? p.running : p.muted} />
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={{ ...TYPE.control, color: disabled ? p.muted : p.foreground }}>{label}</Text>
                {!!reason && <Text style={{ ...TYPE.meta, color: p.muted }}>{reason}</Text>}
              </View>
              {checked && <Icon name="Check" size={15} color={p.running} />}
            </Pressable>;
          })}
          {!choices.length && <Note p={p}>{t("directoryHostEmpty")}</Note>}
        </View>
      </ScrollView>
    </View>;
    return <View style={{ gap: SPACE.sm, minWidth: 0, flexShrink: 1, maxWidth: creation ? "100%" : 280 }}>
      <Pressable testID={"directory-host-" + mode} accessibilityRole="button" accessibilityLabel={value === title ? title : title + " · " + value}
        aria-expanded={expanded} accessibilityState={{ expanded }} onPress={() => toggle(!expanded)}
        style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: SPACE.sm, minHeight: TOUCH_TARGET,
          paddingHorizontal: SPACE.md, borderRadius: RADIUS.md, borderWidth: 1, borderColor: expanded ? p.running : p.guide,
          backgroundColor: pressed ? p.pressed : p.hover })}>
        <Icon name="Server" size={15} color={p.muted} />
        <Text numberOfLines={1} style={{ ...TYPE.control, color: p.foreground, flexShrink: 1 }}>{value}</Text>
        <Icon name="ChevronDown" size={14} color={p.muted} />
      </Pressable>
      {creation ? list : <Modal title={title} open={expanded} onOpenChange={toggle}><Modal.Content>{list}</Modal.Content></Modal>}
    </View>;
  };
  const canCreate = !!target && targetReady && !!projectOf(target.hostId, projectId) && visibleProjects.some(option => option.id === projectId);
  // The whole map: one canvas for every host shown, a box per host (when there are several) around an
  // area per project. Areas follow the order of the host sections.
  const areas = scoped.flatMap(host => projectGroups.filter(group => group.hostId === host.hostId))
    .map(group => ({ ...group, area: JSON.stringify([group.hostId, group.key]) }));
  const areaOf = (key: string) => areas.find(group => group.area === key);
  // Two hosts can hold sessions with the same id.
  const areaItems = areas.flatMap(({ hostId, area, items }) => items.map(item => ({ ...item, area,
    id: JSON.stringify([hostId, item.id]), parentId: item.parentId === null ? null : JSON.stringify([hostId, item.parentId]) })));
  const areaLabel = (mark: ReactNode, name: string, groups: typeof projectGroups) => {
    const running = groups.reduce((n, group) => n + group.rows.reduce((sum, row) => sum + row.running, 0), 0);
    const waiting = groups.reduce((n, group) => n + group.rows.reduce((sum, row) => sum + row.waiting, 0), 0);
    return <>
      {mark}
      <Text numberOfLines={1} style={{ color: p.foreground, ...TYPE.body, fontWeight: "700", flexShrink: 1 }}>{name}</Text>
      <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.md, marginLeft: "auto" }}>
        {waiting > 0 && <PanelCount n={waiting} label={t("summaryWaiting")} color={p.warning} p={p} icon="MessageCircleQuestion" />}
        {running > 0 && <PanelCount n={running} label={t("summaryRunning")} color={p.muted} p={p} />}
        <ProviderStack counts={providerCounts(groups.flatMap(group => group.items))} p={p} />
      </View>
    </>;
  };
  /** The title of one part of the map view: the hosts' cards, then the map. */
  const partTitle = (icon: string, label: string) => <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm }}>
    <Icon name={icon} size={compact ? 16 : 20} color={p.muted} />
    <Text accessibilityRole="header" style={{ color: p.foreground, flexShrink: 1, ...(compact ? TYPE.heading : TYPE.title) }}>{label}</Text>
  </View>;
  const map = filter !== "ended" && dirView === "map" && areaItems.length > 0 && <View testID="team-project-map" style={{ gap: SPACE.lg }}>
    {partTitle("Network", t("directoryMapSection"))}
    <NodeGraph<ProjectMapItem & { area: string }> items={areaItems} p={p} canvas isSelected={() => false} fallback={null}
      regions={{
        of: item => item.area,
        color: key => areaOf(key)?.color ?? p.muted,
        label: key => {
          const group = areaOf(key);
          const name = group?.name || t("directoryProjectUnavailable");
          return group ? areaLabel(<ProjectMark name={name} color={group.color} />, name, [group]) : null;
        },
        ...(grouped ? { outer: {
          of: (key: string) => areaOf(key)?.hostId ?? "",
          label: (hostId: string) => {
            const host = scoped.find(candidate => candidate.hostId === hostId);
            return host ? areaLabel(<Icon name="Server" size={16} color={p.muted} />, labelOf(host), areas.filter(group => group.hostId === hostId)) : null;
          },
        } } : {}),
      }}
      accessory={item => item.status === "blocked" ? <Icon name="MessageCircleQuestion" size={13} color={p.warning} />
        : item.team.kind === "session" ? <Icon name="MessageSquare" size={13} color={p.muted} /> : null}
      onOpen={node => {
        const owner = projectMapTeamOf(node);
        const area = areaOf((node.kind === "item" ? node.item : node.members[0])?.area ?? "");
        const row = owner && area?.rows.find(candidate => candidate.id === owner.id && (candidate.session ? "session" : candidate.auto ? "auto" : "team") === owner.kind);
        if (row && !busy) openRow(row);
      }} />
  </View>;
  const hostSections = scoped.map(host => {
    const hostRows = visible.filter(row => row.hostId === host.hostId);
    const groups = projectGroups.filter(group => group.hostId === host.hostId);
    const tempStatus = temp.host(host.hostId)?.status;
    const section = (content: ReactNode) => <View key={host.hostId} testID="directory-host-section"
      style={grouped ? { borderRadius: RADIUS.lg, borderWidth: 1, borderColor: p.guide, overflow: "hidden" } : undefined}>
      {grouped && <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm, padding: SPACE.md,
        backgroundColor: p.hover, borderBottomWidth: 1, borderBottomColor: p.guide }}>
        <Icon name={host.status === "offline" ? "ServerOff" : "Server"} size={18} color={p.muted} />
        <Text accessibilityRole="header" style={{ flex: 1, minWidth: 0, color: p.foreground, ...TYPE.heading }}>{labelOf(host)}</Text>
        {!!hostRows.length && <Text style={{ ...TYPE.control, color: p.muted }}>{hostRows.length}</Text>}
      </View>}
      <View style={{ gap: SPACE.lg, padding: grouped ? compact ? SPACE.sm : SPACE.lg : 0 }}>
        {"release" in host && host.release && <Note p={p}>{t("hostReleaseBuild")}</Note>}
        {host.managedBy && <Note p={p}>{t("hostManagedBy", { host: managerLabel(host.managedBy) })}</Note>}
        {host.status !== "ready" && <Note p={p} error={host.status === "error"}>{t(statusKeys[host.status])}</Note>}
        {host.status === "error" && <Action p={p} compact label={t("refreshTeams")} onPress={() => getTeamRoute(host.hostId)?.refresh()} disabled={busy} />}
        {tempStatus === "remote" && <Note p={p}>{t("tempRemote")}</Note>}
        {tempStatus === "error" && <><Note p={p} error>{t("tempLoadFailed")}</Note>
          <Action p={p} compact label={t("tempReload")} onPress={() => temp.retry(host.hostId)} /></>}
        {content}
      </View>
    </View>;
    if (!hostRows.length) return section(<>
      {host.status === "ready" && <Note p={p}>{t(query.trim() || waitingOnly && filter !== "ended" ? "noTeams" : filter === "ended" ? "directoryEmptyHistory" : "directoryEmptyCurrent")}</Note>}
      {query.trim() && !visible.length && host === scoped[0] ? <Action p={p} compact quiet label={t("clearSearch")} onPress={() => setQuery("")} /> : null}
    </>);
    if (filter === "ended" || dirView === "list") return section(groups.map(group =>
      <View key={group.key} accessibilityRole="list" style={{ gap: SPACE.sm }}>
        {grouped && <Text style={{ color: p.muted, ...TYPE.control }}>{group.name || t("directoryProjectUnavailable")}</Text>}
        {group.rows.map(renderRow)}
      </View>));
    const teamGroups = groups.filter(group => group.rows.some(row => !row.session));
    // Only chats, and nothing to say about the host: they are all on the map below.
    if (!teamGroups.length && host.status === "ready" && !host.managedBy && !("release" in host && host.release)) return null;
    return section(<>
      {/* Keep the overview compact. Standalone conversations open directly from the map. */}
      {teamGroups.map(group => (
        <ProjectPanel key={group.key} name={group.name || t("directoryProjectUnavailable")} color={group.color} p={p}>
          {group.rows.filter(row => !row.session).map(row => {
            const creation = row.team ? teamCreationStatus(row.team) : null;
            const activity = row.activity ? TEAM_ACTIVITY[row.activity] : null;
            const created = row.team?.status === "active";
            const status = creation?.label ?? (created ? "statusCreated" : activity?.label ?? "statusDraft");
            const activityLabel = created && row.activity !== "idle" && row.activity !== "reply" && activity ? t(activity.label) : undefined;
            const tone = created ? p.success : activity ? p[activity.tone] : p.muted;
            const own = group.items.filter(item => item.team.id === row.id && item.team.kind === (row.auto ? "auto" : "team"));
            return <TeamDirectoryCard key={row.key} name={row.name} statusLabel={t(status)} tone={tone} icon={created ? "CircleCheck" : undefined}
              activityLabel={activityLabel} waiting={row.waiting} members={own.filter(item => !item.waiting && !item.historical && !item.subagent).length}
              providers={<ProviderStack counts={providerCounts(own)} p={p} />}
              generating={creation?.activity === "generating"} animate={allowed} compact={compact} p={p}
              disabled={!projectMapped(row) || busy} onPress={() => openRow(row)} />;
          })}
        </ProjectPanel>
      ))}
    </>);
  });
  return <ScrollView ref={scrollRef} {...scroll} scrollEventThrottle={64} style={{ flex: 1, backgroundColor: p.background }} contentContainerStyle={{ padding: compact ? SPACE.lg : SPACE.xxl, gap: SPACE.xl, maxWidth: map ? 1600 : 920, width: "100%", alignSelf: "center" }}>
    {subagentFeed}
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: SPACE.lg }}>
      <View style={{ flexGrow: 1, flexShrink: 1, gap: SPACE.xs, minWidth: 0 }}>
        <Text accessibilityRole="header" style={{ color: p.foreground, ...(compact ? TYPE.title : TYPE.display) }}>{t("agentTeam")}</Text>
        {ready.length > 0 && ready.length === scoped.length && !rows.length && <Note p={p}>{t("directoryIntro")}</Note>}
      </View>
      {multiple && hostPicker("filter")}
      <Action p={p} primary label={t("newTeam")} onPress={() => { setPicker(null); chooseTarget(grouped ? undefined : ready[0]); setCreating(true); }} disabled={locked} />
    </View>
    {routeError && <Note p={p} error>{t("scopeUnavailable")}</Note>}
    {(ready.length > 0 || rows.length > 0) && filter !== "ended" && <DirectorySummary totals={totals} p={p} waitingOnly={waitingOnly} onWaitingOnly={setWaitingOnly} />}
    {filter !== "ended" && ready.map(host => <DiskUsageSection key={host.hostId} hostId={host.hostId} hostLabel={grouped ? labelOf(host) : null} view={diskOf(host.hostId)} p={p}
      teamName={id => host.records.find(team => team.id === id)?.composition.name ?? ""} />)}
    <View style={{ gap: SPACE.sm }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: SPACE.sm, borderBottomWidth: 1, borderBottomColor: p.guide }}>
        {tabs}
        <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm, ...(compact ? {} : { flexShrink: 1 }) }}>
          {!compact && search}
          {filter !== "ended" && <DirectoryViewToggle view={dirView} p={p} onChange={chooseView} />}
        </View>
      </View>
      {compact && search}
    </View>
    {error && <Note p={p} error>{t("operationFailed")}</Note>}
    {!hosts.length && <Note p={p} error>{t("hostUnavailable")}</Note>}
    {hostSections.some(Boolean) && (map ? <>
      {grouped && partTitle("Server", t("directoryHostsSection"))}
      {hostSections}
      {/* The map is a part of its own, not one more host. */}
      <View testID="directory-map-divider" style={{ height: 1, marginVertical: SPACE.lg, backgroundColor: p.muted, opacity: 0.5 }} />
    </> : hostSections)}
    {map}
    <Modal title={t("newTeam")} open={creating} onOpenChange={setCreating}>
      <Modal.Content>
        {grouped ? hostPicker("create") : multiple && selected ? heading(labelOf(selected)) : null}
        {(routeError || target && !targetReady) && <Note p={p} error>{t("scopeUnavailable")}</Note>}
        {targetReady && <Note p={p}>{t("directoryChooseProject")}</Note>}
        {targetProjects.length > 6 && <Field p={p} label={t("directoryProjectSearch")} value={projectQuery} onChange={setProjectQuery} />}
        <ScrollView style={{ maxHeight: 320, flexGrow: 0, flexShrink: 1 }} contentContainerStyle={{ gap: 8 }}>
          <View accessibilityRole="radiogroup" style={{ gap: 8 }}>
          {visibleProjects.map(option => <Pressable key={option.id} accessibilityRole="radio" aria-checked={option.id === projectId} accessibilityState={{ checked: option.id === projectId }} accessibilityLabel={distinctName(option)} onPress={() => setProjectId(option.id)}
            style={({ pressed }) => ({ flexDirection: "row", gap: 12, alignItems: "center", padding: 12, minHeight: 48, borderWidth: 1, borderColor: option.id === projectId ? p.running : p.guide, backgroundColor: pressed || option.id === projectId ? p.hover : p.background, borderRadius: 10 })}>
            <Icon name={option.id === projectId ? "CheckCircle2" : "Folder"} size={18} color={option.id === projectId ? p.running : p.muted} />
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <Text style={{ color: p.foreground, fontSize: 14, lineHeight: 20 }}>{option.label}</Text>
              {distinctName(option) !== option.label && <Note p={p}>{option.path}</Note>}
            </View>
          </Pressable>)}
          </View>
        </ScrollView>
        {targetReady && !targetProjects.length && <Note p={p}>{t("scopeUnavailable")}</Note>}
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, justifyContent: "flex-end" }}>
          <Action p={p} label={t("cancel")} onPress={() => setCreating(false)} />
          <Action p={p} primary label={t("createTeam")} disabled={!canCreate} onPress={() => {
            if (!target || !canCreate || getTeamRoute(target.hostId) !== target.route) return setRouteError(true);
            open(target.hostId, projectId);
          }} />
        </View>
      </Modal.Content>
    </Modal>
    <Modal title={t(confirmLabel)} open={!!confirmation} onOpenChange={open => { if (!open && !busyRef.current) setConfirmation(null); }}>
      <Modal.Content>
        {confirmation && heading([confirmedHost && multiple && labelOf(confirmedHost), confirmation.team.composition.name].filter(Boolean).join(" · "))}
        {confirmation?.worktree && <Note p={p}>{[confirmation.worktree.branch, confirmation.worktree.path].filter(Boolean).join(" · ") || t("inspectionUnknown")}</Note>}
        <Note p={p}>{t(confirmation?.worktree?.state === "deleted" ? "directoryReconcileHint" : confirmation?.worktree?.state === "unmerged" ? "directoryCleanUnmergedHint" : confirmation?.worktree ? "directoryCleanHint" : "directoryDeleteHint")}</Note>
        {!confirmValid && <Note p={p} error>{t("conflict")}</Note>}
        {folderStays && <Note p={p} error>{t("tempBlocksDelete")}</Note>}
        {error && <Note p={p} error>{t("operationFailed")}</Note>}
        <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 8 }}>
          <Action p={p} label={t("cancel")} disabled={busy} onPress={() => setConfirmation(null)} />
          <Action p={p} danger label={t(confirmLabel)} disabled={locked || !confirmValid || folderStays} onPress={confirmAction} />
        </View>
      </Modal.Content>
    </Modal>
    <TempConfirmDialog dialog={temp.dialog} valid={temp.dialogValid} disabled={locked} p={p}
      teamName={rows.find(row => row.team && row.hostId === temp.dialog?.hostId && row.id === temp.dialog.teamId)?.name ?? ""}
      onCancel={temp.closeDialog} onConfirm={temp.confirm} />
  </ScrollView>;
}
