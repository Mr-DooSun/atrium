import { useMemo, useState } from "react";
import { Pressable, Text, View, type LayoutChangeEvent } from "react-native";
import { useTranslation } from "@getpaseo/plugin/client";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import type { TeamRecord, TeamRole } from "../../shared/team/model";
import type { Palette } from "../theme";
import { providerMark } from "../provider-icons";
import { graphLayout, teamGraph, sessionTone, NODE_HEIGHT } from "./dashboard-logic";
import type { TeamSessionEntry } from "./management-logic";
import { TEAM_SESSION_STATUS } from "./status";
import { teamText } from "./strings";

export type MapSelection = { kind: "session" | "role"; id: string };
export type TeamMapModel = ReturnType<typeof teamGraph>;

export function SessionStatus({ status, p }: { status: TeamSessionEntry["session"]["status"]; p: Palette }) {
  const { t } = useTranslation(teamText);
  const color = sessionTone(status, p);
  return <View style={{ flexDirection: "row", alignItems: "center", gap: 5, flexShrink: 1 }}>
    <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: color }} />
    <Text maxFontSizeMultiplier={1.3} numberOfLines={1} style={{ color: p.foreground, fontSize: 12, lineHeight: 16, flexShrink: 1 }}>{t(TEAM_SESSION_STATUS[status])}</Text>
  </View>;
}

function NodeCard({ entry, team, p, historical, onPress }: {
  entry: TeamSessionEntry; team: TeamRecord; p: Palette; historical?: boolean; onPress(): void;
}) {
  const { t } = useTranslation(teamText);
  const { kind, session } = entry;
  const title = kind === "member" ? team.composition.roles.find(role => role.id === entry.session.roleId)?.name ?? t("role")
    : t(kind === "leader" ? "leader" : kind === "planner" ? "planner" : "previousLeader");
  const mark = providerMark(session.ai.providerId);
  const color = sessionTone(session.status, p);
  const [focused, setFocused] = useState(false);
  const [hovered, setHovered] = useState(false);
  const attention = !historical && ["running", "blocked", "failed", "creation-failed", "missing", "creating", "queued"].includes(session.status);
  return <Pressable accessibilityRole="button" accessibilityLabel={[title, t(TEAM_SESSION_STATUS[session.status]), session.ai.providerId, session.ai.modelId, kind === "member" ? entry.session.task : null].filter(Boolean).join(" · ")}
    onPress={onPress} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
    onHoverIn={() => setHovered(true)} onHoverOut={() => setHovered(false)}
    style={({ pressed }) => ({ flex: 1, minWidth: 0, borderRadius: 12, borderWidth: focused ? 2 : 1,
      borderColor: focused || hovered ? p.running : historical ? p.muted : attention ? color : kind === "leader" ? p.muted : p.guide,
      borderStyle: historical ? "dashed" : "solid", backgroundColor: pressed ? p.pressed : hovered ? p.selected : p.hover,
      paddingHorizontal: focused ? 11 : 12, paddingVertical: focused ? 7 : 8, gap: 5, justifyContent: "center",
      shadowColor: attention ? color : p.background, shadowOpacity: attention ? 0.14 : 0.2, shadowRadius: attention ? 13 : 6, shadowOffset: { width: 0, height: 3 }, overflow: "hidden" })}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minWidth: 0 }}>
      <View style={{ width: 30, height: 30, borderRadius: 9, alignItems: "center", justifyContent: "center", backgroundColor: attention ? color : p.background }}>
        <Icon name={kind === "leader" ? "Network" : "Bot"} color={attention ? p.background : p.foreground} size={17} />
      </View>
      <Text maxFontSizeMultiplier={1.3} numberOfLines={1} style={{ flex: 1, minWidth: 0, color: p.foreground, fontWeight: "700", fontSize: 15 }}>{title}</Text>
      <Icon name="ChevronRight" color={hovered ? p.running : p.muted} size={14} />
    </View>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 5, minWidth: 0 }}>
      {mark && <Icon icon={{ svg: mark.svg }} size={12} color={mark.color ?? p.muted} />}
      <Text numberOfLines={1} maxFontSizeMultiplier={1.3} style={{ color: p.muted, fontSize: 12, lineHeight: 16, flex: 1, minWidth: 0 }}>{session.ai.modelId ?? session.ai.providerId}</Text>
    </View>
    <SessionStatus status={session.status} p={p} />
    {attention && <View pointerEvents="none" style={{ position: "absolute", left: 0, top: 12, bottom: 12, width: 3, backgroundColor: color, borderRadius: 3 }} />}
    {kind === "member" && <Text numberOfLines={2} maxFontSizeMultiplier={1.3} style={{ color: p.muted, fontSize: 12, lineHeight: 16 }}>{entry.session.task}</Text>}
  </Pressable>;
}

function WaitingRole({ role, p, onPress }: { role: TeamRole; p: Palette; onPress(): void }) {
  const { t } = useTranslation(teamText);
  const [focused, setFocused] = useState(false);
  return <Pressable accessibilityRole="button" accessibilityLabel={role.name + " · " + t("waitingRole")}
    onFocus={() => setFocused(true)} onBlur={() => setFocused(false)} onPress={onPress}
    style={({ pressed }) => ({ flexBasis: 158, flexGrow: 1, maxWidth: "100%", minWidth: 0, padding: 12, borderRadius: 12,
      borderColor: focused ? p.running : p.guide, borderWidth: 1, borderStyle: "dashed", backgroundColor: pressed ? p.pressed : p.background, gap: 5 })}>
    <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
      <Icon name="CircleDashed" size={16} color={p.muted} />
      <Text style={{ color: p.foreground, fontSize: 13, fontWeight: "600", flex: 1 }}>{role.name}</Text>
      <Icon name="ChevronRight" size={14} color={p.muted} />
    </View>
    <Text style={{ color: p.muted, fontSize: 12, lineHeight: 17 }}>{t("waitingRole")}</Text>
  </Pressable>;
}

/** Responsive delegation map, based only on persisted logical parents. Planner and old leaders
 * are kept separate; role reservations are visibly distinct from real session nodes. */
export function TeamMap({ team, model, p, onSelect }: {
  team: TeamRecord; model: TeamMapModel; p: Palette; onSelect(selection: MapSelection): void;
}) {
  const { t } = useTranslation(teamText);
  const [width, setWidth] = useState(0);
  const layout = useMemo(() => graphLayout(model.nodes, Math.max(1, (width || 220) - 24)), [model.nodes, width]);
  const onLayout = (event: LayoutChangeEvent) => {
    const next = Math.floor(event.nativeEvent.layout.width);
    if (next > 0 && next !== width) setWidth(next);
  };
  const runningIds = new Set(model.nodes.filter(node => node.entry.session.status === "running").map(node => node.entry.session.id));
  // Draw neutral edges first so shared stems cannot obscure a real running connection.
  const strokes = [...layout.strokes].sort((a, b) => Number(runningIds.has(a.childId)) - Number(runningIds.has(b.childId)));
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
    {strokes.map((edge, index) => {
      const running = runningIds.has(edge.childId);
      // Every connector is a persisted delegation link; accent only if its actual child is running.
      return <View key={index} pointerEvents="none" style={{ position: "absolute", left: edge.x, top: edge.y + 18,
        width: edge.width === 1 ? running ? 3 : 2 : edge.width, height: edge.height === 1 ? running ? 3 : 2 : edge.height,
        backgroundColor: running ? p.running : p.muted, opacity: running ? 0.9 : 0.46 }} />;
    })}
    {layout.placements.filter(({ node }) => node.parentId && layout.strokes.some(edge => edge.childId === node.entry.session.id)).map(({ node, x, y, width, height }) => {
      const branch = layout.mode === "branch";
      const running = runningIds.has(node.entry.session.id);
      return <View key={"port:" + node.entry.session.id} pointerEvents="none" style={{ position: "absolute",
        left: branch ? x + width / 2 - 4 : x - 4, top: 18 + (branch ? y - 4 : y + height / 2 - 4), width: 8, height: 8,
        borderRadius: 4, borderWidth: 2, borderColor: running ? p.running : p.muted, backgroundColor: p.background }} />;
    })}
    {layout.placements.map(({ node, x, y, width, height }) => <View key={node.entry.session.id}
      style={{ position: "absolute", left: x, top: y + 18, width, height }}>
      <NodeCard team={team} entry={node.entry} p={p} historical={node.historical} onPress={() => onSelect({ kind: "session", id: node.entry.session.id })} />
    </View>)}
  </View>;
  return <View style={{ backgroundColor: p.hover, borderColor: p.guide, borderWidth: 1, borderRadius: 16, padding: 12, gap: 16 }}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 4 }}>
      <View style={{ borderRadius: 10, width: 34, height: 34, justifyContent: "center", alignItems: "center", backgroundColor: p.background }}>
        <Icon name="Network" color={p.foreground} size={18} />
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
        <Text style={{ color: p.foreground, fontWeight: "700", fontSize: 16 }}>{t("teamGraph")}</Text>
        <Text style={{ color: p.muted, fontSize: 12, lineHeight: 17 }}>{t("teamGraphHint")}</Text>
      </View>
    </View>
    {model.nodes.length > 0 && <View onLayout={onLayout} style={{ alignSelf: "stretch", minWidth: 0, minHeight: NODE_HEIGHT + 36, borderRadius: 12, backgroundColor: p.background, overflow: "hidden" }}>
      {/* Wait for the actual container measure; the panel can be narrower than the window. */}
      {width > 0 && (layout.width + 24 > width
        ? <ScrollView horizontal showsHorizontalScrollIndicator>{graph}</ScrollView>
        : graph)}
    </View>}
    {model.other.length > 0 && <View style={{ gap: 8 }}>
      <Text style={{ color: p.muted, fontSize: 12, fontWeight: "600" }}>{t("teamGraphOtherSessions")}</Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {model.other.map(entry => <View key={entry.session.id} style={{ flexBasis: 158, flexGrow: 1, minWidth: 0, height: NODE_HEIGHT }}>
          <NodeCard entry={entry} team={team} p={p} onPress={() => onSelect({ kind: "session", id: entry.session.id })} />
        </View>)}
      </View>
    </View>}
    {model.waiting.length > 0 && <View style={{ gap: 8 }}>
      <Text style={{ color: p.muted, fontSize: 12, fontWeight: "600" }}>{t("teamGraphUnassigned")}</Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {model.waiting.map(role => <WaitingRole key={role.id} role={role} p={p} onPress={() => onSelect({ kind: "role", id: role.id })} />)}
      </View>
    </View>}
    {model.nodes.length === 0 && model.other.length === 0 && model.waiting.length === 0 &&
      <Text style={{ color: p.muted, fontSize: 13, lineHeight: 19, padding: 8 }}>{t("noSessions")}</Text>}
  </View>;
}
