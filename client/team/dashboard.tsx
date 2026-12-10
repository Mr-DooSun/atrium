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
    <Text maxFontSizeMultiplier={1.3} numberOfLines={1} style={{ color: p.foreground, fontSize: 11, lineHeight: 15, flexShrink: 1 }}>{t(TEAM_SESSION_STATUS[status])}</Text>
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
  return <Pressable accessibilityRole="button" accessibilityLabel={[title, t(TEAM_SESSION_STATUS[session.status]), session.ai.providerId, session.ai.modelId, kind === "member" ? entry.session.task : null].filter(Boolean).join(" · ")}
    onPress={onPress} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
    style={({ pressed }) => ({ flex: 1, minWidth: 0, borderRadius: 12, borderWidth: focused ? 2 : 1,
      borderColor: focused ? p.running : historical ? p.guide : kind === "leader" ? p.foreground : p.guide,
      borderStyle: historical ? "dashed" : "solid", backgroundColor: pressed ? p.pressed : p.background,
      paddingHorizontal: focused ? 9 : 10, paddingVertical: focused ? 7 : 8, gap: 5, justifyContent: "center" })}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minWidth: 0 }}>
      <View style={{ width: 27, height: 27, borderRadius: 8, alignItems: "center", justifyContent: "center", backgroundColor: p.hover }}>
        <Icon name={kind === "leader" ? "Network" : "Bot"} color={p.foreground} size={15} />
      </View>
      <Text maxFontSizeMultiplier={1.3} numberOfLines={1} style={{ flex: 1, minWidth: 0, color: p.foreground, fontWeight: "700", fontSize: 13 }}>{title}</Text>
      {kind === "leader" && <View style={{ width: 5, height: 15, borderRadius: 3, backgroundColor: color }} />}
    </View>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 5, minWidth: 0 }}>
      {mark && <Icon icon={{ svg: mark.svg }} size={12} color={mark.color ?? p.muted} />}
      <Text numberOfLines={1} maxFontSizeMultiplier={1.3} style={{ color: p.muted, fontSize: 11, lineHeight: 14, flex: 1, minWidth: 0 }}>{session.ai.modelId ?? session.ai.providerId}</Text>
    </View>
    <SessionStatus status={session.status} p={p} />
    {kind === "member" && <Text numberOfLines={2} maxFontSizeMultiplier={1.3} style={{ color: p.muted, fontSize: 11, lineHeight: 15 }}>{entry.session.task}</Text>}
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
  const layout = useMemo(() => graphLayout(model.nodes, width || 220), [model.nodes, width]);
  const onLayout = (event: LayoutChangeEvent) => {
    const next = Math.floor(event.nativeEvent.layout.width);
    if (next > 0 && next !== width) setWidth(next);
  };
  const graph = <View testID="atrium-team-delegation-graph" style={{ width: layout.width, height: layout.height, position: "relative" }}>
    {layout.strokes.map((edge, index) => <View key={index} pointerEvents="none" style={{ position: "absolute", left: edge.x, top: edge.y,
      width: edge.width, height: edge.height, backgroundColor: p.guide }} />)}
    {layout.placements.map(({ node, x, y, width, height }) => <View key={node.entry.session.id}
      style={{ position: "absolute", left: x, top: y, width, height }}>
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
    {model.nodes.length > 0 && <View onLayout={onLayout} style={{ alignSelf: "stretch", minWidth: 0, minHeight: NODE_HEIGHT }}>
      {/* Wait for the actual container measure; the panel can be narrower than the window. */}
      {width > 0 && (layout.width > width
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
