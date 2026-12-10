import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { useSubscription, useTranslation } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { TeamRecord } from "../../shared/team/model";
import { teamSnapshots, type TeamListResult } from "../../shared/team/rpc";
import { teamDisplayState, waitingRoles, type TeamAgentView, type TeamDisplayState } from "../../shared/team/view";
import { TITLE_LINE, type Palette } from "../look";
import { providerMark } from "../provider-icons";
import { teamText } from "./strings";
import { TEAM_SESSION_STATUS } from "./status";
import { activeTeamMembers, teamSessionPresentation } from "./sidebar-logic";

export function TeamSidebarFeed({ hostId, onChange }: { hostId: string; onChange(teams: readonly TeamRecord[]): void }) {
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt(n => n + 1), []);
  return <Stream key={attempt} hostId={hostId} onChange={onChange} retry={retry} />;
}

function Stream({ hostId, onChange, retry }: { hostId: string; onChange(teams: readonly TeamRecord[]): void; retry(): void }) {
  const [failed, setFailed] = useState(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const receive = useCallback((event: TeamListResult) => {
    if (!alive.current) return;
    if (event.status === "ready" && event.collection.hostId === hostId) {
      setFailed(false);
      onChange(event.collection.teams);
    } else {
      setFailed(true);
      // Keep the last valid roster until the retry returns an authoritative snapshot.
    }
  }, [hostId, onChange]);
  const live = useSubscription(teamSnapshots, { hostId }, receive);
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
      onPress={onPress}
      hitSlop={4}
      style={({ pressed }) => ({ width: 22, height: 22, borderRadius: 5, alignItems: "center", justifyContent: "center", backgroundColor: pressed ? p.pressed : "transparent" })}
    >
      <Icon name={action === "create" ? "Users" : "Settings2"} size={14} color={p.muted} />
    </Pressable>
  );
}
const stateLabel = {
  draft: "statusDraft",
  running: "sessionRunning",
  waiting: "waitingRole",
  idle: "sessionIdle",
  blocked: "sessionBlocked",
  error: "sessionFailed",
  paused: "statusPaused",
  "completion-pending": "statusCompletionPending",
  closing: "statusClosing",
  closed: "statusClosed",
  cancelled: "statusCancelled",
} as const satisfies Record<TeamDisplayState, string>;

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

function roleTitle(view: TeamAgentView, t: (key: "leader" | "previousLeader" | "planner" | "role") => string) {
  return view.kind === "leader" ? t("leader") : view.kind === "previous-leader" ? t("previousLeader")
    : view.kind === "planner" ? t("planner") : view.role?.name ?? t("role");
}

export function useTeamRowPresentation(view: TeamAgentView | undefined, title: string | null | undefined, inOwnTeam: boolean, mergedLeader = false) {
  const { t } = useTranslation(teamText);
  return view ? teamSessionPresentation(title, view, roleTitle(view, t), inOwnTeam, mergedLeader) : undefined;
}

export function TeamAnnotation({ view, rowTitle, customName, inOwnTeam = false, p }: { view: TeamAgentView; rowTitle?: string; customName?: string; inOwnTeam?: boolean; p: Palette }) {
  const { t } = useTranslation(teamText);
  const role = roleTitle(view, t);
  const state = view.session.status;
  const color = ["failed", "creation-failed", "missing"].includes(state) ? p.danger : state === "running" || state === "creating" ? p.running : state === "blocked" ? p.warning : p.muted;
  const parts = (inOwnTeam ? [customName ?? ""] : [view.team.composition.name, role]).filter((part, i, all) => !!part && part !== rowTitle && all.indexOf(part) === i);
  parts.push(t(TEAM_SESSION_STATUS[view.session.status]));
  // The row title already names the team or role when Paseo displays that same name.
  return (
    <View style={{ flexDirection: "row", gap: 4, alignItems: "center", minWidth: 0 }}>
      <Text numberOfLines={1} style={{ fontSize: 12, color, flexShrink: 1 }}>
        {parts.join(" · ")}
      </Text>
    </View>
  );
}

/** A merged leader shows the aggregate team state, and keeps checkout information on the same line. */
export function TeamLeaderDetails({ team, customName, checkout, p }: {
  team: TeamRecord; customName?: string; checkout: ReactNode; p: Palette;
}) {
  const { t } = useTranslation(teamText);
  const state = teamDisplayState(team);
  const color = state === "error" ? p.danger : state === "running" ? p.running : state === "blocked" ? p.warning : p.muted;
  return (
    <>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, minWidth: 0 }}>
        <Text numberOfLines={1} style={{ fontSize: 12, color, flexShrink: 1 }}>{t(stateLabel[state])}</Text>
        {checkout ? <View style={{ flex: 1, minWidth: 0, flexDirection: "row", overflow: "hidden", alignItems: "center", gap: 5 }}>
          <Text style={{ color: p.muted, fontSize: 12 }}>·</Text>
          <View style={{ flex: 1, minWidth: 0 }}>{checkout}</View>
        </View> : null}
      </View>
      <Text numberOfLines={1} style={{ fontSize: 12, color: p.muted }}>{t("teamMemberSummary", activeTeamMembers(team))}</Text>
      {customName ? <Text numberOfLines={1} style={{ fontSize: 12, color: p.muted }}>{customName}</Text> : null}
    </>
  );
}

/** Header is navigation, not a session row: no archive/delete or drag target of its own. */
export function TeamProjectHeading({ team, open, foldable, toggleLabel, onToggle, p }: {
  team: TeamRecord; open: boolean; foldable: boolean; toggleLabel: string; onToggle(): void; p: Palette;
}) {
  const { t } = useTranslation(teamText);
  const state = teamDisplayState(team);
  const color = state === "error" ? p.danger : state === "running" ? p.running : state === "blocked" ? p.warning : p.muted;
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
          <Text numberOfLines={1} style={{ fontSize: 12, color, flexShrink: 1 }}>{t(stateLabel[state])}</Text>
        </View>
        <Text numberOfLines={1} style={{ fontSize: 12, color: p.muted }}>{t("teamMemberSummary", activeTeamMembers(team))}</Text>
      </View>
    </>
  );
}

export function TeamWorkspaceSummary({ teams, p }: { teams: readonly TeamRecord[]; p: Palette }) {
  const { t } = useTranslation(teamText);
  if (!teams.length) return null;
  return <Text numberOfLines={1} style={{ fontSize: 12, color: p.muted }}>{t("teamCount", { n: teams.length })}</Text>;
}

export function TeamWaitingRows({ team, indent, compact = false, p }: { team: TeamRecord; indent: number; compact?: boolean; p: Palette }) {
  const { t } = useTranslation(teamText);
  return (
    <>
      {waitingRoles(team).map(({ role, queued }) => (
        <View key={role.id} accessible accessibilityLabel={role.name + " · " + (queued ? t("queuedCount", { n: queued }) : t("waitingRole"))} style={{ paddingLeft: indent, paddingVertical: compact ? 3 : 5, flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Icon name="Clock" size={13} color={p.muted} />
          <Text selectable={false} numberOfLines={1} style={{ fontSize: 12, color: p.muted, flexShrink: 1 }}>
            {role.name}{queued ? " · " + t("queuedCount", { n: queued }) : compact ? "" : " · " + t("waitingRole")}
          </Text>
        </View>
      ))}
    </>
  );
}
