import { useEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useProjects, useWorkspaces, useRpc, useSettings, useTranslation, type PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon, Modal, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import { teamMemberFailures, teamClosedAt, teamListCategory, teamDisplayState } from "../../shared/team/view";
import { type TeamRecord } from "../../shared/team/model";
import { cleanTeamWorktree, deleteTeamRecord, inspectTeamWorktrees } from "../../shared/team/operations-rpc";
import { palette, roleColors } from "../theme";
import { projectColor } from "../look";
import { teamDirectorySettings } from "./settings";
import { CountPill, DirectorySummary, DirectoryViewToggle, PanelCount, ProjectMark, ProjectPanel, TeamLine, tint, type DirectoryView } from "./directory-views";
import { RADIUS, SPACE, TOUCH_TARGET, TYPE } from "../tokens";
import { ActionMenu, TeamCompactContext } from "./menu";
import { AutoTeamView } from "./auto-team-view";
import { autoWaitingCount, directoryTotals, summarizeAutoCard, teamWaitingCount, directoryMeta, directoryStatusNeedsWords, relativeTime, summarizeTeamCard, type CardDot } from "./directory-logic";
import { Action, Field, Note } from "./controls";
import { openTeamScreen } from "./open-bus";
import { TEAM_DISPLAY_STATUS, TEAM_SESSION_STATUS, TEAM_WORKTREE_STATUS, TEAM_ACTIVITY, teamActivity, teamCreationStatus } from "./status";
import { teamText } from "./strings";
import { LiveDot, TeamGeneratingIndicator, useMotionAllowed } from "./activity-indicator";
import { MOTION_BUDGET, pickAnimated } from "./dashboard-logic";
import { NodeGraph } from "./team-map-view";
import { projectMapItems, projectMapTeamOf, type ProjectMapItem } from "./project-map-logic";
import { TeamBackgroundWorkCount } from "./background-work";
import { proposalState } from "./form";
import { activeTeamMembers } from "./sidebar-logic";
import { useTeamRecords } from "./use-team-records";
import { useAutoTeams } from "./use-auto-teams";
import { providerCounts, ProviderStack } from "./map-look";

const categories = ["all", "ended"] as const;
type Filter = typeof categories[number];
const categoryLabels = { all: "directoryCurrent", ended: "directoryEnded" } as const;
const inspectionLabels = { safe: "inspectionSafe", dirty: "inspectionDirty", unmerged: "inspectionUnmerged", "in-use": "inspectionInUse", unknown: "inspectionUnknown", deleted: "worktreeDeleted", "not-applicable": "inspectionNotApplicable" } as const;
type Inspection = keyof typeof inspectionLabels;
type InspectionRow = { id: string; kind: "primary" | "member"; state: Inspection; branch?: string; path?: string };
type Confirmation = { team: TeamRecord; worktree?: InspectionRow };
function canClean(team: TeamRecord, row: InspectionRow | undefined): row is InspectionRow {
  if (!row || teamListCategory(team) !== "ended") return false;
  if (row.kind === "primary") {
    return row.id === team.id && team.workspaceOwnership === "dedicated" &&
      team.primaryWorktreeCleanup?.status !== "deleted" &&
      (row.state === "safe" || (row.state === "deleted" && team.primaryWorktreeCleanup?.status === "cleaning"));
  }
  return team.worktrees.some(tree => tree.id === row.id && tree.status === "retained" &&
    (row.state === "safe" || row.state === "deleted"));
}

const inspectionKey = (kind: InspectionRow["kind"], id: string) => JSON.stringify([kind, id]);

export function TeamDirectoryScreen(props: PluginScreenProps) {
  return <TeamCompactContext.Provider value={!!props.layout?.compact}>
    <Directory key={props.host.id + ":" + (props.params.projectId ?? "")} {...props} />
  </TeamCompactContext.Provider>;
}

function Directory(props: PluginScreenProps) {
  const { t, locale } = useTranslation(teamText);
  const p = palette(props.theme.colors);
  const hostId = props.host.id;
  const records = useTeamRecords(hostId);
  const projects = useProjects({ where: project => project.ref.hostId === hostId, groupBy: project => JSON.stringify({ label: project.displayName, path: project.rootPath }) });
  const options = projects.flatMap(group => group.items.map(ref => ({ id: ref.id, ...JSON.parse(group.key) as { label: string; path: string } })));
  const distinctName = (option: typeof options[number]) => options.filter(item => item.label === option.label).length > 1 ? option.label + " · " + option.path : option.label;
  const projectName = (id: string) => { const option = options.find(item => item.id === id); return option ? distinctName(option) : t("directoryProjectUnavailable"); };
  const workspaceGroups = useWorkspaces({ where: workspace => workspace.ref.hostId === hostId,
    groupBy: workspace => JSON.stringify({ branch: workspace.branch, path: workspace.directory, kind: workspace.projectKind, projectId: workspace.projectId }) });
  const workspaceInfo = workspaceGroups.flatMap(group => group.items.map(ref => ({
    id: ref.id, ...JSON.parse(group.key) as { branch: string | null; path: string; kind: string; projectId: string },
  })));
  const [projectId, setProjectId] = useState(props.params.projectId ?? (options.length === 1 ? options[0].id : ""));
  const [creating, setCreating] = useState(false);
  const [projectQuery, setProjectQuery] = useState("");
  const visibleProjects = options.filter(option => distinctName(option).toLocaleLowerCase().includes(projectQuery.trim().toLocaleLowerCase()));
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [searchFocused, setSearchFocused] = useState(false);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [inspection, setInspection] = useState<{ id: string; revision: number; states: Record<string, InspectionRow> } | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState(false);
  const inspect = useRpc(inspectTeamWorktrees);
  const clean = useRpc(cleanTeamWorktree);
  const remove = useRpc(deleteTeamRecord);
  const locked = busy || records.status !== "ready";
  const [autoId, setAutoId] = useState<string | null>(null);
  const { teams: automatic } = useAutoTeams(hostId);
  const rows = [
    ...records.records.filter(team => team.hostId === hostId).map(team => ({
      team, auto: null, id: team.id, name: team.composition.name, project: projectName(team.projectId), projectKey: team.projectId,
      ended: teamListCategory(team) === "ended", activity: teamActivity(team), updatedAt: team.updatedAt,
      waiting: teamWaitingCount(team), running: activeTeamMembers(team).running + (team.leader?.status === "running" ? 1 : 0),
      done: team.status === "completion-pending",
    })),
    ...automatic.map(auto => {
      const project = workspaceInfo.find(workspace => workspace.id === auto.leader.workspaceId)?.projectId;
      return { team: null, auto, id: auto.id, name: auto.leader.title || auto.leader.role || t("archiveUntitledSession"),
        project: project ? projectName(project) : "", projectKey: project ?? "", ended: false, ...summarizeAutoCard(auto), updatedAt: auto.leader.updatedAt,
        waiting: autoWaitingCount(auto), running: [auto.leader, ...auto.members].filter(session => session.status === "running").length, done: false };
    }),
  ];
  const needle = query.trim().toLocaleLowerCase();
  const matching = rows.filter(row => [row.name, row.project].some(value => value.toLocaleLowerCase().includes(needle)));
  const inCategory = (row: typeof rows[number], category: Filter) => row.ended === (category === "ended");
  // Only teams waiting for the user's answer, from the summary's chip (current teams only).
  const [waitingOnly, setWaitingOnly] = useState(false);
  const visible = matching.filter(row => inCategory(row, filter) && (filter === "ended" || !waitingOnly || row.waiting > 0));
  const totals = directoryTotals(matching.filter(row => inCategory(row, "all")));
  const viewSettings = useSettings(teamDirectorySettings);
  const [chosenView, setChosenView] = useState<DirectoryView | null>(null);
  const dirView: DirectoryView = chosenView ?? (viewSettings.status === "ready" ? viewSettings.values.view : "map");
  const chooseView = (next: DirectoryView) => {
    setChosenView(next);
    if (viewSettings.status === "ready") void viewSettings.save({ ...viewSettings.values, view: next }, viewSettings.revision);
  };
  // Only so many running rings turn at once (and none with reduce motion); the others stand still.
  const allowed = useMotionAllowed();
  const animatedRef = useRef<Set<string>>(new Set());
  const animated = pickAnimated(visible.map(row => ({ id: row.id, running: row.activity === "working", changedAt: Date.parse(row.updatedAt) || undefined })),
    { budget: MOTION_BUDGET.directory, keep: animatedRef.current, reduced: !allowed });
  useEffect(() => { animatedRef.current = animated; });
  if (autoId) return <AutoTeamView key={autoId} team={automatic.find(team => team.id === autoId)}
    navigation={props.navigation} p={p} onBack={() => setAutoId(null)} />;
  const run = async (task: () => Promise<void>) => {
    if (busyRef.current || locked) return;
    busyRef.current = true; setBusy(true); setError(false);
    try { await task(); } catch { setError(true); }
    finally { busyRef.current = false; setBusy(false); }
  };
  const viewTeam = (team: TeamRecord, clone = false) => openTeamScreen(hostId, team.projectId, team.workspaceId, team.id, undefined, undefined, clone);
  const confirmValid = !!confirmation && (!confirmation.worktree || canClean(confirmation.team, inspection?.states[inspectionKey(confirmation.worktree.kind, confirmation.worktree.id)]) && inspection?.states[inspectionKey(confirmation.worktree.kind, confirmation.worktree.id)]?.state === confirmation.worktree.state && inspection?.id === confirmation.team.id && inspection.revision === confirmation.team.revision) && records.records.some(team => team.id === confirmation.team.id && team.revision === confirmation.team.revision && teamListCategory(team) === "ended");
  const confirmAction = () => {
    if (!confirmation || !confirmValid) return;
    const { team, worktree } = confirmation;
    void run(async () => {
      const input = { hostId, id: team.id, expectedRevision: team.revision };
      const result = worktree ? await clean({ ...input, worktreeId: worktree.id, kind: worktree.kind }) : await remove(input);
      const matchingRecord = "team" in result && result.team.id === team.id &&
        result.team.hostId === hostId && result.team.projectId === team.projectId;
      if ("team" in result && matchingRecord) records.applyRecord(result.team);
      if (!worktree && result.status === "deleted") records.removeRecord(team.id);
      const success = (worktree && result.status === "saved" && matchingRecord) || (!worktree && result.status === "deleted");
      if (success) setConfirmation(null);
      else setError(true);
      setInspection(null);
      await records.refresh();
    });
  };
  const confirmLabel = confirmation?.worktree ? confirmation.worktree.state === "deleted" ? "directoryReconcile" : "directoryClean" : "directoryDelete";
  const heading = (value: string) => <Text style={{ color: p.foreground, ...TYPE.heading }}>{value}</Text>;
  const compact = !!props.layout?.compact;
  const now = Date.now();
  const tabs = <View accessibilityRole="tablist" style={{ flexDirection: "row", gap: SPACE.lg }}>
    {categories.map(category => <Pressable key={category} accessibilityRole="tab" accessibilityLabel={t(categoryLabels[category]) + " (" + matching.filter(team => inCategory(team, category)).length + ")"} accessibilityState={{ selected: filter === category }}
      onPress={() => { setFilter(category); setInspection(null); }} style={({ pressed }) => ({ minHeight: TOUCH_TARGET, justifyContent: "center", borderBottomWidth: 2, borderBottomColor: filter === category ? p.foreground : "transparent", opacity: pressed ? 0.7 : 1 })}>
      <Text style={{ color: filter === category ? p.foreground : p.muted, ...TYPE.body, fontWeight: filter === category ? "600" : "400" }}>{t(categoryLabels[category])}  {matching.filter(team => inCategory(team, category)).length}</Text>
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
  const openRow = (row: typeof rows[number]) => row.team ? viewTeam(row.team) : setAutoId(row.id);
  // A team can be drawn on its project's map once its project can be opened (the team screen needs it).
  const projectMapped = (row: typeof rows[number]) => !row.ended && (row.auto ? true : !!row.team && options.some(option => option.id === row.team!.projectId));
  const mapColors = roleColors(p);
  const mapWords = {
    teamName: ({ name }: { name: string }) => name, role: t("role"), waiting: t("waitingRole"),
    status: (status: string) => status === "blocked" ? t("waitingNode")
      : status in TEAM_SESSION_STATUS ? t(TEAM_SESSION_STATUS[status as keyof typeof TEAM_SESSION_STATUS]) : status,
  };
  const projectGroups: { key: string; name: string; color: string; rows: (typeof rows[number])[]; items: ProjectMapItem[] }[] = [];
  for (const row of visible) {
    const key = row.projectKey || "";
    let group = projectGroups.find(candidate => candidate.key === key);
    const path = options.find(option => option.id === key)?.path;
    if (!group) projectGroups.push(group = { key, name: row.project, color: path ? projectColor(p, hostId, path) : p.muted, rows: [], items: [] });
    group.rows.push(row);
  }
  const colorOf = (row: typeof rows[number]) => projectGroups.find(group => group.key === (row.projectKey || ""))?.color ?? p.muted;
  for (const group of projectGroups) {
    const mapped = group.rows.filter(projectMapped);
    group.items = projectMapItems(
      mapped.flatMap(row => row.team ? [{ team: row.team, name: row.name }] : []),
      mapped.flatMap(row => row.auto ? [{ auto: row.auto, name: row.name }] : []),
      mapColors, mapWords);
  }
  const renderRow = (row: typeof rows[number]) => {
      const { team, auto, id, name, project, ended, activity } = row;
      const states = team && inspection?.id === team.id && inspection.revision === team.revision ? inspection.states : null;
      const primaryRow = states?.[inspectionKey("primary", id)];
      const evidence = team?.primaryWorktreeCleanup;
      const primary = team && workspaceInfo.find(workspace => workspace.id === team.workspaceId && workspace.projectId === team.projectId);
      const canOpen = !team || options.some(option => option.id === team.projectId);
      const state = team ? teamDisplayState(team) : "idle";
      const failures = row.team ? teamMemberFailures(row.team) : row.failures;
      const warning = failures ? t("memberFailures", { n: failures }) : null;
      const statusKey = activity && (auto || activity === "working" || activity === "reply")
        ? TEAM_ACTIVITY[activity].label : TEAM_DISPLAY_STATUS[state];
      const creation = team ? teamCreationStatus(team) : null;
      const statusLabel = t(creation?.label ?? statusKey);
      const proposal = team ? proposalState(team) : null;
      const accessibleStatus = proposal && creation?.activity !== "generating" ? t(proposal) : statusLabel;
      const tone = activity ? p[TEAM_ACTIVITY[activity].tone] : state === "closed" ? p.success : p.muted;
      // A waiting team says so in its badge; the same words again on the right would repeat it.
      const showWaitingBadge = row.waiting > 0 && creation?.activity !== "reply";
      const words = creation !== null || (directoryStatusNeedsWords(activity, ended, team?.status === "cancelled") && !(showWaitingBadge && activity === "reply"));
      const card = row.team ? ended ? null : summarizeTeamCard(row.team) : row.card;
      const running = team ? activeTeamMembers(team).running + (team.leader?.status === "running" ? 1 : 0) : card?.runningCount ?? 0;
      const at = team ? teamClosedAt(team) ?? team.updatedAt ?? team.createdAt : row.updatedAt;
      const timestamp = Number.isFinite(Date.parse(at)) ? new Date(at).toLocaleString(locale) : "";
      const timeLabel = auto && timestamp ? t("autoLeaderUpdated", { time: timestamp }) : timestamp;
      const open = () => team ? viewTeam(team) : setAutoId(id);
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
      return <View key={id} testID="team-directory-row" accessibilityRole="none" style={ended ? { borderBottomWidth: 1, borderBottomColor: p.guide }
        : { borderWidth: 1, borderColor: row.waiting ? tint(p.warning, "66") : p.guide, borderRadius: RADIUS.lg, backgroundColor: p.panel, minWidth: 0, overflow: "hidden" }}>
        {/* Its project's color down the left edge. */}
        {accent && <View pointerEvents="none" style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: 3, backgroundColor: accent }} />}
        <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.xs, paddingVertical: SPACE.xs }}>
          <Pressable accessibilityRole="button" accessibilityLabel={[name, auto && t("directoryAuto"), project, accessibleStatus, row.waiting ? t("waitingCount", { n: row.waiting }) : "", warning, dotLabel, work, card?.recent ? (card.recent.role ? card.recent.role + ": " : "") + card.recent.text : "", progress, timeLabel].filter(Boolean).join(" · ")} accessibilityState={{ disabled: !canOpen || busy }} disabled={!canOpen || busy}
            onPress={open} style={({ pressed }) => ({ flex: 1, minWidth: 0, minHeight: TOUCH_TARGET + SPACE.sm, flexDirection: "row", alignItems: "center", gap: SPACE.md,
              paddingHorizontal: SPACE.sm, borderRadius: RADIUS.md, backgroundColor: pressed ? p.pressed : "transparent" })}>
            <View style={{ width: 16, alignItems: "center" }}>
              {activity === "generating" ? <TeamGeneratingIndicator color={tone} animate={allowed} /> : activity === "working" ? <LiveDot color={tone} running animate={animated.has(id)} />
                : ended ? <Icon name="Archive" size={14} color={p.muted} /> : <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: tone }} />}
            </View>
            <View style={{ flex: 1, minWidth: 0, gap: SPACE.xxs }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm, minWidth: 0 }}>
                <Text numberOfLines={1} style={{ color: p.foreground, ...TYPE.body, fontWeight: "600", flexShrink: 1 }}>{name}</Text>
                {showWaitingBadge && <CountPill label={t("waitingCount", { n: row.waiting })} color={p.warning} p={p} icon="MessageCircleQuestion" />}
                {auto && <View style={{ backgroundColor: p.hover, borderRadius: RADIUS.sm, paddingHorizontal: SPACE.sm, paddingVertical: SPACE.xxs }}>
                  <Text numberOfLines={1} style={{ color: p.foreground, ...TYPE.caption }}>{t("directoryAuto")}</Text>
                </View>}
                {/* The status keeps its words; the title gives way first. */}
                {words && !compact && <Text numberOfLines={1} style={{ color: tone === p.muted ? p.muted : tone, ...TYPE.meta, flexShrink: 0, maxWidth: "60%", marginLeft: "auto" }}>{statusLabel}</Text>}
              </View>
              <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm, minWidth: 0 }}>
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
              const result = await inspect({ hostId, id: team.id });
              if (result.status !== "ready") throw new Error("Inspection failed");
              setInspection({ id: team.id, revision: team.revision, states: Object.fromEntries(result.worktrees.map(tree => [inspectionKey(tree.kind, tree.id), tree])) });
            }) },
            ended && { label: t("directoryDelete"), icon: "Trash2", danger: true, disabled: locked, onPress: () => setConfirmation({ team }) },
          ]} />}
        </View>
        {/* Worktree cleanup: only for an ended team someone asked to inspect. */}
        {team && ended && states && <View style={{ marginLeft: 36, marginBottom: SPACE.md, padding: SPACE.md, gap: SPACE.sm, borderRadius: RADIUS.md, backgroundColor: p.hover }}>
          <Note p={p}>{t("directoryPrimary") + ": " + (evidence ? evidence.branch + " · " + t(evidence.status === "deleted" ? "worktreeDeleted" : "inspectionUnknown")
            : primary ? (primary.kind === "git" ? primary.branch ?? t("inspectionUnknown") : t("directoryNonGit"))
            : primaryRow?.branch ?? (team.workspaceId ? t("inspectionUnknown") : t("workspaceUnassigned"))) + (primaryRow ? " · " + t(inspectionLabels[primaryRow.state]) : "")}</Note>
          {canClean(team, primaryRow) && <Action p={p} compact danger label={t(primaryRow.state === "deleted" ? "directoryReconcile" : "directoryClean")} disabled={locked} onPress={() => setConfirmation({ team, worktree: primaryRow })} />}
          {!team.workspaceId && !team.worktrees.length && <Note p={p}>{t("noWorktrees")}</Note>}
          {team.worktrees.map(tree => {
            const row = states[inspectionKey("member", tree.id)];
            return <View key={tree.id} style={{ gap: SPACE.xs }}>
              <Note p={p}>{tree.branch + " · " + t(TEAM_WORKTREE_STATUS[tree.status]) + " · " + t(inspectionLabels[row?.state ?? "unknown"])}</Note>
              {canClean(team, row) && <Action p={p} compact danger label={t(row.state === "deleted" ? "directoryReconcile" : "directoryClean")} disabled={locked}
                onPress={() => setConfirmation({ team, worktree: { ...row, branch: tree.branch, path: tree.path ?? undefined } })} />}
            </View>;
          })}
        </View>}
      </View>;
  };
  return <ScrollView style={{ flex: 1, backgroundColor: p.background }} contentContainerStyle={{ padding: compact ? SPACE.lg : SPACE.xxl, gap: SPACE.xl, maxWidth: 920, width: "100%", alignSelf: "center" }}>
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: SPACE.lg }}>
      <View style={{ flexGrow: 1, flexShrink: 1, gap: SPACE.xs, minWidth: 0 }}>
        <Text accessibilityRole="header" style={{ color: p.foreground, ...(compact ? TYPE.title : TYPE.display) }}>{t("agentTeam")}</Text>
        {records.status === "ready" && !rows.length && <Note p={p}>{t("directoryIntro")}</Note>}
      </View>
      <Action p={p} primary label={t("newTeam")} onPress={() => { setProjectQuery(""); setCreating(true); }} disabled={locked} />
    </View>
    {filter !== "ended" && <DirectorySummary totals={totals} p={p} waitingOnly={waitingOnly} onWaitingOnly={setWaitingOnly} />}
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
    {records.status === "loading" && <Note p={p}>{t("loadingTeams")}</Note>}
    {records.status === "error" && <Note p={p} error>{t("teamsLoadFailed")}</Note>}
    {(records.stream === "error" || records.stream === "closed") && <Note p={p}>{t("updatesUnavailable")}</Note>}
    {error && <Note p={p} error>{t("operationFailed")}</Note>}
    {(records.status === "error" || records.stream === "error" || records.stream === "closed") && <Action p={p} compact label={t("refreshTeams")} onPress={() => void records.refresh()} disabled={busy} />}
    {records.status === "ready" && !visible.length && <View style={{ alignItems: "center", paddingVertical: SPACE.xl, gap: SPACE.sm }}>
      <Text style={{ color: p.muted, textAlign: "center", ...TYPE.body }}>{t(query.trim() ? "noTeams" : filter === "ended" ? "directoryEmptyHistory" : "directoryEmptyCurrent")}</Text>
      {query.trim() ? <Action p={p} compact quiet label={t("clearSearch")} onPress={() => setQuery("")} /> : null}
    </View>}
    {visible.length > 0 && filter === "ended" && <View accessibilityRole="list" style={{ borderTopWidth: 1, borderTopColor: p.guide }}>
      {visible.map(renderRow)}
    </View>}
    {/* List view: the cards, each with its project's color. */}
    {visible.length > 0 && filter !== "ended" && dirView === "list" && <View accessibilityRole="list" style={{ gap: SPACE.md }}>
      {visible.map(renderRow)}
    </View>}
    {/* Map view: a panel per project with the one map of all its teams, then a chip per team. */}
    {visible.length > 0 && filter !== "ended" && dirView === "map" && (() => {
      const counts = (group: typeof projectGroups[number]) => ({
        running: group.rows.reduce((n, row) => n + row.running, 0),
        waiting: group.rows.reduce((n, row) => n + row.waiting, 0),
      });
      const regionItems = projectGroups.flatMap(group => group.items.map(item => ({ ...item, region: group.key })));
      const groupOf = (key: string) => projectGroups.find(group => group.key === key);
      return <View style={{ gap: SPACE.xl }}>
        {/* One canvas for every project, each project an area of its own. */}
        {regionItems.length > 0 && <View testID="team-project-map">
          <NodeGraph<ProjectMapItem & { region: string }> items={regionItems} p={p} canvas isSelected={() => false} fallback={null}
            regions={{
              of: item => item.region,
              color: key => groupOf(key)?.color ?? p.muted,
              label: key => {
                const group = groupOf(key);
                if (!group) return null;
                const { running, waiting } = counts(group);
                return <>
                  <ProjectMark name={group.name || t("directoryProjectUnavailable")} color={group.color} />
                  <Text numberOfLines={1} style={{ color: p.foreground, ...TYPE.body, fontWeight: "700", flexShrink: 1 }}>{group.name || t("directoryProjectUnavailable")}</Text>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.md, marginLeft: "auto" }}>
                    {waiting > 0 && <PanelCount n={waiting} label={t("summaryWaiting")} color={p.warning} p={p} icon="MessageCircleQuestion" />}
                    {running > 0 && <PanelCount n={running} label={t("summaryRunning")} color={p.muted} p={p} />}
                    <ProviderStack counts={providerCounts(group.items)} p={p} />
                  </View>
                </>;
              },
            }}
            accessory={item => item.status === "blocked" ? <Icon name="MessageCircleQuestion" size={13} color={p.warning} /> : null}
            onOpen={node => {
              const owner = projectMapTeamOf(node);
              const row = owner && visible.find(candidate => candidate.id === owner.id);
              if (row && !busy) openRow(row);
            }} />
        </View>}
        {/* Then every project's teams as rows, under the project's name. */}
        {projectGroups.map(group => {
          const { running, waiting } = counts(group);
          return <ProjectPanel key={group.key} name={group.name || t("directoryProjectUnavailable")} color={group.color} p={p} counts={<>
            {waiting > 0 && <PanelCount n={waiting} label={t("summaryWaiting")} color={p.warning} p={p} icon="MessageCircleQuestion" />}
            {running > 0 && <PanelCount n={running} label={t("summaryRunning")} color={p.muted} p={p} />}
            <PanelCount n={group.rows.length} label={t("projectTeams")} color={p.muted} p={p} />
            <ProviderStack counts={providerCounts(group.items)} p={p} />
          </>}>
            <View>
              {group.rows.map(row => {
                const tone = row.waiting ? p.warning : row.activity ? p[TEAM_ACTIVITY[row.activity].tone] : p.muted;
                const canOpen = !row.team || options.some(option => option.id === row.team!.projectId);
                const own = group.items.filter(item => item.team.id === row.id);
                const creation = row.team ? teamCreationStatus(row.team) : null;
                return <TeamLine key={row.id} name={row.name} tone={tone} waiting={row.waiting} done={row.done} p={p}
                  creationLabel={creation ? t(creation.label) : undefined} generating={creation?.activity === "generating"} animate={allowed}
                  members={own.filter(item => !item.waiting && !item.historical).length}
                  providers={<ProviderStack counts={providerCounts(own)} p={p} />}
                  disabled={!canOpen || busy} onPress={() => openRow(row)} />;
              })}
            </View>
          </ProjectPanel>;
        })}
      </View>;
    })()}
    <Modal title={t("newTeam")} open={creating} onOpenChange={setCreating}>
      <Modal.Content>
        <Note p={p}>{t("directoryChooseProject")}</Note>
        {options.length > 6 && <Field p={p} label={t("directoryProjectSearch")} value={projectQuery} onChange={setProjectQuery} />}
        <ScrollView style={{ maxHeight: 320, flexGrow: 0, flexShrink: 1 }} contentContainerStyle={{ gap: 8 }}>
          <View accessibilityRole="radiogroup" style={{ gap: 8 }}>
          {visibleProjects.map(option => <Pressable key={option.id} accessibilityRole="radio" accessibilityState={{ checked: option.id === projectId }} accessibilityLabel={distinctName(option)} onPress={() => setProjectId(option.id)}
            style={({ pressed }) => ({ flexDirection: "row", gap: 12, alignItems: "center", padding: 12, minHeight: 48, borderWidth: 1, borderColor: option.id === projectId ? p.running : p.guide, backgroundColor: pressed || option.id === projectId ? p.hover : p.background, borderRadius: 10 })}>
            <Icon name={option.id === projectId ? "CheckCircle2" : "Folder"} size={18} color={option.id === projectId ? p.running : p.muted} />
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <Text style={{ color: p.foreground, fontSize: 14, lineHeight: 20 }}>{option.label}</Text>
              {distinctName(option) !== option.label && <Note p={p}>{option.path}</Note>}
            </View>
          </Pressable>)}
          </View>
        </ScrollView>
        {!options.length && <Note p={p}>{t("scopeUnavailable")}</Note>}
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, justifyContent: "flex-end" }}>
          <Action p={p} label={t("cancel")} onPress={() => setCreating(false)} />
          <Action p={p} primary label={t("createTeam")} disabled={!visibleProjects.some(option => option.id === projectId)} onPress={() => { setCreating(false); openTeamScreen(hostId, projectId); }} />
        </View>
      </Modal.Content>
    </Modal>
    <Modal title={t(confirmLabel)} open={!!confirmation} onOpenChange={open => { if (!open && !busyRef.current) setConfirmation(null); }}>
      <Modal.Content>
        {confirmation && heading(confirmation.team.composition.name)}
        {confirmation?.worktree && <Note p={p}>{[confirmation.worktree.branch, confirmation.worktree.path].filter(Boolean).join(" · ") || t("inspectionUnknown")}</Note>}
        <Note p={p}>{t(confirmation?.worktree?.state === "deleted" ? "directoryReconcileHint" : confirmation?.worktree ? "directoryCleanHint" : "directoryDeleteHint")}</Note>
        {!confirmValid && <Note p={p} error>{t("conflict")}</Note>}
        {error && <Note p={p} error>{t("operationFailed")}</Note>}
        <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 8 }}>
          <Action p={p} label={t("cancel")} disabled={busy} onPress={() => setConfirmation(null)} />
          <Action p={p} danger label={t(confirmLabel)} disabled={locked || !confirmValid} onPress={confirmAction} />
        </View>
      </Modal.Content>
    </Modal>
  </ScrollView>;
}
