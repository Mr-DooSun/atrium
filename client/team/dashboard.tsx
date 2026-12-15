import { useEffect, useRef, useState } from "react";
import { Platform, Pressable, Text, View, type LayoutChangeEvent, type ViewStyle } from "react-native";
import { useAgents, useSettings, useTranslation } from "@getpaseo/plugin/client";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import type { TeamMember, TeamRecord, TeamRole, TeamSession } from "../../shared/team/model";
import { supersededMemberFailures } from "../../shared/team/view";
import type { Palette } from "../theme";
import { providerMark } from "../provider-icons";
import { compactBucket, compactRows, compactRowSelected, compactRowTarget, pickAnimated, resolveMapView, statusDots, teamGraph, teamMapItems, teamRoleColor, sessionTone,
  COMPACT_MAP_WIDTH, MOTION_BUDGET, MOTION_MS, type CompactBucket, type CompactRow, type MapSelection, type MapView, type TeamMapItem } from "./dashboard-logic";
import type { MapNode } from "./team-map-logic";
import { NodeGraph, type NodeGraphItem } from "./team-map-view";
import { LiveDot, LivePulse, useMotionAllowed } from "./activity-indicator";
import { teamMapSettings } from "./settings";
import type { SubagentSummary } from "../../shared/subagents/rpc";
import { RADIUS, SPACE, TOUCH_TARGET, TYPE } from "../tokens";
import type { TeamSessionEntry } from "./management-logic";
import { TEAM_SESSION_STATUS } from "./status";
import { teamText } from "./strings";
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
  return <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 1 }}>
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

/** One session state that stands for a compact row's bucket, for its color and label. */
const BUCKET_STATUS = { failed: "failed", blocked: "blocked", running: "running", queued: "queued", idle: "idle" } as const satisfies Record<CompactBucket, string>;

/** "Compact | Detailed" for the map; the choice is kept on this device. */
export function useMapView(liveSessions: number) {
  // Compact or detailed, kept on this device; shown at once, then saved.
  const settings = useSettings(teamMapSettings);
  const [chosen, setChosen] = useState<MapView | null>(null);
  const view = resolveMapView(chosen ?? (settings.status === "ready" ? settings.values.view : "auto"), liveSessions);
  const chooseView = (next: MapView) => {
    setChosen(next);
    if (settings.status === "ready") void settings.save({ ...settings.values, view: next }, settings.revision);
  };
  return { view, chooseView };
}

export function MapViewToggle({ view, p, onChange }: { view: MapView; p: Palette; onChange(view: MapView): void }) {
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
export function CompactRoleRow({ row, p, wide, animate, subagentsRunning, first, bar = null, selected = false, onPress }: {
  row: Pick<CompactRow, "kind" | "counts" | "top"> & {
    role: { name: string } | null; sessions: readonly { session: { id: string; status: string } }[];
  };
  p: Palette; wide: boolean; animate: boolean; subagentsRunning: number; first: boolean;
  /** The role's color for the bar on the row's left edge (§11.4); null: neutral. */
  bar?: string | null; selected?: boolean; onPress(): void;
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
    <View testID="team-map-role-bar" pointerEvents="none" style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: 3, backgroundColor: bar ?? p.muted,
      opacity: row.kind === "waiting" ? 0.5 : 1 }} />
    {row.kind === "waiting"
      ? <View style={{ width: 14, height: 14, alignItems: "center", justifyContent: "center" }}><Icon name="CircleDashed" size={13} color={p.muted} /></View>
      : <LiveDot color={row.top ? tone(row.top) : p.muted} running={row.top === "running"} animate={animate} />}
    <Text maxFontSizeMultiplier={1.3} numberOfLines={1} style={{ flexShrink: 1, minWidth: 0, color: row.kind === "waiting" ? p.muted : p.foreground, ...TYPE.body, fontWeight: "600" }}>{name}</Text>
    {wide && row.sessions.length > 1 && <View accessible={false} style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 }}>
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
function CompactMap({ team, model, p, wide, subagents, selected, roleColor, onSelect, frameless = false }: {
  team: TeamRecord; model: TeamMapModel; p: Palette; wide: boolean; frameless?: boolean;
  subagents?: (session: TeamSession | TeamMember) => SubagentSummary | null; selected?: MapSelection | null;
  /** Each role's color, the same as on the node graph. */
  roleColor?: (roleId: string | null) => string | null; onSelect(selection: MapSelection): void;
}) {
  const allowed = useMotionAllowed();
  // A failed session another took over is left out, as the team's partial failure count leaves it out.
  const rows = compactRows(team, model, supersededMemberFailures(team));
  const animatedRef = useRef<Set<string>>(new Set());
  const animated = pickAnimated(rows.map(row => ({ id: row.key, running: row.top === "running", depth: row.kind === "leader" ? 0 : 1 })),
    { budget: MOTION_BUDGET.map, keep: animatedRef.current, reduced: !allowed });
  useEffect(() => { animatedRef.current = animated; });
  return <View testID="team-map-compact" style={{ borderRadius: RADIUS.lg, borderWidth: 1, borderColor: frameless ? "transparent" : p.guide, backgroundColor: frameless ? "transparent" : p.background, overflow: "hidden" }}>
    {rows.map((row, index) => {
      const running = subagents ? row.sessions.reduce((sum, { session }) => sum + (subagents(session)?.runningTotal ?? 0), 0) : 0;
      return <CompactRoleRow key={row.key} row={row} p={p} wide={wide} first={index === 0} animate={animated.has(row.key)} subagentsRunning={running}
        selected={compactRowSelected(row, selected)} bar={row.kind === "leader" ? null : roleColor?.(row.roleId) ?? null}
        onPress={() => { const target = compactRowTarget(row); if (target) onSelect(target); }} />;
    })}
  </View>;
}

/** A node's mark for a session the user moved to another account or model, labelled with both. */
function SwitchedMark({ team, session, p }: { team: TeamRecord; session: TeamSession | TeamMember; p: Palette }) {
  const switched = useSwitchedAiWords(team, session);
  return switched ? <View testID="team-map-switched-badge" accessible accessibilityLabel={switched.words}><Icon name="ArrowUpDown" color={p.warning} size={12} /></View> : null;
}

/** A team's session or unheld role on the node graph. */
type TeamGraphItem = TeamMapItem & NodeGraphItem;

/** The team map, from persisted logical parents only: compact rows, or the node graph
 * (docs/design/team-live-view.md §3, §11). Planner and old leads are kept apart under it. */
export function TeamMap({ team, model, p, onSelect, selected = null, modeReserve = 0, subagents, bare = false }: {
  team: TeamRecord; model: TeamMapModel; p: Palette; onSelect(selection: MapSelection): void;
  /** Just the map, as a preview in the team list: no heading, view switch or other sessions. It
   * follows the view chosen on the team screen. */
  bare?: boolean;
  /** What the details show; its node or row is marked. */
  selected?: MapSelection | null;
  /** Room a closed details panel would take from the map when it opens. The arrangement is chosen as
   * if it were open, so opening it never moves nodes to another arrangement. */
  modeReserve?: number;
  /** The AI app's own subagents running in a live session: a count beside its node and in its compact
   * row. They are not team members: no node or edge of their own. */
  subagents?: (session: TeamSession | TeamMember) => SubagentSummary | null;
}) {
  const { t } = useTranslation(teamText);
  const [width, setWidth] = useState(0);
  const narrow = width > 0 && width < COMPACT_MAP_WIDTH;
  const { view, chooseView } = useMapView(model.statusEntries.length);
  const onLayout = (event: LayoutChangeEvent) => {
    const next = Math.floor(event.nativeEvent.layout.width);
    if (next > 0 && next !== width) setWidth(next);
  };
  // The same role keeps the same color in both views (§11.4).
  const roleColor = teamRoleColor(team, p);
  const live = new Map(model.nodes.flatMap(node => node.kind === "session" && !node.historical ? [[node.id, node.entry.session] as const] : []));
  const items: TeamGraphItem[] = teamMapItems(team, model, id => {
    const session = live.get(id);
    return session && subagents ? subagents(session)?.runningTotal ?? 0 : 0;
  }).map(item => ({ ...item,
    label: item.kind === "leader" ? t("leader") : item.role?.name ?? t("role"),
    statusLabel: item.entry ? t(TEAM_SESSION_STATUS[item.entry.session.status]) : t("waitingRole"),
    roleColor: item.kind === "leader" ? null : roleColor(item.role?.id) }));
  const isSelected = (node: MapNode<TeamGraphItem>) => {
    if (!selected) return false;
    if (node.kind === "group") return selected.kind === "role" ? node.groupKey === selected.id
      : !node.expanded && node.members.some(member => member.id === selected.id);
    return node.item.kind === "waiting" ? selected.kind === "role" && node.item.role?.id === selected.id
      : selected.kind === "session" && node.item.id === selected.id;
  };
  const open = (node: MapNode<TeamGraphItem>) => {
    if (node.kind === "group") onSelect({ kind: "role", id: node.groupKey });
    else if (node.item.kind === "waiting") { if (node.item.role) onSelect({ kind: "role", id: node.item.role.id }); }
    else onSelect({ kind: "session", id: node.item.id });
  };
  const compactMap = (wide: boolean) => <CompactMap team={team} model={model} p={p} wide={wide} subagents={subagents} selected={selected}
    roleColor={roleColor} onSelect={onSelect} frameless={bare} />;
  // No card around the map (standards §2.2: no card in a card); a heading and the map itself.
  return <View onLayout={onLayout} style={{ gap: SPACE.md }}>
    {!bare && <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: SPACE.sm }}>
      <Text accessibilityRole="header" style={{ color: p.foreground, ...TYPE.heading }}>{t("teamGraph")}</Text>
      {items.length > 0 && <MapViewToggle view={view} p={p} onChange={chooseView} />}
    </View>}
    {items.length > 0 && view === "compact" && compactMap(width === 0 || !narrow)}
    {items.length > 0 && view === "detailed" && <NodeGraph items={items} p={p} isSelected={isSelected} onOpen={open} modeReserve={modeReserve}
      accessory={item => item.entry ? <SwitchedMark team={team} session={item.entry.session} p={p} /> : null} fallback={compactMap(false)} frameless={bare} />}
    {!bare && view === "detailed" && model.other.length > 0 && <View style={{ gap: 8 }}>
      <Text style={{ color: p.muted, ...TYPE.meta, fontWeight: "600" }}>{t("teamGraphOtherSessions")}</Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {model.other.map(entry => <View key={entry.session.id} style={{ flexBasis: 158, flexGrow: 1, minWidth: 0, height: TOUCH_TARGET }}>
          <NodeCard entry={entry} team={team} p={p} compact selected={selected?.kind === "session" && selected.id === entry.session.id}
            onPress={() => onSelect({ kind: "session", id: entry.session.id })} />
        </View>)}
      </View>
    </View>}
    {!bare && items.length === 0 && model.other.length === 0 &&
      <Text style={{ color: p.muted, fontSize: 13, lineHeight: 19, padding: 8 }}>{t("noSessions")}</Text>}
  </View>;
}
