import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { useTranslation } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { TeamRecord, TeamRole } from "../../shared/team/model";
import type { TeamListResult } from "../../shared/team/rpc";
import { useTeamFeed } from "./team-feed";
import { usePlanningFeed, withPlanning } from "./planning-feed";
import { teamMemberFailures, teamDisplayState, waitingRoles, type TeamAgentView, type TeamDisplayState } from "../../shared/team/view";
import { useKeptState } from "../kept-state";
import { ROW, TITLE_LINE, type Palette } from "../look";
import { providerMark } from "../provider-icons";
import { teamText } from "./strings";
import { TEAM_SESSION_STATUS, TEAM_DISPLAY_STATUS } from "./status";
import { taskSummary, teamSessionPresentation } from "./sidebar-logic";
import { BESIDE_BELOW, SPACE, TYPE } from "../tokens";

export function TeamSidebarFeed({ hostId, onChange }: { hostId: string; onChange(teams: readonly TeamRecord[]): void }) {
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt(n => n + 1), []);
  return <Stream key={attempt} hostId={hostId} onChange={onChange} retry={retry} />;
}

function Stream({ hostId, onChange, retry }: { hostId: string; onChange(teams: readonly TeamRecord[]): void; retry(): void }) {
  const [failed, setFailed] = useState(false);
  const [teams, changeTeams] = useKeptState<readonly TeamRecord[] | null>(() => null);
  const planning = usePlanningFeed(hostId);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const receive = useCallback((event: TeamListResult) => {
    if (!alive.current) return;
    if (event.status === "ready" && event.collection.hostId === hostId) {
      setFailed(false);
      const next = event.collection.teams;
      changeTeams(() => next);
    } else {
      setFailed(true);
      // Keep the last valid roster until the retry returns an authoritative snapshot.
    }
  }, [hostId, changeTeams]);
  useEffect(() => { if (teams) onChange(withPlanning(teams, planning)); }, [teams, planning.status, planning.teams, onChange]);
  const live = useTeamFeed(hostId, 0, receive);
  const lost = failed || live.status === "error" || live.status === "closed";
  useEffect(() => {
    if (!lost) return;
    // Do not briefly expose excluded team sessions as ordinary rows during reconnect.
    const timer = setTimeout(retry, 10_000);
    return () => clearTimeout(timer);
  }, [lost, onChange, retry]);
  return null;
}

export function TeamSidebarButton({ action, onPress, p }: { action: "create" | "manage"; onPress(): void; p: Palette }) {
  const { t } = useTranslation(teamText);
  const label = t(action === "create" ? "createTeam" : "manageTeam");
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={event => { event.stopPropagation(); onPress(); }}
      hitSlop={4}
      style={({ pressed }) => ({ width: 22, height: 22, borderRadius: 5, alignItems: "center", justifyContent: "center", backgroundColor: pressed ? p.pressed : "transparent" })}
    >
      <Icon name={action === "create" ? "Users" : "Network"} size={14} color={p.muted} />
    </Pressable>
  );
}
/** The model logo says which AI runs the session; a small corner badge says it belongs to a team (crown for the lead). */
export function TeamAgentMark({ view, provider, p }: { view: TeamAgentView; provider?: string | null; p: Palette }) {
  const mark = provider ? providerMark(provider) : null;
  const badge = view.kind === "leader" ? "Crown" : view.kind === "previous-leader" ? "UserRound" : "Users";
  return (
    <View accessible accessibilityLabel={provider ?? badge} style={{ width: 16, height: TITLE_LINE, alignItems: "center", justifyContent: "center" }}>
      {mark ? <Icon icon={{ svg: mark.svg }} size={15} color={mark.color ?? p.muted} /> : <Icon name={badge} size={15} color={p.muted} />}
      {mark ? (
        <View style={{ position: "absolute", right: -4, bottom: 0, width: 10, height: 10, borderRadius: 5, alignItems: "center", justifyContent: "center", backgroundColor: p.background }}>
          <Icon name={badge} size={8} color={view.kind === "leader" ? p.warning : p.muted} />
        </View>
      ) : null}
    </View>
  );
}

const QUIET_SESSION_STATES = new Set<string>(["idle", "running"]);
const QUIET_TEAM_STATES = new Set<TeamDisplayState>(["idle", "running"]);

function roleTitle(view: TeamAgentView, t: (key: "leader" | "previousLeader" | "planner" | "role") => string) {
  return view.kind === "leader" ? t("leader") : view.kind === "previous-leader" ? t("previousLeader")
    : view.kind === "planner" ? t("planner") : view.role?.name ?? t("role");
}

export function useTeamRowPresentation(view: TeamAgentView | undefined, title: string | null | undefined, inOwnTeam: boolean, mergedLeader = false, inRoleGroup = false) {
  const { t } = useTranslation(teamText);
  return view ? teamSessionPresentation(title, view, roleTitle(view, t), inOwnTeam, mergedLeader, inRoleGroup) : undefined;
}

/** The words a team row adds under its title; empty when the title and status mark already say it.
 * A row inside a role group is titled by its request ID, so it says what that request was for. */
export function useTeamAnnotationParts(view: TeamAgentView | undefined, rowTitle?: string, customName?: string, inOwnTeam = false, inRoleGroup = false): string[] {
  const { t } = useTranslation(teamText);
  if (!view) return [];
  const role = roleTitle(view, t);
  const state = view.session.status;
  const task = inRoleGroup && inOwnTeam && "task" in view.session ? taskSummary(view.session.task) : "";
  const parts = (inOwnTeam ? [task, customName ?? ""] : [view.team.composition.name, role]).filter((part, i, all) => !!part && part !== rowTitle && all.indexOf(part) === i);
  // Idle and running already show in the row's status orb; only states that need attention get words.
  if (!QUIET_SESSION_STATES.has(state)) parts.push(t(TEAM_SESSION_STATUS[state]));
  return parts;
}

export function TeamAnnotation({ view, rowTitle, customName, inOwnTeam = false, inRoleGroup = false, p }: { view: TeamAgentView; rowTitle?: string; customName?: string; inOwnTeam?: boolean; inRoleGroup?: boolean; p: Palette }) {
  const parts = useTeamAnnotationParts(view, rowTitle, customName, inOwnTeam, inRoleGroup);
  const state = view.session.status;
  const color = ["failed", "creation-failed", "missing"].includes(state) ? p.danger : state === "running" || state === "creating" ? p.running : state === "blocked" ? p.warning : p.muted;
  // The row title already names the team or role when Paseo displays that same name.
  if (!parts.length) return null;
  return (
    <View style={{ flexDirection: "row", gap: SPACE.xs, alignItems: "center", minWidth: 0, flexShrink: 1 }}>
      <Text numberOfLines={1} style={{ ...TYPE.meta, color, flexShrink: 1 }}>
        {parts.join(" · ")}
      </Text>
    </View>
  );
}

/** Whether a merged leader row names its team's state: only states that need attention do. */
export function teamLeaderShowsState(team: TeamRecord): boolean {
  return !QUIET_TEAM_STATES.has(teamDisplayState(team));
}

/** A merged leader's one meta line: the aggregate team state when it needs attention, then the
 * checkout, the custom session name and anything the row adds (`extra`). Member counts are left to
 * the rows below and the fold count. Nothing to say renders nothing, so the row stays one line. */
export function TeamLeaderDetails({ team, customName, checkout, extra, p }: {
  team: TeamRecord; customName?: string; checkout: ReactNode; extra?: ReactNode; p: Palette;
}) {
  const { t } = useTranslation(teamText);
  const state = teamDisplayState(team);
  const failures = teamMemberFailures(team);
  const color = state === "error" ? p.danger : state === "running" ? p.running : state === "blocked" || state === "unconfirmed" ? p.warning : p.muted;
  const label = teamLeaderShowsState(team) ? t(TEAM_DISPLAY_STATUS[state]) : null;
  if (!label && !failures && !checkout && !customName && !extra) return null;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm, minWidth: 0, overflow: "hidden" }}>
      {label ? <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minWidth: 0, flexShrink: 1 }}>
        <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: color }} />
        <Text numberOfLines={1} style={{ ...TYPE.meta, color, flexShrink: 1 }}>{label}</Text>
      </View> : null}
      {failures > 0 && <Text numberOfLines={1} style={{ ...TYPE.meta, color: p.warning, flexShrink: 1 }}>{t("memberFailures", { n: failures })}</Text>}
      {checkout ? <View style={{ minWidth: extra ? BESIDE_BELOW.minWidth : 0, flexShrink: 2, flexDirection: "row", overflow: "hidden", alignItems: "center" }}>{checkout}</View> : null}
      {customName ? <Text numberOfLines={1} style={{ ...TYPE.meta, color: p.muted, flexShrink: 3 }}>{customName}</Text> : null}
      {extra ? <View style={{ minWidth: 0, flexShrink: BESIDE_BELOW.belowShrink, flexDirection: "row", overflow: "hidden", alignItems: "center" }}>{extra}</View> : null}
    </View>
  );
}

/** The heading of a role group: "Role ×N" and how many of them are running or done. It only folds
 * the group; it has no menu, archive or drag of its own (the rows under it keep theirs). */
export function TeamRoleGroupHeading({ role, count, counts, open, p }: {
  role: Pick<TeamRole, "name">; count: number; counts: { running: number; idle: number }; open: boolean; p: Palette;
}) {
  const { t } = useTranslation(teamText);
  const summary = [counts.running ? t("roleGroupRunning", { n: counts.running }) : "", counts.idle ? t("roleGroupIdle", { n: counts.idle }) : ""].filter(Boolean).join(" · ");
  // Role names are long, so the count and states sit on their own line and never get cut off with
  // the name. "Same role, N sessions" says plainly that this is a group of peers, not a parent session.
  return (
    <>
      <View style={{ width: 16, height: TITLE_LINE, alignItems: "center", justifyContent: "center" }}>
        <Icon name={open ? "ChevronDown" : "ChevronRight"} size={14} color={p.muted} />
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: ROW.lineGap }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm, minWidth: 0 }}>
          <Icon name="Users" size={13} color={p.muted} />
          <Text selectable={false} numberOfLines={1} style={{ fontSize: 14, lineHeight: TITLE_LINE, color: p.foreground, flexShrink: 1 }}>{role.name}</Text>
          <Text selectable={false} numberOfLines={1} style={{ ...TYPE.meta, color: p.muted, flexShrink: 0 }}>{`×${count}`}</Text>
        </View>
        <Text numberOfLines={1} style={{ ...TYPE.meta, color: p.muted }}>
          {t("roleGroupSessions", { n: count })}
          {summary ? <Text style={{ color: counts.running ? p.running : p.muted }}>{` · ${summary}`}</Text> : null}
        </Text>
      </View>
    </>
  );
}

/** Header is navigation, not a session row: no archive/delete or drag target of its own. */
export function TeamProjectHeading({ team, open, foldable, toggleLabel, onToggle, p }: {
  team: TeamRecord; open: boolean; foldable: boolean; toggleLabel: string; onToggle(): void; p: Palette;
}) {
  const { t } = useTranslation(teamText);
  const state = teamDisplayState(team);
  const failures = teamMemberFailures(team);
  const color = state === "error" ? p.danger : state === "running" ? p.running : state === "blocked" || state === "unconfirmed" ? p.warning : p.muted;
  return (
    <>
      {foldable ? (
        <Pressable accessibilityRole="button" accessibilityLabel={toggleLabel} accessibilityState={{ expanded: open }}
          hitSlop={5} onPress={event => { event.stopPropagation(); onToggle(); }}>
          <Icon name={open ? "ChevronDown" : "ChevronRight"} size={15} color={p.muted} />
        </Pressable>
      ) : <Icon name="Users" size={15} color={color} />}
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text selectable={false} numberOfLines={1} style={{ fontSize: 14, color: p.foreground }}>{team.composition.name}</Text>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
          {foldable ? <Icon name="Users" size={12} color={color} /> : null}
          <Text numberOfLines={1} style={{ fontSize: 12, color, flexShrink: 1 }}>{t(TEAM_DISPLAY_STATUS[state])}</Text>
          {failures > 0 && <Text numberOfLines={1} style={{ ...TYPE.meta, color: p.warning, flexShrink: 1 }}>{t("memberFailures", { n: failures })}</Text>}
        </View>
      </View>
    </>
  );
}

export function TeamWorkspaceSummary({ teams, p }: { teams: readonly TeamRecord[]; p: Palette }) {
  const { t } = useTranslation(teamText);
  if (!teams.length) return null;
  return <Text numberOfLines={1} style={{ fontSize: 12, color: p.muted }}>{t("teamCount", { n: teams.length })}</Text>;
}

/** Planned roles sit among real child rows, so they carry the tree guides and the checkout bar through. */
export function TeamWaitingRows({ team, indent, compact = false, guides = [], laneColor = null, p }: {
  team: TeamRecord; indent: number; compact?: boolean; guides?: readonly number[]; laneColor?: string | null; p: Palette;
}) {
  const { t } = useTranslation(teamText);
  return (
    <>
      {waitingRoles(team).map(({ role, queued }) => (
        <View key={role.id} accessible accessibilityLabel={role.name + " · " + (queued ? t("queuedCount", { n: queued }) : t("waitingRole"))} style={{ paddingLeft: indent, paddingVertical: compact ? 3 : 5, marginBottom: ROW.gap, flexDirection: "row", alignItems: "center", gap: 8 }}>
          {guides.map(x => <View key={x} pointerEvents="none" style={{ position: "absolute", left: x - 0.5, top: -2, bottom: -2, width: 1, backgroundColor: p.guide }} />)}
          {laneColor ? <View pointerEvents="none" style={{ position: "absolute", left: 2, top: 0, bottom: -ROW.gap, width: 3, backgroundColor: laneColor, opacity: 0.8 }} /> : null}
          <Icon name="Clock" size={13} color={p.muted} />
          <Text selectable={false} numberOfLines={1} style={{ fontSize: 12, color: p.muted, flexShrink: 1 }}>
            {role.name}{queued ? " · " + t("queuedCount", { n: queued }) : compact ? "" : " · " + t("waitingRole")}
          </Text>
        </View>
      ))}
    </>
  );
}
