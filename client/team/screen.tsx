import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ActivityIndicator, Platform, Pressable, Text, View, type ScrollView as NativeScrollView, type TextInput as NativeTextInput } from "react-native";
import { useHosts, useProject, useProjects, useRpc, useSettings, useTranslation, useWorkspace, useWorkspaces, type PluginScreenProps, type PluginWorkspacePanelProps, type PluginTab, type ProjectRef, type WorkspaceRef } from "@getpaseo/plugin/client";
import { Icon, Modal, ScrollView, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { KeyboardScrollView } from "../keyboard";
import { cloneTeam, createTeam, previewTeamOrigin, saveTeamDraft } from "../../shared/team/rpc";
import { approveTeam, sendTeamMessage, startTeamPlanner, teamCommand, refreshTeam, updateTeamComposition, type TeamOperationResult } from "../../shared/team/operations-rpc";
import { MAX_TEAM_ORIGIN_CONTEXT, TeamIdSchema, type TeamComposition, type TeamRecord } from "../../shared/team/model";
import { palette, type Palette } from "../theme";
import { useHoldScreen, useScreenScroll, useScreenState } from "../screen-stack";
import { TeamAiSelect, useTeamProviderCatalog } from "./ai-select";
import { ActionMenu, TeamCompactContext, useTeamTouch } from "./menu";
import { isModeUnselected, isTeamAiSelectionAvailable, withTeamDefaultModeFor } from "./ai-selection";
import { blankGoalImages, blankTeamForm, buildTeamComposition, goalImagesForRpc, goalImagesSendable, savedGoalImages, creationPhase, displayedTeamName, editTeamForm, isLeaderChosen, needsModeChoice, newRoleAi, newTeamId, proposalState, roleForm, sameComposition, teamNamePatch, teamsInScope, type LastAiSelections, type TeamCreationPhase, type TeamForm } from "./form";
import { teamAiSettings, teamPlannerSettings } from "./settings";
import { isBlankUnsent, sameUnsent, unsentKey, unsentTeams, type UnsentContent, type UnsentTeam } from "./unsent";
import { UnsentTeamsOnDevice } from "./unsent-device";
import { answerTeamPlanner, type PlannerReply } from "../../shared/team/planning-rpc";
import { plannerQuestionsOff } from "../../shared/team/planning";
import { PlannerGoalContext, PlannerQuestionActions, PlannerQuestionCard, PlannerQuestionsSwitch, shownRound, usePlannerAnswers } from "./planner-questions";
import type { PlannedTeamRecord, PlanningStatus } from "./planning-feed";
import { GoalImagePicker, SavedGoalImages } from "./goal-images";
import { teamText } from "./strings";
import { useTeamRecords } from "./use-team-records";

import { TEAM_STATUS } from "./status";
import { Action, Field, Note, TeamCard, TeamSection } from "./controls";
import { TeamManagementView } from "./management-panel";
import { UnconfirmedMessages } from "./unconfirmed-message";
import { detailsPanelScrollTarget } from "./management-logic";
import { useReducedMotion } from "../reduced-motion";
import { allUsedRolesRetained, canEditTeamConfiguration, roleInUse } from "./management-logic";
import { TeamProposalOverview, TeamRolePage, useRoleDetails } from "./proposal-overview";
import { aiModelLabels, launchFacts, limitsSummary, roleSummaryParts } from "./proposal-logic";
import { SPACE, TYPE } from "../tokens";
import { openTeamDirectory } from "./open-bus";
import { useManagedTeamHost } from "./host-routes";
import { TeamRefinement, buildRefinementPrompt, canRequestRefinement, buildProposalRetryPrompt } from "./refinement";

type WorkspaceOption = { id: string; ref: WorkspaceRef; label: string };
// Drafts created by screens opened without a teamId, by the press that opened the screen (its
// request) and what it was opened for. A workspace tab has no request: it keeps its last draft.
const createdDrafts = new Map<string, string>();
const DRAFT_STORAGE = "atrium:team-screen-drafts";
function draftStorage(): { getItem(key: string): string | null; setItem(key: string, value: string): void } | null {
  try { return (globalThis as { sessionStorage?: { getItem(key: string): string | null; setItem(key: string, value: string): void } }).sessionStorage ?? null; }
  catch { return null; }
}
function recalledDraft(key: string): string | null {
  if (createdDrafts.has(key)) return createdDrafts.get(key)!;
  try {
    const stored = JSON.parse(draftStorage()?.getItem(DRAFT_STORAGE) ?? "{}") as Record<string, unknown>;
    return typeof stored[key] === "string" ? stored[key] as string : null;
  } catch { return null; }
}
function rememberDraft(key: string, id: string | null) {
  if (id) createdDrafts.set(key, id); else createdDrafts.delete(key);
  try {
    const storage = draftStorage();
    if (!storage) return;
    const stored = JSON.parse(storage.getItem(DRAFT_STORAGE) ?? "{}") as Record<string, unknown>;
    if (id) stored[key] = id; else delete stored[key];
    storage.setItem(DRAFT_STORAGE, JSON.stringify(stored));
  } catch { /* memory still holds it for this bundle */ }
}

type Scope = { hostId: string; projectId: string; workspaceId: string | null; teamId: string | null; originAgentId?: string; request?: string };

type TeamScreenProps = PluginScreenProps & { tab?: PluginTab };

/** Parameterless workspace panel appears in Paseo's native New tab (+) menu. */
export function TeamWorkspacePanel(props: PluginWorkspacePanelProps) {
  const { t } = useTranslation(teamText);
  const p = palette(props.theme.colors);
  const refs = useWorkspaces({ where: (workspace) => workspace.ref.hostId === props.host.id &&
    workspace.id === props.workspaceId && !workspace.background && !workspace.archivingAt });
  if (refs.length !== 1) return <View style={{ padding: 16 }}><Note p={p} error>{t("workspaceUnavailable")}</Note></View>;
  return <WorkspaceTeamGate key={refs[0].key} workspaceRef={refs[0]} props={props} />;
}

function WorkspaceTeamGate({ workspaceRef, props }: { workspaceRef: WorkspaceRef; props: PluginWorkspacePanelProps }) {
  const { t } = useTranslation(teamText);
  const p = palette(props.theme.colors);
  const workspace = useWorkspace(workspaceRef, (value) => ({
    hostId: value.ref.hostId, workspaceId: value.id, projectId: value.projectId,
  }));
  if (!workspace || workspace.hostId !== props.host.id || workspace.workspaceId !== props.workspaceId || !workspace.projectId) {
    return <View style={{ padding: 16 }}><Note p={p} error>{t("scopeUnavailable")}</Note></View>;
  }
  return <TeamScreen {...props} params={{ hostId: workspace.hostId, projectId: workspace.projectId, workspaceId: workspace.workspaceId }} />;
}

export function TeamScreen(props: TeamScreenProps) {
  const { t } = useTranslation(teamText);
  const p = palette(props.theme.colors);
  const { hostId, projectId, workspaceId, teamId, originAgentId, request } = props.params;
  // A host with no Atrium of its own has its teams run by this installation's Atrium: the screen
  // runs here and every team RPC names that host. Any other foreign host is refused. Once
  // accepted, a reconnect of the managing feed does not tear down an open screen.
  const managed = useManagedTeamHost(hostId, props.host.id);
  const accepted = useRef<string | null>(null);
  if (managed && hostId) accepted.current = hostId;
  const served = hostId === props.host.id || (!!hostId && accepted.current === hostId);
  if (!hostId || !served || !projectId ||
    (teamId !== undefined && !TeamIdSchema.safeParse(teamId).success)) {
    return <View style={{ padding: 16 }}><Note p={p} error>{t("scopeUnavailable")}</Note></View>;
  }
  const scope: Scope = { hostId, projectId, workspaceId: workspaceId || null, teamId: teamId || null, ...(originAgentId ? { originAgentId } : {}), ...(request && !teamId ? { request } : {}) };
  return <TeamCompactContext.Provider value={!!props.layout?.compact}>
    <TeamProjectGate key={JSON.stringify(scope)} scope={scope} props={props} p={p} />
  </TeamCompactContext.Provider>;
}

function backToDirectory(props: TeamScreenProps) {
  if (props.params.returnHostId === undefined) openTeamDirectory();
  else openTeamDirectory({ initialHostId: props.params.returnHostId });
}

function TeamProjectGate({ scope, props, p }: { scope: Scope; props: TeamScreenProps; p: Palette }) {
  const { t } = useTranslation(teamText);
  const hosts = useHosts();
  const matches = hosts.filter(host => host.serverId === scope.hostId);
  const projects = useProjects({ where: (project) => project.ref.hostId === scope.hostId && project.ref.id === scope.projectId });
  const label = matches[0]?.label || scope.hostId;
  const hostLabel = hosts.some(host => host.serverId !== scope.hostId && (host.label || host.serverId) === label)
    ? label + " · " + scope.hostId : label;
  const online = matches.length === 1 && matches[0].status === "online";
  // A screen that is already open stays through a reconnect (a phone back from the background,
  // a daemon restart): replacing it drops unsaved edits and starts the page at the top again.
  const opened = useRef<{ project: ProjectRef | null; away: boolean }>({ project: null, away: false });
  if (online && projects.length === 1) opened.current = { project: projects[0], away: false };
  else if (matches.length === 1 && !online) opened.current.away = true;
  const held = matches.length === 1 && opened.current.away ? opened.current.project : null;
  const reason = matches.length !== 1 ? "hostUnavailable" : matches[0].status === "offline" ? "hostOffline" : "scopeUnavailable";
  if (!held && !props.tab && (!online || projects.length !== 1)) {
    return <View style={{ padding: SPACE.lg, gap: SPACE.md }}>
      <Note p={p} error>{hostLabel + " · " + t(reason)}</Note>
      <Action p={p} label={t("backToTeams")} onPress={() => backToDirectory(props)} />
    </View>;
  }
  const projectRef = projects.length === 1 ? projects[0] : held;
  if (!projectRef) return <View style={{ padding: 16 }}><Note p={p} error>{t("scopeUnavailable")}</Note></View>;
  return <TeamProjectScreen scope={scope} props={props} p={p} projectRef={projectRef} hostAway={held && (!online || projects.length !== 1) ? online ? "scopeUnavailable" : "hostOffline" : undefined}
    hostLabel={!props.tab && hosts.length > 1 ? hostLabel : undefined} />;
}

function TeamProjectScreen({ scope, props, p, projectRef, hostAway, hostLabel }: {
  scope: Scope; props: TeamScreenProps; p: Palette; projectRef: ProjectRef; hostLabel?: string;
  /** Why the already-open screen cannot act while its host reconnects. */
  hostAway?: "hostOffline" | "scopeUnavailable";
}) {
  const { t } = useTranslation(teamText);
  const project = useProject(projectRef);
  // Kept while the host is away, so the profile selectors (and the page height) do not collapse.
  const lastRootPath = useRef<string | undefined>(undefined);
  if (project?.rootPath) lastRootPath.current = project.rootPath;
  const records = useTeamRecords(scope.hostId);
  const disconnected = records.stream === "closed" || records.stream === "error";
  const unavailable = records.status !== "ready" || !!hostAway || (!props.tab && disconnected);
  const navigation = !props.tab && unavailable ? undefined : props.navigation;
  const clone = useRpc(cloneTeam);
  const preferences = useSettings(teamAiSettings);
  const plannerPreferences = useSettings(teamPlannerSettings);
  const defaults = preferences.status === "ready" && preferences.values.last?.hostId === scope.hostId
    ? preferences.values.last : null;
  const workspaceGroups = useWorkspaces({
    where: (w) => w.ref.hostId === scope.hostId && w.project?.key === projectRef.key && !w.background && !w.archivingAt,
    groupBy: (w) => w.branch ? `${w.title || w.name} · ${w.branch}` : w.title || w.name,
  });
  const workspaces = useMemo(() => workspaceGroups.flatMap(({ key, items }) => items.map((ref) => ({
    id: ref.id, ref, label: String(key),
  }))), [workspaceGroups]);
  const teams = teamsInScope(records.records, scope.hostId, scope.projectId);
  const draftKey = JSON.stringify([scope.hostId, scope.projectId, scope.workspaceId, scope.originAgentId ?? null, ...(scope.request ? [scope.request] : [])]);
  const [selectedId, select] = useScreenState<string | null>("team", scope.teamId ?? recalledDraft(draftKey));
  // Opened without a team, the screen's params never learn the draft it creates. Remember it, so a
  // screen rebuilt after a reconnect shows that draft (its planner may still be working) instead
  // of an empty form; only while it is still a draft. A new press has its own request, so it starts empty.
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const setSelectedId = (id: string | null) => {
    if (mounted.current) select(id);
    // A closed tab may be open again by now, with new text in it: it does not go to this draft.
    else if (!scope.request) return;
    if (!scope.teamId) rememberDraft(draftKey, id);
  };
  // Checked once, when the screen opens on a recalled draft; a draft approved here stays selected.
  const [recalledAtOpen] = useScreenState("recalled", () => ({ current: !scope.teamId && selectedId !== null }));
  useEffect(() => {
    if (!recalledAtOpen.current || records.status !== "ready") return;
    recalledAtOpen.current = false;
    if (teams.find(team => team.id === selectedId)?.status !== "draft") { rememberDraft(draftKey, null); select(null); }
  }, [selectedId, records.status, teams, draftKey]);
  const scrollRef = useRef<NativeScrollView>(null);
  const scrolledTeam = useRef(selectedId);
  useEffect(() => {
    if (scrolledTeam.current === selectedId) return;
    scrolledTeam.current = selectedId;
    scrollRef.current?.scrollTo({ y: 0, animated: false });
  }, [selectedId]);
  const scroll = useScreenScroll("manage:scroll", y => scrollRef.current?.scrollTo({ y, animated: false }));
  // Where the management view starts in the scroll content, and how far the page is scrolled, so a
  // wide details panel can be scrolled into view from a distant map node or a history entry.
  const managementTop = useRef(0);
  const scrollOffset = useRef(0);
  const reducedMotion = useReducedMotion();
  const revealDetails = (y: number) => {
    const target = detailsPanelScrollTarget(scrollOffset.current, managementTop.current + y, SPACE.lg);
    if (target !== null) scrollRef.current?.scrollTo({ y: target, animated: !reducedMotion });
  };
  const [view, setView] = useScreenState<"management" | "configuration">("tab", props.params.view === "configuration" ? "configuration" : "management");
  const [reservedId] = useScreenState("draft", newTeamId);
  const [originAgentId, setOriginAgentId] = useScreenState("origin", scope.teamId ? undefined : scope.originAgentId);
  const selected = teams.find((team) => team.id === selectedId) ?? null;
  const [dirty, setDirty] = useState(false);
  const [cloneSource, setCloneSource] = useState<TeamRecord | null>(null);
  const [requestedClone] = useScreenState("clone-asked", () => ({ current: false }));
  useEffect(() => { if (props.params.clone === "true" && selected && !requestedClone.current) { requestedClone.current = true; setCloneSource(selected); } }, [selected, props.params.clone]);
  const cloneId = useRef(newTeamId());
  const cloneBusyRef = useRef(false);
  const [cloneBusy, setCloneBusy] = useState(false);
  const [cloneError, setCloneError] = useState(false);
  const [editorBusy, setEditorBusy] = useState(false);
  const [managementBusy, setManagementBusy] = useState(false);
  const [preferencesFailed, setPreferencesFailed] = useScreenState("preferences-failed", false);
  useHoldScreen(cloneBusy || cloneSource !== null);
  const operational = !!selected && selected.status !== "draft";
  const showEditor = !operational || view === "configuration";
  const editingConfiguration = !!selected && canEditTeamConfiguration(selected.status) && dirty;
  const tab = props.tab;
  useEffect(() => {
    tab?.setModified(dirty || editorBusy || managementBusy || cloneBusy);
  }, [tab, dirty, editorBusy, managementBusy, cloneBusy]);
  const cloneSelected = async () => {
    const source = cloneSource;
    if (!source || dirty || !teams.some(team => team.id === source.id && team.revision === source.revision) || cloneBusyRef.current || editorBusy || managementBusy || unavailable) return;
    cloneBusyRef.current = true;
    setCloneBusy(true);
    setCloneError(false);
    try {
      const result = await clone({ hostId: scope.hostId, projectId: scope.projectId, id: cloneId.current, sourceId: source.id, expectedRevision: source.revision });
      if ((result.status === "saved" || result.status === "conflict") &&
        result.team.id === cloneId.current && result.team.hostId === scope.hostId && result.team.projectId === scope.projectId &&
        result.team.workspaceId === null && !result.team.origin && sameComposition(result.team.composition, source.composition)) {
        records.applyRecord(result.team);
        setSelectedId(result.team.id);
        setOriginAgentId(undefined);
        setView("management");
        setDirty(false);
        setCloneSource(null);
      } else {
        if (result.status === "conflict" && result.team.id === source.id && result.team.hostId === scope.hostId && result.team.projectId === scope.projectId) {
          records.applyRecord(result.team);
          setCloneSource(result.team);
        }
        setCloneError(true);
      }
    } catch {
      setCloneError(true);
    } finally {
      cloneBusyRef.current = false;
      setCloneBusy(false);
    }
  };
  const remember = (composition: TeamComposition) => {
    if (preferences.status !== "ready" || preferences.saving) { setPreferencesFailed(true); return; }
    void preferences.save({ last: {
      hostId: scope.hostId,
      plannerAi: composition.plannerAi,
      leaderAi: composition.leaderAi,
      roleAi: composition.roles.at(-1)?.ai ?? defaults?.roleAi ?? null,
    } }, preferences.revision).then((saved) => setPreferencesFailed(!saved)).catch(() => setPreferencesFailed(true));
  };

  // The last choice wins: one made while an earlier one is being saved is saved after it.
  const [askFirstToSave, setAskFirstToSave] = useState<boolean | null>(null);
  useHoldScreen(askFirstToSave !== null);
  useEffect(() => {
    if (askFirstToSave === null || (plannerPreferences.status === "ready" && plannerPreferences.saving)) return;
    setAskFirstToSave(null);
    if (plannerPreferences.status !== "ready") { setPreferencesFailed(true); return; }
    if (plannerPreferences.values.askFirst === askFirstToSave) return;
    void plannerPreferences.save({ askFirst: askFirstToSave }, plannerPreferences.revision).then((saved) => setPreferencesFailed(!saved)).catch(() => setPreferencesFailed(true));
  }, [askFirstToSave, plannerPreferences]);
  const [unsentReady, setUnsentReady] = useState(unsentTeams.ready);
  const preferencesLoading = preferences.status === "loading" || plannerPreferences.status === "loading" || !unsentReady;
  // What a new team's form starts with, decided once: unsent text from this place, or nothing.
  const [opened] = useScreenState("opened", () => ({ current: null as { draftId: string; unsent: UnsentTeam | null } | null }));
  const [, redraw] = useState(0);
  if (!opened.current && !scope.teamId && selectedId === null && !preferencesLoading) opened.current = openUnsent(unsentKey(scope), reservedId, records.status, records.records);
  const draftId = opened.current?.draftId ?? reservedId;
  const formLoading = preferencesLoading || (!opened.current && !scope.teamId && selectedId === null);

  const inset = props.layout?.compact ? 12 : 24;
  const recordsStale = records.status === "error" || (selectedId !== null && !selected && records.status === "ready") || disconnected;
  // The create and configure screens scroll as one page with their title; only the management
  // view keeps its title and tabs above its own scroll.
  const editorShown = !(selectedId !== null && selected === null) && !(selected === null && formLoading);
  // State, not a derived value: the editor knows which role is open.
  const [rolePageOpen, setRolePageOpen] = useState(false);
  const headerInEditor = editorShown && showEditor && !operational;
  const header = <View style={{ gap: 12 }}>
    <View style={{ gap: 8 }}>
      {/* Where this team sits: back to the team list, then its project. */}
      <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.xs, minWidth: 0 }}>
        <Pressable accessibilityRole="button" accessibilityLabel={t("backToTeams")} onPress={() => backToDirectory(props)} hitSlop={SPACE.sm}
          style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: SPACE.xxs, marginLeft: -SPACE.xs, paddingVertical: SPACE.xxs, paddingHorizontal: SPACE.xs,
            borderRadius: 6, backgroundColor: pressed ? p.pressed : "transparent" })}>
          <Icon name="ChevronLeft" size={15} color={p.muted} />
          <Text numberOfLines={1} style={{ color: p.muted, ...TYPE.meta, fontWeight: "600" }}>{t("agentTeam")}</Text>
        </Pressable>
        {hostLabel && <Text numberOfLines={1} style={{ color: p.muted, ...TYPE.meta, flexShrink: 1 }}>{hostLabel}</Text>}
        {project?.displayName ? <>
          <Text style={{ color: p.guide, ...TYPE.meta }}>/</Text>
          <Icon name="Folder" size={14} color={p.muted} />
          <Text numberOfLines={1} style={{ flex: 1, color: p.muted, ...TYPE.meta }}>{project.displayName}</Text>
        </> : null}
      </View>
      {(!operational || view === "configuration") && <Text accessibilityRole="header" style={{ color: p.foreground, fontSize: props.layout?.compact ? 26 : 30, fontWeight: "700", lineHeight: 38, letterSpacing: -0.8 }}>
        {operational && selected ? t("teamConfiguration") : t(selectedId !== null && !selected ? "manageTeam" : "createTeam")}
      </Text>}
    </View>
    {preferencesFailed && <Note p={p}>{t("preferencesSaveFailed")}</Note>}
    {(selectedId === null || selected) && records.status !== "ready" && <Note p={p} error={records.status === "error"}>{t(records.status === "error" ? "teamsLoadFailed" : "loadingTeams")}</Note>}
    {hostAway && <Note p={p}>{t(hostAway)}</Note>}
    {disconnected && !hostAway && <Note p={p}>{t("updatesUnavailable")}</Note>}
    {recordsStale && <Action label={t("refreshTeams")} p={p} quiet compact onPress={() => void records.refresh()} disabled={editorBusy || managementBusy || cloneBusy} />}
    {operational && selected && <View accessibilityRole="tablist" style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, borderBottomWidth: 1, borderBottomColor: p.guide }}>
      {(["management", "configuration"] as const).map((item) => <Pressable key={item} accessibilityRole="tab" accessibilityState={{ selected: view === item, disabled: editorBusy || managementBusy || cloneBusy }}
        disabled={editorBusy || managementBusy || cloneBusy} onPress={() => setView(item)}
        style={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 12, borderBottomWidth: 2, borderBottomColor: view === item ? p.foreground : "transparent" }}>
        <Text style={{ color: view === item ? p.foreground : p.muted, fontSize: 14, fontWeight: view === item ? "600" : "400" }}>{t(item === "management" ? "operateTab" : "configureTab")}</Text>
      </Pressable>)}
    </View>}
  </View>;
  return <View style={{ flex: 1, minHeight: 0, backgroundColor: p.background }}>
    {unsentTeams.onDevice() && <UnsentTeamsOnDevice onReady={() => { if (!unsentReady) setUnsentReady(true); }} />}
    <View style={{ flex: 1, minHeight: 0, width: "100%", maxWidth: operational && view === "management" ? 1260 : 920, alignSelf: "center" }}>
      {!headerInEditor && !(rolePageOpen && showEditor) && <View style={{ paddingHorizontal: inset, paddingTop: inset }}>{header}</View>}
      {operational && selected && <View style={{ display: view === "management" ? "flex" : "none", flex: 1, minHeight: 0 }}>
        <KeyboardScrollView ref={scrollRef} style={{ flex: 1, minHeight: 0 }} contentContainerStyle={{ paddingHorizontal: inset, paddingVertical: 24, gap: 24 }}
          scrollEventThrottle={64} {...scroll} onScroll={event => { scrollOffset.current = event.nativeEvent.contentOffset.y; scroll.onScroll(event); }}>
          {editingConfiguration && <Note p={p}>{t("finishConfigurationEditing")}</Note>}
          <View onLayout={event => { managementTop.current = event.nativeEvent.layout.y; }}>
          <TeamManagementView key={selected.id} team={selected} p={p} navigation={navigation} disabled={unavailable || editorBusy || cloneBusy || editingConfiguration}
            onRecord={records.applyRecord} onBusy={setManagementBusy} showConfiguration={false} onRevealDetails={revealDetails} />
          </View>
        </KeyboardScrollView>
      </View>}
      {selectedId !== null && selected === null
        ? <View style={{ padding: inset }}><Note p={p} error={records.status !== "loading"}>{t(records.status === "ready" ? "teamMissing" : records.status === "error" ? "teamsLoadFailed" : "loadingTeams")}</Note></View>
        : selected === null && formLoading
          ? <View style={{ padding: inset }}><Note p={p}>{t("loadingTeams")}</Note></View>
          : <View style={{ display: showEditor ? "flex" : "none", flex: 1, minHeight: 0 }}><TeamEditor key={selected?.id ?? draftId} record={selected} draftId={draftId} scope={{ ...scope, originAgentId }}
            unsent={opened.current?.unsent ?? null} onStartOver={() => { opened.current = { draftId: newTeamId(), unsent: null }; redraw(count => count + 1); }}
            onEmptied={() => { if (opened.current) opened.current = { ...opened.current, unsent: null }; }}
            rootPath={project?.rootPath ?? lastRootPath.current} workspaces={workspaces} defaults={defaults} p={p} navigation={navigation} inset={inset} header={headerInEditor ? header : undefined}
            askFirstDefault={plannerPreferences.status !== "ready" || plannerPreferences.values.askFirst !== false} onAskFirst={setAskFirstToSave} planningStatus={records.planning}
            disabled={unavailable || cloneBusy || managementBusy} fillable={!hostAway && !cloneBusy && !managementBusy} onDirty={setDirty} onBusy={setEditorBusy} onRolePage={setRolePageOpen}
            onRecord={(team) => { records.applyRecord(team); setSelectedId(team.id); }} onRemember={remember} /></View>}
    </View>
    {cloneSource !== null && <Modal title={t("cloneTeam")} open onOpenChange={(open) => { if (!open && !cloneBusyRef.current) setCloneSource(null); }}>
      <Modal.Content>
        <Note p={p}>{t("cloneHint")}</Note>
        {cloneError && <Note p={p} error>{t("operationFailed")}</Note>}
        {cloneSource && !teams.some(team => team.id === cloneSource.id && team.revision === cloneSource.revision) && <Note p={p} error>{t("conflict")}</Note>}
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          <Action label={t("cloneTeam")} p={p} primary disabled={dirty || cloneBusy || unavailable || !cloneSource || !teams.some(team => team.id === cloneSource.id && team.revision === cloneSource.revision)} onPress={() => void cloneSelected()} />
          <Action label={t("cancel")} p={p} disabled={cloneBusy} onPress={() => setCloneSource(null)} />
        </View>
      </Modal.Content>
    </Modal>}
  </View>;
}

/** The form a new team starts with. Null while it is not known whether an earlier create, whose
 * answer never came, made its draft: the text of a draft that exists is not offered again. */
function openUnsent(key: string, reservedId: string, status: "loading" | "ready" | "error", teams: readonly TeamRecord[]): { draftId: string; unsent: UnsentTeam | null } | null {
  for (let found = unsentTeams.find(key); found; found = unsentTeams.find(key)) {
    const sent = found.sent;
    if (!sent) return { draftId: reservedId, unsent: found };
    if (status === "loading") return null;
    const made = teams.find(team => team.id === sent.draftId);
    if (!made) return { draftId: sent.draftId, unsent: found };
    // Changed after that create: this is new text, for a team of its own.
    if (made.composition.goal !== found.goal.trim()) return { draftId: reservedId, unsent: unsentTeams.forgetSent(found) };
    unsentTeams.remove(found.id);
  }
  return { draftId: reservedId, unsent: null };
}

function TeamEditor({ record, draftId, unsent = null, onStartOver, onEmptied, scope, rootPath, workspaces, defaults, p, navigation, disabled, fillable = false, inset = 24, header, askFirstDefault, onAskFirst, planningStatus, onDirty, onBusy, onRolePage, onRecord, onRemember }: {
  record: PlannedTeamRecord | null; draftId: string; scope: Scope;
  /** Unsent text this new team's form starts with, and how to drop it for an empty form. */
  unsent?: UnsentTeam | null; onStartOver?(): void;
  /** The user took everything back: this screen, taken down and shown again, starts empty too. */
  onEmptied?(): void;
  rootPath?: string; workspaces: readonly WorkspaceOption[];
  defaults: LastAiSelections | null; p: Palette; navigation: PluginScreenProps["navigation"]; disabled: boolean; inset?: number;
  /** Whether a new team's form stays editable while `disabled` holds its actions back. */
  fillable?: boolean;
  /** The page title, scrolled with the content so the screen has one scroll region. */
  header?: ReactNode;
  /** May the planner ask first: this device's last choice, and whether the host can take the setting. */
  askFirstDefault: boolean; onAskFirst(value: boolean): void; planningStatus: PlanningStatus;
  onDirty(value: boolean): void; onBusy(value: boolean): void;
  /** An open role takes the whole screen: the title and tabs above this editor make way for it. */
  onRolePage(value: boolean): void; onRecord(team: TeamRecord): void; onRemember(composition: TeamComposition): void;
}) {
  const { t } = useTranslation(teamText);
  // Read when the editor opens; it goes on with its own state.
  const [restored] = useState(() => record ? null : unsent);
  const [blank] = useState(() => blankTeamForm(defaults));
  const [form, setForm] = useState<TeamForm>(() => record ? editTeamForm(record.composition) : !restored ? blank
    : { ...blank, goal: restored.goal, ...teamNamePatch(restored.name), ...(restored.plannerAi ? { plannerAi: restored.plannerAi } : {}) });
  const [baseline, setBaseline] = useState(() => record?.composition ?? null);
  const initialForm = useRef(JSON.stringify(record ? form : blank));
  const workspaceId = record?.workspaceId ?? null;
  const workspaceOption = workspaces.find((ws) => ws.id === workspaceId);
  const workspace = useWorkspace(workspaceOption?.ref ?? "__atrium-team-no-workspace__", (w) => ({ directory: w.directory, id: w.id, hostId: w.ref.hostId, projectId: w.projectId }));
  const workspaceReady = workspaceId !== null && workspaceOption !== undefined && workspace?.id === workspaceId &&
    workspace.hostId === scope.hostId && workspace.projectId === scope.projectId;
  const executionPath = workspaceId === null ? rootPath : workspaceReady ? workspace.directory : undefined;
  const catalog = useTeamProviderCatalog(executionPath ? scope.hostId : null, executionPath);
  const create = useRpc(createTeam);
  const loadOriginPreview = useRpc(previewTeamOrigin);
  const previewRef = useRef(loadOriginPreview);
  previewRef.current = loadOriginPreview;
  const originAgentId = record === null ? scope.originAgentId : undefined;
  const [originPreview, setOriginPreview] = useState<{ state: "loading" | "ready" | "error"; text: string; original: string; include: boolean }>({
    state: "loading", text: "", original: "", include: false,
  });
  const [previewAttempt, setPreviewAttempt] = useState(0);
  useEffect(() => {
    if (!originAgentId) return;
    let current = true;
    setOriginPreview({ state: "loading", text: "", original: "", include: false });
    void previewRef.current({ hostId: scope.hostId, projectId: scope.projectId, agentId: originAgentId }).then(result => {
      if (!current) return;
      if (result.status === "ready") setOriginPreview({ state: "ready", text: restored?.origin?.text ?? result.context, original: result.context, include: restored?.origin?.include ?? false });
      else setOriginPreview({ state: "error", text: "", original: "", include: false });
    }).catch(() => {
      if (current) setOriginPreview({ state: "error", text: "", original: "", include: false });
    });
    return () => { current = false; };
  }, [scope.hostId, scope.projectId, originAgentId, previewAttempt]);
  const originLoading = !!originAgentId && originPreview.state === "loading";
  const origin = originAgentId && originPreview.state === "ready"
    ? { agentId: originAgentId, context: originPreview.include ? originPreview.text.trim() : "" } : undefined;
  const save = useRpc(saveTeamDraft);
  const startPlanner = useRpc(startTeamPlanner);
  const approve = useRpc(approveTeam);
  const command = useRpc(teamCommand);
  const sendMessage = useRpc(sendTeamMessage);
  const refresh = useRpc(refreshTeam);
  const updateComposition = useRpc(updateTeamComposition);
  const answerPlanner = useRpc(answerTeamPlanner);
  const busyRef = useRef(false);
  // What was sent is finished even when this editor is gone; only its state is then left alone.
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useScreenState<"conflict" | "operationFailed" | "teamMissing" | "invalidAttachment" | "questionsAlreadyAnswered" | "questionsClosed" | null>("editor:error",
    restored?.failed || (record && !record.planner && unsentTeams.didStartFail(record.id)) ? "operationFailed" : null);
  // Null until touched here: a saved draft then shows its own choice, a new one this device's last.
  const [askFirstChoice, setAskFirstChoice] = useState<boolean | null>(restored?.askFirst ?? null);
  // Only a draft whose planner has not started still has a choice to change.
  const askFirstOpen = !!record && record.status === "draft" && !record.planner;
  const savedAskFirst = record ? !plannerQuestionsOff(record.planning) : null;
  const askFirst = (record && !askFirstOpen ? null : askFirstChoice) ?? savedAskFirst ?? askFirstDefault;
  const askFirstChanged = askFirstOpen && planningStatus === "ready" && askFirst !== savedAskFirst;
  // Turning questions off must reach the host. Until it is known to take the setting, nothing is
  // created; a host known not to have questions never asks, so there is nothing to turn off.
  const askFirstSettled = askFirst || planningStatus === "ready" || planningStatus === "unsupported";
  const questionsOff = !askFirst && planningStatus === "ready" ? { plannerQuestions: "off" as const } : {};
  const sentQuestions = useRef<boolean | null>(restored?.sent?.askFirst ?? null);
  // Goal images live only in this app until the team is created; the record then keeps file references.
  const [goalImages, setGoalImages] = useState(() => ({ ...blankGoalImages(), ...(restored ? { images: [...restored.images] } : {}) }));
  const images = record === null ? goalImagesForRpc(goalImages) : undefined;
  const imagesSendable = record !== null || goalImagesSendable(goalImages);
  const [message, setMessage] = useState("");
  const [advanced, setAdvanced] = useScreenState("editor:advanced", false);
  const [manualFallback, setManualFallback] = useScreenState("editor:manual", false);
  const [contextOpen, setContextOpen] = useScreenState("editor:origin", false);
  const [refinementOpen, setRefinementOpen] = useState(false);
  const editorScroll = useRef<NativeScrollView>(null);
  const scroll = useScreenScroll("editor:scroll", y => editorScroll.current?.scrollTo({ y, animated: false }));
  const revealRefinement = useRef(false);
  // The request form ends the page. Until the user types or scrolls, its end (field and Send) is
  // brought back into view whenever the keyboard takes room from the page.
  const refinementInput = useRef<NativeTextInput>(null);
  const followRefinement = useRef(false);
  const reducedMotion = useReducedMotion();
  const [requestingProposal, setRequestingProposal] = useState(false);
  const retryProposalId = useRef(newTeamId());
  const messageId = useRef(newTeamId());
  const [confirm, setConfirm] = useState<{ action: "approve" | "cancel" | "update"; revision: number; composition?: TeamComposition } | null>(null);
  const draft = record === null || record.status === "draft";
  const canEditActive = record !== null && canEditTeamConfiguration(record.status);
  const configurable = draft || canEditActive;
  const dirty = (baseline ? JSON.stringify(editTeamForm(baseline)) !== JSON.stringify(form) : initialForm.current !== JSON.stringify(form)) ||
    (record === null && goalImages.images.length > 0) || askFirstChanged ||
    (!!originAgentId && originPreview.state === "ready" && (originPreview.include || originPreview.original !== originPreview.text));
  const changedRemotely = baseline !== null && record !== null && !sameComposition(baseline, record.composition);
  const conflict = dirty && changedRemotely;
  // Everything typed or attached here lives only in this component until it is saved or sent.
  useHoldScreen(dirty || busy || requestingProposal || refinementOpen || message !== "" || confirm !== null);

  // Unsent text outlives this screen. Written only when the user changed something here since the
  // last time, so an older screen with the same text does not bring back what was sent or cleared.
  const unsentId = useRef(restored?.id ?? null);
  const content: UnsentContent = {
    goal: form.goal, name: form.nameSource === "user" ? form.name : "",
    plannerAi: JSON.stringify(form.plannerAi) === JSON.stringify(blank.plannerAi) ? null : form.plannerAi,
    askFirst: askFirstChoice, images: goalImages.images,
    origin: originAgentId === undefined ? null : originPreview.state !== "ready" ? restored?.origin ?? null
      : originPreview.include || originPreview.text !== originPreview.original ? { text: originPreview.text, include: originPreview.include } : null,
  };
  const keptContent = useRef(content);
  const created = useRef(false);
  useEffect(() => {
    if (record !== null || created.current || sameUnsent(keptContent.current, content)) return;
    keptContent.current = content;
    if (!isBlankUnsent(content)) unsentId.current = unsentTeams.keep(unsentId.current, unsentKey(scope), content);
    else { unsentTeams.remove(unsentId.current); unsentId.current = null; onEmptied?.(); }
  });

  useEffect(() => { onDirty(dirty); return () => { onDirty(false); }; }, [dirty, onDirty]);
  useEffect(() => { onBusy(busy); return () => { onBusy(false); }; }, [busy, onBusy]);
  useEffect(() => {
    if (record && (baseline === null || changedRemotely) && !dirty) {
      setBaseline(record.composition);
      setForm(editTeamForm(record.composition));
    }
  }, [record, baseline, changedRemotely, dirty, configurable]);

  const composition = buildTeamComposition(form);
  const plannerAi = record?.planner?.ai ?? form.plannerAi;
  // The planner runs as soon as it starts, so an unselected planner mode blocks it like a missing profile.
  const plannerAvailable = catalog.state === "ready" && isTeamAiSelectionAvailable(catalog.providers, plannerAi) && !(plannerAi && isModeUnselected(plannerAi));
  const allAvailable = composition !== null && catalog.state === "ready" && isTeamAiSelectionAvailable(catalog.providers, composition.leaderAi) &&
    composition.roles.every((role) => isTeamAiSelectionAvailable(catalog.providers, role.ai));
  const locked = disabled || busy;
  const proposal = requestingProposal ? "proposalStarting" : proposalState(record);
  const proposalInProgress = proposal === "proposalStarting" || proposal === "proposalAnalyzing";
  // A new team's form is only on this device, so it can be filled in while its actions wait for the host.
  const editable = configurable && !(record === null && fillable ? busy : locked) && !proposalInProgress;
  const questionRound = proposal === "proposalQuestions" ? shownRound(record?.planning) : undefined;
  const plannerAnswers = usePlannerAnswers(questionRound);
  const shownForm = configurable || !record ? form : editTeamForm(record.composition);
  const usedRolesRetained = record === null || allUsedRolesRetained(record, form.roles);
  // A mode that must be chosen again (profile switch) can never be approved or launched.
  const modeChoicePending = composition !== null && needsModeChoice(composition);
  const canUpdate = canEditActive && composition !== null && allAvailable && dirty && !conflict && usedRolesRetained && !modeChoicePending;
  // Every name field (here and in the proposal overview) records that the user now owns the name.
  const patch = (values: Partial<TeamForm>) => setForm((current) => ({ ...current, ...values,
    ...(values.name !== undefined && values.nameSource === undefined ? teamNamePatch(values.name) : {}) }));
  const leaderChosen = composition !== null && isLeaderChosen(composition);
  const recordMatches = (team: TeamRecord) => team.hostId === scope.hostId && team.projectId === scope.projectId && team.id === (record?.id ?? draftId) &&
    (record?.workspaceId == null || team.workspaceId === record.workspaceId) &&
    (record ? team.origin?.agentId === record.origin?.agentId && team.origin?.context === record.origin?.context
      : team.origin?.agentId === origin?.agentId && team.origin?.context === origin?.context);

  const perform = async (action: () => Promise<TeamOperationResult>, onSaved?: (team: TeamRecord) => void, replayedCreate?: TeamComposition) => {
    if (busyRef.current || disabled) return;
    busyRef.current = true;
    const fail = (value: NonNullable<typeof error>) => { if (alive.current) setError(value); };
    setBusy(true);
    setError(null);
    try {
      const result = await action();
      if ((result.status === "saved" || result.status === "conflict") && recordMatches(result.team)) {
        const replay = replayedCreate && result.team.status === "draft" && sameComposition(replayedCreate, result.team.composition);
        if (result.status === "saved" || record !== null || replay) onRecord(result.team);
        if (result.status === "saved" || replay) { onSaved?.(result.team); return; }
        fail("conflict");
      } else if (result.status === "not-found") fail("teamMissing");
      else if (result.status === "error" && result.code === "invalid-attachment") fail("invalidAttachment");
      else if (result.status === "error" && result.code === "already-answered") fail("questionsAlreadyAnswered");
      else if (result.status === "error" && result.code === "questions-closed") fail("questionsClosed");
      else fail("operationFailed");
    } catch {
      fail("operationFailed");
    } finally {
      busyRef.current = false;
      if (alive.current) setBusy(false);
    }
  };
  const setShown = (team: TeamRecord) => {
    if (!alive.current) return;
    setBaseline(team.composition);
    setForm(editTeamForm(team.composition));
  };

  /** One reserved ID per screen: a repeated create answers with the draft made first. If the question
   * setting was changed in between, that draft still has the earlier one, so correct it. */
  const requestDraft = async (values: TeamComposition) => {
    // Noted before sending: a create whose answer is lost may still have made the draft.
    const changed = sentQuestions.current !== null && sentQuestions.current !== askFirst;
    sentQuestions.current ??= askFirst;
    const created = await create({ hostId: scope.hostId, projectId: scope.projectId, id: draftId, composition: values, ...questionsOff, ...(origin ? { origin } : {}), ...(images ? { images } : {}) });
    if (created.status === "saved") sentQuestions.current = askFirst;
    if (created.status !== "conflict" || !changed || planningStatus !== "ready" || !recordMatches(created.team) || created.team.planner ||
        created.team.status !== "draft" || !sameComposition(created.team.composition, values)) return created;
    const corrected = await save({ hostId: scope.hostId, id: created.team.id, expectedRevision: created.team.revision, composition: values, plannerQuestions: askFirst ? "on" : "off" });
    if (corrected.status === "saved") sentQuestions.current = askFirst;
    return corrected;
  };
  const madeDraft = (result: TeamOperationResult, values: TeamComposition): result is Extract<TeamOperationResult, { team: TeamRecord }> =>
    (result.status === "saved" || result.status === "conflict") && recordMatches(result.team) && result.team.status === "draft" && sameComposition(result.team.composition, values);
  /** The text is dropped when its draft is known to exist, and offered again when it may not. */
  const createDraft = async (values: TeamComposition) => {
    const id = unsentTeams.send(unsentId.current, unsentKey(scope), content, { draftId, askFirst: sentQuestions.current ?? askFirst });
    unsentId.current = id;
    let made = false;
    try {
      const result = await requestDraft(values);
      made = madeDraft(result, values);
      return result;
    } finally {
      if (made) { created.current = true; unsentTeams.remove(id); } else unsentTeams.unsend(id, !alive.current);
    }
  };
  /** One request per press. The host starts a draft's planner once: a second request finds another
   * revision and gets the draft back, with the planner that is already there. */
  const requestPlanner = async (team: TeamRecord): Promise<TeamOperationResult> => {
    let started = false;
    try {
      const result = await startPlanner({ hostId: scope.hostId, id: team.id, expectedRevision: team.revision });
      started = result.status === "saved" || (result.status === "conflict" && !!result.team.planner);
      return result.status === "conflict" && started ? { ...result, status: "saved" } : result;
    } finally { unsentTeams.startFailed(team.id, !started); }
  };
  const saveForm = () => {
    if (!composition || conflict || !draft || proposalInProgress || (record === null && (!plannerAvailable || originLoading || !askFirstSettled))) return;
    const values = composition;
    void perform(
      () => record === null
        ? createDraft(values)
        : save({ hostId: scope.hostId, id: record.id, expectedRevision: record.revision, composition: values, ...(askFirstChanged ? { plannerQuestions: askFirst ? "on" as const : "off" as const } : {}) }),
      (team) => { setShown(team); onRemember(team.composition); },
      record === null ? values : undefined,
    );
  };
  const proposeNewTeam = () => {
    if (record || !composition || !executionPath || originLoading || !plannerAvailable || !askFirstSettled) return;
    const values = composition;
    setRequestingProposal(true);
    // The press asked for a proposal: leaving the screen or a short disconnect does not take it back.
    void perform(async () => {
      const result = await createDraft(values);
      if (!madeDraft(result, values)) return result;
      onRecord(result.team);
      setShown(result.team);
      onRemember(result.team.composition);
      return result.team.planner ? { status: "saved", team: result.team } : requestPlanner(result.team);
    }).finally(() => { if (alive.current) setRequestingProposal(false); });
  };
  const start = () => {
    if (!record || !executionPath || dirty || changedRemotely || !plannerAvailable || !draft) return;
    setRequestingProposal(true);
    void perform(() => requestPlanner(record)).finally(() => { if (alive.current) setRequestingProposal(false); });
  };
  const planner = record?.planner;
  const hasPlanner = Boolean(planner?.agentId);
  // A generated draft opens as a concise review, not a long page of editable fields.
  // Keep local edits visible even when a newer proposal arrives from the planner.
  const reviewable = draft && hasPlanner && !!record && Boolean(record.composition.roles.length || record.composition.leaderInstructions.trim());
  const phase = creationPhase(record, requestingProposal);
  const retryProposal = () => {
    if (!record || !planner?.agentId || !canSend || proposalInProgress || locked || dirty || changedRemotely || conflict) return;
    const request = buildProposalRetryPrompt();
    const id = retryProposalId.current;
    setRequestingProposal(true);
    void perform(() => sendMessage({ hostId: scope.hostId, id: record.id, sessionId: planner.id, message: request, messageId: id, expectedRevision: record.revision }), () => { retryProposalId.current = newTeamId(); }).finally(() => setRequestingProposal(false));
  };
  const canSend = !!planner?.agentId && ["idle", "failed"].includes(planner.status) && !planner.pendingMessage;
  const plannerMayStart = !planner || planner.status === "creating" || planner.status === "creation-failed";
  const canApprove = !!record && draft && !!executionPath && !dirty && !changedRemotely && !conflict && !refinementOpen && allAvailable && leaderChosen && !modeChoicePending && hasPlanner && !proposalInProgress && proposal !== "proposalBlocked" && proposal !== "proposalUnconfirmed" && Boolean(composition?.roles.length || composition?.leaderInstructions.trim());
  // The dialog represents a particular reviewed record. A live proposal or any later revision
  // requires a fresh confirmation rather than silently authorizing the newer composition.
  const confirmationCurrent = confirm !== null && record?.revision === confirm.revision &&
    (confirm.action !== "update" || (composition !== null && confirm.composition !== undefined && sameComposition(composition, confirm.composition)));
  const submit = () => {
    if (!record || !canApprove || confirm?.action !== "approve" || !confirmationCurrent) return;
    setConfirm(null);
    void perform(() => approve({ hostId: scope.hostId, id: record.id, expectedRevision: record.revision }), (team) => onRemember(team.composition));
  };
  const cancel = () => {
    if (!record || !draft || confirm?.action !== "cancel" || !confirmationCurrent) return;
    setConfirm(null);
    void perform(() => command({ hostId: scope.hostId, id: record.id, expectedRevision: record.revision, command: "cancel" }));
  };
  const submitUpdate = () => {
    if (!record || !canUpdate || confirm?.action !== "update" || !confirmationCurrent || !confirm.composition) return;
    const values = confirm.composition;
    setConfirm(null);
    void perform(() => updateComposition({ hostId: scope.hostId, id: record.id, expectedRevision: record.revision, composition: values }), (team) => {
      setBaseline(team.composition); setForm(editTeamForm(team.composition)); onRemember(team.composition);
    });
  };
  const confirmationTitle = confirm?.action === "cancel" ? t("cancelDraft") : confirm?.action === "update" ? t("approveChanges") : t("startTeam");
  const confirmationHint = confirm?.action === "cancel" ? t("cancelDraftHint") : confirm?.action === "update" ? t("approveChangesHint") : t("approveHint");
  // What starting this reviewed revision sets in motion, in the same display names as the review rows.
  const launchLines = confirm?.action === "approve" && record ? (() => {
    const facts = launchFacts(record.composition);
    const lead = record.composition.leaderAi;
    const labels = aiModelLabels(lead, catalog.providers.find(entry => entry.id === lead.providerId),
      { providerDefault: t("providerDefault"), selectProvider: t("selectProvider"), loading: t("modelLoading"), unknown: t("modelUnknown") }, catalog.state === "ready");
    const limits = limitsSummary(facts.limits, {
      concurrent: n => t("limitConcurrentShort", { n }), total: n => t("limitTotalShort", { n }), depth: n => t("limitDepthShort", { n }), unlimited: t("unlimited"),
    });
    const total = String(facts.roles);
    return [
      t("launchLead", { ai: roleSummaryParts(labels.model, labels.reasoning, null).join(" · ") }),
      t("launchMembers", { n: total }),
      t("launchPlanner"),
      t("launchLimits", { limits }),
      t("launchWorktreeRoles", { n: String(facts.worktreeRoles), total }),
      t("launchHelperRoles", { n: String(facts.helperRoles), total }),
    ];
  })() : null;
  const sheet = useTeamTouch();
  const openAgent = (agentId: string) => navigation?.openAgent({ agentId, serverId: scope.hostId });
  const send = () => {
    if (!record || !planner || !canRequestRefinement({ record, disabled: locked, dirty: dirty || changedRemotely || conflict, revising: proposalInProgress, message })) return;
    setRequestingProposal(true);
    void perform(() => sendMessage({ hostId: scope.hostId, id: record.id, sessionId: planner.id, message: buildRefinementPrompt(message), messageId: messageId.current, expectedRevision: record.revision }), () => {
      setMessage(""); messageId.current = newTeamId();
      setRefinementOpen(false);
    }).finally(() => setRequestingProposal(false));
  };

  const reply = (value: PlannerReply) => {
    if (!record || !questionRound || locked) return;
    const forget = plannerAnswers.forget;
    setRequestingProposal(true);
    void perform(() => answerPlanner({ hostId: scope.hostId, id: record.id, roundId: questionRound.id, reply: value }), forget).finally(() => setRequestingProposal(false));
  };

  const resetForm = () => {
    if (!record) return;
    setAskFirstChoice(null);
    setBaseline(record.composition);
    setForm(editTeamForm(record.composition));
    setConfirm(null);
    setError(null);
  };
  const showGoalForm = draft && !hasPlanner && !proposalInProgress;
  const canGenerate = showGoalForm && !!composition && !!executionPath && plannerAvailable && !originLoading && !conflict && imagesSendable && (record !== null || askFirstSettled);
  const canSave = !!composition && !proposalInProgress && !conflict && (record ? dirty : plannerAvailable && !originLoading && imagesSendable && askFirstSettled);
  const savedImages = <SavedGoalImages p={p} items={savedGoalImages(record, goalImages.images)} />;
  const editor = {
    form: shownForm,
    disabled: !editable || conflict,
    busy,
    onPatch: patch,
    onRolePatch: (id: string, values: Partial<TeamForm["roles"][number]>) => setForm(current => ({
      ...current, roles: current.roles.map(role => role.id === id ? { ...role, ...values } : role),
    })),
    onAddRole: () => setForm(current => ({
      ...current, roles: [...current.roles, roleForm(newRoleAi(current, defaults?.roleAi ?? null, ai => withTeamDefaultModeFor(catalog.providers, ai)))],
    })),
    onRemoveRole: (id: string) => {
      if (record && roleInUse(record, id)) return;
      setForm(current => ({ ...current, roles: current.roles.filter(role => role.id !== id) }));
    },
    canRemoveRole: (id: string) => !record || !roleInUse(record, id),
  };
  const proposalEditor = configurable || dirty ? editor : undefined;
  const roleDetails = useRoleDetails((proposalEditor?.form ?? record?.composition ?? shownForm).roles, !!proposalEditor);
  const participantOverview = (record: TeamRecord, includeGoal = true) => <TeamProposalOverview
    composition={record.composition} catalog={catalog} p={p} includeGoal={includeGoal} editor={proposalEditor} details={roleDetails} />;

  const originSection = (originAgentId || record?.origin) && <View style={{ gap: 8, paddingTop: 4, minWidth: 0 }}>
    <Pressable testID="team-origin-disclosure" accessibilityRole="button" accessibilityLabel={t("originContext")}
      accessibilityState={{ expanded: contextOpen }} onPress={() => setContextOpen(open => !open)}
      style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 12, minHeight: 50, padding: 12, borderWidth: 1,
        borderColor: p.guide, borderRadius: 12, backgroundColor: pressed ? p.pressed : p.background })}>
      <Icon name="MessageSquare" color={p.muted} size={18} />
      <View style={{ flex: 1, gap: 4, minWidth: 0 }}>
        <Text style={{ color: p.foreground, fontWeight: "600", fontSize: 13 }}>{t("originContext")}</Text>
        <Note p={p}>{record?.origin ? t(record.origin.context ? "originSavedHint" : "originContextExcluded")
          : t(originPreview.state === "loading" ? "originPreviewLoading" : originPreview.state === "error" ? "originPreviewFailed"
            : originPreview.include ? "includeOriginContext" : "originContextExcluded")}</Note>
      </View>
      <Icon name={contextOpen ? "ChevronUp" : "ChevronDown"} color={p.muted} size={16} />
    </Pressable>
    {contextOpen && <TeamCard p={p} compact>
      {record?.origin ? <>
        <Note p={p}>{t("originSavedHint")}</Note>
        {record.origin.context ? <Field label={t("originContext")} value={record.origin.context} onChange={() => {}} p={p} multiline disabled />
          : <Note p={p}>{t("originContextExcluded")}</Note>}
      </> : <>
        <Note p={p}>{t("originContextHint")}</Note>
        {originPreview.state === "loading" && <ActivityIndicator size="small" color={p.running} />}
        {originPreview.state === "error" && <Action label={t("retry")} p={p} disabled={locked} onPress={() => setPreviewAttempt(value => value + 1)} />}
        {originPreview.state === "ready" && <>
          <Field label={t("originContext")} value={originPreview.text} maxLength={MAX_TEAM_ORIGIN_CONTEXT}
            onChange={(text) => setOriginPreview(current => ({ ...current, text }))} p={p} multiline disabled={!editable} />
          <SettingsSwitch label={t("includeOriginContext")} value={originPreview.include} disabled={!editable}
            onValueChange={(include) => setOriginPreview(current => ({ ...current, include }))} />
        </>}
      </>}
      <Text selectable style={{ color: p.muted, fontSize: 11, lineHeight: 16 }}>{t("sessionId")} · {record?.origin?.agentId ?? originAgentId}</Text>
    </TeamCard>}
  </View>;

  const openPlanner = planner?.agentId && navigation ? () => openAgent(planner.agentId!) : undefined;
  const showPlannerStatus = draft && !!proposal && (proposal !== "proposalReady" || requestingProposal);
  const isRetryable = (proposal === "proposalMissing" || proposal === "proposalFailed") && canSend;
  const canEditFallback = !!record && !showGoalForm && !reviewable && (proposal === "proposalMissing" || proposal === "proposalFailed");
  const showFallback = canEditFallback && manualFallback;
  const showRefinement = draft && !!record && hasPlanner && !showFallback && !questionRound;
  const showRecovery = showPlannerStatus && (proposal === "proposalBlocked" || proposal === "proposalFailed" || proposal === "proposalMissing" || proposal === "proposalChecking" || proposal === "proposalUnconfirmed");

  // Asking the planner waits for local edits to be saved; reading its conversation never does.
  const showRefinementActions = showRefinement && !refinementOpen && !proposalInProgress && !dirty;
  const showConversationLink = showRefinement && !refinementOpen && !proposalInProgress && !showPlannerStatus;
  // On a narrow touch layout an open role covers the page, which stays laid out (and scrolled) under it.
  const overviewShown = !!record && ((showGoalForm && advanced) || showFallback || reviewable || !draft);
  const rolePage = overviewShown && roleDetails.layout === "page" && roleDetails.shown.pane !== null;
  useEffect(() => { onRolePage(rolePage); return () => { onRolePage(false); }; }, [rolePage, onRolePage]);
  // Over a role the bar only saves (or explains why it cannot): starting the team waits for the review.
  const showFooter = rolePage ? dirty || !!error : draft || canEditActive || dirty || !!error || record?.status === "starting";

  return <View style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
    <View style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
    <View testID="team-creation-page" accessibilityElementsHidden={rolePage} importantForAccessibility={rolePage ? "no-hide-descendants" : "auto"} pointerEvents={rolePage ? "none" : "auto"}
      style={{ flex: 1, minWidth: 0, minHeight: 0, ...(rolePage && Platform.OS === "web" ? { visibility: "hidden" } as object : {}) }}>
    <KeyboardScrollView ref={editorScroll} testID="team-creation-content" style={{ flex: 1, minHeight: 0 }}
      contentContainerStyle={{ paddingHorizontal: inset, paddingTop: header ? inset : 16, paddingBottom: 24, gap: 24 }}
      scrollEventThrottle={64} {...scroll} onScrollBeginDrag={() => { followRefinement.current = false; scroll.onScrollBeginDrag(); }}
      onLayout={() => {
        // At once, so the focused field is already in view when KeyboardScrollView checks it.
        if (followRefinement.current && refinementInput.current?.isFocused()) editorScroll.current?.scrollToEnd({ animated: false });
      }}>
    {header}
    {draft && <CreationRail p={p} phase={phase} />}
    {draft && record && <UnconfirmedMessages team={record} p={p} navigation={navigation} disabled={locked} run={perform} />}
    {showGoalForm && <>
      <View style={{ gap: 8 }}>
        <Note p={p}>{t("creationGoalHint")}</Note>
        {record === null && restored && <View testID="team-unsent-restored" style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: SPACE.sm }}>
          <Note p={p}>{t("unsentRestored")}</Note>
          <Action label={t("unsentStartOver")} p={p} quiet compact disabled={!editable} onPress={() => { unsentTeams.remove(unsentId.current); onStartOver?.(); }} />
        </View>}
        {record === null && restored?.imagesLost && !goalImages.images.length && <Note p={p}>{t("unsentImagesLost")}</Note>}
        {record === null ? <GoalImagePicker p={p} state={goalImages} onUpdate={setGoalImages} disabled={!editable}>
          <Field label={t("goal")} placeholder={t("goalRequired")} requiredMessage={t("goalRequired")} p={p} value={shownForm.goal}
            onChange={(goal) => patch({ goal })} disabled={!editable} multiline large />
        </GoalImagePicker> : <>
          <Field label={t("goal")} placeholder={t("goalRequired")} requiredMessage={t("goalRequired")} p={p} value={shownForm.goal}
            onChange={(goal) => patch({ goal })} disabled={!editable} multiline large />
          {savedImages}
        </>}
      </View>
      <PlannerQuestionsSwitch p={p} value={askFirst} status={planningStatus} disabled={!editable || !!planner || (record !== null && planningStatus !== "ready")}
        onChange={(value) => { setAskFirstChoice(value); onAskFirst(value); }} />
      <TeamSection p={p} title={t("planner")}>
        <Note p={p}>{t("creationPlanIntro")}</Note>
        <TeamCard p={p} compact>
          <TeamAiSelect catalog={catalog} value={planner?.ai ?? shownForm.plannerAi}
            onChange={(plannerAi) => patch({ plannerAi })} disabled={!editable || !!planner} defaultMode={false} />
        </TeamCard>
      </TeamSection>
      {originSection}
      <View style={{ gap: 8 }}>
        <Pressable testID="team-creation-advanced" accessibilityRole="button" accessibilityLabel={t("creationAdvanced")}
          accessibilityState={{ expanded: advanced }} onPress={() => setAdvanced(open => !open)}
          style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", minHeight: 44, paddingHorizontal: 12, gap: 8, borderTopWidth: 1, borderTopColor: p.guide, backgroundColor: pressed ? p.pressed : p.background })}>
          <Icon name="SlidersHorizontal" size={16} color={p.muted} />
          <Text style={{ flex: 1, color: p.muted, fontSize: 13, fontWeight: "600" }}>{t("creationAdvanced")}</Text>
          <Icon name={advanced ? "ChevronUp" : "ChevronDown"} size={16} color={p.muted} />
        </Pressable>
        {advanced && <View style={{ gap: 16 }}>
          <Field label={t("teamName")} placeholder={displayedTeamName({ name: "", goal: shownForm.goal }) || t("nameRequired")} p={p}
            value={shownForm.name} onChange={(name) => patch(teamNamePatch(name))} disabled={!editable} />
          <View style={{ gap: 4 }}>
            <Text style={{ color: p.foreground, fontSize: 13, fontWeight: "600" }}>{t(workspaceId === null ? "projectSourcePath" : "executionPath")}</Text>
            {executionPath ? <Text selectable style={{ color: p.muted, fontSize: 12, lineHeight: 18 }}>{executionPath}</Text> : <Note p={p} error>{t(workspaceId === null ? "scopeUnavailable" : "workspaceUnavailable")}</Note>}
          </View>
          <Note p={p}>{t("plannerModelHint")}</Note>
          {record && participantOverview(record, false)}
        </View>}
      </View>
      {!executionPath && <Note p={p} error>{t(workspaceId === null ? "scopeUnavailable" : "workspaceUnavailable")}</Note>}
      {record && proposal && <Note p={p} error>{t(proposal)}</Note>}
    </>}
    {questionRound && <>
      <PlannerQuestionCard p={p} round={questionRound} answers={plannerAnswers.answers} onChange={plannerAnswers.change}
        failed={planner?.status === "failed"} disabled={locked} />
      {record && <PlannerGoalContext p={p} goal={record.composition.goal}>{savedImages}</PlannerGoalContext>}
    </>}
    {showPlannerStatus && !showGoalForm && !questionRound && <View accessibilityRole="alert" testID="team-planner-status" style={{ gap: 12, padding: 16, borderWidth: 1, borderColor: p.guide, borderRadius: 12, backgroundColor: p.hover }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
        <View style={{ width: 38, height: 38, borderRadius: 11, backgroundColor: p.background, borderWidth: 1, borderColor: p.guide, alignItems: "center", justifyContent: "center" }}>
          {proposalInProgress ? <ActivityIndicator size="small" color={p.running} />
            : <Icon name={proposal === "proposalBlocked" ? "MessageCircle" : "AlertCircle"} size={20} color={proposal === "proposalFailed" ? p.danger : p.warning} />}
        </View>
        <View style={{ flex: 1, gap: 4, minWidth: 0 }}>
          <Text style={{ color: p.foreground, fontSize: 16, fontWeight: "700", lineHeight: 22 }}>{t(proposal!)}</Text>
          <Note p={p}>{t(proposalInProgress ? "creationPlanIntro" : proposal === "proposalBlocked" ? "proposalBlockedHint" : proposal === "proposalChecking" ? "proposalCheckingHint" : proposal === "proposalUnconfirmed" ? "proposalUnconfirmedHint" : "proposalMissingHint")}</Note>
        </View>
      </View>
      {proposalInProgress && <Note p={p}>{t("proposalProgressHint")}</Note>}
      {record && !reviewable && <Text numberOfLines={3} style={{ color: p.foreground, fontSize: 14, lineHeight: 21 }}>{record.composition.goal}</Text>}
      {record && !reviewable && savedImages}
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        {isRetryable && <Action label={t("retry")} p={p} primary={!reviewable && !showFallback && !dirty} disabled={locked || dirty || changedRemotely || conflict} onPress={retryProposal} />}
        {openPlanner && <Action label={t("openConversation")} p={p} primary={!isRetryable && proposal === "proposalBlocked"} quiet={proposal !== "proposalBlocked"} onPress={openPlanner} />}
        {canEditFallback && <Action label={t(showFallback ? "directoryHideDetails" : "manualEdit")} p={p} quiet
          disabled={locked || refinementOpen || (showFallback && dirty)} onPress={() => setManualFallback(open => !open)} />}
        {record && showRecovery && <ActionMenu p={p} items={[
          { label: t("refreshTeam"), icon: "RefreshCw", disabled: locked, onPress: () => void perform(() => refresh({ hostId: scope.hostId, id: record.id })) },
        ]} />}
      </View>
    </View>}
    {showFallback && record && <>
      <Note p={p}>{t("inlineProposalEditHint")}</Note>
      {participantOverview(record)}
      {savedImages}
      {originSection}
    </>}
    {reviewable && record && <>
      <View style={{ gap: 8 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          {proposal === "proposalReady" && <Icon name="CheckCircle2" size={18} color={p.success} />}
          <Text accessibilityRole="header" style={{ color: p.foreground, flexShrink: 1, fontSize: 20, fontWeight: "700", lineHeight: 27 }}>{t("reviewProposal")}</Text>
        </View>
        <Note p={p}>{t("creationReviewIntro")}</Note>
      </View>
      {participantOverview(record)}
      {savedImages}
      {originSection}
    </>}
    {showRefinement && refinementOpen && <TeamRefinement p={p} inputRef={refinementInput} message={message} onMessageChange={(value) => { followRefinement.current = false; setMessage(value); messageId.current = newTeamId(); }}
        onLayout={() => {
          // The request form is at the end of the editor. Wait until it has a layout and only scroll once per open.
          if (!revealRefinement.current || !editorScroll.current) return;
          revealRefinement.current = false;
          followRefinement.current = true;
          refinementInput.current?.focus();
          editorScroll.current.scrollToEnd({ animated: !reducedMotion });
        }}
        onSend={send} onOpenConversation={!showPlannerStatus ? openPlanner : undefined}
        onClose={() => { if (!proposalInProgress) { setRefinementOpen(false); setMessage(""); messageId.current = newTeamId(); } }}
        disabled={locked || dirty || changedRemotely || conflict || !canSend} revising={proposalInProgress} unsaved={dirty || conflict} />}
    {!draft && record && <>
      <View style={{ gap: 8 }}>
        <Field label={t("goal")} p={p} value={shownForm.goal} onChange={(goal) => patch({ goal })} disabled={!editable} multiline />
        <Field label={t("teamName")} p={p} value={shownForm.name} onChange={(name) => patch({ name })} disabled={!editable} />
      </View>
      {savedImages}
      {participantOverview(record, false)}
      {originSection}
      {canEditActive ? <Note p={p}>{t("futureSettingsHint")}</Note> : <Note p={p}>{t(TEAM_STATUS[record.status])}</Note>}
      {!configurable && dirty && <Note p={p}>{t("unsavedChangesHeld")}</Note>}
    </>}
    </KeyboardScrollView>
    </View>
    {rolePage && record && <View style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0 }}>
      <TeamRolePage composition={record.composition} catalog={catalog} p={p} editor={proposalEditor} details={roleDetails} inset={inset} />
    </View>}
    </View>
    {/* This action bar is outside the roster scroll, so approval and save stay accessible even
        with many role rows or expanded instructions. There is exactly one primary transition. */}
    {showFooter && <View testID="team-creation-footer" style={{ gap: 8, borderTopWidth: 1, borderTopColor: p.guide, backgroundColor: p.background, paddingHorizontal: inset, paddingVertical: 12 }}>
      {configurable && record && dirty && composition === null && <Note p={p} error>{t("invalidForm")}</Note>}
      {configurable && record && composition !== null && !allAvailable && catalog.state === "ready" && <Note p={p} error>{t("selectedUnavailable")}</Note>}
      {conflict && record && <View style={{ gap: 8 }}>
        <Note p={p} error>{t("conflict")}</Note>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          <Action label={t("reviewLatest")} p={p} compact disabled={locked} onPress={resetForm} />
          <Action label={t("keepMyEdits")} p={p} compact disabled={locked} onPress={() => { setBaseline(record.composition); setError(null); }} />
        </View>
      </View>}
      {error && <Note p={p} error>{t(error)}</Note>}
      {!usedRolesRetained && <Note p={p} error>{t("roleInUse")}</Note>}
      {showGoalForm && !!form.goal.trim() && !plannerAvailable && <Note p={p}>{t("plannerRequired")}</Note>}
      {showGoalForm && record === null && !!form.goal.trim() && !askFirstSettled && <Note p={p}>{t("askFirstChecking")}</Note>}
      {showGoalForm && !!form.goal.trim() && plannerAvailable && <Note p={p}>{t(workspaceId === null ? "workspaceAutoCreated" : "draftHint")}</Note>}
      {reviewable && dirty && !rolePage && <Note p={p}>{t("refinementUnsaved")}</Note>}
      {reviewable && !dirty && !proposalInProgress && !leaderChosen && <Note p={p} error>{t("leaderAiRequired")}</Note>}
      {/* Why Start (or Approve) is off; the role row itself carries a "choose a mode" chip. */}
      {((reviewable && !dirty && !proposalInProgress) || canEditActive || (!draft && record?.status === "starting")) && modeChoicePending && <Note p={p} error>{t("modeChoiceRequired")}</Note>}
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        {questionRound && <PlannerQuestionActions p={p} round={questionRound} answers={plannerAnswers.answers} disabled={locked} onReply={reply} onOpenConversation={openPlanner} />}
        {showGoalForm && (record === null || plannerMayStart && !dirty) && <Action label={t("startPlanner")} p={p} primary
          disabled={locked || !canGenerate || (!!record && (dirty || changedRemotely))}
          onPress={record === null ? proposeNewTeam : start} />}
        {draft && record && reviewable && !dirty && <Action label={t("startTeam")} p={p} primary={!refinementOpen && proposal !== "proposalBlocked" && !proposalInProgress}
          disabled={locked || !canApprove || refinementOpen} onPress={() => setConfirm({ action: "approve", revision: record.revision })} />}
        {draft && (record === null || dirty) && <Action label={t("saveDraft")} p={p} primary={record !== null && dirty}
          disabled={locked || !canSave} onPress={saveForm} />}
        {canEditActive && record && <Action label={t("approveChanges")} p={p} primary disabled={locked || !canUpdate}
          onPress={() => { if (composition && canUpdate) setConfirm({ action: "update", revision: record.revision, composition }); }} />}
        {record && dirty && <Action label={t("discardChanges")} p={p} quiet disabled={locked || proposalInProgress} onPress={resetForm} />}
        {/* One filled button (Start team); asking the planner for changes is secondary, and its
            conversation is a link (standards §3). */}
        {showRefinementActions && canSend && <Action label={t("creationRefine")} p={p} disabled={locked || changedRemotely || conflict} onPress={() => {
          revealRefinement.current = true;
          setRefinementOpen(true);
        }} />}
        {showConversationLink && !rolePage && openPlanner && <Action label={t("refinementConversation")} p={p} link onPress={openPlanner} />}
        {/* Deleting the draft is never beside the primary action: it waits in ⋯ at the far end (standards §3). */}
        {record && draft && !dirty && <View style={{ marginLeft: "auto" }}>
          <ActionMenu p={p} testID="team-draft-menu" items={[
            { label: t("cancelDraft"), icon: "Trash2", danger: true, disabled: locked, onPress: () => setConfirm({ action: "cancel", revision: record.revision }) },
          ]} />
        </View>}
        {!draft && record?.status === "starting" && <Action label={t("retry")} p={p} disabled={locked || !executionPath || modeChoicePending} onPress={() => {
          // The recovery path takes the same lock as Start: an unchosen mode is never launched.
          if (executionPath && !modeChoicePending) void perform(() => approve({ hostId: scope.hostId, id: record.id, expectedRevision: record.revision }));
        }} />}
      </View>
    </View>}
    {confirm !== null && <Modal title={confirmationTitle} open onOpenChange={(open) => { if (!open) setConfirm(null); }}>
      {/* In a sheet (touch, compact) only the text scrolls and the buttons stay at its bottom, so
          the confirming action shows as soon as it opens in any language. A desktop dialog keeps
          its own height and scroll. */}
      <Modal.Content scrollable={!sheet}>
        <ConfirmBody sheet={sheet}>
        {/* Starting says what happens next, not the roles again: they were just reviewed. */}
        {launchLines ? <View testID="team-launch-summary" style={{ gap: SPACE.md, minWidth: 0 }}>
          <Text style={{ color: p.foreground, ...TYPE.heading }}>{record!.composition.name}</Text>
          <Text style={{ color: p.muted, ...TYPE.control }}>{t("launchWhatHappens")}</Text>
          <View style={{ gap: SPACE.sm }}>
            {launchLines.map(line => <View key={line} style={{ flexDirection: "row", gap: SPACE.sm, minWidth: 0 }}>
              <Text style={{ color: p.muted, ...TYPE.body }}>{"\u2022"}</Text>
              <Text style={{ flex: 1, minWidth: 0, color: p.foreground, ...TYPE.body }}>{line}</Text>
            </View>)}
          </View>
          <Note p={p}>{t("launchReversible")}</Note>
        </View> : <Note p={p}>{confirmationHint}</Note>}
        {confirm !== null && !confirmationCurrent && <Note p={p} error>{t("conflict")}</Note>}
        </ConfirmBody>
        {/* Buttons sit on the right; the confirming action is the last one, at the far end. */}
        <View testID="team-confirm-actions" style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: SPACE.sm, paddingTop: SPACE.md, flexShrink: 0 }}>
          <Action label={t("keepEditing")} p={p} quiet onPress={() => setConfirm(null)} />
          <Action label={confirmationTitle} p={p} primary danger={confirm?.action === "cancel"}
            disabled={locked || !confirmationCurrent || (confirm?.action === "approve" && !canApprove) || (confirm?.action === "update" && !canUpdate)}
            onPress={confirm?.action === "cancel" ? cancel : confirm?.action === "update" ? submitUpdate : submit} />
        </View>
      </Modal.Content>
    </Modal>}
  </View>;
}


/** The confirmation text: its own scroll in a sheet, plain in a desktop dialog that scrolls itself. */
function ConfirmBody({ sheet, children }: { sheet: boolean; children: ReactNode }) {
  return sheet
    ? <ScrollView testID="team-confirm-body" style={{ flexShrink: 1, minHeight: 0 }} contentContainerStyle={{ gap: SPACE.md }}>{children}</ScrollView>
    : <View testID="team-confirm-body" style={{ gap: SPACE.md }}>{children}</View>;
}

function CreationRail({ phase, p }: { phase: TeamCreationPhase; p: Palette }) {
  const { t } = useTranslation(teamText);
  const stages = [
    { key: "goal", label: t("creationGoalStep") },
    { key: "composition", label: t("creationPlanStep") },
    { key: "review", label: t("creationReviewStep") },
  ] as const;
  const current = stages.findIndex(item => item.key === phase);
  return <View testID="team-creation-progress" style={{ flexDirection: "row", alignItems: "flex-start", gap: 12, paddingVertical: 12 }}>
    {stages.map(({ key, label }, index) => <View key={key} accessibilityState={{ selected: index === current }}
      style={{ flex: 1, minWidth: 0, gap: 8 }}>
      <View style={{ height: 3, borderRadius: 2, backgroundColor: index < current ? p.foreground : index === current ? p.running : p.guide }} />
      <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
        {index < current ? <Icon name="Check" size={12} color={p.foreground} /> : <Text style={{ color: index === current ? p.foreground : p.muted, fontSize: 11, fontWeight: "700" }}>0{index + 1}</Text>}
        <Text style={{ flex: 1, minWidth: 0, color: index <= current ? p.foreground : p.muted, fontSize: 12, lineHeight: 17, fontWeight: index === current ? "700" : "500" }}>{label}</Text>
      </View>
    </View>)}
  </View>;
}
