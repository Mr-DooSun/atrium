import { useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Pressable, Text, View, type ScrollView as NativeScrollView } from "react-native";
import { useProject, useProjects, useRpc, useSettings, useTranslation, useWorkspace, useWorkspaces, type PluginScreenProps, type PluginWorkspacePanelProps, type PluginTab, type ProjectRef, type WorkspaceRef } from "@getpaseo/plugin/client";
import { Modal, ScrollView, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { cloneTeam, createTeam, previewTeamOrigin, saveTeamDraft } from "../../shared/team/rpc";
import { approveTeam, sendTeamMessage, startTeamPlanner, teamCommand, refreshTeam, updateTeamComposition, type TeamOperationResult } from "../../shared/team/operations-rpc";
import { DEFAULT_TEAM_LIMITS, MAX_TEAM_ORIGIN_CONTEXT, TeamIdSchema, type TeamComposition, type TeamRecord } from "../../shared/team/model";
import { palette, type Palette } from "../theme";
import { TeamAiSelect, useTeamProviderCatalog } from "./ai-select";
import { isTeamAiSelectionAvailable } from "./ai-selection";
import { blankTeamForm, buildTeamComposition, editTeamForm, LIMIT_FIELDS, newTeamId, proposalState, roleForm, sameComposition, teamsInScope, type LastAiSelections, type TeamForm } from "./form";
import { teamAiSettings } from "./settings";
import { teamText } from "./strings";
import { useTeamRecords } from "./use-team-records";

import { TEAM_STATUS, TEAM_SESSION_STATUS } from "./status";
import { Action, Field, Note, TeamCard, TeamSection } from "./controls";
import { TeamManagementView } from "./management-panel";
import { allUsedRolesRetained, canEditTeamConfiguration, roleInUse } from "./management-logic";
import { openTeamPanel } from "./panel-bus";
import { TeamProposalOverview } from "./proposal-overview";
import { TeamRefinement, buildRefinementPrompt, canRequestRefinement, buildProposalRetryPrompt } from "./refinement";

const LIMIT_LABEL = {
  concurrentMembers: "maxConcurrent", totalMembers: "maxTotal", delegationDepth: "maxDepth",
} as const;

type WorkspaceOption = { id: string; ref: WorkspaceRef; label: string };
type Scope = { hostId: string; projectId: string; workspaceId: string | null; teamId: string | null; originAgentId?: string };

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
  const { hostId, projectId, workspaceId, teamId, originAgentId } = props.params;
  if (!hostId || hostId !== props.host.id || !projectId ||
    (teamId !== undefined && !TeamIdSchema.safeParse(teamId).success)) {
    return <View style={{ padding: 16 }}><Note p={p} error>{t("scopeUnavailable")}</Note></View>;
  }
  const scope: Scope = { hostId, projectId, workspaceId: workspaceId || null, teamId: teamId || null, ...(originAgentId ? { originAgentId } : {}) };
  return <TeamProjectGate key={JSON.stringify(scope)} scope={scope} props={props} p={p} />;
}

function TeamProjectGate({ scope, props, p }: { scope: Scope; props: TeamScreenProps; p: Palette }) {
  const { t } = useTranslation(teamText);
  const projects = useProjects({ where: (project) => project.ref.hostId === scope.hostId && project.ref.id === scope.projectId });
  if (projects.length !== 1) return <View style={{ padding: 16 }}><Note p={p} error>{t("scopeUnavailable")}</Note></View>;
  return <TeamProjectScreen scope={scope} props={props} p={p} projectRef={projects[0]} />;
}

function TeamProjectScreen({ scope, props, p, projectRef }: {
  scope: Scope; props: TeamScreenProps; p: Palette; projectRef: ProjectRef;
}) {
  const { t } = useTranslation(teamText);
  const project = useProject(projectRef);
  const records = useTeamRecords(scope.hostId);
  const clone = useRpc(cloneTeam);
  const preferences = useSettings(teamAiSettings);
  const defaults = preferences.status === "ready" && preferences.values.last?.hostId === scope.hostId
    ? preferences.values.last : null;
  const workspaceGroups = useWorkspaces({
    where: (w) => w.ref.hostId === scope.hostId && w.project.key === projectRef.key && !w.background && !w.archivingAt,
    groupBy: (w) => w.branch ? `${w.title || w.name} · ${w.branch}` : w.title || w.name,
  });
  const workspaces = useMemo(() => workspaceGroups.flatMap(({ key, items }) => items.map((ref) => ({
    id: ref.id, ref, label: String(key),
  }))), [workspaceGroups]);
  const teams = teamsInScope(records.records, scope.hostId, scope.projectId);
  const [selectedId, setSelectedId] = useState<string | null>(scope.teamId);
  const scrollRef = useRef<NativeScrollView>(null);
  useEffect(() => { scrollRef.current?.scrollTo({ y: 0, animated: false }); }, [selectedId]);
  const [view, setView] = useState<"management" | "configuration">(props.params.view === "configuration" ? "configuration" : "management");
  const [draftId] = useState(newTeamId);
  const [originAgentId, setOriginAgentId] = useState(scope.teamId ? undefined : scope.originAgentId);
  const selected = teams.find((team) => team.id === selectedId) ?? null;
  const [dirty, setDirty] = useState(false);
  const [cloneSource, setCloneSource] = useState<TeamRecord | null>(null);
  const requestedClone = useRef(false);
  useEffect(() => { if (props.params.clone === "true" && selected && !requestedClone.current) { requestedClone.current = true; setCloneSource(selected); } }, [selected, props.params.clone]);
  const cloneId = useRef(newTeamId());
  const cloneBusyRef = useRef(false);
  const [cloneBusy, setCloneBusy] = useState(false);
  const [cloneError, setCloneError] = useState(false);
  const [editorBusy, setEditorBusy] = useState(false);
  const [managementBusy, setManagementBusy] = useState(false);
  const [preferencesFailed, setPreferencesFailed] = useState(false);
  const operational = !!selected && selected.status !== "draft";
  const showEditor = !operational || view === "configuration";
  const editingConfiguration = !!selected && canEditTeamConfiguration(selected.status) && dirty;
  const tab = props.tab;
  useEffect(() => {
    tab?.setModified(dirty || editorBusy || managementBusy || cloneBusy);
  }, [tab, dirty, editorBusy, managementBusy, cloneBusy]);
  const openClone = (source: TeamRecord) => {
    setCloneSource(source);
    cloneId.current = newTeamId();
    setCloneError(false);
  };
  const cloneSelected = async () => {
    const source = cloneSource;
    if (!source || dirty || !teams.some(team => team.id === source.id && team.revision === source.revision) || cloneBusyRef.current || editorBusy || managementBusy || records.status !== "ready") return;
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
        if (result.status === "conflict" && result.team.id === source.id && result.team.hostId === scope.hostId) {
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

  return <ScrollView ref={scrollRef} style={{ flex: 1, backgroundColor: p.background }} contentContainerStyle={{ padding: props.layout?.compact ? 12 : 24, gap: 16, maxWidth: 860, width: "100%", alignSelf: "center" }}>
    <View style={{ gap: 4 }}>
      <Text accessibilityRole="header" style={{ color: p.foreground, fontSize: 24, fontWeight: "700", lineHeight: 32 }}>{t(selectedId !== null ? "manageTeam" : "createTeam")}</Text>
      {project?.displayName && <Note p={p}>{project.displayName}</Note>}
    </View>
    {preferencesFailed && <Note p={p}>{t("preferencesSaveFailed")}</Note>}
    {selectedId === null && records.status !== "ready" && <Note p={p} error={records.status === "error"}>{t(records.status === "error" ? "teamsLoadFailed" : "loadingTeams")}</Note>}
    {(records.stream === "closed" || records.stream === "error") && <Note p={p}>{t("updatesUnavailable")}</Note>}
    {operational && selected && <View accessibilityRole="tablist" style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, borderBottomWidth: 1, borderBottomColor: p.guide }}>
      {(["management", "configuration"] as const).map((item) => <Pressable key={item} accessibilityRole="tab" accessibilityState={{ selected: view === item, disabled: editorBusy || managementBusy || cloneBusy }}
        disabled={editorBusy || managementBusy || cloneBusy} onPress={() => setView(item)}
        style={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 12, borderBottomWidth: 2, borderBottomColor: view === item ? p.foreground : "transparent" }}>
        <Text style={{ color: view === item ? p.foreground : p.muted, fontSize: 14, fontWeight: view === item ? "600" : "400" }}>{t(item === "management" ? "manageTeam" : "teamConfiguration")}</Text>
      </Pressable>)}
    </View>}
    {operational && selected && <View style={{ display: view === "management" ? "flex" : "none", gap: 24 }}>
      {selected.leader?.agentId && selected.leader.workspaceId && !["missing", "removed", "archived", "cancelled"].includes(selected.leader.status) &&
        <Action label={t("openManagementPanel")} p={p} disabled={editorBusy || managementBusy || cloneBusy || editingConfiguration}
          onPress={() => openTeamPanel(selected.hostId, selected.leader!.workspaceId!, selected.leader!.agentId!)} />}
      {editingConfiguration && <Note p={p}>{t("finishConfigurationEditing")}</Note>}
      <TeamManagementView key={selected.id} team={selected} p={p} navigation={props.navigation} disabled={records.status !== "ready" || editorBusy || cloneBusy || editingConfiguration}
        onRecord={records.applyRecord} onBusy={setManagementBusy} showConfiguration={false} />
    </View>}
    {selectedId !== null && selected === null
      ? <Note p={p} error={records.status !== "loading"}>{t(records.status === "ready" ? "teamMissing" : records.status === "error" ? "teamsLoadFailed" : "loadingTeams")}</Note>
      : selected === null && preferences.status === "loading"
        ? <Note p={p}>{t("loadingTeams")}</Note>
        : <View style={{ display: showEditor ? "flex" : "none", gap: 24 }}><TeamEditor key={selected?.id ?? draftId} record={selected} draftId={draftId} scope={{ ...scope, originAgentId }}
          rootPath={project?.rootPath} workspaces={workspaces} defaults={defaults} p={p} navigation={props.navigation}
          disabled={records.status !== "ready" || cloneBusy || managementBusy} onDirty={setDirty} onBusy={setEditorBusy}
          onRecord={(team) => { records.applyRecord(team); setSelectedId(team.id); }} onRemember={remember} /></View>}
    {(selectedId !== null || records.status !== "ready" || records.stream === "closed" || records.stream === "error") && <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
      {operational && selected && <Note p={p}>{t("activeRefinementHint")}</Note>}
      {selected && <Action label={t("cloneTeam")} p={p} disabled={dirty || editorBusy || managementBusy || cloneBusy || records.status !== "ready"} onPress={() => openClone(selected)} />}
      {(records.status === "error" || (selectedId !== null && !selected && records.status === "ready") || records.stream === "closed" || records.stream === "error") &&
        <Action label={t("refreshTeams")} p={p} onPress={() => void records.refresh()} disabled={editorBusy || managementBusy || cloneBusy} /> }
    </View>}
    <Modal title={t("cloneTeam")} open={cloneSource !== null} onOpenChange={(open) => { if (!open && !cloneBusyRef.current) setCloneSource(null); }}>
      <Modal.Content>
        <Note p={p}>{t("cloneHint")}</Note>
        {cloneError && <Note p={p} error>{t("operationFailed")}</Note>}
        {cloneSource && !teams.some(team => team.id === cloneSource.id && team.revision === cloneSource.revision) && <Note p={p} error>{t("conflict")}</Note>}
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          <Action label={t("cloneTeam")} p={p} disabled={dirty || cloneBusy || records.status !== "ready" || !cloneSource || !teams.some(team => team.id === cloneSource.id && team.revision === cloneSource.revision)} onPress={() => void cloneSelected()} />
          <Action label={t("cancel")} p={p} disabled={cloneBusy} onPress={() => setCloneSource(null)} />
        </View>
      </Modal.Content>
    </Modal>
  </ScrollView>;
}

function TeamEditor({ record, draftId, scope, rootPath, workspaces, defaults, p, navigation, disabled, onDirty, onBusy, onRecord, onRemember }: {
  record: TeamRecord | null; draftId: string; scope: Scope; rootPath?: string; workspaces: readonly WorkspaceOption[];
  defaults: LastAiSelections | null; p: Palette; navigation: PluginScreenProps["navigation"]; disabled: boolean;
  onDirty(value: boolean): void; onBusy(value: boolean): void; onRecord(team: TeamRecord): void; onRemember(composition: TeamComposition): void;
}) {
  const { t } = useTranslation(teamText);
  const [form, setForm] = useState(() => record ? editTeamForm(record.composition) : blankTeamForm(defaults));
  const [baseline, setBaseline] = useState(() => record?.composition ?? null);
  const initialForm = useRef(JSON.stringify(form));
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
      if (result.status === "ready") setOriginPreview({ state: "ready", text: result.context, original: result.context, include: false });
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
  const busyRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<"conflict" | "operationFailed" | "teamMissing" | null>(null);
  const [message, setMessage] = useState("");
  const [manualEditing, setManualEditing] = useState(false);
  const [requestingProposal, setRequestingProposal] = useState(false);
  const retryProposalId = useRef(newTeamId());
  const messageId = useRef(newTeamId());
  const [confirm, setConfirm] = useState<{ action: "approve" | "cancel" | "update"; revision: number; composition?: TeamComposition } | null>(null);
  const draft = record === null || record.status === "draft";
  const canEditActive = record !== null && canEditTeamConfiguration(record.status);
  const configurable = draft || canEditActive;
  const dirty = (baseline ? JSON.stringify(editTeamForm(baseline)) !== JSON.stringify(form) : initialForm.current !== JSON.stringify(form)) ||
    (!!originAgentId && originPreview.state === "ready" && (originPreview.include || originPreview.original !== originPreview.text));
  const changedRemotely = baseline !== null && record !== null && !sameComposition(baseline, record.composition);
  const conflict = dirty && changedRemotely;

  useEffect(() => { onDirty(dirty); return () => { onDirty(false); }; }, [dirty, onDirty]);
  useEffect(() => { onBusy(busy); return () => { onBusy(false); }; }, [busy, onBusy]);
  useEffect(() => {
    if (record && (baseline === null || changedRemotely) && !dirty) {
      setBaseline(record.composition);
      setForm(editTeamForm(record.composition));
    }
  }, [record, baseline, changedRemotely, dirty, configurable]);

  const composition = buildTeamComposition(form);
  const plannerAvailable = catalog.state === "ready" && isTeamAiSelectionAvailable(catalog.providers, record?.planner?.ai ?? form.plannerAi);
  const allAvailable = composition !== null && catalog.state === "ready" && isTeamAiSelectionAvailable(catalog.providers, composition.leaderAi) &&
    composition.roles.every((role) => isTeamAiSelectionAvailable(catalog.providers, role.ai));
  const locked = disabled || busy;
  const proposal = requestingProposal ? "proposalStarting" : proposalState(record);
  const proposalInProgress = proposal === "proposalStarting" || proposal === "proposalAnalyzing";
  const waitingForFirstProposal = proposalInProgress && !record?.composition.roles.length && !record?.composition.leaderInstructions.trim();
  const editable = configurable && !locked && !proposalInProgress;
  const shownForm = configurable || !record ? form : editTeamForm(record.composition);
  const usedRolesRetained = record === null || allUsedRolesRetained(record, form.roles);
  const canUpdate = canEditActive && composition !== null && allAvailable && dirty && !conflict && usedRolesRetained;
  const patch = (values: Partial<TeamForm>) => setForm((current) => ({ ...current, ...values }));
  const recordMatches = (team: TeamRecord) => team.hostId === scope.hostId && team.projectId === scope.projectId && team.id === (record?.id ?? draftId) &&
    (record?.workspaceId == null || team.workspaceId === record.workspaceId) &&
    (record ? team.origin?.agentId === record.origin?.agentId && team.origin?.context === record.origin?.context
      : team.origin?.agentId === origin?.agentId && team.origin?.context === origin?.context);

  const perform = async (action: () => Promise<TeamOperationResult>, onSaved?: (team: TeamRecord) => void, replayedCreate?: TeamComposition) => {
    if (busyRef.current || disabled) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      const result = await action();
      if ((result.status === "saved" || result.status === "conflict") && recordMatches(result.team)) {
        const replay = replayedCreate && result.team.status === "draft" && sameComposition(replayedCreate, result.team.composition);
        if (result.status === "saved" || record !== null || replay) onRecord(result.team);
        if (result.status === "saved" || replay) { onSaved?.(result.team); return; }
        setError("conflict");
      } else if (result.status === "not-found") setError("teamMissing");
      else setError("operationFailed");
    } catch {
      setError("operationFailed");
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const saveForm = () => {
    if (!composition || conflict || !draft || proposalInProgress || (record === null && (!plannerAvailable || originLoading))) return;
    const values = composition;
    void perform(
      () => record === null
        ? create({ hostId: scope.hostId, projectId: scope.projectId, id: draftId, composition: values, ...(origin ? { origin } : {}) })
        : save({ hostId: scope.hostId, id: record.id, expectedRevision: record.revision, composition: values }),
      (team) => { setBaseline(team.composition); setForm(editTeamForm(team.composition)); onRemember(team.composition); },
      record === null ? values : undefined,
    );
  };
  const proposeNewTeam = () => {
    if (record || !composition || !executionPath || originLoading || !plannerAvailable) return;
    const values = composition;
    setRequestingProposal(true);
    void perform(async () => {
      const created = await create({ hostId: scope.hostId, projectId: scope.projectId, id: draftId, composition: values, ...(origin ? { origin } : {}) });
      if ((created.status !== "saved" && created.status !== "conflict") || !recordMatches(created.team) ||
          created.team.status !== "draft" || !sameComposition(created.team.composition, values)) return created;
      onRecord(created.team);
      setBaseline(created.team.composition);
      setForm(editTeamForm(created.team.composition));
      onRemember(created.team.composition);
      return startPlanner({ hostId: scope.hostId, id: created.team.id, expectedRevision: created.team.revision });
    }).finally(() => setRequestingProposal(false));
  };
  const start = () => {
    if (!record || !executionPath || dirty || changedRemotely || !plannerAvailable || !draft) return;
    setRequestingProposal(true);
    void perform(() => startPlanner({ hostId: scope.hostId, id: record.id, expectedRevision: record.revision })).finally(() => setRequestingProposal(false));
  };
  const planner = record?.planner;
  const hasPlanner = Boolean(planner?.agentId);
  // A generated draft opens as a concise review, not a long page of editable fields.
  // Keep local edits visible even when a newer proposal arrives from the planner.
  const reviewable = draft && hasPlanner && !!record && Boolean(record.composition.roles.length || record.composition.leaderInstructions.trim());
  const reviewing = reviewable && !manualEditing;
  const retryProposal = () => {
    if (!record || !planner?.agentId || !canSend || proposalInProgress || locked || dirty || changedRemotely || conflict) return;
    const request = buildProposalRetryPrompt();
    const id = retryProposalId.current;
    setRequestingProposal(true);
    void perform(() => sendMessage({ hostId: scope.hostId, id: record.id, sessionId: planner.id, message: request, messageId: id, expectedRevision: record.revision }), () => { retryProposalId.current = newTeamId(); }).finally(() => setRequestingProposal(false));
  };
  const canSend = !!planner?.agentId && ["idle", "running", "blocked", "failed"].includes(planner.status);
  const plannerMayStart = !planner || planner.status === "creating" || planner.status === "creation-failed";
  const canApprove = !!record && draft && !!executionPath && !dirty && !changedRemotely && !conflict && allAvailable && hasPlanner && !proposalInProgress && proposal !== "proposalBlocked" && Boolean(composition?.roles.length || composition?.leaderInstructions.trim());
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
  const openAgent = (agentId: string) => navigation?.openAgent({ agentId, serverId: scope.hostId });
  const send = () => {
    if (!record || !planner || !canRequestRefinement({ record, disabled: locked, dirty: dirty || changedRemotely || conflict, revising: proposalInProgress, message })) return;
    setRequestingProposal(true);
    void perform(() => sendMessage({ hostId: scope.hostId, id: record.id, sessionId: planner.id, message: buildRefinementPrompt(message), messageId: messageId.current, expectedRevision: record.revision }), () => {
      setMessage(""); messageId.current = newTeamId();
      setManualEditing(false);
    }).finally(() => setRequestingProposal(false));
  };

  const refinement = reviewable ? <TeamRefinement p={p} message={message} onMessageChange={(value) => { setMessage(value); messageId.current = newTeamId(); }}
    onSend={send} onOpenConversation={navigation && planner?.agentId ? () => openAgent(planner.agentId!) : undefined}
    disabled={locked || dirty || changedRemotely || conflict || !canSend || planner?.status === "blocked"} revising={proposalInProgress} unsaved={dirty || conflict} /> : null;

  return <>
    {draft && proposal && <View accessibilityRole="alert" style={{ padding: 16, gap: 10, borderWidth: 1, borderRadius: 10,
      borderColor: proposalInProgress ? p.running : proposal === "proposalReady" ? p.success : p.warning, backgroundColor: p.hover }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
        {proposalInProgress && <ActivityIndicator size="small" color={p.running} />}
        <Text style={{ color: p.foreground, fontSize: 16, fontWeight: "700", flexShrink: 1 }}>{t(proposal)}</Text>
      </View>
      <Note p={p}>{t(proposalInProgress ? "proposalProgressHint" : proposal === "proposalReady" ? "proposalReadyHint" : proposal === "proposalBlocked" ? "proposalBlockedHint" : "proposalMissingHint")}</Note>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {!reviewable && hasPlanner && planner?.agentId && navigation && <Action label={t("openConversation")} p={p} onPress={() => openAgent(planner.agentId!)} />}
        {record && <Action label={t("refreshTeam")} p={p} disabled={locked} onPress={() => void perform(() => refresh({ hostId: scope.hostId, id: record.id }))} />}
        {(proposal === "proposalMissing" || proposal === "proposalFailed") && canSend && <Action label={t("retry")} p={p} primary disabled={locked || dirty || changedRemotely || conflict} onPress={retryProposal} />}
        {record && (proposal === "proposalReady" || reviewable) && <Action label={t("startTeam")} p={p} primary disabled={locked || !canApprove} onPress={() => setConfirm({ action: "approve", revision: record.revision })} />}
        {reviewing && dirty && <Action label={t("saveDraft")} p={p} primary disabled={locked || proposalInProgress || conflict || !composition} onPress={saveForm} />}
        {reviewing && dirty && record && <Action label={t("discardChanges")} p={p} disabled={locked || proposalInProgress} onPress={() => {
          setBaseline(record.composition); setForm(editTeamForm(record.composition)); setConfirm(null); setError(null);
        }} />}
        {reviewable && <Action label={t(reviewing ? "manualEdit" : "reviewProposal")} p={p} disabled={locked || dirty || proposalInProgress}
          onPress={() => setManualEditing(reviewing)} />}
      </View>
    </View>}
    {reviewing && record ? <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "flex-start", gap: 12 }}>
      <View style={{ flexBasis: 360, flexGrow: 2, flexShrink: 1, maxWidth: "100%", minWidth: 0 }}>
        <Note p={p}>{t("inlineProposalEditHint")}</Note>
        <TeamProposalOverview composition={record.composition} catalog={catalog} p={p}
          editor={{ form: shownForm, disabled: !editable || conflict,
            onPatch: patch,
            onRolePatch: (id, values) => setForm(current => ({ ...current, roles: current.roles.map(role => role.id === id ? { ...role, ...values } : role) })),
            onAddRole: () => setForm(current => ({ ...current, roles: [...current.roles, roleForm(defaults?.roleAi ?? current.leaderAi ?? current.plannerAi)] })),
            onRemoveRole: id => setForm(current => ({ ...current, roles: current.roles.filter(role => role.id !== id) })),
          }} />
      </View>
      <View style={{ flexBasis: 260, flexGrow: 1, flexShrink: 1, maxWidth: "100%", minWidth: 0, gap: 8 }}>
        {refinement}
        {error && <Note p={p} error>{t(error)}</Note>}
      </View>
    </View> : refinement}
    {!reviewing && <>
    <TeamSection p={p} title={record === null ? `1. ${t("teamConfiguration")}` : t("teamConfiguration")}>
      <TeamCard p={p}>
        <View style={{ gap: 4 }}>
          <Text style={{ color: p.foreground, fontSize: 13, fontWeight: "600" }}>{t(workspaceId === null ? "projectSourcePath" : "executionPath")}</Text>
          {executionPath ? <Text selectable style={{ color: p.muted, fontSize: 13 }}>{executionPath}</Text>
            : <Note p={p} error>{t(workspaceId === null ? "scopeUnavailable" : "workspaceUnavailable")}</Note>}
          {workspaceId === null && <Note p={p}>{t("workspaceAutoCreated")}</Note>}
        </View>
        <Field label={t("goal")} placeholder={t("goalRequired")} requiredMessage={t("goalRequired")} p={p} value={shownForm.goal} onChange={(goal) => patch({ goal })} disabled={!editable} multiline />
        <Field label={t("teamName")} placeholder={t("nameRequired")} p={p} value={shownForm.name} onChange={(name) => patch({ name })} disabled={!editable} />
      </TeamCard>
      {(originAgentId || record?.origin) && <TeamCard p={p}>
        <Text selectable style={{ color: p.muted, fontSize: 13 }}>{t("sessionId")} · {record?.origin?.agentId ?? originAgentId}</Text>
        {record?.origin ? <>
          <Note p={p}>{t("originSavedHint")}</Note>
          {record.origin.context ? <Field label={t("originContext")} value={record.origin.context} onChange={() => {}} p={p} multiline disabled />
            : <Note p={p}>{t("originContextExcluded")}</Note>}
        </> : <>
          <Note p={p}>{t("originContextHint")}</Note>
          {originPreview.state === "loading" && <Note p={p}>{t("originPreviewLoading")}</Note>}
          {originPreview.state === "error" && <>
            <Note p={p} error>{t("originPreviewFailed")}</Note>
            <Action label={t("retry")} p={p} disabled={locked} onPress={() => setPreviewAttempt(value => value + 1)} />
          </>}
          {originPreview.state === "ready" && <>
            <Field label={t("originContext")} value={originPreview.text} maxLength={MAX_TEAM_ORIGIN_CONTEXT} onChange={(text) => setOriginPreview(current => ({ ...current, text }))} p={p} multiline disabled={!editable} />
            <SettingsSwitch label={t("includeOriginContext")} value={originPreview.include} disabled={!editable}
              onValueChange={(include) => setOriginPreview(current => ({ ...current, include }))} />
          </>}
        </>}
      </TeamCard>}
    </TeamSection>
    <TeamSection p={p} title={record === null ? `2. ${t("planner")}` : t("planner")}>
      <TeamCard p={p}>
        <TeamAiSelect catalog={catalog} value={planner?.ai ?? shownForm.plannerAi} onChange={(plannerAi) => patch({ plannerAi })} disabled={!editable || !draft || planner !== null && planner !== undefined} />
        {draft && <Note p={p}>{t("plannerModelHint")}</Note>}
        {record !== null && <>
          {planner && <Note p={p}>{t(TEAM_SESSION_STATUS[planner.status])}</Note>}
          {draft && plannerMayStart && <Action label={t("startPlanner")} p={p} primary disabled={locked || dirty || changedRemotely || conflict || !executionPath || !plannerAvailable} onPress={start} />}
          {!proposal && hasPlanner && planner?.agentId && navigation && <Action label={t("openConversation")} p={p} onPress={() => openAgent(planner.agentId!)} />}
          {draft && canSend && !reviewable && <>
            <Note p={p}>{t("plannerHint")}</Note>
            <Field label={t("plannerMessage")} value={message} p={p} onChange={(value) => { setMessage(value); messageId.current = newTeamId(); }} multiline disabled={locked || dirty || changedRemotely || conflict || planner?.status === "blocked" || proposalInProgress} />
            <Action label={t("sendMessage")} p={p} primary disabled={locked || dirty || changedRemotely || conflict || planner?.status === "blocked" || proposalInProgress || !message.trim()} onPress={send} />
          </>}
        </>}
      </TeamCard>
    </TeamSection>
    {record !== null && !waitingForFirstProposal && <>
      <TeamSection p={p} title={t("leader")}>
        <TeamCard p={p}>
          <TeamAiSelect catalog={catalog} value={shownForm.leaderAi} onChange={(leaderAi) => patch({ leaderAi, leaderAiSource: "user" })} disabled={!editable} />
          <Field label={t("instructions")} p={p} value={shownForm.leaderInstructions} onChange={(leaderInstructions) => patch({ leaderInstructions })} multiline disabled={!editable} />
          {record.leader?.agentId && navigation && <Action label={t("openConversation")} p={p} onPress={() => openAgent(record.leader!.agentId!)} />}
        </TeamCard>
      </TeamSection>
      <TeamSection p={p} title={t("roles")}>
        {shownForm.roles.map((role, index) => {
          const update = (values: Partial<typeof role>) => patch({ roles: form.roles.map((item, at) => index === at ? { ...item, ...values } : item) });
          return <TeamCard p={p} key={role.id}>
            <Field label={t("roleName")} p={p} value={role.name} onChange={(name) => update({ name })} disabled={!editable} />
            <Field label={t("instructions")} p={p} value={role.instructions} onChange={(instructions) => update({ instructions })} multiline disabled={!editable} />
            <TeamAiSelect catalog={catalog} value={role.ai} onChange={(ai) => update({ ai })} disabled={!editable} />
            <SettingsSwitch label={t("canDelegate")} value={role.permissions.canDelegate} disabled={!editable}
              onValueChange={(canDelegate) => update({ permissions: { ...role.permissions, canDelegate } })} />
            <SettingsSwitch label={t("canCreateWorktree")} value={role.permissions.canCreateWorktree} disabled={!editable}
              onValueChange={(canCreateWorktree) => update({ permissions: { ...role.permissions, canCreateWorktree } })} />
            {editable && <Action label={t("removeRole")} p={p} danger disabled={record !== null && roleInUse(record, role.id)}
              onPress={() => { if (record === null || !roleInUse(record, role.id)) patch({ roles: form.roles.filter((_, at) => at !== index) }); }} />}
            {editable && record !== null && roleInUse(record, role.id) && <Note p={p}>{t("roleInUse")}</Note>}
          </TeamCard>;
        })}
        {editable && <Action label={t("addRole")} p={p} onPress={() => patch({ roles: [...form.roles, roleForm(defaults?.roleAi ?? form.leaderAi ?? form.plannerAi)] })} />}
        {shownForm.roles.length === 0 && <Note p={p}>{t(proposalInProgress ? "proposalProgressHint" : "noRoles")}</Note>}
      </TeamSection>
      <TeamSection p={p} title={t("limits")}>
        <TeamCard p={p}>
          {LIMIT_FIELDS.map((key) => <View key={key}>
            <SettingsSwitch label={`${t(LIMIT_LABEL[key])} · ${t("unlimited")}`} value={shownForm.limits[key] === null}
              disabled={!editable} onValueChange={(unlimited) => patch({ limits: { ...form.limits, [key]: unlimited ? null : String(DEFAULT_TEAM_LIMITS[key]) } })} />
            {shownForm.limits[key] !== null && <Field label={t(LIMIT_LABEL[key])} p={p} value={shownForm.limits[key]} numeric
              disabled={!editable} onChange={(value) => patch({ limits: { ...form.limits, [key]: value } })} />}
          </View>)}
        </TeamCard>
      </TeamSection>
    </>}
    </>}
    {configurable && <>
      {record === null && <Note p={p}>{t(!form.goal.trim() ? "goalRequired" : !plannerAvailable ? "plannerRequired" : "draftHint")}</Note>}
      {record !== null && dirty && composition === null && <Note p={p} error>{t("invalidForm")}</Note>}
      {record !== null && composition !== null && !allAvailable && catalog.state === "ready" && <Note p={p} error>{t("selectedUnavailable")}</Note>}
      {conflict && record && <View style={{ gap: 8 }}>
        <Note p={p} error>{t("conflict")}</Note>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          <Action label={t("reviewLatest")} p={p} disabled={locked} onPress={() => { setBaseline(record.composition); setForm(editTeamForm(record.composition)); setError(null); }} />
          <Action label={t("keepMyEdits")} p={p} disabled={locked} onPress={() => { setBaseline(record.composition); setError(null); }} />
        </View>
      </View>}
      {error && !reviewing && <Note p={p} error>{t(error)}</Note>}
      {!usedRolesRetained && <Note p={p} error>{t("roleInUse")}</Note>}
      {canEditActive && <>
        <Note p={p}>{t("futureSettingsHint")}</Note>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          <Action label={t("approveChanges")} p={p} primary disabled={locked || !canUpdate}
            onPress={() => { if (record && composition && canUpdate) setConfirm({ action: "update", revision: record.revision, composition }); }} />
          {dirty && record && <Action label={t("discardChanges")} p={p} disabled={locked} onPress={() => {
            setBaseline(record.composition); setForm(editTeamForm(record.composition)); setConfirm(null); setError(null);
          }} />}
        </View>
      </>}
    </>}
    {draft && <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {record === null && <Action label={t("startPlanner")} p={p} primary disabled={locked || !composition || !plannerAvailable || !executionPath || originLoading} onPress={proposeNewTeam} />}
        {(!reviewing || dirty) && <Action label={t("saveDraft")} p={p} primary={record !== null && dirty} disabled={locked || proposalInProgress || conflict || !composition || (record === null ? !plannerAvailable || originLoading : !dirty)} onPress={saveForm} />}
        {reviewable && record && dirty && <Action label={t("discardChanges")} p={p} disabled={locked || proposalInProgress} onPress={() => {
          setBaseline(record.composition); setForm(editTeamForm(record.composition)); setConfirm(null); setError(null); setManualEditing(false);
        }} />}
        {record && proposal !== "proposalReady" && !reviewable && <Action label={t("startTeam")} p={p} primary disabled={locked || !canApprove} onPress={() => setConfirm({ action: "approve", revision: record.revision })} />}
        {record && <Action label={t("cancelDraft")} p={p} disabled={locked} danger onPress={() => setConfirm({ action: "cancel", revision: record.revision })} />}
    </View>}
    {!draft && record && <>
      {!canEditActive && <Note p={p}>{t(TEAM_STATUS[record.status])}</Note>}
      {!canEditActive && error && <Note p={p} error>{t(error)}</Note>}
      {record.status === "completion-pending" && <Note p={p}>{t("resumeBeforeEdit")}</Note>}
      {!configurable && dirty && <>
        <Note p={p}>{t("unsavedChangesHeld")}</Note>
        <Action label={t("discardChanges")} p={p} disabled={locked} onPress={() => {
          setBaseline(record.composition); setForm(editTeamForm(record.composition)); setConfirm(null); setError(null);
        }} />
      </>}
      {record.status === "starting" && <Action label={t("retry")} p={p} disabled={locked || !executionPath} onPress={() => {
        if (executionPath) void perform(() => approve({ hostId: scope.hostId, id: record.id, expectedRevision: record.revision }));
      }} />}
    </>}
    {record && !proposal && <Action label={t("refreshTeam")} p={p} disabled={locked} onPress={() => void perform(() => refresh({ hostId: scope.hostId, id: record.id }))} />}
    <Modal title={confirmationTitle} open={confirm !== null} onOpenChange={(open) => { if (!open) setConfirm(null); }}>
      <Modal.Content>
        <Note p={p}>{confirmationHint}</Note>
        {confirm?.action === "approve" && record && <TeamCard p={p}>
          <Text style={{ color: p.foreground, fontSize: 14, fontWeight: "700" }}>{record.composition.name}</Text>
          <View style={{ gap: 4 }}>
            <Text style={{ color: p.foreground, fontWeight: "600" }}>{t("leader")}</Text>
            <Note p={p}>{[record.composition.leaderAi.providerId, record.composition.leaderAi.modelId].filter(Boolean).join(" · ")}</Note>
          </View>
          {record.composition.roles.map(role => <View key={role.id} style={{ gap: 4 }}>
            <Text style={{ color: p.foreground, fontWeight: "600" }}>{role.name}</Text>
            <Note p={p}>{[role.ai.providerId, role.ai.modelId].filter(Boolean).join(" · ")}</Note>
          </View>)}
        </TeamCard>}
        {confirm !== null && !confirmationCurrent && <Note p={p} error>{t("conflict")}</Note>}
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 10 }}>
          <Action label={confirmationTitle} p={p} primary danger={confirm?.action === "cancel"}
            disabled={locked || !confirmationCurrent || (confirm?.action === "approve" && !canApprove) || (confirm?.action === "update" && !canUpdate)}
            onPress={confirm?.action === "cancel" ? cancel : confirm?.action === "update" ? submitUpdate : submit} />
          <Action label={t("keepEditing")} p={p} onPress={() => setConfirm(null)} />
        </View>
      </Modal.Content>
    </Modal>
  </>;
}
