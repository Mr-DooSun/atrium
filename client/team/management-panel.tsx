import { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { useRpc, useTranslation, useWorkspace, useWorkspaces, type PluginAgentPanelProps, type PluginScreenProps } from "@getpaseo/plugin/client";
import { Modal, ScrollView } from "@getpaseo/plugin/client/ui";
import { inspectTeamClosure, refreshTeam, sendTeamMessage, teamCommand, teamSessionCommand, type TeamClosureIssue, type TeamOperationResult } from "../../shared/team/operations-rpc";
import { teamMemberCounts, type AiSelection, type TeamRecord } from "../../shared/team/model";
import { palette, type Palette } from "../theme";
import { Action, Field, Note, TeamCard, TeamSection } from "./controls";
import { newTeamId } from "./form";
import { findManagementTeam, sessionControlAvailability, teamControlAvailability, teamSessions, type TeamSessionEntry } from "./management-logic";
import { openTeamScreen } from "./open-bus";
import { TEAM_SESSION_STATUS, TEAM_WORKTREE_STATUS, teamStatusLabel } from "./status";
import { teamText } from "./strings";
import { useTeamRecords } from "./use-team-records";

type Navigation = PluginScreenProps["navigation"];
type TeamCommand = "pause" | "resume" | "replace-leader" | "close";
type SessionCommand = "stop" | "archive" | "retry";
type RunAction = (action: () => Promise<TeamOperationResult>, onSaved?: () => void) => Promise<void>;

function Heading({ children, p }: { children: string; p: Palette }) {
  return <Text style={{ color: p.foreground, fontSize: 15, fontWeight: "700", marginBottom: 4 }}>{children}</Text>;
}

function Detail({ label, value, p }: { label: string; value: string; p: Palette }) {
  return <View style={{ gap: 3, paddingVertical: 4 }}>
    <Text style={{ color: p.muted, fontSize: 12 }}>{label}</Text>
    <Text selectable style={{ color: p.foreground, fontSize: 14, lineHeight: 20 }}>{value}</Text>
  </View>;
}

function Metric({ label, value, p }: { label: string; value: string; p: Palette }) {
  return <View style={{ flexBasis: 140, flexGrow: 1, minWidth: 0, borderRadius: 8, backgroundColor: p.background, padding: 12, gap: 4 }}>
    <Text style={{ color: p.muted, fontSize: 12, lineHeight: 18 }}>{label}</Text>
    <Text style={{ color: p.foreground, fontSize: 19, fontWeight: "600", lineHeight: 26 }}>{value}</Text>
  </View>;
}

function AiSummary({ ai, p }: { ai: AiSelection; p: Palette }) {
  const { t } = useTranslation(teamText);
  return <Note p={p}>{[ai.providerId, ai.modelId ?? t("providerDefault"), ai.thinkingOptionId, ai.modeId].filter((value) => value !== null).join(" · ")}</Note>;
}

function TeamConfigurationSummary({ team, p }: { team: TeamRecord; p: Palette }) {
  const { t } = useTranslation(teamText);
  return <>
    <TeamSection p={p} title={t("leader")}>
      <TeamCard p={p}><AiSummary ai={team.composition.leaderAi} p={p} />
        {team.composition.leaderInstructions && <Detail label={t("instructions")} value={team.composition.leaderInstructions} p={p} />}
      </TeamCard>
    </TeamSection>
    <TeamSection p={p} title={t("roles")}>
      {team.composition.roles.map((role) => <TeamCard p={p} key={role.id}>
        <Heading p={p}>{role.name}</Heading>
        <AiSummary ai={role.ai} p={p} />
        {role.instructions && <Detail label={t("instructions")} value={role.instructions} p={p} />}
        <Detail label={t("canDelegate")} value={t(role.permissions.canDelegate ? "permissionAllowed" : "permissionDenied")} p={p} />
        <Detail label={t("canCreateWorktree")} value={t(role.permissions.canCreateWorktree ? "permissionAllowed" : "permissionDenied")} p={p} />
      </TeamCard>)}
      {team.composition.roles.length === 0 && <Note p={p}>{t("noRoles")}</Note>}
    </TeamSection>
  </>;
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

function SessionCard({ team, entry, p, navigation, disabled, run, onArchive }: {
  team: TeamRecord; entry: TeamSessionEntry; p: Palette; navigation: Navigation; disabled: boolean;
  run: RunAction; onArchive(entry: TeamSessionEntry): void;
}) {
  const { t } = useTranslation(teamText);
  const { kind, session } = entry;
  const commands = sessionControlAvailability(team, entry);
  const send = useRpc(sendTeamMessage);
  const sessionCommand = useRpc(teamSessionCommand);
  const [message, setMessage] = useState("");
  const messageId = useRef(newTeamId());
  const [expanded, setExpanded] = useState(false);
  const title = entry.kind === "member" ? team.composition.roles.find(({ id }) => id === entry.session.roleId)?.name ?? t("role") :
    t(kind === "leader" ? "leader" : kind === "planner" ? "planner" : "previousLeader");
  const sendMessage = () => {
    if (disabled || !commands.send || !message.trim()) return;
    void run(() => send({ hostId: team.hostId, id: team.id, sessionId: session.id, messageId: messageId.current, message: message.trim() }),
      () => { setMessage(""); messageId.current = newTeamId(); });
  };
  const command = (action: SessionCommand) => {
    if (disabled || (action === "stop" ? !commands.stop : !commands.retry)) return;
    void run(() => sessionCommand({ hostId: team.hostId, id: team.id, expectedRevision: team.revision, sessionId: session.id, command: action }));
  };
  const statusColor = ["failed", "creation-failed", "missing"].includes(session.status) ? p.danger
    : session.status === "blocked" ? p.warning : ["running", "creating"].includes(session.status) ? p.running : p.muted;
  return <TeamCard p={p} compact>
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
      <View style={{ flex: 1, minWidth: 120, gap: 4 }}>
        <Heading p={p}>{title}</Heading>
        <AiSummary ai={session.ai} p={p} />
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: statusColor }} />
        <Text style={{ color: statusColor, fontSize: 12, fontWeight: "600" }}>{t(TEAM_SESSION_STATUS[session.status])}</Text>
      </View>
    </View>
    {!expanded && entry.kind === "member" && <Text numberOfLines={2} style={{ color: p.muted, fontSize: 13, lineHeight: 18 }}>{entry.session.task}</Text>}
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
      {commands.open && navigation && <Action label={t("openConversation")} p={p} compact primary={kind === "leader"} onPress={() => {
        if (session.agentId) navigation.openAgent({ agentId: session.agentId, serverId: team.hostId });
      }} />}
      {commands.stop && <Action label={t("stopSession")} p={p} compact disabled={disabled} onPress={() => command("stop")} />}
      {commands.retry && <Action label={t("retrySession")} p={p} compact disabled={disabled} onPress={() => command("retry")} />}
      <Action label={t(expanded ? "directoryHideDetails" : "directoryDetails")} p={p} compact onPress={() => setExpanded(value => !value)} />
    </View>
    {expanded && <View style={{ borderTopWidth: 1, borderColor: p.guide, paddingTop: 8, gap: 8 }}>
      {entry.kind === "member" && <Detail label={t("task")} value={entry.session.task} p={p} />}
      <ActualWorkspace team={team} workspaceId={session.workspaceId} p={p} />
      <Detail label={t("sessionId")} value={session.id} p={p} />
      {commands.send && <>
        <Field label={t("sessionMessage")} p={p} value={message} onChange={(next) => {
          setMessage(next); messageId.current = newTeamId();
        }} multiline disabled={disabled} />
        <Action label={t("sendMessage")} p={p} compact primary disabled={disabled || !message.trim()} onPress={sendMessage} />
      </>}
      {commands.archive && <Action label={t(commands.cancelQueued ? "cancelQueued" : "archiveSession")} p={p} compact disabled={disabled} danger onPress={() => onArchive(entry)} />}
    </View>}
  </TeamCard>;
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

export function TeamManagementView({ team, p, navigation, disabled = false, onRecord, onBusy, showConfiguration = true, onEdit }: {
  team: TeamRecord; p: Palette; navigation: Navigation; disabled?: boolean;
  onRecord(team: TeamRecord): void; onBusy?(busy: boolean): void; showConfiguration?: boolean; onEdit?(): void;
}) {
  const { t } = useTranslation(teamText);
  const command = useRpc(teamCommand);
  const sessionCommand = useRpc(teamSessionCommand);
  const refresh = useRpc(refreshTeam);
  const busyRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<"operationFailed" | "conflict" | "teamMissing" | null>(null);
  const [confirm, setConfirm] = useState<Confirmation | null>(null);
  const [configurationExpanded, setConfigurationExpanded] = useState(false);
  const [worktreesExpanded, setWorktreesExpanded] = useState(false);
  const [historyExpanded, setHistoryExpanded] = useState(false);
  const locked = disabled || busy;
  const controls = teamControlAvailability(team);
  const counts = teamMemberCounts(team);
  const sessions = teamSessions(team);
  const historical = sessions.filter(({ session }) => ["archived", "removed", "cancelled"].includes(session.status));
  const current = sessions.filter(({ session }) => !["archived", "removed", "cancelled"].includes(session.status));
  const completion = team.status === "completion-pending";
  const sessionState = (states: readonly string[]) => sessions.filter(({ session }) => states.includes(session.status)).length;
  const stateSummary = [
    { label: t("sessionRunning"), count: sessionState(["running", "creating"]), color: p.running },
    { label: t("sessionBlocked"), count: sessionState(["blocked"]), color: p.warning },
    { label: t("sessionFailed"), count: sessionState(["failed", "creation-failed", "missing"]), color: p.danger },
    { label: t("sessionIdle"), count: sessionState(["idle"]), color: p.muted },
  ];
  const waiting = ["starting", "active", "paused"].includes(team.status)
    ? team.composition.roles.filter(role => !team.members.some(member => member.roleId === role.id && member.status !== "cancelled"))
    : [];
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
  return <>
    <TeamSection p={p} title={team.composition.name}>
      <TeamCard p={p}>
        <View style={{ alignSelf: "flex-start", maxWidth: "100%", borderRadius: 6, backgroundColor: p.background, paddingHorizontal: 8, paddingVertical: 4 }}>
          <Text style={{ fontSize: 13, lineHeight: 18, fontWeight: "600", color: team.status === "active" ? p.success : team.status === "completion-pending" || team.status === "paused" ? p.warning : p.foreground }}>{t(teamStatusLabel(team))}</Text>
        </View>
        <Detail label={t("goal")} value={team.composition.goal} p={p} />
        <View accessibilityLabel={t("executionState")} style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {stateSummary.map(({ label, count, color }) => <View key={label} style={{ flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 8, paddingVertical: 5, backgroundColor: p.background, borderRadius: 6 }}>
            <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: count ? color : p.guide }} />
            <Text style={{ color: count ? p.foreground : p.muted, fontSize: 12 }}>{label}</Text>
            <Text style={{ color: count ? color : p.muted, fontWeight: "700", fontSize: 13 }}>{count}</Text>
          </View>)}
        </View>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          <Metric label={t("maxConcurrent")} value={quota(counts.concurrent, team.composition.limits.concurrentMembers)} p={p} />
          <Metric label={t("maxTotal")} value={quota(counts.total, team.composition.limits.totalMembers)} p={p} />
          <Metric label={t("maxDepth")} value={team.composition.limits.delegationDepth === null ? t("unlimited") : String(team.composition.limits.delegationDepth)} p={p} />
        </View>
        <Note p={p}>{t("queuedCount", { n: team.members.filter((member) => member.status === "queued").length })}</Note>
        {team.completionReport !== null && <Detail label={t("completionReport")} value={team.completionReport} p={p} />}
        {team.status === "paused" && <Note p={p}>{t("pausedHint")}</Note>}
        {team.status === "closing" && <TeamClosureProgress key={team.hostId + ":" + team.id} team={team} p={p} disabled={locked} onRecord={onRecord} />}
        {error && <Note p={p} error>{t(error)}</Note>}
        {busy && <Note p={p}>{t("operationPending")}</Note>}
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginVertical: 6 }}>
          <Action label={t("refreshTeam")} p={p} disabled={locked} onPress={() => void run(() => refresh({ hostId: team.hostId, id: team.id }))} />
          {controls.edit && onEdit && <Action label={t("editConfiguration")} p={p} disabled={locked} onPress={onEdit} />}
          {controls.pause && <Action label={t(team.status === "paused" ? "retryPause" : "pauseTeam")} p={p} disabled={locked} onPress={() => execute("pause")} />}
          {controls.resume && <Action label={t("resumeTeam")} p={p} primary disabled={locked} onPress={() => execute("resume")} />}
          {controls.replace && <Action label={t("replaceLeader")} p={p} disabled={locked} onPress={() => setConfirm({ command: "replace-leader", revision: team.revision, completion: false })} />}
          {controls.close && (team.status === "closing"
            ? <Action label={t("retryClosing")} p={p} disabled={locked} onPress={() => execute("close")} />
            : <Action label={t(completion ? "confirmCompletion" : "abortTeam")} p={p} disabled={locked} danger
              onPress={() => setConfirm({ command: "close", revision: team.revision, completion })} />)}
        </View>
      </TeamCard>
    </TeamSection>
    <TeamSection p={p} title={t("sessions")}>
      {current.map((entry) => <SessionCard key={entry.session.id} team={team} entry={entry} p={p} navigation={navigation} disabled={locked} run={run}
        onArchive={(selected) => {
          if (!locked && sessionControlAvailability(team, selected).archive) {
            setConfirm({ command: "archive", revision: team.revision, sessionId: selected.session.id, agentId: selected.session.agentId, queued: selected.session.status === "queued" });
          }
        }} />)}
      {waiting.map(role => <TeamCard p={p} compact key={"waiting:" + role.id}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
          <Heading p={p}>{role.name}</Heading>
          <Note p={p}>{t("waitingRole")}</Note>
        </View>
        <AiSummary ai={role.ai} p={p} />
      </TeamCard>)}
      {current.length === 0 && waiting.length === 0 && historical.length === 0 && <Note p={p}>{t("noSessions")}</Note>}
      {historical.length > 0 && <Action p={p} compact label={t("sessionHistory") + " (" + historical.length + ") · " + t(historyExpanded ? "directoryHideDetails" : "directoryDetails")} onPress={() => setHistoryExpanded(value => !value)} />}
      {historyExpanded && historical.map(entry => <SessionCard key={entry.session.id} entry={entry} team={team} p={p} navigation={navigation} disabled={locked} run={run}
        onArchive={() => { /* Historical sessions cannot be archived again. */ }} />)}
    </TeamSection>
    <TeamSection p={p} title={t("worktrees")}>
      {team.worktrees.length > 0 && <Action compact label={t(worktreesExpanded ? "directoryHideDetails" : "directoryDetails") + " (" + team.worktrees.length + ")"} p={p} onPress={() => setWorktreesExpanded(value => !value)} />}
      {worktreesExpanded && team.worktrees.map((tree) => <TeamCard p={p} key={tree.id}>
        <Detail label={t("branch")} value={tree.branch} p={p} />
        <Detail label={t("baseRef")} value={tree.baseRef} p={p} />
        <Note p={p}>{t(TEAM_WORKTREE_STATUS[tree.status])}</Note>
        {tree.path !== null && <Detail label={t("workspace")} value={tree.path} p={p} />}
      </TeamCard>)}
      {team.worktrees.length === 0 && <Note p={p}>{t("noWorktrees")}</Note>}
    </TeamSection>
    {showConfiguration && <TeamSection p={p} title={t("teamConfiguration")}>
      <Action label={t(configurationExpanded ? "directoryHideDetails" : "directoryDetails")} p={p} compact onPress={() => setConfigurationExpanded(value => !value)} />
      {configurationExpanded && <TeamConfigurationSummary team={team} p={p} />}
    </TeamSection>}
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
  </>;
}

export function TeamManagementPanel(props: PluginAgentPanelProps) {
  // Re-key the body if host/workspace/agent changes so local message drafts and confirmations
  // cannot cross identities, even if the host keeps the same mounted panel component.
  return <TeamPanelBody key={JSON.stringify([props.host.id, props.workspaceId, props.params.agentId])} props={props} />;
}

function TeamPanelBody({ props }: { props: PluginAgentPanelProps }) {
  const { t } = useTranslation(teamText);
  const p = palette(props.theme.colors);
  const hostId = props.host.id;
  const records = useTeamRecords(hostId);
  const team = findManagementTeam(records.records, hostId, props.workspaceId, props.params.agentId);
  return <ScrollView style={{ flex: 1, backgroundColor: p.background }} contentContainerStyle={{ gap: 24, padding: 16, maxWidth: 760, width: "100%", alignSelf: "center" }}>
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
  </ScrollView>;
}
