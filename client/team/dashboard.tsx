import { useEffect, useMemo, useRef, useState } from "react";
import { Platform, Pressable, Text, View, type LayoutChangeEvent, type ViewStyle } from "react-native";
import { useAgents, useSettings, useTranslation } from "@getpaseo/plugin/client";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import type { TeamMember, TeamRecord, TeamRole, TeamSession } from "../../shared/team/model";
import { supersededMemberFailures } from "../../shared/team/view";
import type { Palette } from "../theme";
import { providerMark } from "../provider-icons";
import { compactBucket, compactRows, compactRowSelected, compactRowTarget, mapMotion, motionChanges, nodeSelected, type GraphStroke, type MapSelection, graphLayout, pickAnimated, resolveMapView, statusDots, teamGraph, sessionTone, COMPACT_MAP_WIDTH, COMPACT_NODE_HEIGHT,
  MOTION_BUDGET, MOTION_MS, NODE_HEIGHT, RAIL_INDENT, type CompactBucket, type CompactRow, type MapView } from "./dashboard-logic";
import { Appear, LiveDot, LiveEdge, LivePulse, useMotionAllowed, useReducedMotion } from "./activity-indicator";
import { teamMapSettings } from "./settings";
import type { SubagentSummary } from "../../shared/subagents/rpc";
import { SubagentRows } from "../subagent-rows";
import { hasSubagentRows, subagentLinesHeight, SUBAGENT_LINES_TOP } from "../subagent-rows-logic";
import { RADIUS, SPACE, TOUCH_TARGET, TYPE } from "../tokens";
import type { TeamSessionEntry } from "./management-logic";
import { TEAM_SESSION_STATUS } from "./status";
import { teamText } from "./strings";
import { teamRoleGroupCounts } from "./sidebar-logic";
import { actualAiDiffers, actualAiGroupKey, aiIdName, parseActualAiGroupKey, switchedAiShort, type ActualAi } from "./actual-ai";
import { aiSummaryParts } from "./proposal-logic";
import type { TeamProvider } from "./ai-selection";

export type { MapSelection } from "./dashboard-logic";
export type TeamMapModel = ReturnType<typeof teamGraph>;

/** The web reads a card's selection from aria-current (react-native-web drops accessibilityState's
 * `selected` on a button); native reads accessibilityState. */
const currentItem = (selected: boolean) => (selected ? { "aria-current": "true" } : {}) as object;

/** Web only: a card's colors change over MOTION_MS.transition instead of at once (none with reduce motion). */
const CARD_TRANSITION = Platform.OS === "web"
  ? { transitionProperty: "border-color, background-color", transitionDuration: MOTION_MS.transition + "ms", transitionTimingFunction: "ease-out" } as unknown as ViewStyle
  : null;

export function SessionStatus({ status, p }: { status: TeamSessionEntry["session"]["status"]; p: Palette }) {
  const { t } = useTranslation(teamText);
  const color = sessionTone(status, p);
  return <View style={{ flexDirection: "row", alignItems: "center", gap: 5, flexShrink: 1 }}>
    <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: color }} />
    <Text maxFontSizeMultiplier={1.3} numberOfLines={1} style={{ color: p.foreground, fontSize: 12, lineHeight: 16, flexShrink: 1 }}>{t(TEAM_SESSION_STATUS[status])}</Text>
  </View>;
}

/** The AI this live session actually runs on, from Paseo's agent snapshot on the team's host and the
 * session's own workspace. Null without a live session. Read for display only; never saved. */
export function useActualAi(team: TeamRecord, session: TeamSession | TeamMember): ActualAi | null {
  const live = !!session.agentId && !!session.workspaceId && !["archived", "removed", "cancelled", "queued"].includes(session.status);
  const groups = useAgents({
    where: agent => live && agent.ref.hostId === team.hostId && agent.id === session.agentId && agent.workspaceId === session.workspaceId,
    groupBy: agent => actualAiGroupKey(agent),
  });
  return groups.length === 1 ? parseActualAiGroupKey(String(groups[0].key)) : null;
}

/** When the user switched the session's account or model: the full "Actual: X (approved: Y)" for
 * accessibility labels, and the card's short parts (accounts, models only if they differ). */
function useSwitchedAiWords(team: TeamRecord, session: TeamSession | TeamMember): { actual: ActualAi; words: string; short: { actual: string; approved: string } } | null {
  const { t } = useTranslation(teamText);
  const actual = useActualAi(team, session);
  if (!actualAiDiffers(session.ai, actual)) return null;
  const short = switchedAiShort(session.ai, actual);
  return { actual, words: `${t("actualAi", { ai: aiIdName(actual) })} (${t("approvedAi", { ai: aiIdName(session.ai) })})`,
    short: { actual: t("actualAiShort", { ai: short.actual }), approved: t("approvedAiShort", { ai: short.approved }) } };
}

/** Session details: the approved AI, or the actual AI first with the approved one beside it. */
export function SessionAi({ team, session, providers, p }: { team: TeamRecord; session: TeamSession | TeamMember; providers?: readonly TeamProvider[]; p: Palette }) {
  const { t } = useTranslation(teamText);
  const actual = useActualAi(team, session);
  const words = { providerDefault: t("providerDefault"), modeChoiceRequired: t("modeChoiceRequired") };
  const approved = aiSummaryParts(session.ai, providers, words).join(" · ");
  const style = { color: p.muted, fontSize: TYPE.control.fontSize, lineHeight: TYPE.control.lineHeight, flexShrink: 1 } as const;
  if (!actualAiDiffers(session.ai, actual)) return <Text style={style}>{approved}</Text>;
  const now = aiSummaryParts({ ...actual, thinkingOptionId: null, modeId: null }, providers, words).join(" · ");
  return <View style={{ gap: 2 }}>
    <Text style={{ ...style, color: p.warning }}>{t("actualAi", { ai: now })}</Text>
    <Text style={style}>{t("approvedAi", { ai: approved })}</Text>
  </View>;
}

function NodeCard({ entry, team, p, historical, compact = false, selected = false, pulse = false, flash = false, transition = false, onPress }: {
  entry: TeamSessionEntry; team: TeamRecord; p: Palette; historical?: boolean; compact?: boolean;
  /** Shown in the details panel or sheet. */
  selected?: boolean;
  /** Its running mark breathes (within the map's motion budget). */
  pulse?: boolean;
  /** It just arrived in a state that needs attention: the mark brightens twice. */
  flash?: boolean;
  /** Its colors change smoothly (web, without reduce motion). */
  transition?: boolean; onPress(): void;
}) {
  const { t } = useTranslation(teamText);
  const { kind, session } = entry;
  const title = kind === "member" ? team.composition.roles.find(role => role.id === entry.session.roleId)?.name ?? t("role")
    : t(kind === "leader" ? "leader" : kind === "planner" ? "planner" : "previousLeader");
  // A session the user moved to another account or model shows the AI it actually runs on.
  const switched = useSwitchedAiWords(team, session);
  const mark = providerMark(switched?.actual.providerId ?? session.ai.providerId);
  const color = sessionTone(session.status, p);
  const [focused, setFocused] = useState(false);
  const [hovered, setHovered] = useState(false);
  const attention = !historical && ["running", "blocked", "failed", "creation-failed", "missing", "creating", "queued"].includes(session.status);
  // A member shows its task; the lead shows what the whole team is for, so every card uses its
  // fixed map height the same way (QA-2-02). Planner and past leads stay title and status.
  const task = kind === "member" ? entry.session.task : kind === "leader" ? team.composition.goal : null;
  // The provider logo says which AI runs it; the model name stays in the accessibility label.
  const logo = kind === "leader" ? <Icon name="Network" color={p.foreground} size={15} />
    : mark ? <Icon icon={{ svg: mark.svg }} size={15} color={mark.color ?? p.muted} /> : <Icon name="Bot" color={p.foreground} size={15} />;
  const strong = focused || selected;
  // Selected reads in the foreground color, never the running color, so a running card that is
  // selected still differs from one that is not.
  return <Pressable accessibilityRole="button" accessibilityState={{ selected }} {...currentItem(selected)} accessibilityLabel={[title, t(TEAM_SESSION_STATUS[session.status]), ...(switched ? [switched.words] : [session.ai.providerId, session.ai.modelId]), task].filter(Boolean).join(" · ")}
    onPress={onPress} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
    onHoverIn={() => setHovered(true)} onHoverOut={() => setHovered(false)}
    style={({ pressed }) => ({ flex: 1, minWidth: 0, borderRadius: RADIUS.lg, borderWidth: strong ? 2 : 1,
      borderColor: selected ? p.foreground : focused || hovered ? p.running : historical ? p.muted : attention ? color : p.guide,
      borderStyle: historical && !selected ? "dashed" : "solid", backgroundColor: pressed ? p.pressed : hovered || selected ? p.selected : p.hover,
      paddingHorizontal: strong ? SPACE.md - 1 : SPACE.md, paddingVertical: compact ? 0 : strong ? SPACE.sm - 1 : SPACE.sm, gap: SPACE.xs,
      justifyContent: "center", overflow: "hidden", ...(transition ? CARD_TRANSITION : null) })}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm, minWidth: 0 }}>
      {compact ? <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: color }} /> : null}
      {logo}
      <Text maxFontSizeMultiplier={1.3} numberOfLines={1} style={{ flex: 1, minWidth: 0, color: p.foreground, ...TYPE.body, fontWeight: "600" }}>{title}</Text>
      {compact && switched ? <View testID="team-map-switched-badge" accessible accessibilityLabel={switched.words}><Icon name="ArrowUpDown" color={p.warning} size={13} /></View> : null}
      <Icon name="ChevronRight" color={hovered ? p.running : p.muted} size={14} />
    </View>
    {!compact && <SessionStatus status={session.status} p={p} />}
    {/* One line: only the actual part may shrink, so the approved account always stays readable. */}
    {!compact && switched && <View testID="team-map-switched-ai" style={{ flexDirection: "row", minWidth: 0 }}>
      <Text numberOfLines={1} maxFontSizeMultiplier={1.3} style={{ color: p.warning, ...TYPE.meta, flexShrink: 1, minWidth: 0 }}>{switched.short.actual}</Text>
      <Text numberOfLines={1} maxFontSizeMultiplier={1.3} style={{ color: p.muted, ...TYPE.meta, flexShrink: 0 }}>{" · " + switched.short.approved}</Text>
    </View>}
    {/* The attention bar: breathes while running (budget allowing), brightens when trouble arrives. */}
    {attention && <LivePulse animate={pulse && session.status === "running"} flash={flash} flashKey={session.status}
      style={{ position: "absolute", left: 0, top: compact ? 8 : 12, bottom: compact ? 8 : 12, width: 3, backgroundColor: color, borderRadius: 3 }} />}
    {!compact && !!task && <Text numberOfLines={switched ? 1 : 2} maxFontSizeMultiplier={1.3} style={{ color: p.muted, ...TYPE.meta }}>{task}</Text>}
  </Pressable>;
}

/** The heading card of a role group: the role, how many sessions it runs and their states. It is
 * drawn flat (no fill) so it never reads as a session; pressing it shows the role. */
function RoleGroupCard({ role, members, p, compact = false, selected = false, onPress }: {
  role: TeamRole; members: readonly TeamSessionEntry[]; p: Palette; compact?: boolean; selected?: boolean; onPress(): void;
}) {
  const { t } = useTranslation(teamText);
  const [focused, setFocused] = useState(false);
  const [hovered, setHovered] = useState(false);
  const counts = teamRoleGroupCounts(members.map(({ session }) => session));
  const sessions = t("roleGroupSessions", { n: members.length });
  const summary = [counts.running ? t("roleGroupRunning", { n: counts.running }) : "", counts.idle ? t("roleGroupIdle", { n: counts.idle }) : ""].filter(Boolean).join(" · ");
  const strong = focused || selected;
  return <Pressable accessibilityRole="button" accessibilityState={{ selected }} {...currentItem(selected)} accessibilityLabel={[role.name, sessions, summary].filter(Boolean).join(" · ")}
    onPress={onPress} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
    onHoverIn={() => setHovered(true)} onHoverOut={() => setHovered(false)}
    style={({ pressed }) => ({ flex: 1, minWidth: 0, borderRadius: RADIUS.lg, borderWidth: strong ? 2 : 1,
      borderColor: selected ? p.foreground : focused || hovered ? p.running : p.guide, backgroundColor: pressed ? p.pressed : selected ? p.selected : p.background,
      paddingHorizontal: strong ? SPACE.md - 1 : SPACE.md, paddingVertical: compact ? 0 : strong ? SPACE.sm - 1 : SPACE.sm, gap: SPACE.xs,
      justifyContent: "center", overflow: "hidden" })}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm, minWidth: 0 }}>
      <Icon name="Users" color={p.muted} size={15} />
      <Text maxFontSizeMultiplier={1.3} numberOfLines={1} style={{ flexShrink: 1, minWidth: 0, color: p.foreground, ...TYPE.body, fontWeight: "600" }}>{role.name}</Text>
      <Text maxFontSizeMultiplier={1.3} numberOfLines={1} style={{ flexShrink: 0, color: p.muted, ...TYPE.meta }}>{"×" + members.length}</Text>
    </View>
    {!compact && <Text maxFontSizeMultiplier={1.3} numberOfLines={1} style={{ color: p.muted, ...TYPE.meta }}>{sessions}</Text>}
    {!compact && !!summary && <Text maxFontSizeMultiplier={1.3} numberOfLines={1} style={{ color: counts.running ? p.running : p.muted, ...TYPE.meta }}>{summary}</Text>}
  </Pressable>;
}

function WaitingRole({ role, p, selected = false, onPress }: { role: TeamRole; p: Palette; selected?: boolean; onPress(): void }) {
  const { t } = useTranslation(teamText);
  const [focused, setFocused] = useState(false);
  return <Pressable accessibilityRole="button" accessibilityState={{ selected }} {...currentItem(selected)} accessibilityLabel={role.name + " · " + t("waitingRole")}
    onFocus={() => setFocused(true)} onBlur={() => setFocused(false)} onPress={onPress}
    style={({ pressed }) => ({ flexBasis: 158, flexGrow: 1, maxWidth: "100%", minWidth: 0, padding: selected ? 11 : 12, borderRadius: 12,
      borderColor: selected ? p.foreground : focused ? p.running : p.guide, borderWidth: selected ? 2 : 1, borderStyle: selected ? "solid" : "dashed",
      backgroundColor: pressed ? p.pressed : selected ? p.selected : p.background, gap: 5 })}>
    <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
      <Icon name="CircleDashed" size={16} color={p.muted} />
      <Text style={{ color: p.foreground, fontSize: 13, fontWeight: "600", flex: 1 }}>{role.name}</Text>
      <Icon name="ChevronRight" size={14} color={p.muted} />
    </View>
    <Text style={{ color: p.muted, fontSize: 12, lineHeight: 17 }}>{t("waitingRole")}</Text>
  </Pressable>;
}

/** How deep each node sits under the map's roots (the lead is 0). */
function nodeDepths(nodes: TeamMapModel["nodes"]): Map<string, number> {
  const byId = new Map(nodes.map(node => [node.id, node]));
  const depths = new Map<string, number>();
  const depthOf = (id: string, seen: Set<string>): number => {
    const known = depths.get(id);
    if (known !== undefined) return known;
    const parent = byId.get(id)?.parentId;
    const value = parent && byId.has(parent) && !seen.has(parent) ? depthOf(parent, seen.add(id)) + 1 : 0;
    depths.set(id, value);
    return value;
  };
  for (const node of nodes) depthOf(node.id, new Set());
  return depths;
}

/** One session state that stands for a compact row's bucket, for its color and label. */
const BUCKET_STATUS = { failed: "failed", blocked: "blocked", running: "running", queued: "queued", idle: "idle" } as const satisfies Record<CompactBucket, string>;

/** "Compact | Detailed" for the map; the choice is kept on this device. */
function MapViewToggle({ view, p, onChange }: { view: MapView; p: Palette; onChange(view: MapView): void }) {
  const { t } = useTranslation(teamText);
  // Pick one of two: a radio group, which the web reads out with aria-checked.
  return <View testID="team-map-view-toggle" accessibilityRole="radiogroup" accessibilityLabel={t("mapView")}
    style={{ flexDirection: "row", borderRadius: RADIUS.md, borderWidth: 1, borderColor: p.guide, padding: SPACE.xxs, gap: SPACE.xxs }}>
    {(["compact", "detailed"] as const).map(option => {
      const selected = option === view;
      return <Pressable key={option} accessibilityRole="radio" accessibilityState={{ checked: selected }} aria-checked={selected}
        accessibilityLabel={t(option === "compact" ? "mapViewCompact" : "mapViewDetailed")}
        hitSlop={{ top: 6, bottom: 6 }} onPress={() => { if (!selected) onChange(option); }}
        style={({ pressed }) => ({ minHeight: 32, paddingHorizontal: SPACE.md, borderRadius: RADIUS.sm,
          alignItems: "center", justifyContent: "center", backgroundColor: selected ? p.selected : pressed ? p.pressed : "transparent" })}>
        <Text maxFontSizeMultiplier={1.3} numberOfLines={1} style={{ color: selected ? p.foreground : p.muted, ...TYPE.control }}>
          {t(option === "compact" ? "mapViewCompact" : "mapViewDetailed")}
        </Text>
      </Pressable>;
    })}
  </View>;
}

/** A compact map row: the role's state, its name, a dot per session (wide maps only) and how many
 * sessions are in each state. Pressing it shows its only session, or the role. */
function CompactRoleRow({ row, p, wide, animate, subagentsRunning, first, selected = false, onPress }: {
  row: CompactRow; p: Palette; wide: boolean; animate: boolean; subagentsRunning: number; first: boolean; selected?: boolean; onPress(): void;
}) {
  const { t } = useTranslation(teamText);
  const [focused, setFocused] = useState(false);
  const [hovered, setHovered] = useState(false);
  const name = row.kind === "leader" ? t("leader") : row.role?.name ?? t("role");
  const tone = (bucket: CompactBucket) => sessionTone(BUCKET_STATUS[bucket], p);
  // A role with one session says its state; more say how many are in each.
  const counts = row.counts.map(({ bucket, count }) => ({ bucket, text: t(TEAM_SESSION_STATUS[BUCKET_STATUS[bucket]]) + (row.sessions.length > 1 ? " " + count : "") }));
  const subagents = subagentsRunning > 0 ? t("mapSubagentsRunning", { n: subagentsRunning }) : "";
  const dots = statusDots(row.sessions);
  const label = [name, row.sessions.length > 1 ? t("roleGroupSessions", { n: row.sessions.length }) : "",
    ...(row.kind === "waiting" ? [t("waitingRole")] : counts.map(({ text }) => text)), subagents].filter(Boolean).join(" · ");
  return <Pressable testID="team-map-compact-row" accessibilityRole="button" accessibilityState={{ selected }} {...currentItem(selected)} accessibilityLabel={label} onPress={onPress}
    onFocus={() => setFocused(true)} onBlur={() => setFocused(false)} onHoverIn={() => setHovered(true)} onHoverOut={() => setHovered(false)}
    style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: SPACE.sm, minHeight: TOUCH_TARGET, minWidth: 0,
      paddingHorizontal: SPACE.md, borderTopWidth: first ? 0 : 1, borderColor: p.guide,
      backgroundColor: pressed ? p.pressed : selected ? p.selected : hovered ? p.hover : "transparent",
      ...(focused || selected ? { outlineColor: selected ? p.foreground : p.running, outlineWidth: 2, outlineStyle: "solid", outlineOffset: -2 } : {}) })}>
    {row.kind === "waiting"
      ? <View style={{ width: 14, height: 14, alignItems: "center", justifyContent: "center" }}><Icon name="CircleDashed" size={13} color={p.muted} /></View>
      : <LiveDot color={row.top ? tone(row.top) : p.muted} running={row.top === "running"} animate={animate} />}
    <Text maxFontSizeMultiplier={1.3} numberOfLines={1} style={{ flexShrink: 1, minWidth: 0, color: row.kind === "waiting" ? p.muted : p.foreground, ...TYPE.body, fontWeight: "600" }}>{name}</Text>
    {wide && row.sessions.length > 1 && <View accessible={false} style={{ flexDirection: "row", alignItems: "center", gap: 3, flexShrink: 0 }}>
      {dots.shown.map(({ session }) => <View key={session.id} style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: tone(compactBucket(session.status)) }} />)}
      {dots.more > 0 && <Text maxFontSizeMultiplier={1.3} style={{ color: p.muted, ...TYPE.caption }}>{"+" + dots.more}</Text>}
    </View>}
    <View style={{ flex: 1, minWidth: SPACE.sm }} />
    <Text maxFontSizeMultiplier={1.3} numberOfLines={1} style={{ flexShrink: 1, minWidth: 0, color: p.muted, ...TYPE.meta, textAlign: "right" }}>
      {row.kind === "waiting" ? t("waitingRole") : counts.map(({ bucket, text }, index) => <Text key={bucket}
        style={{ color: bucket === "idle" ? p.muted : tone(bucket) }}>{(index ? " · " : "") + text}</Text>)}
      {subagents ? (row.kind === "waiting" || counts.length ? " · " : "") + subagents : null}
    </Text>
    <Icon name="ChevronRight" color={hovered ? p.running : p.muted} size={14} />
  </Pressable>;
}

/** The compact map: one row per role, the lead first (docs/design/team-live-view.md §3). */
function CompactMap({ team, model, p, wide, subagents, selected, onSelect }: {
  team: TeamRecord; model: TeamMapModel; p: Palette; wide: boolean;
  subagents?: (session: TeamSession | TeamMember) => SubagentSummary | null; selected?: MapSelection | null; onSelect(selection: MapSelection): void;
}) {
  const allowed = useMotionAllowed();
  // A failed session another took over is left out, as the team's partial failure count leaves it out.
  const rows = compactRows(team, model, supersededMemberFailures(team));
  const animatedRef = useRef<Set<string>>(new Set());
  const animated = pickAnimated(rows.map(row => ({ id: row.key, running: row.top === "running", depth: row.kind === "leader" ? 0 : 1 })),
    { budget: MOTION_BUDGET.map, keep: animatedRef.current, reduced: !allowed });
  useEffect(() => { animatedRef.current = animated; });
  return <View testID="team-map-compact" style={{ borderRadius: RADIUS.lg, borderWidth: 1, borderColor: p.guide, backgroundColor: p.background, overflow: "hidden" }}>
    {rows.map((row, index) => {
      const running = subagents ? row.sessions.reduce((sum, { session }) => sum + (subagents(session)?.runningTotal ?? 0), 0) : 0;
      return <CompactRoleRow key={row.key} row={row} p={p} wide={wide} first={index === 0} animate={animated.has(row.key)} subagentsRunning={running}
        selected={compactRowSelected(row, selected)}
        onPress={() => { const target = compactRowTarget(row); if (target) onSelect(target); }} />;
    })}
  </View>;
}

/** Responsive delegation map, based only on persisted logical parents. Planner and old leaders
 * are kept separate; role reservations are visibly distinct from real session nodes. */
export function TeamMap({ team, model, p, onSelect, selected = null, modeReserve = 0, subagents, onOpenAgent }: {
  team: TeamRecord; model: TeamMapModel; p: Palette; onSelect(selection: MapSelection): void;
  /** What the details show; its card or row is marked. */
  selected?: MapSelection | null;
  /** Room a closed details panel would take from the map when it opens. The arrangement is chosen as
   * if it were open, so opening it never moves cards to another arrangement. */
  modeReserve?: number;
  /** The AI app's own subagents running in a live session, drawn as light lines under its card like
   * in the sidebar. They are not team members: no card, edge or count of their own. */
  subagents?: (session: TeamSession | TeamMember) => SubagentSummary | null;
  /** Opens a session's conversation, from one of its subagent lines. */
  onOpenAgent?: (agentId: string) => void;
}) {
  const { t } = useTranslation(teamText);
  const [width, setWidth] = useState(0);
  // Narrow maps use one-row cards so the relationships stay visible on a phone (QA-1-02).
  const compact = width > 0 && width < COMPACT_MAP_WIDTH;
  // Compact or detailed, kept on this device; shown at once, then saved.
  const settings = useSettings(teamMapSettings);
  const [chosen, setChosen] = useState<MapView | null>(null);
  const view = resolveMapView(chosen ?? (settings.status === "ready" ? settings.values.view : "auto"), model.statusEntries.length);
  const chooseView = (next: MapView) => {
    setChosen(next);
    if (settings.status === "ready") void settings.save({ ...settings.values, view: next }, settings.revision);
  };
  const summaries = new Map<string, SubagentSummary>();
  if (subagents) for (const node of model.nodes) {
    if (node.kind !== "session" || node.historical) continue;
    const summary = subagents(node.entry.session);
    if (summary && hasSubagentRows(summary)) summaries.set(node.id, summary);
  }
  const room = new Map([...summaries].map(([id, summary]) => [id, subagentLinesHeight(summary)] as const));
  // Only the room each card needs changes the layout, not every update of a line's text.
  const roomKey = [...room].map(([id, height]) => id + ":" + height).join("|");
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `room` is what `roomKey` spells out.
  const available = Math.max(1, (width || 220) - 24);
  const layout = useMemo(() => graphLayout(model.nodes, available, compact ? COMPACT_NODE_HEIGHT : NODE_HEIGHT, id => room.get(id) ?? 0,
    Math.max(1, available - modeReserve)), [model.nodes, width, compact, roomKey, modeReserve]);
  const onLayout = (event: LayoutChangeEvent) => {
    const next = Math.floor(event.nativeEvent.layout.width);
    if (next > 0 && next !== width) setWidth(next);
  };
  // A role group's edge is lit while any of its members runs.
  const runningIds = new Set(model.nodes.filter(node => node.kind === "session"
    ? node.entry.session.status === "running" : node.members.some(({ session }) => session.status === "running")).map(node => node.id));
  // Motion (docs/design/team-live-view.md §5): within the map's budget, none with reduce motion or
  // while the screen is hidden. The rest of the running cards and edges look the same, standing still.
  const allowed = useMotionAllowed();
  const reduced = useReducedMotion();
  const depth = nodeDepths(model.nodes);
  const runningSince = useRef(new Map<string, number>());
  for (const id of [...runningSince.current.keys()]) if (!runningIds.has(id)) runningSince.current.delete(id);
  for (const id of runningIds) if (!runningSince.current.has(id)) runningSince.current.set(id, Date.now());
  const kept = useRef<{ flows: Set<string>; pulses: Set<string> }>({ flows: new Set(), pulses: new Set() });
  const motion = mapMotion(model.nodes.map(node => ({ id: node.id, running: runningIds.has(node.id), depth: depth.get(node.id) ?? 0,
    changedAt: runningSince.current.get(node.id), card: node.kind === "session" && !node.historical })),
  { reduced: !allowed, selected: selected?.kind === "session" ? selected.id : null, keep: kept.current });
  useEffect(() => { kept.current = motion; });
  // Cards that joined, and cards that just ran into trouble, since the map last drew.
  const statuses = new Map(model.nodes.map(node => [node.id, node.kind === "session" ? node.entry.session.status : "group"] as const));
  const previous = useRef<ReadonlyMap<string, string> | null>(null);
  const changes = reduced ? { appear: new Set<string>(), flash: new Set<string>() } : motionChanges(previous.current, statuses);
  useEffect(() => { previous.current = statuses; });
  // One connection per child: its segments, drawn neutral first so a shared stem never hides a running one.
  const edges = new Map<string, GraphStroke[]>();
  for (const stroke of layout.strokes) edges.set(stroke.childId, [...edges.get(stroke.childId) ?? [], stroke]);
  const edgeList = [...edges].sort(([a], [b]) => Number(runningIds.has(a)) - Number(runningIds.has(b)));
  const graph = <View testID="atrium-team-delegation-graph" style={{ width: layout.width, height: layout.height + 36, position: "relative", backgroundColor: p.background, marginHorizontal: 12 }}>
    {/* Subtle native grid, bounded in complexity even for large/deep teams. */}
    {Array.from({ length: Math.min(64, Math.ceil(layout.width / 28)) }, (_, index) => {
      const x = index * Math.max(28, Math.ceil(layout.width / 64));
      return <View key={"x:" + index} pointerEvents="none" style={{ position: "absolute", top: 0, bottom: 0, left: x, width: 1, backgroundColor: p.muted, opacity: 0.075 }} />;
    })}
    {Array.from({ length: Math.min(80, Math.ceil((layout.height + 36) / 28)) }, (_, index) => {
      const y = index * Math.max(28, Math.ceil((layout.height + 36) / 80));
      return <View key={"y:" + index} pointerEvents="none" style={{ position: "absolute", left: 0, right: 0, top: y, height: 1, backgroundColor: p.muted, opacity: 0.075 }} />;
    })}
    {edgeList.map(([childId, segments]) => {
      const running = runningIds.has(childId);
      // Every connector is a persisted delegation link; accent only if its actual child is running.
      return <Appear key={"edge:" + childId} fresh={changes.appear.has(childId)} rise={false} passThrough style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0 }}>
        <LiveEdge segments={segments.map(({ x, y, width, height }) => ({ x, y: y + 18, width, height }))}
          color={running ? p.running : p.muted} running={running} animate={motion.flows.has(childId)} />
      </Appear>;
    })}
    {layout.placements.filter(({ node }) => node.parentId && layout.strokes.some(edge => edge.childId === node.id)).map(({ node, x, y, width, height }) => {
      const branch = layout.mode === "branch";
      const running = runningIds.has(node.id);
      return <View key={"port:" + node.id} pointerEvents="none" style={{ position: "absolute",
        left: branch ? x + width / 2 - 4 : x - 4, top: 18 + (branch ? y - 4 : y + height / 2 - 4), width: 8, height: 8,
        borderRadius: 4, borderWidth: 2, borderColor: running ? p.running : p.muted, backgroundColor: p.background }} />;
    })}
    {layout.placements.map(({ node, x, y, width, height }) => <Appear key={node.id} fresh={changes.appear.has(node.id)}
      style={{ position: "absolute", left: x, top: y + 18, width, height }}>
      {node.kind === "session"
        ? <NodeCard team={team} entry={node.entry} p={p} historical={node.historical} compact={compact} selected={nodeSelected(node, selected)}
          pulse={motion.pulses.has(node.id)} flash={changes.flash.has(node.id)} transition={!reduced}
          onPress={() => onSelect({ kind: "session", id: node.entry.session.id })} />
        : <RoleGroupCard role={node.role} members={node.members} p={p} compact={compact} selected={nodeSelected(node, selected)}
          onPress={() => onSelect({ kind: "role", id: node.role.id })} />}
    </Appear>)}
    {layout.placements.map(({ node, x, y, width, height, below }) => {
      const summary = summaries.get(node.id);
      const agentId = node.kind === "session" ? node.entry.session.agentId : null;
      if (!summary || !agentId || below <= 0) return null;
      // Rail mode: in by one level, right of the rail that runs down to this card's children.
      const inset = layout.mode === "rail" ? RAIL_INDENT : 0;
      return <View key={"subagents:" + node.id} testID="team-map-subagents"
        style={{ position: "absolute", left: x + inset, top: y + 18 + height + SUBAGENT_LINES_TOP, width: width - inset, height: below - SUBAGENT_LINES_TOP, overflow: "hidden" }}>
        <SubagentRows summary={summary} p={p}
          parent={{ kind: "agent", hostId: team.hostId, id: agentId, key: JSON.stringify([team.hostId, agentId]) }}
          onOpenParent={onOpenAgent ? () => onOpenAgent(agentId) : undefined}
          placement={{ indent: 0, guides: [], laneColor: null }} />
      </View>;
    })}
  </View>;
  // No card around the map (standards §2.2: no card in a card); a heading and the map itself.
  return <View style={{ gap: SPACE.md }}>
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: SPACE.sm }}>
      <Text accessibilityRole="header" style={{ color: p.foreground, ...TYPE.heading }}>{t("teamGraph")}</Text>
      {model.nodes.length > 0 && <MapViewToggle view={view} p={p} onChange={chooseView} />}
    </View>
    {model.nodes.length > 0 && view === "compact" && <View onLayout={onLayout}>
      <CompactMap team={team} model={model} p={p} wide={width === 0 || !compact} subagents={subagents} selected={selected} onSelect={onSelect} />
    </View>}
    {model.nodes.length > 0 && view === "detailed" && <View onLayout={onLayout} style={{ alignSelf: "stretch", minWidth: 0, minHeight: (compact ? COMPACT_NODE_HEIGHT : NODE_HEIGHT) + 36, borderRadius: RADIUS.lg, borderWidth: 1, borderColor: p.guide, backgroundColor: p.background, overflow: "hidden" }}>
      {/* Wait for the actual container measure; the panel can be narrower than the window. */}
      {width > 0 && (layout.width + 24 > width
        ? <ScrollView horizontal showsHorizontalScrollIndicator>{graph}</ScrollView>
        : graph)}
    </View>}
    {view === "detailed" && model.other.length > 0 && <View style={{ gap: 8 }}>
      <Text style={{ color: p.muted, ...TYPE.meta, fontWeight: "600" }}>{t("teamGraphOtherSessions")}</Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {model.other.map(entry => <View key={entry.session.id} style={{ flexBasis: 158, flexGrow: 1, minWidth: 0, height: compact ? COMPACT_NODE_HEIGHT : NODE_HEIGHT }}>
          <NodeCard entry={entry} team={team} p={p} compact={compact} selected={selected?.kind === "session" && selected.id === entry.session.id}
            onPress={() => onSelect({ kind: "session", id: entry.session.id })} />
        </View>)}
      </View>
    </View>}
    {(view === "detailed" || model.nodes.length === 0) && model.waiting.length > 0 && <View style={{ gap: 8 }}>
      <Text style={{ color: p.muted, ...TYPE.meta, fontWeight: "600" }}>{t("teamGraphUnassigned")}</Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {model.waiting.map(role => <WaitingRole key={role.id} role={role} p={p} selected={selected?.kind === "role" && selected.id === role.id}
          onPress={() => onSelect({ kind: "role", id: role.id })} />)}
      </View>
    </View>}
    {model.nodes.length === 0 && model.other.length === 0 && model.waiting.length === 0 &&
      <Text style={{ color: p.muted, fontSize: 13, lineHeight: 19, padding: 8 }}>{t("noSessions")}</Text>}
  </View>;
}
