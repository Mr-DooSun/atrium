import { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useSubscription, useTranslation } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { TeamRecord } from "../../shared/team/model";
import { teamSnapshots, type TeamListResult } from "../../shared/team/rpc";
import { teamDisplayState, waitingRoles, type TeamAgentView, type TeamDisplayState } from "../../shared/team/view";
import type { Palette } from "../look";
import { teamText } from "./strings";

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
      onChange([]);
    }
  }, [hostId, onChange]);
  const live = useSubscription(teamSnapshots, { hostId }, receive);
  const lost = failed || live.status === "error" || live.status === "closed";
  useEffect(() => {
    if (!lost) return;
    onChange([]);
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

export function TeamAnnotation({ view, rowTitle, p }: { view: TeamAgentView; rowTitle?: string; p: Palette }) {
  const { t } = useTranslation(teamText);
  const role = view.kind === "leader" ? t("leader") : view.kind === "previous-leader" ? t("previousLeader")
    : view.kind === "planner" ? t("planner") : view.role?.name ?? t("role");
  const state = teamDisplayState(view.team);
  const color = state === "error" ? p.danger : state === "running" ? p.running : state === "blocked" ? p.warning : p.muted;
  const parts = [view.team.composition.name, role].filter((part, i, all) => part !== rowTitle && all.indexOf(part) === i);
  if (view.kind === "leader") parts.push(t(stateLabel[state]));
  // The row title already names the team or role when Paseo displays that same name.
  if (parts.length === 0) parts.push(role);
  return (
    <View style={{ flexDirection: "row", gap: 4, alignItems: "center", minWidth: 0 }}>
      <Icon name={view.kind === "leader" ? "Crown" : "Users"} size={12} color={color} />
      <Text numberOfLines={1} style={{ fontSize: 12, color, flexShrink: 1 }}>
        {parts.join(" · ")}
      </Text>
    </View>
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
      </View>
    </>
  );
}

export function TeamWorkspaceSummary({ teams, p }: { teams: readonly TeamRecord[]; p: Palette }) {
  const { t } = useTranslation(teamText);
  if (!teams.length) return null;
  return <Text numberOfLines={1} style={{ fontSize: 12, color: p.muted }}>{t("teamCount", { n: teams.length })}</Text>;
}

export function TeamWaitingRows({ team, indent, p }: { team: TeamRecord; indent: number; p: Palette }) {
  const { t } = useTranslation(teamText);
  return (
    <>
      {waitingRoles(team).map(({ role, queued }) => (
        <View key={role.id} style={{ paddingLeft: indent, paddingVertical: 5, flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Icon name="Clock" size={13} color={p.muted} />
          <Text selectable={false} numberOfLines={1} style={{ fontSize: 12, color: p.muted, flexShrink: 1 }}>
            {role.name} · {queued ? t("queuedCount", { n: queued }) : t("waitingRole")}
          </Text>
        </View>
      ))}
    </>
  );
}
