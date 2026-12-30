import { useCallback, useContext, useRef, useState, type ReactNode } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { usePaseo, useRpc, useTranslation, type AgentRef, type ProjectRef, type WorkspaceRef } from "@getpaseo/plugin/client";
import { Icon, Modal, useToast } from "@getpaseo/plugin/client/ui";
import { TITLE_LINE, type Palette } from "./look";
import { sidebarText } from "./sidebar-strings";
import { teamText } from "./team/strings";
import { refreshSidebarDirectory } from "./sidebar-directory";
import { ARCHIVED_HIDE_MS, ORDINARY_HIDE_MS, hideArchiving } from "./archiving-store";
import { OwnHostContext } from "./own-host";
import { agentsOnHost, teamOwned, useFactsStore, useSessionFacts } from "./session-facts";
import { archiveDescendants, checkRemoteArchive, checkRemoteEmptied, checkRemoteEmptyWorktree, remotePlanIds, type RemoteArchivePlan } from "./team/remote-archive";
import { getReadyTeamRoute } from "./team/host-routes";
import type { TeamRecord } from "../shared/team/model";
import { onlyUnconfirmed } from "../shared/team/view";
import { previewTeamArchive, executeTeamArchive, type TeamArchivePlan as ArchivePlan } from "../shared/team/archive-rpc";
const archiveBlockText = {
  "foreign-descendants": "archiveBlockedDescendants", "shared-workspace": "archiveBlockedShared",
  "historical-session": "archiveBlockedHistorical", ambiguous: "archiveBlockedAmbiguous",
} as const;
type TeamArchiveTarget = { kind: "team"; ref: { hostId: string; id: string }; emptied: EmptiedWorkspaces };

/** Workspaces the archive leaves with no agent; archived right after it. */
export interface EmptiedWorkspaces {
  refs: readonly WorkspaceRef[];
  /** How many of them are worktrees, whose folders the host removes. */
  worktrees: number;
}

export const NO_EMPTIED: EmptiedWorkspaces = { refs: [], worktrees: 0 };

export type ArchiveTarget = (
  | {
      kind: "workspace";
      ref: WorkspaceRef;
      /** The root agent the row stands for; archived first so its sub-sessions go with it. */
      rootAgent: AgentRef | null;
      worktree: boolean;
      hasChanges: boolean;
    }
  | { kind: "agent"; ref: AgentRef }
) & { emptied: EmptiedWorkspaces };

export interface ArchiveState {
  confirming: boolean;
  plan?: ArchivePlan | null;
  affectedTitles?: readonly string[];
  /** Titles of sessions opened under the team's sessions, archived along. */
  extraTitles?: readonly string[];
  /** The team's sessions with background work left, which closing the team ends: a line for each. */
  backgroundLeft?: readonly string[];
  /** Blocked only until the user agrees to archive those sessions too. */
  consent?: boolean;
  remoteOrdinary?: boolean;
  /** How many sessions the check of a host without a reachable Atrium found to archive. */
  remoteCount?: number;
  /** The remote archive offered is of an idle team session; the dialog says what that means. */
  remoteTeam?: boolean;
  previewPending?: boolean;
  /** Confirmed before the check ended: the dialog is closed and the archive follows the check. */
  queued?: boolean;
  error?: string | null;
  confirmHidden?: boolean;
  pending: boolean;
  begin(): void;
  cancel(): void;
  confirm(): void;
}

/**
 * Archive is two steps: the row first asks, then archives. Paseo's own sidebar confirms risky
 * worktree archives because the host may remove the working folder; here
 * every archive asks, and the question says what goes with it. The question opens with what the
 * sidebar knows while the host checks; confirming early waits for that check behind the closed
 * dialog, which returns if the check found more than the question said.
 */
export function useArchive(
  target: ArchiveTarget | TeamArchiveTarget | null,
  project: ProjectRef | null,
  openProject: (ref: ProjectRef) => void,
  affectedAgentKeys?: ReadonlySet<string>,
  /** Where to go instead of the project, for a session that belongs to none. */
  leave?: () => void,
): ArchiveState {
  const paseo = usePaseo();
  const toast = useToast();
  const { t } = useTranslation(sidebarText);
  const { t: tt } = useTranslation(teamText);
  const ownHost = useContext(OwnHostContext);
  const preview = useRpc(previewTeamArchive);
  const execute = useRpc(executeTeamArchive);
  // The Atrium on the target's host plans and runs the archive, whichever installation draws the
  // sidebar: this one for its own host, a verified installation of the other host otherwise.
  // Without one, only the limited remote check below is possible (no team close).
  const owner = (hostId: string) => {
    if (hostId === ownHost) return { preview, execute };
    const route = getReadyTeamRoute(hostId);
    return route ? { preview: route.archivePreview, execute: route.archiveExecute } : null;
  };
  const facts = useFactsStore();
  const evidence = useSessionFacts(known => teamOwned(known, target, affectedAgentKeys));
  // Asked again at each step of an archive under way, of the newest facts and for what the row shows now.
  const latestEvidence = useRef<() => boolean>(() => false);
  latestEvidence.current = () => teamOwned(facts.read(), target, affectedAgentKeys);
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [previewPending, setPreviewPending] = useState(false);
  const [plan, setPlan] = useState<ArchivePlan | null>(null);
  // Tolerate a plan without the field (an older server during an update).
  const extraIds = plan?.extraAgentIds ?? [];
  const titles = useSessionFacts(known => {
    if (!plan || !target) return "[]";
    const ids = new Set([...plan.agentIds, ...extraIds]);
    return JSON.stringify([...known.agents.values()].filter(({ ref }) => ref.hostId === target.ref.hostId && ids.has(ref.id)).map(({ ref, title }) => [ref.id, title || ref.id]));
  });
  const titleOf = (id: string) => (JSON.parse(titles) as [string, string][]).find(([agent]) => agent === id)?.[1] ?? id;
  const affectedTitles = plan?.agentIds.map(titleOf);
  // Sessions opened under the team's sessions; untitled ones are shown as such, never as raw IDs.
  const extraTitles = extraIds.map(id => { const title = titleOf(id); return title === id ? tt("archiveUntitledSession") : title; });
  const left = useSessionFacts(known => {
    if (!plan || plan.kind === "ordinary" || !target) return "[]";
    const ids = new Set([...plan.agentIds, ...extraIds]);
    return JSON.stringify([...known.agents.values()].filter(({ ref, tasks }) => tasks > 0 && ref.hostId === target.ref.hostId && ids.has(ref.id)).map(({ title, tasks }) => [title, tasks]));
  });
  const backgroundLeft = (JSON.parse(left) as [string | null, number][])
    .map(([title, n]) => `${title || tt("archiveUntitledSession")} · ${t("archiveWaitBackground", { n })}`);
  // The only block the user can resolve here: agree to archive those sessions along.
  const needsConsent = (plan: ArchivePlan | null) => plan?.blockedReason === "foreign-descendants" && (plan.extraAgentIds ?? []).length > 0;
  const consent = needsConsent(plan);
  const [remotePlan, setRemotePlan] = useState<RemoteArchivePlan | null>(null);
  const remoteOrdinary = !!remotePlan;
  const [remoteTeam, setRemoteTeam] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [queued, setQueued] = useState(false);
  const queue = useRef(false);
  const inFlight = useRef(false);
  const generation = useRef(0);
  const emptyWorkspace = target?.kind === "workspace" && !target.rootAgent;
  const emptyLocal = emptyWorkspace && !target.worktree && !target.emptied.refs.length;
  const emptyWorktree = emptyWorkspace && !!target.worktree && !target.emptied.refs.length;
  const root = target?.kind === "workspace" ? target.rootAgent : null;
  const sameHost = !!target?.ref.hostId && (!root || root.hostId === target.ref.hostId) &&
    (!project || project.hostId === target.ref.hostId) && target.emptied.refs.every(ref => ref.hostId === target.ref.hostId);
  const key = target ? JSON.stringify([target.ref.hostId, target.kind, target.ref.id, sameHost,
    target.emptied.refs.map(ref => ref.id).sort(), target.emptied.worktrees, affectedAgentKeys && [...affectedAgentKeys].sort(),
    target.kind === "workspace" && [target.rootAgent?.id, target.worktree, target.hasChanges, emptyLocal]]) : "";
  // A team's dialog lists its sessions, so it waits for the check; anything else can be asked now.
  const early = !!target && target.kind !== "team" && !evidence;
  const saidIds = useRef<ReadonlySet<string>>(new Set());
  const unavailable = t("workspaceBarCheckFailed");
  const remoteError = useCallback((reason: Awaited<ReturnType<typeof checkRemoteEmptyWorktree>>) =>
    reason === "busy" ? tt("archiveBlockedBusy") : reason === "changes" ? t("workspaceBarRemoteWorktreeChanges") : unavailable, [t, tt, unavailable]);
  // Another host's empty worktree is checked there for changes; other targets as before.
  const remoteCheck = (target: NonNullable<typeof scope>) => emptyWorktree
    ? checkRemoteEmptyWorktree(target.hostId, target.id) : checkRemoteArchive(target, emptyLocal, root?.id);
  const currentKey = useRef(key);
  currentKey.current = key;
  const previewKey = useRef("");
  const scope = target ? { hostId: target.ref.hostId, kind: target.kind, id: target.ref.id } : null;
  const begin = async () => {
    if (!scope || inFlight.current || queue.current) return;
    const attempt = ++generation.current;
    previewKey.current = key;
    setConfirming(true); setPlan(null); setRemotePlan(null); setRemoteTeam(false); setError(null);
    setPreviewPending(false);
    if (!sameHost) { setError(unavailable); return; }
    const rpc = owner(scope.hostId);
    if (!rpc) {
      // Team sessions on another host can still be archived (see checkRemoteArchive); only a
      // whole team has to be closed by the Atrium on its own host.
      if (!ownHost || (emptyWorkspace && !emptyLocal && !emptyWorktree) || scope.kind === "team") {
        setError(ownHost && scope.kind === "team" ? tt("archiveRemoteTeamHost")
          : ownHost && emptyWorkspace && target.worktree ? t("workspaceBarRemoteWorktree") : unavailable);
        return;
      }
      setPreviewPending(true);
      const result = await remoteCheck(scope);
      if (attempt !== generation.current) return;
      setPreviewPending(false);
      const proceed = dequeue(typeof result !== "string" && result.kind === "ordinary" ? remotePlanIds(result) : null);
      if (key !== currentKey.current) return;
      if (typeof result !== "string") {
        setRemotePlan(result); setRemoteTeam(result.kind === "team" || evidence);
        if (proceed) await run(null, result);
      } else { setError(remoteError(result)); refreshSidebarDirectory(scope.hostId); }
      return;
    }
    setPreviewPending(true);
    let checked: ArchivePlan | null = null;
    try {
      const result = await rpc.preview(scope);
      if (attempt !== generation.current) return;
      // For a row that changed meanwhile the answer is void; an early confirm still has to end.
      if (key === currentKey.current) {
        if (result.status === "ready") { checked = result.plan; setPlan(result.plan); }
        else setError(unavailable);
        if (result.status !== "ready" || result.plan.blockedReason === "unavailable") refreshSidebarDirectory(scope.hostId);
      }
    } catch {
      if (attempt === generation.current) { setError(unavailable); refreshSidebarDirectory(scope.hostId); }
    } finally {
      if (attempt === generation.current) setPreviewPending(false);
    }
    if (attempt !== generation.current) return;
    if (dequeue(checked?.kind === "ordinary" && !checked.blockedReason ? new Set(checked.agentIds) : null)) await run(checked, null);
  };
  /** Ends the wait of an early confirm. True when the check found nothing the dialog had not said;
   *  otherwise the dialog comes back with what it found. */
  const dequeue = (found: ReadonlySet<string> | null) => {
    if (!queue.current) return false;
    queue.current = false;
    setQueued(false);
    if (found && key === currentKey.current && !latestEvidence.current() && [...found].every(id => saidIds.current.has(id))) return true;
    setConfirming(true);
    return false;
  };
  const cancel = () => {
    if (inFlight.current || queue.current) return;
    generation.current++;
    previewKey.current = "";
    setConfirming(false); setPreviewPending(false); setPlan(null); setRemotePlan(null); setRemoteTeam(false); setError(null);
  };

  const confirm = async () => {
    if (previewPending) {
      if (!early || !target || queue.current || inFlight.current || previewKey.current !== key || currentKey.current !== key) return;
      saidIds.current = new Set([...(root ? [root.id] : target.kind === "agent" ? [target.ref.id] : []), ...agentsOnHost(facts.read(), target.ref.hostId, affectedAgentKeys ?? []).map(({ ref }) => ref.id)]);
      queue.current = true;
      setQueued(true); setConfirming(false);
      return;
    }
    if (queue.current) return;
    await run(plan, remotePlan);
  };
  const run = async (plan: ArchivePlan | null, remotePlan: RemoteArchivePlan | null) => {
    const consent = needsConsent(plan);
    if (!target || !scope || !sameHost || inFlight.current || previewKey.current !== key ||
        currentKey.current !== key || (!plan && !remotePlan) || (plan?.blockedReason && !consent)) return;
    inFlight.current = true;
    setPending(true);
    const agent = target.kind === "workspace" ? target.rootAgent : target.kind === "agent" ? target.ref : null;
    let ordinaryStarted = false;
    let settle: ((archived: boolean) => void) | null = null;
    // The host takes seconds from here. The rows leave the sidebar and the dialog closes now, and
    // the main pane moves on with them: later it could pull the user off a screen opened since.
    // A failure brings the rows back with a toast.
    const hide = (ids: readonly string[], hideMs: number) => {
      settle = hideArchiving(scope.hostId, ids, hideMs);
      previewKey.current = "";
      setConfirming(false);
      if (project) openProject(project);
      else if (target.kind !== "team") leave?.();
    };
    const finish = (done: boolean) => settle?.(done);
    const ordinaryIds = (agentIds: Iterable<string>) => [...agentIds, ...(agent ? [agent.id] : []),
      ...(target.kind === "workspace" ? [target.ref.id] : []), ...target.emptied.refs.map(ref => ref.id)];
    try {
      setError(null);
      const rpc = owner(scope.hostId);
      if (plan) {
        if (!rpc) throw new Error(unavailable);
        if (plan.kind === "ordinary" && (agent ? !plan.agentIds.includes(agent.id) : plan.agentIds.length > 0)) {
          setConfirming(true); setError(unavailable); setPlan(null); return;
        }
        let approved = plan;
        if (consent) {
          // Re-check with consent: the sessions may have changed since the dialog opened.
          const checked = await rpc.preview({ ...scope, includeDescendants: true });
          if (key !== currentKey.current || checked.status !== "ready" || checked.plan.blockedReason ||
              JSON.stringify({ ...checked.plan, blockedReason: null }) !== JSON.stringify({ ...plan, blockedReason: null })) {
            setError(tt("archiveUnavailable")); setPlan(null);
            return;
          }
          approved = checked.plan;
        }
        if (plan.kind === "ordinary") hide(ordinaryIds(approved.agentIds), ORDINARY_HIDE_MS);
        else hide([...(plan.kind === "close" && plan.teamId ? [plan.teamId] : []), ...approved.agentIds, ...(approved.extraAgentIds ?? [])], ARCHIVED_HIDE_MS);
        let result: Awaited<ReturnType<typeof rpc.execute>>;
        try { result = await rpc.execute({ ...scope, ...(consent ? { includeDescendants: true } : {}), plan: approved }); }
        catch { toast.error(plan.kind === "ordinary" ? unavailable : tt("archiveUnavailable")); return; }
        if (result.status === "completed" && (plan.kind === "close" ? result.team.status === "closed" || result.team.status === "cancelled" : plan.kind === "member" && [...result.team.members, ...result.team.previousLeaders, result.team.planner].some(session => session?.id === plan.sessionId && ["archived", "removed", "cancelled"].includes(session.status)))) {
          finish(true);
          toast.show(tt(plan.kind === "close" ? "archiveTeamDone" : "archiveMemberDone"));
          return;
        }
        if (result.status === "pending") { toast.error(tt("archiveTeamPending")); return; }
        if (result.status !== "ordinary" || plan.kind !== "ordinary" || latestEvidence.current()) {
          toast.error(latestEvidence.current() || plan.kind !== "ordinary" ? tt("archiveUnavailable") : unavailable);
          return;
        }
      } else {
        const result = !remotePlan || !ownHost || rpc
          ? "unavailable" : await remoteCheck(scope);
        if (typeof result === "string" || result.family !== remotePlan?.family) {
          setConfirming(true); setError(remoteError(result)); setRemotePlan(null); setRemoteTeam(false); return;
        }
        // Found to be team-owned only now: show what that means and let the user confirm again.
        if ((result.kind === "team" || latestEvidence.current()) && !remoteTeam) { setConfirming(true); setRemoteTeam(true); return; }
        hide(ordinaryIds(remotePlanIds(result)), ORDINARY_HIDE_MS);
      }
      if (target.kind === "team") return;
      if (key !== currentKey.current) { toast.error(unavailable); return; }
      // After a cascade, re-check every workspace on its owner. Even an idle session
      // that arrived between preview and cleanup must keep the workspace alive.
      const stillEmpty = async (ref: WorkspaceRef) => {
        if (!rpc) return checkRemoteEmptied(scope.hostId, ref.id);
        const extra = { hostId: scope.hostId, kind: "workspace" as const, id: ref.id };
        const check = await rpc.preview(extra);
        return check.status === "ready" && check.plan.kind === "ordinary" && !check.plan.blockedReason &&
          !check.plan.agentIds.length && (await rpc.execute({ ...extra, plan: check.plan })).status === "ordinary";
      };
      // The host's Atrium also archives a workspace once its last session is archived (see
      // server/team/workspace-sweep.ts). When it got there first, the workspace is already
      // archived: that is the outcome asked for, not a failure.
      const gone = async (ref: WorkspaceRef) => {
        try {
          const current = await paseo.workspaces.ref(ref).refresh();
          return !current || current.archivingAt != null || ("archivedAt" in current && current.archivedAt != null);
        } catch { return false; }
      };
      /** Archived (now or already): null. Otherwise why not, for the message. */
      const archiveEmpty = async (ref: WorkspaceRef, needsCheck: boolean): Promise<string | null> => {
        if (needsCheck && !await stillEmpty(ref)) return await gone(ref) ? null : unavailable;
        const result = await paseo.workspaces.ref(ref).archive();
        // Paseo's own warnings block the archive without changing anything; that is not done.
        if (!result.error && result.warnings?.length && !result.archivedAt) return await gone(ref) ? null : t("workspaceBarArchiveWarned");
        return !result.error || await gone(ref) ? null : result.error;
      };
      ordinaryStarted = true;
      let stray = 0;
      if (agent) {
        const approved = plan ? new Set(plan.agentIds) : remotePlan ? remotePlanIds(remotePlan) : new Set<string>();
        if ([...approved].some(id => id !== agent.id)) stray = await archiveDescendants(scope.hostId, agent.id, approved);
        await paseo.agents.ref(agent).archive();
      }
      if (target.kind === "workspace") {
        const reason = await archiveEmpty(target.ref, !!agent);
        if (reason) throw new Error(reason);
      }
      // Archiving sessions leaves the workspaces they ran in; without this they would stay in the
      // sidebar as empty rows. The row itself is already archived here, so a failure on one of
      // these is reported apart and the rest still go.
      let failed = 0;
      for (const ref of target.emptied.refs) {
        try {
          if (await archiveEmpty(ref, true)) failed++;
        } catch { if (!await gone(ref)) failed++; }
      }
      if (stray > 0) toast.error(t("archiveChildrenFailed", { n: stray }));
      else if (failed > 0) toast.error(t("archiveEmptiedFailed", { n: failed }));
      else toast.show(t("archiveDone"));
      finish(!stray && !failed);
    } catch (error: unknown) {
      if (!ordinaryStarted) { setError(unavailable); setPlan(null); }
      toast.error(ordinaryStarted && error instanceof Error ? error.message : !ordinaryStarted ? unavailable : t("archiveFailed"));
    } finally {
      finish(false); // Nothing to do once settled above.
      inFlight.current = false;
      setPending(false);
      // An RPC can reject after the daemon already archived some or all of the family.
      refreshSidebarDirectory(scope.hostId);
    }
  };

  return {
    confirming,
    pending,
    begin, cancel, plan, affectedTitles, extraTitles, backgroundLeft, consent, queued, previewPending: previewPending && !early, remoteOrdinary, remoteCount: remotePlan ? remotePlanIds(remotePlan).size : undefined, remoteTeam,
    error: confirming && previewKey.current !== key ? unavailable : error,
    confirmHidden: previewKey.current !== key || (previewPending ? !early : !plan && !remoteOrdinary) || (!!plan?.blockedReason && !consent),
    confirm,
  };
}

/**
 * After an archive the main pane moves to the project only if it was showing what was archived;
 * archiving another row from the sidebar leaves the current screen alone.
 */
export function useOpenIfShowing(showing: boolean, openProject: (ref: ProjectRef) => void): (ref: ProjectRef) => void {
  const latest = useRef(showing);
  latest.current = showing;
  return useCallback((ref: ProjectRef) => { if (latest.current) openProject(ref); }, [openProject]);
}

/** Trailing button shown on hover in place of the status mark. */
export function ArchiveButton({ onPress, p }: { onPress(): void; p: Palette }) {
  const [hovered, setHovered] = useState(false);
  const { t } = useTranslation(sidebarText);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t("archive")}
      hitSlop={6}
      onPress={onPress}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      style={{
        width: 20,
        height: TITLE_LINE,
        borderRadius: 5,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: hovered ? p.pressed : "transparent",
      }}
    >
      <Icon name="Archive" size={13} color={hovered ? p.foreground : p.muted} />
    </Pressable>
  );
}

/** Confirmation dialog. Rendered beside the row, not inside it, so presses in the dialog never
 *  reach the row's own press handler through the portal. */
export function ArchiveModal({
  state,
  title,
  danger,
  p,
  labels,
  error,
  confirmHidden,
  team,
  ...content
}: {
  state: ArchiveState;
  title: string;
  danger: boolean;
  p: Palette;
  /** Why the last attempt failed, under the warning. The dialog stays open to show it. */
  error?: string | null;
  /** Nothing to confirm (the action cannot run from here): only the cancel button is shown. */
  confirmHidden?: boolean;
  /** Overrides for dialogs other than archive, such as removing a project. */
  labels?: { heading: string; icon: string; confirm: string; pending: string; cancel: string };
  /** The team the row belongs to. The check says only "busy"; its record tells work from a message
   * whose delivery is unconfirmed. */
  team?: TeamRecord;
} & ({ warning: ReactNode } | { target: ArchiveTarget; descendants: number })) {
  const { t } = useTranslation(sidebarText);
  const { t: tt } = useTranslation(teamText);
  const teamPlan = state.plan && state.plan.kind !== "ordinary" ? state.plan : null;
  danger = teamPlan || state.remoteTeam ? true : danger;
  const l = labels ?? (teamPlan ? { heading: tt(teamPlan.kind === "close" ? "archiveTeamTitle" : "archiveSession"), icon: "Archive",
    confirm: tt(state.consent ? "archiveWithDescendants" : teamPlan.kind === "close" ? "archiveTeam" : "archiveSession"), pending: t("archiving"), cancel: t("cancel") }
    : { heading: t("archiveTitle"), icon: "Archive", confirm: t("archive"), pending: t("archiving"), cancel: t("cancel") });
  const extras = state.extraTitles ?? [];
  let warning: ReactNode;
  if (state.previewPending) {
    warning = tt("archiveChecking");
  } else if (state.consent) {
    // Say what is in the way and the one thing to do about it (standards: cause + one action).
    warning = tt("archiveDescendantsConsent", { n: extras.length });
  } else if (state.plan?.blockedReason) {
    const reason = state.plan.blockedReason;
    warning = reason === "busy" ? tt(team && team.id === teamPlan?.teamId && onlyUnconfirmed(team, teamPlan.sessionId) ? "archiveBlockedUnconfirmed" : "archiveBlockedBusy") : reason === "unavailable" ? t("workspaceBarCheckFailed")
      : tt("archiveUnavailable") + " · " + tt(archiveBlockText[reason]);
  } else if (teamPlan) {
    warning = tt(teamPlan.kind === "close" ? "archiveTeamHint" : "archiveMemberHint", { n: teamPlan.agentIds.length + (teamPlan.extraAgentIds?.length ?? 0) });
  } else if (state.error && state.confirmHidden) {
    warning = "";
  } else if ("warning" in content) {
    warning = content.warning;
  } else {
    const { target } = content;
    const found = state.plan?.kind === "ordinary" ? state.plan.agentIds.length : state.remoteCount;
    const descendants = found === undefined ? content.descendants : Math.max(0, found - (target.kind === "agent" || target.rootAgent ? 1 : 0));
    const { refs, worktrees } = target.emptied;
    const parts: string[] = [];
    if (target.kind === "workspace" && target.worktree) {
      parts.push(t(target.hasChanges ? "archiveWorktreeChanges" : "archiveWorktree"));
    }
    if (target.kind === "workspace" && !target.worktree && !target.rootAgent && !descendants) {
      parts.push(t("workspaceBarArchive"));
    }
    if (state.remoteTeam) parts.unshift(tt("archiveRemoteTeam"));
    if (worktrees > 0) parts.push(t("archiveAdditionalWorktrees", { n: worktrees }));
    if (descendants > 0) parts.push(t("archiveDescendants", { n: descendants }));
    if (refs.length > 0) parts.push(t("archiveEmptied", { n: refs.length }));
    // One line per consequence: run together, the folder warnings got lost among the counts.
    warning = parts.length ? parts.map((part) => `• ${part}`).join("\n") : t("archiveMove");
  }
  return (
    <Modal
      title={l.heading}
      icon={<Icon name={l.icon} size={16} color={danger ? p.danger : p.foreground} />}
      open={state.confirming}
      onOpenChange={(open) => {
        if (!open && !state.pending) state.cancel();
      }}
    >
      <Modal.Content>
        <Text numberOfLines={2} style={{ color: p.foreground, fontSize: 14, fontWeight: "600" }}>
          {title}
        </Text>
        <Text style={{ color: danger ? p.danger : p.muted, fontSize: 13, lineHeight: 19 }}>
          {warning}
        </Text>
        {teamPlan && (!teamPlan.blockedReason || state.consent) && state.backgroundLeft?.length ? (
          <Text style={{ color: p.danger, fontSize: 13, lineHeight: 19 }}>
            {[tt("archiveBackgroundLeft"), ...state.backgroundLeft.map(line => `• ${line}`)].join("\n")}
          </Text>
        ) : null}
        {teamPlan && (!teamPlan.blockedReason || state.consent) && (!!state.affectedTitles?.length || extras.length > 0) ? (
          <ScrollView style={{ maxHeight: 144 }}>
            <Text selectable style={{ color: p.muted, fontSize: 12, lineHeight: 18 }}>
              {[...(state.consent ? [] : state.affectedTitles ?? []), ...extras].join("\n")}
            </Text>
          </ScrollView>
        ) : null}
        {(error ?? state.error) ? (
          <Text selectable style={{ color: p.danger, fontSize: 13, lineHeight: 19 }}>
            {error ?? state.error}
          </Text>
        ) : null}
        <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 8, marginTop: 4 }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={l.cancel}
            disabled={state.pending}
            onPress={state.cancel}
            style={({ pressed }) => ({
              paddingHorizontal: 16,
              paddingVertical: 8,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: p.guide,
              backgroundColor: pressed ? p.pressed : "transparent",
            })}
          >
            <Text style={{ color: p.foreground, fontSize: 13 }}>{l.cancel}</Text>
          </Pressable>
          {confirmHidden || state.confirmHidden ? null : <Pressable
            accessibilityRole="button"
            accessibilityLabel={l.confirm}
            disabled={state.pending}
            onPress={state.confirm}
            style={({ pressed }) => ({
              paddingHorizontal: 16,
              paddingVertical: 8,
              borderRadius: 8,
              backgroundColor: danger ? p.danger : p.foreground,
              opacity: state.pending ? 0.6 : pressed ? 0.85 : 1,
            })}
          >
            <Text style={{ color: danger ? "#ffffff" : p.background, fontSize: 13, fontWeight: "600" }}>
              {state.pending ? l.pending : l.confirm}
            </Text>
          </Pressable>}
        </View>
      </Modal.Content>
    </Modal>
  );
}
