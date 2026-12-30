import { useEffect, useRef, useState } from "react";
import { Platform, Pressable, Text, View, type ViewStyle } from "react-native";
import { useRpc, useTranslation, useWorkspace, useWorkspaces, type PluginAgentPanelProps, type PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon, Modal, ScrollView } from "@getpaseo/plugin/client/ui";
import { KeyboardScrollView } from "../keyboard";
import { inspectTeamClosure, refreshTeam, sendTeamMessage, teamCommand, teamSessionCommand, type TeamClosureIssue, type TeamOperationResult } from "../../shared/team/operations-rpc";
import { roleStaffing, roleSubwork, teamMemberCounts, type AiSelection, type RoleSubwork, type TeamRecord } from "../../shared/team/model";
import { palette, type Palette } from "../theme";
import { useHoldScreen, useScreenState } from "../screen-stack";
import { Action, Field, Note } from "./controls";
import { ActionMenu, TeamCompactContext } from "./menu";
import { useTeamProviderCatalog } from "./ai-select";
import type { TeamProvider } from "./ai-selection";
import { aiSummaryParts } from "./proposal-logic";
import { RADIUS, SPACE, TOUCH_TARGET, TYPE } from "../tokens";
import { newTeamId } from "./form";
import { findManagementTeam, sessionControlAvailability, teamControlAvailability, teamSessions, teamStartFailed, type TeamSessionEntry } from "./management-logic";
import { openTeamScreen } from "./open-bus";
import { TEAM_SESSION_STATUS, TEAM_WORKTREE_STATUS, teamStatusLabel, isTeamGenerating } from "./status";
import { teamText } from "./strings";
import { completionActivity, teamDisplayState } from "../../shared/team/view";
import { StatusRing } from "../marks";
import { TeamBackgroundWork } from "./background-work";
import { UnconfirmedMessages } from "./unconfirmed-message";
import { useTeamRecords } from "./use-team-records";
import { DETAILS_PANEL_GAP, DETAILS_PANEL_MIN_SCREEN, DETAILS_PANEL_WIDTH, roleSessionEntries, sessionTone, teamGraph } from "./dashboard-logic";
import { SessionAi, SessionStatus, TeamMap, type MapSelection } from "./dashboard";
import { useTeamSubagents } from "./use-team-subagents";

type Navigation = PluginScreenProps["navigation"];
type TeamCommand = "pause" | "resume" | "replace-leader" | "close";
type SessionCommand = "stop" | "archive" | "retry";
type RunAction = (action: () => Promise<TeamOperationResult>, onSaved?: () => void) => Promise<void>;

/** Web only: the details panel stays in view while the team page scrolls, scrolling inside when taller
 * than the window (React Native's types leave these styles out). */
const STICKY_PANEL = { position: "sticky", top: SPACE.lg, maxHeight: `calc(100vh - ${SPACE.lg * 2}px)`, overflowY: "auto" } as unknown as ViewStyle;

const SUBWORK_KEY = { solo: "subworkSolo", app: "subworkApp", team: "subworkTeam" } as const satisfies Record<RoleSubwork, string>;

function Heading({ children, p }: { children: string; p: Palette }) {
  return <Text style={{ color: p.foreground, fontSize: 15, fontWeight: "700", marginBottom: 4 }}>{children}</Text>;
}

function Detail({ label, value, p }: { label: string; value: string; p: Palette }) {
  return <View style={{ gap: 4, paddingVertical: 4 }}>
    <Text style={{ color: p.muted, fontSize: 12 }}>{label}</Text>
    <Text selectable style={{ color: p.foreground, fontSize: 14, lineHeight: 20 }}>{value}</Text>
  </View>;
}

function Disclosure({ label, expanded, onPress, p, children, icon }: {
  label: string; expanded: boolean; onPress(): void; p: Palette; children?: React.ReactNode; icon?: string;
}) {
  const [focused, setFocused] = useState(false);
  return <View style={{ borderTopColor: p.guide, borderTopWidth: 1 }}>
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ expanded }} onPress={onPress}
      onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
      style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 12, minHeight: 44, paddingHorizontal: 8, borderRadius: 8, borderWidth: 1,
        borderColor: focused ? p.running : "transparent", backgroundColor: pressed ? p.pressed : "transparent" })}>
      {icon && <Icon name={icon} size={16} color={p.muted} />}
      <Text style={{ color: p.foreground, fontWeight: "600", fontSize: 13, flex: 1 }}>{label}</Text>
      <Icon name={expanded ? "ChevronUp" : "ChevronDown"} size={16} color={p.muted} />
    </Pressable>
    {expanded && <View style={{ gap: 12, paddingHorizontal: 8, paddingTop: 4, paddingBottom: 16 }}>{children}</View>}
  </View>;
}

/** The profile, model, reasoning and mode by their catalog names; never a stored ID such as
 * bypassPermissions or the "choose the mode again" sentinel. */
function AiSummary({ ai, p, providers }: { ai: AiSelection; p: Palette; providers?: readonly TeamProvider[] }) {
  const { t } = useTranslation(teamText);
  return <Note p={p}>{aiSummaryParts(ai, providers, { providerDefault: t("providerDefault"), modeChoiceRequired: t("modeChoiceRequired") }).join(" · ")}</Note>;
}

function TeamConfigurationSummary({ team, p, providers }: { team: TeamRecord; p: Palette; providers?: readonly TeamProvider[] }) {
  const { t } = useTranslation(teamText);
  return <View style={{ gap: 12 }}>
    <View style={{ gap: 4 }}>
      <Text style={{ color: p.muted, fontSize: 11, fontWeight: "600" }}>{t("leader")}</Text>
      <AiSummary ai={team.composition.leaderAi} p={p} providers={providers} />
      {team.composition.leaderInstructions && <Detail label={t("instructions")} value={team.composition.leaderInstructions} p={p} />}
    </View>
    <View style={{ gap: 12 }}>
      <Text style={{ color: p.muted, fontSize: 11, fontWeight: "600" }}>{t("roles")} ({team.composition.roles.length})</Text>
      {team.composition.roles.map(role => <View key={role.id} style={{ gap: 4, borderTopWidth: 1, borderColor: p.guide, paddingTop: 12 }}>
        <Heading p={p}>{role.name}</Heading>
        <AiSummary ai={role.ai} p={p} providers={providers} />
        {role.instructions && <Detail label={t("instructions")} value={role.instructions} p={p} />}
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 16 }}>
          <Detail label={t("subwork")} value={t(SUBWORK_KEY[roleSubwork(role.permissions)])} p={p} />
          <Detail label={t("canCreateWorktree")} value={t(role.permissions.canCreateWorktree ? "permissionAllowed" : "permissionDenied")} p={p} />
          <Detail label={t("staffing")} value={t(roleStaffing(role) === "single" ? "staffingSingle" : "staffingPool")} p={p} />
        </View>
      </View>)}
      {team.composition.roles.length === 0 && <Note p={p}>{t("noRoles")}</Note>}
    </View>
  </View>;
}

/** Session workspace and branch come from Paseo's actual workspace snapshot, never from the
 * leader's workspace or a logical parent. A retained/deleted owned worktree can supply history. */
function ActualWorkspace({ team, workspaceId, p }: { team: TeamRecord; workspaceId: string | null; p: Palette }) {
  const { t } = useTranslation(teamText);
  const refs = useWorkspaces({ where: (workspace) => workspaceId !== null && workspace.ref.hostId === team.hostId &&
    workspace.id === workspaceId && workspace.projectId === team.projectId });
  const actual = useWorkspace(refs.length === 1 ? refs[0]! : "__atrium-team-no-session-workspace__", (workspace) => ({
    id: workspace.id, hostId: workspace.ref.hostId, projectId: workspace.projectId,
    name: workspace.title || workspace.name, branch: workspace.branch,
  }));
  const verified = !!actual && actual.id === workspaceId && actual.hostId === team.hostId && actual.projectId === team.projectId;
  const history = workspaceId === null ? undefined : team.worktrees.find((tree) =>
    tree.workspaceId === workspaceId && tree.path !== null && ["created", "retained", "deleted"].includes(tree.status));
  if (verified && actual) return <>
    <Detail label={t("workspace")} value={actual.name} p={p} />
    {actual.branch !== null && <Detail label={t("branch")} value={actual.branch} p={p} />}
  </>;
  if (history) return <>
    <Detail label={t("workspace")} value={history.path!} p={p} />
    <Detail label={t("branch")} value={history.branch} p={p} />
    <Note p={p}>{t(TEAM_WORKTREE_STATUS[history.status])}</Note>
  </>;
  return <Detail label={t("workspace")} value={workspaceId === null ? t("workspaceUnassigned") : t("workspaceUnavailable")} p={p} />;
}

function SessionCard({ team, entry, p, navigation, disabled, run, onArchive, onOpenConversation, providers }: {
  team: TeamRecord; entry: TeamSessionEntry; p: Palette; navigation: Navigation; disabled: boolean;
  run: RunAction; onArchive(entry: TeamSessionEntry): void; onOpenConversation?(): void; providers?: readonly TeamProvider[];
}) {
  const { t } = useTranslation(teamText);
  const { session } = entry;
  const commands = sessionControlAvailability(team, entry);
  const send = useRpc(sendTeamMessage);
  const sessionCommand = useRpc(teamSessionCommand);
  const [message, setMessage] = useState("");
  useHoldScreen(message !== "");
  const messageId = useRef(newTeamId());
  const [expanded, setExpanded] = useScreenState(`session:${session.id}`, false);
  const sendMessage = () => {
    if (disabled || !commands.send || !message.trim()) return;
    void run(() => send({ hostId: team.hostId, id: team.id, sessionId: session.id, messageId: messageId.current, message: message.trim() }),
      () => { setMessage(""); messageId.current = newTeamId(); });
  };
  const command = (action: SessionCommand) => {
    if (disabled || (action === "stop" ? !commands.stop : !commands.retry)) return;
    void run(() => sessionCommand({ hostId: team.hostId, id: team.id, expectedRevision: team.revision, sessionId: session.id, command: action }));
  };
  // Its title is the details panel's or sheet's own title.
  return <View style={{ gap: 16 }}>
    <View style={{ gap: 8 }}>
      <SessionStatus status={session.status} p={p} />
      <SessionAi team={team} session={session} p={p} providers={providers} />
    </View>
    {entry.kind === "member" && <Detail label={t("task")} value={entry.session.task} p={p} />}
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
      {commands.open && navigation && <Action label={t("openConversation")} p={p} primary onPress={() => {
        if (session.agentId) { onOpenConversation?.(); navigation.openAgent({ agentId: session.agentId, serverId: team.hostId }); }
      }} />}
      {commands.retry && <Action label={t("retrySession")} p={p} primary={!commands.open} disabled={disabled} onPress={() => command("retry")} />}
    </View>
    {commands.send && <View style={{ gap: 8 }}>
      <Field label={t("sessionMessage")} p={p} value={message} onChange={(next) => {
        setMessage(next); messageId.current = newTeamId();
      }} multiline disabled={disabled} />
      <Action label={t("sendMessage")} p={p} compact disabled={disabled || !message.trim()} onPress={sendMessage} />
    </View>}
    <Disclosure label={t("directoryDetails")} p={p} expanded={expanded} onPress={() => setExpanded(value => !value)} icon="Info">
      {expanded && <>
        <ActualWorkspace team={team} workspaceId={session.workspaceId} p={p} />
        <Detail label={t("sessionId")} value={session.id} p={p} />
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {commands.stop && <Action label={t("stopSession")} p={p} compact disabled={disabled} onPress={() => command("stop")} />}
          {commands.archive && <Action label={t(commands.cancelQueued ? "cancelQueued" : "archiveSession")} p={p} compact disabled={disabled} danger onPress={() => onArchive(entry)} />}
        </View>
      </>}
    </Disclosure>
  </View>;
}

type Confirmation = {
  revision: number;
  command: "replace-leader" | "close";
  completion: boolean;
} | {
  revision: number;
  command: "archive";
  sessionId: string;
  agentId: string | null;
  queued: boolean;
};

const closureIssueText = {
  pending: "closingPending", ownership: "closingOwnership", descendants: "closingDescendants",
  lookup: "closingLookup", worktree: "closingWorktree",
} as const;

function TeamClosureProgress({ team, p, disabled, onRecord }: {
  team: TeamRecord; p: Palette; disabled: boolean; onRecord(team: TeamRecord): void;
}) {
  const { t } = useTranslation(teamText);
  const inspect = useRpc(inspectTeamClosure);
  const refresh = useRpc(refreshTeam);
  const current = useRef({ team, onRecord, inspect, refresh });
  current.current = { team, onRecord, inspect, refresh };
  const attempts = useRef(0);
  const [issues, setIssues] = useState<TeamClosureIssue[]>([]);
  const [retrying, setRetrying] = useState(false);
  const scope = { hostId: team.hostId, id: team.id };
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    setRetrying(false);
    setIssues([]);
    if (disabled) return;
    const stillCurrent = () => !cancelled && current.current.team.hostId === scope.hostId &&
      current.current.team.id === scope.id && current.current.team.status === "closing";
    async function check() {
      let next: TeamClosureIssue[];
      try {
        const result = await current.current.inspect(scope);
        if (!stillCurrent()) return;
        if (result.status !== "ready" || result.hostId !== scope.hostId || result.id !== scope.id) next = [{ reason: "lookup" }];
        else if (result.revision < current.current.team.revision) return;
        else next = result.issues;
      } catch {
        if (!stillCurrent()) return;
        next = [{ reason: "lookup" }];
      }
      setIssues(next);
      // Only a bounded number of transient retries per mounted closing team.
      // Permanent blockers remain visible and can be retried manually.
      if (attempts.current >= 3 || next.some(issue => ["ownership", "descendants", "worktree"].includes(issue.reason))) return;
      timer = setTimeout(async () => {
        if (!stillCurrent()) return;
        attempts.current++;
        setRetrying(true);
        try {
          const result = await current.current.refresh(scope);
          if (!stillCurrent()) return;
          if ((result.status === "saved" || result.status === "conflict") &&
              result.team.hostId === scope.hostId && result.team.id === scope.id &&
              result.team.projectId === current.current.team.projectId && result.team.workspaceId === current.current.team.workspaceId &&
              result.team.revision >= current.current.team.revision) {
            current.current.onRecord(result.team);
            if (result.team.status !== "closing") return;
          }
        } catch { /* The next diagnostic read reports the failed lookup. */ }
        finally { if (stillCurrent()) setRetrying(false); }
        if (stillCurrent()) await check();
      }, [2000, 5000, 15000][attempts.current]);
    }
    void check();
    return () => { cancelled = true; if (timer !== undefined) clearTimeout(timer); };
  }, [team.hostId, team.id, team.revision, disabled]);

  const entries = teamSessions(team);
  const done = entries.filter(({ session }) => ["archived", "removed", "cancelled"].includes(session.status)).length;
  return <>
    <Note p={p}>{t("closingProgress", { done, total: entries.length })}</Note>
    {retrying && <Note p={p}>{t("closingRetrying")}</Note>}
    {issues.map((issue, index) => {
      const entry = entries.find(({ session }) => session.id === issue.sessionId);
      const name = entry?.session.launchTitle ?? entry?.session.id ??
        team.worktrees.find(worktree => worktree.id === issue.worktreeId)?.branch;
      return <Note key={index} p={p} error>{(name ? name + ": " : "") + t(closureIssueText[issue.reason])}</Note>;
    })}
    <Note p={p}>{t("closingHint")}</Note>
  </>;
}

export function TeamManagementView({ team, p, navigation, disabled = false, onRecord, onBusy, showConfiguration = true, onEdit, onRevealDetails }: {
  team: TeamRecord; p: Palette; navigation: Navigation; disabled?: boolean;
  onRecord(team: TeamRecord): void; onBusy?(busy: boolean): void; showConfiguration?: boolean; onEdit?(): void;
  /** On wide screens, asks the page to bring the map row (y in this view) into view. */
  onRevealDetails?(y: number): void;
}) {
  const { t } = useTranslation(teamText);
  const command = useRpc(teamCommand);
  const sessionCommand = useRpc(teamSessionCommand);
  const refresh = useRpc(refreshTeam);
  // Display names for profiles, models, reasoning and modes in the session details.
  const providers = useTeamProviderCatalog(team.hostId)?.providers;
  const busyRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useScreenState<"operationFailed" | "conflict" | "teamMissing" | null>("manage:error", null);
  const [confirm, setConfirm] = useState<Confirmation | null>(null);
  const [configurationExpanded, setConfigurationExpanded] = useScreenState("manage:configuration", false);
  const [limitsExpanded, setLimitsExpanded] = useScreenState("manage:limits", false);
  const [goalExpanded, setGoalExpanded] = useScreenState("manage:goal", false);
  const [width, setWidth] = useState(0);
  const [selection, setSelection] = useScreenState<MapSelection | null>("manage:selection", null);
  const [worktreesExpanded, setWorktreesExpanded] = useScreenState("manage:worktrees", false);
  const [historyExpanded, setHistoryExpanded] = useScreenState("manage:history", false);
  const locked = disabled || busy;
  const controls = teamControlAvailability(team);
  const counts = teamMemberCounts(team);
  const sessions = teamSessions(team);
  const map = teamGraph(team);
  const teamSubagents = useTeamSubagents(team);
  const selectedSession = selection?.kind === "session" ? sessions.find(entry => entry.session.id === selection.id) : undefined;
  // An unassigned role, or the role of a role group card on the map.
  const selectedRole = selection?.kind === "role" ? team.composition.roles.find(role => role.id === selection.id) : undefined;
  const selectedRoleWaiting = !!selectedRole && map.waiting.some(role => role.id === selectedRole.id);
  useEffect(() => { if (selection && !selectedSession && !selectedRole) setSelection(null); }, [selection, selectedSession, selectedRole]);
  const completion = team.status === "completion-pending";
  const finishing = completionActivity(team);
  const summary = (["running", "blocked", "queued", "creating", "failed", "creation-failed", "missing", "idle"] as const).map(status => ({
    status, count: map.statusEntries.filter(({ session }) => session.status === status).length,
  }));
  // One status line instead of number cards (standards §11.6): only the states that have sessions.
  const stateSummary = summary.filter(({ count }) => count > 0);
  const wide = width >= DETAILS_PANEL_MIN_SCREEN;
  // Narrow screens show the details in a sheet, which may not carry this screen's context to the
  // message field in it: hold for the sheet itself.
  useHoldScreen(busy || confirm !== null || (selection !== null && !wide));
  useEffect(() => { onBusy?.(busy); return () => { onBusy?.(false); }; }, [busy, onBusy]);

  const run: RunAction = async (action, onSaved) => {
    if (disabled || busyRef.current) return;
    busyRef.current = true;
    setBusy(true); setError(null);
    try {
      const result = await action();
      if ((result.status === "saved" || result.status === "conflict") &&
          result.team.hostId === team.hostId && result.team.id === team.id &&
          result.team.projectId === team.projectId && result.team.workspaceId === team.workspaceId) {
        onRecord(result.team);
        if (result.status === "saved") onSaved?.();
        else setError("conflict");
      } else if (result.status === "not-found") setError("teamMissing");
      else setError("operationFailed");
    } catch {
      setError("operationFailed");
    } finally {
      busyRef.current = false; setBusy(false);
    }
  };
  const execute = (action: TeamCommand) => {
    if (locked) return;
    if (action === "pause" ? !controls.pause : action === "resume" ? !controls.resume :
        action === "replace-leader" ? !controls.replace : !controls.close) return;
    void run(() => command({ hostId: team.hostId, id: team.id, expectedRevision: team.revision, command: action }));
  };
  const sessionForConfirmation = confirm?.command === "archive"
    ? sessions.find((entry) => entry.session.id === confirm.sessionId && entry.session.agentId === confirm.agentId) : undefined;
  const confirmationCurrent = confirm !== null && confirm.revision === team.revision &&
    (confirm.command === "archive"
      ? !!sessionForConfirmation && sessionControlAvailability(team, sessionForConfirmation).archive
      : confirm.command === "close" ? controls.close && confirm.completion === completion : controls.replace);
  const confirmationLabel = confirm?.command === "archive" ? t(confirm.queued ? "cancelQueued" : "archiveSession")
    : confirm?.command === "replace-leader" ? t("replaceLeader") : t(confirm?.completion ? "confirmCompletion" : "abortTeam");
  const closingTargets = sessions.filter(({ session }) => !["archived", "removed", "cancelled"].includes(session.status));
  const closingAgentCount = closingTargets.filter(({ session }) => !!session.agentId).length;
  const closingRunning = closingTargets.filter(({ session }) => ["running", "blocked", "creating"].includes(session.status)).length;
  const confirmationHint = confirm?.command === "archive" ? t(confirm.queued ? "cancelQueuedHint" : "archiveSessionHint")
    : confirm?.command === "replace-leader" ? t("replaceLeaderHint") : t(confirm?.completion ? "confirmCompletionHint" : "abortTeamHint");
  const finishConfirmation = () => {
    if (!confirm || locked || !confirmationCurrent) return;
    setConfirm(null);
    if (confirm.command === "archive") {
      void run(() => sessionCommand({ hostId: team.hostId, id: team.id, expectedRevision: confirm.revision, sessionId: confirm.sessionId, command: "archive" }));
    } else execute(confirm.command);
  };
  const quota = (count: number, limit: number | null) => `${count} / ${limit === null ? t("unlimited") : limit}`;
  const close = () => {
    if (team.status === "closing") execute("close");
    else setConfirm({ command: "close", revision: team.revision, completion });
  };
  const select = (next: MapSelection) => setSelection(next);
  const openLeader = team.leader && sessionControlAvailability(team, { kind: "leader", session: team.leader }).open && navigation;
  /** The filled button next to the lead's chat, when there is one: sign-off, retry closing, resume. */
  const startFailed = teamStartFailed(team);
  const retryStart = () => {
    if (locked || !startFailed || !team.leader) return;
    void run(() => sessionCommand({ hostId: team.hostId, id: team.id, expectedRevision: team.revision, sessionId: team.leader!.id, command: "retry" }));
  };
  const mainAction = !!(controls.close && (completion || team.status === "closing")) || !!controls.resume || startFailed;
  const longGoal = team.composition.goal.length > 100 || team.composition.goal.includes("\n");
  const titleColor = startFailed ? p.danger : finishing === "running" ? p.running : finishing === "blocked" || teamDisplayState(team) === "unconfirmed" ? p.warning : team.status === "active" || completion ? p.success :
    team.status === "paused" ? p.warning : team.status === "starting" || team.status === "closing" || isTeamGenerating(team) ? p.running : p.muted;
  const inspecting = confirm === null && (selectedSession !== undefined || selectedRole !== undefined);
  const sessionTitle = (entry: TeamSessionEntry) => entry.kind === "member"
    ? team.composition.roles.find(({ id }) => id === entry.session.roleId)?.name ?? t("role")
    : t(entry.kind === "leader" ? "leader" : entry.kind === "planner" ? "planner" : "previousLeader");
  // The panel or sheet is titled with what it shows: the role, or the lead and so on.
  const inspectorTitle = selectedSession ? sessionTitle(selectedSession) : selectedRole ? selectedRole.name : t("directoryDetails");
  // A session opened from its role's details goes back there.
  const backRole = selectedSession && selection?.kind === "session" && selection.via
    ? team.composition.roles.find(role => role.id === selection.via) : undefined;
  const roleEntries = selectedRole ? roleSessionEntries(team, selectedRole.id) : [];
  // Esc closes the details panel on the web.
  useEffect(() => {
    if (Platform.OS !== "web" || !wide || !inspecting) return;
    const doc = (globalThis as { document?: { addEventListener(type: string, listener: (event: { key?: string }) => void): void;
      removeEventListener(type: string, listener: (event: { key?: string }) => void): void } }).document;
    if (!doc) return;
    const key = (event: { key?: string }) => { if (event.key === "Escape") setSelection(null); };
    doc.addEventListener("keydown", key);
    return () => doc.removeEventListener("keydown", key);
  }, [wide, inspecting]);
  // Native has no sticky inspector. On web, history sits below the sticky inspector's row.
  const detailsTop = useRef(0);
  const selectionKey = inspecting && selection ? selection.kind + ":" + selection.id : null;
  const inspectingHistory = selectedSession !== undefined && map.history.some(({ session }) => session.id === selectedSession.session.id);
  useEffect(() => {
    if (!wide || !selectionKey || (Platform.OS === "web" && !inspectingHistory)) return;
    onRevealDetails?.(detailsTop.current);
  }, [wide, selectionKey, inspectingHistory]);
  const inspector = <>
    {error && <Note p={p} error>{t(error)}</Note>}
    {busy && <Note p={p}>{t("operationPending")}</Note>}
    {backRole && <Pressable testID="team-details-back-to-role" accessibilityRole="button" accessibilityLabel={t("backToRole", { role: backRole.name })}
      onPress={() => setSelection({ kind: "role", id: backRole.id })}
      style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: SPACE.xs, alignSelf: "flex-start", minHeight: TOUCH_TARGET,
        marginVertical: -SPACE.sm, paddingRight: SPACE.sm, borderRadius: RADIUS.md, backgroundColor: pressed ? p.pressed : "transparent" })}>
      <Icon name="ChevronLeft" size={16} color={p.muted} />
      <Text numberOfLines={1} style={{ color: p.muted, ...TYPE.control }}>{backRole.name}</Text>
    </Pressable>}
    {selectedSession && <SessionCard key={selectedSession.session.id} team={team} entry={selectedSession} p={p} navigation={navigation} providers={providers}
      disabled={locked} run={run} onOpenConversation={() => setSelection(null)} onArchive={(entry) => {
        if (!locked && sessionControlAvailability(team, entry).archive) {
          setSelection(null);
          setConfirm({ command: "archive", revision: team.revision, sessionId: entry.session.id,
            agentId: entry.session.agentId, queued: entry.session.status === "queued" });
        }
      }} />}
    {selectedRole && <>
      {selectedRoleWaiting && <Note p={p}>{t("waitingRole")}</Note>}
      {/* The role's sessions, each opening its own details here (with a way back). */}
      {roleEntries.length > 0 && <View testID="team-role-sessions" style={{ gap: SPACE.xs }}>
        <Text accessibilityRole="header" style={{ color: p.muted, ...TYPE.meta, fontWeight: "600" }}>{t("roleSessionList")}</Text>
        {roleEntries.map(entry => <Pressable key={entry.session.id} accessibilityRole="button"
          accessibilityLabel={[entry.kind === "member" ? entry.session.task : "", t(TEAM_SESSION_STATUS[entry.session.status])].filter(Boolean).join(" · ")}
          onPress={() => setSelection({ kind: "session", id: entry.session.id, via: selectedRole.id })}
          style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: SPACE.sm, minHeight: TOUCH_TARGET, paddingHorizontal: SPACE.sm,
            borderRadius: RADIUS.md, backgroundColor: pressed ? p.pressed : p.hover })}>
          <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: sessionTone(entry.session.status, p) }} />
          <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: p.foreground, ...TYPE.body }}>{entry.kind === "member" ? entry.session.task : sessionTitle(entry)}</Text>
          <Text numberOfLines={1} style={{ flexShrink: 0, color: p.muted, ...TYPE.meta }}>{t(TEAM_SESSION_STATUS[entry.session.status])}</Text>
          <Icon name="ChevronRight" size={14} color={p.muted} />
        </Pressable>)}
      </View>}
      <AiSummary ai={selectedRole.ai} p={p} providers={providers} />
      <Detail label={t("instructions")} value={selectedRole.instructions} p={p} />
      <Detail label={t("subwork")} value={t(SUBWORK_KEY[roleSubwork(selectedRole.permissions)])} p={p} />
      <Detail label={t("canCreateWorktree")} value={t(selectedRole.permissions.canCreateWorktree ? "permissionAllowed" : "permissionDenied")} p={p} />
      <Detail label={t("staffing")} value={t(roleStaffing(selectedRole) === "single" ? "staffingSingle" : "staffingPool")} p={p} />
    </>}
  </>;
  return <View onLayout={event => { const next = Math.floor(event.nativeEvent.layout.width); if (next > 0 && next !== width) setWidth(next); }} style={{ gap: SPACE.xl }}>
    <View style={{ gap: SPACE.sm }}>
      <Text selectable accessibilityRole="header" style={{ color: p.foreground, ...(wide ? TYPE.display : TYPE.title) }}>{team.composition.name}</Text>
      {/* One line: the team's state, then how many sessions are in each state (no zero counts). */}
      <View accessible accessibilityLabel={[t("executionState"), t(teamStatusLabel(team)), ...stateSummary.map(({ status, count }) => t(TEAM_SESSION_STATUS[status]) + " " + count)].join(" · ")}
        style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: SPACE.sm, rowGap: SPACE.xxs }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          {finishing === "running" ? <StatusRing color={p.running} /> : <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: titleColor }} />}
          <Text style={{ color: p.foreground, ...TYPE.meta, fontWeight: "600" }}>{t(teamStatusLabel(team))}</Text>
        </View>
        {stateSummary.map(({ status, count }) => <Text key={status} style={{ color: status === "running" ? p.running : count && sessionTone(status, p) !== p.muted ? sessionTone(status, p) : p.muted, ...TYPE.meta }}>
          {"· " + t(TEAM_SESSION_STATUS[status]) + " " + count}
        </Text>)}
      </View>
      <Text selectable numberOfLines={longGoal && !goalExpanded ? 2 : undefined} style={{ color: p.muted, ...TYPE.body }}>{team.composition.goal}</Text>
      {longGoal && <View style={{ alignSelf: "flex-start" }}><Action label={t(goalExpanded ? "directoryHideDetails" : "teamGoalDetails")} p={p} compact quiet onPress={() => setGoalExpanded(value => !value)} /></View>}
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: SPACE.sm, marginTop: SPACE.xs }}>
        {controls.close && completion ? <Action label={t("confirmCompletion")} p={p} primary disabled={locked} onPress={close} />
          : controls.close && team.status === "closing" ? <Action label={t("retryClosing")} p={p} primary disabled={locked} onPress={close} />
          : controls.resume ? <Action label={t("resumeTeam")} p={p} primary disabled={locked} onPress={() => execute("resume")} />
          : startFailed ? <Action label={t("retry")} p={p} primary disabled={locked} onPress={retryStart} />
          : null}
        {/* The lead's chat stays one press away whatever the main action is (a finished team's
            report, a paused team): primary only when there is nothing else to do. */}
        {openLeader ? <Action label={t("openLeaderConversation")} p={p} primary={!mainAction}
          onPress={() => {
            if (team.leader?.agentId) navigation.openAgent({ agentId: team.leader.agentId, serverId: team.hostId });
          }} /> : null}
        {/* Every other team action, the dangerous one last (standards §3). */}
        <ActionMenu p={p} label={t("teamActions")} testID="team-actions-menu" items={[
          { label: t("refreshTeam"), icon: "RefreshCw", disabled: locked, onPress: () => void run(() => refresh({ hostId: team.hostId, id: team.id })) },
          showConfiguration && controls.edit && onEdit && { label: t("editConfiguration"), icon: "Settings2", disabled: locked, onPress: onEdit },
          controls.pause && { label: t(team.status === "paused" ? "retryPause" : "pauseTeam"), icon: "Pause", disabled: locked, onPress: () => execute("pause") },
          controls.replace && { label: t("replaceLeader"), icon: "UserRoundCog", disabled: locked, onPress: () => setConfirm({ command: "replace-leader", revision: team.revision, completion: false }) },
          controls.close && !completion && team.status !== "closing" && { label: t("abortTeam"), icon: "OctagonX", danger: true, disabled: locked, onPress: close },
        ]} />
      </View>
      {error && !inspecting && <Note p={p} error>{t(error)}</Note>}
      {busy && !inspecting && <Note p={p}>{t("operationPending")}</Note>}
      {team.status === "paused" && <Note p={p}>{t("pausedHint")}</Note>}
      {/* A failed start says what happened and both ways out, right where the team stalled. */}
      {startFailed && !busy && <View testID="team-start-failed" style={{ gap: SPACE.sm }}>
        <Note p={p} error>{t("startFailedHint")}</Note>
        {controls.close && <View style={{ alignSelf: "flex-start" }}><Action label={t("endFailedTeam")} p={p} disabled={locked} onPress={close} /></View>}
      </View>}
      {team.status === "closing" && <View style={{ backgroundColor: p.hover, borderColor: p.guide, borderWidth: 1, borderRadius: RADIUS.lg, padding: SPACE.md, gap: 8 }}>
        <TeamClosureProgress key={team.hostId + ":" + team.id} team={team} p={p} disabled={locked} onRecord={onRecord} />
      </View>}
      <UnconfirmedMessages team={team} p={p} navigation={navigation} disabled={locked} run={run} />
      {finishing && <Note p={p}>{t(finishing === "unconfirmed" ? "completionUnconfirmed" : "completionStillWorking")}</Note>}
      {team.completionReport !== null && <View style={{ marginTop: SPACE.sm, borderLeftWidth: 3, borderColor: p.success, backgroundColor: p.hover, borderRadius: RADIUS.lg, padding: SPACE.md }}>
        <Detail label={t("completionReport")} value={team.completionReport} p={p} />
      </View>}
    </View>
    {teamSubagents.feed}
    {/* The inspector shares the map's heading row. The sections below span both columns. */}
    <View onLayout={event => { detailsTop.current = event.nativeEvent.layout.y; }}
      style={{ flexDirection: wide && inspecting ? "row" : "column", alignItems: wide && inspecting ? "flex-start" : "stretch", gap: DETAILS_PANEL_GAP }}>
      <View style={{ flex: wide && inspecting ? 1 : undefined, minWidth: 0 }}>
        <TeamMap team={team} model={map} p={p} onSelect={select} selected={inspecting ? selection : null}
          modeReserve={wide && !inspecting ? DETAILS_PANEL_WIDTH + DETAILS_PANEL_GAP : 0} subagents={teamSubagents.subagents} />
      </View>
      {/* Wide screens keep the map in view and show the selected session beside it. */}
      {wide && inspecting && <View testID="team-session-inspector" style={[{ width: DETAILS_PANEL_WIDTH, flexShrink: 0, gap: SPACE.md, padding: SPACE.lg, borderRadius: RADIUS.lg, borderWidth: 1, borderColor: p.guide, backgroundColor: p.background },
        Platform.OS === "web" ? STICKY_PANEL : null]}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm }}>
          <Text accessibilityRole="header" numberOfLines={1} style={{ flex: 1, minWidth: 0, color: p.foreground, ...TYPE.heading }}>{inspectorTitle}</Text>
          <Pressable accessibilityRole="button" accessibilityLabel={t("closeDetails")} onPress={() => setSelection(null)}
            style={({ pressed }) => ({ width: TOUCH_TARGET, height: TOUCH_TARGET, margin: -SPACE.md, alignItems: "center", justifyContent: "center", borderRadius: RADIUS.md, backgroundColor: pressed ? p.pressed : "transparent" })}>
            <Icon name="X" size={16} color={p.muted} />
          </Pressable>
        </View>
        {inspector}
      </View>}
    </View>
    <TeamBackgroundWork team={team} p={p} disabled={locked} />
    <View>
      {map.history.length > 0 && <Disclosure label={t("sessionHistory") + " (" + map.history.length + ")"} icon="History" p={p}
        expanded={historyExpanded} onPress={() => setHistoryExpanded(value => !value)}>
        {historyExpanded && map.history.map(entry => <Pressable key={entry.session.id} accessibilityRole="button"
          accessibilityLabel={(entry.session.launchTitle ?? sessionTitle(entry)) + " · " + t(TEAM_SESSION_STATUS[entry.session.status])}
          onPress={() => select({ kind: "session", id: entry.session.id })}
          style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 12, padding: 8, minHeight: 44,
            borderRadius: 8, backgroundColor: pressed ? p.pressed : p.hover })}>
          <View style={{ flex: 1, gap: 4 }}>
            <Text style={{ color: p.foreground, fontWeight: "600", fontSize: 13 }}>{entry.session.launchTitle ?? sessionTitle(entry)}</Text>
            <SessionStatus status={entry.session.status} p={p} />
          </View>
          <Icon name="ChevronRight" color={p.muted} size={16} />
        </Pressable>)}
      </Disclosure>}
      {team.worktrees.length > 0 && <Disclosure label={t("worktrees") + " (" + team.worktrees.length + ")"} icon="GitBranch" p={p}
        expanded={worktreesExpanded} onPress={() => setWorktreesExpanded(value => !value)}>
        {worktreesExpanded && (team.worktrees.length === 0 ? <Note p={p}>{t("noWorktrees")}</Note>
          : team.worktrees.map(tree => <View key={tree.id} style={{ gap: 4, borderRadius: 12, backgroundColor: p.hover, padding: 12 }}>
            <Heading p={p}>{tree.branch}</Heading>
            <Note p={p}>{t(TEAM_WORKTREE_STATUS[tree.status])}</Note>
            <Detail label={t("baseRef")} value={tree.baseRef} p={p} />
            {tree.path !== null && <Detail label={t("workspace")} value={tree.path} p={p} />}
          </View>))}
      </Disclosure>}
      <Disclosure label={t("limits")} icon="Gauge" p={p} expanded={limitsExpanded} onPress={() => setLimitsExpanded(value => !value)}>
        {limitsExpanded && <>
          <Detail label={t("maxConcurrent")} value={quota(counts.concurrent, team.composition.limits.concurrentMembers)} p={p} />
          <Detail label={t("maxTotal")} value={quota(counts.total, team.composition.limits.totalMembers)} p={p} />
          <Detail label={t("maxDepth")} value={team.composition.limits.delegationDepth === null ? t("unlimited") : String(team.composition.limits.delegationDepth)} p={p} />
        </>}
      </Disclosure>
      {showConfiguration && <Disclosure label={t("teamConfiguration")} icon="Settings" p={p}
        expanded={configurationExpanded} onPress={() => setConfigurationExpanded(value => !value)}>
        {configurationExpanded && <TeamConfigurationSummary team={team} p={p} providers={providers} />}
      </Disclosure>}
    </View>
    <Modal title={inspectorTitle} open={!wide && inspecting} onOpenChange={open => { if (!open) setSelection(null); }}>
      <Modal.Content>
        {inspector}
      </Modal.Content>
    </Modal>
    <Modal title={confirmationLabel} open={confirm !== null} onOpenChange={(open) => { if (!open) setConfirm(null); }}>
      <Modal.Content>
        <Note p={p}>{confirmationHint}</Note>
        {confirm?.command === "close" && <>
          <Note p={p}>{t("archiveTeamHint", { n: String(closingAgentCount) })}</Note>
          <Note p={p} error={closingRunning > 0}>{t("closeInterruptHint", { n: String(closingRunning) })}</Note>
          <ScrollView style={{ maxHeight: 180 }}>
            {closingTargets.map(({ session, kind }) => <Note p={p} key={session.id}>{(session.launchTitle ?? (kind === "member" ? team.composition.roles.find(role => role.id === ("roleId" in session ? session.roleId : ""))?.name : undefined) ?? session.id) + " · " + t(TEAM_SESSION_STATUS[session.status])}</Note>)}
          </ScrollView>
        </>}
        {confirm?.command === "archive" && sessionForConfirmation && <Note p={p}>{(sessionForConfirmation.session.launchTitle ?? sessionForConfirmation.session.id) + " · " + t(TEAM_SESSION_STATUS[sessionForConfirmation.session.status])}</Note>}
        {confirm !== null && !confirmationCurrent && <Note p={p} error>{t("conflict")}</Note>}
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 8 }}>
          <Action label={confirmationLabel} p={p} primary disabled={locked || !confirmationCurrent} danger={confirm?.command !== "replace-leader"} onPress={finishConfirmation} />
          <Action label={t("cancel")} p={p} onPress={() => setConfirm(null)} />
        </View>
      </Modal.Content>
    </Modal>
  </View>;
}

export function TeamManagementPanel(props: PluginAgentPanelProps) {
  // Re-key the body if host/workspace/agent changes so local message drafts and confirmations
  // cannot cross identities, even if the host keeps the same mounted panel component.
  return <TeamCompactContext.Provider value={!!props.layout?.compact}>
    <TeamPanelBody key={JSON.stringify([props.host.id, props.workspaceId, props.params.agentId])} props={props} />
  </TeamCompactContext.Provider>;
}

function TeamPanelBody({ props }: { props: PluginAgentPanelProps }) {
  const { t } = useTranslation(teamText);
  const p = palette(props.theme.colors);
  const hostId = props.host.id;
  const records = useTeamRecords(hostId);
  const team = findManagementTeam(records.records, hostId, props.workspaceId, props.params.agentId);
  return <KeyboardScrollView style={{ flex: 1, backgroundColor: p.background }} contentContainerStyle={{ gap: 16, padding: 16, maxWidth: 980, width: "100%", alignSelf: "center" }}>
    {records.status === "loading" && <Note p={p}>{t("loadingTeams")}</Note>}
    {records.status === "error" && <>
      <Note p={p} error>{t("teamsLoadFailed")}</Note>
      <Action label={t("refreshTeams")} p={p} onPress={() => void records.refresh()} />
    </>}
    {records.status === "ready" && !team && <Note p={p}>{t("noTeamForSession")}</Note>}
    {records.stream === "error" || records.stream === "closed" ? <Note p={p}>{t("updatesUnavailable")}</Note> : null}
    {team && <TeamManagementView key={team.id} team={team} p={p} navigation={props.navigation}
      disabled={records.status !== "ready"} onRecord={records.applyRecord}
      onEdit={() => openTeamScreen(hostId, team.projectId, team.workspaceId, team.id, "configuration")} />}
  </KeyboardScrollView>;
}
