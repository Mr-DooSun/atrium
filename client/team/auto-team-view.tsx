import { useEffect, useRef, useState } from "react";
import { Platform, Pressable, Text, View, type ScrollView as NativeScrollView } from "react-native";
import { useTranslation, type PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon, Modal, ScrollView } from "@getpaseo/plugin/client/ui";
import { roleColors, type Palette } from "../theme";
import { RADIUS, SPACE, TOUCH_TARGET, TYPE } from "../tokens";
import { useScreenScroll, useScreenState } from "../screen-stack";
import { useMotionAllowed } from "./activity-indicator";
import type { AutoSession, AutoTeam } from "./auto-team-logic";
import { AutoBackgroundWork } from "./background-work";
import { Action, Note } from "./controls";
import { CompactRoleRow, MapViewToggle, useMapView } from "./dashboard";
import {
  COMPACT_MAP_WIDTH, countBuckets, DETAILS_PANEL_GAP, DETAILS_PANEL_MIN_SCREEN, DETAILS_PANEL_WIDTH,
  MOTION_BUDGET, pickAnimated, sessionTone,
} from "./dashboard-logic";
import { summarizeAutoCard } from "./directory-logic";
import { TEAM_ACTIVITY, TEAM_SESSION_STATUS } from "./status";
import { teamText } from "./strings";
import { groupMapItems, roleColorSlots, type MapNode } from "./team-map-logic";
import { NodeGraph, type NodeGraphItem } from "./team-map-view";

type Item = NodeGraphItem & { session: AutoSession };
type Props = { team: AutoTeam | undefined; p: Palette; navigation: PluginScreenProps["navigation"]; onBack(): void };

export function AutoTeamView({ team, p, navigation, onBack }: Props) {
  const { t } = useTranslation(teamText);
  const scrollRef = useRef<NativeScrollView>(null);
  const scroll = useScreenScroll("auto-team:scroll", y => scrollRef.current?.scrollTo({ y, animated: false }));
  return <ScrollView ref={scrollRef} {...scroll} scrollEventThrottle={64} style={{ flex: 1, backgroundColor: p.background }} contentContainerStyle={{
    width: "100%", maxWidth: 1320, alignSelf: "center", padding: SPACE.lg, gap: SPACE.lg,
  }}>
    <Pressable accessibilityRole="button" accessibilityLabel={t("autoTeamBack")} onPress={onBack}
      style={({ pressed }) => ({ alignSelf: "flex-start", flexDirection: "row", alignItems: "center", gap: SPACE.xs,
        minHeight: TOUCH_TARGET, borderRadius: RADIUS.md, backgroundColor: pressed ? p.pressed : "transparent" })}>
      <Icon name="ChevronLeft" size={16} color={p.muted} />
      <Text style={{ color: p.muted, ...TYPE.control }}>{t("autoTeamBack")}</Text>
    </Pressable>
    {team ? <AutoOperations team={team} p={p} navigation={navigation} /> : <Note p={p}>{t("autoTeamInactive")}</Note>}
  </ScrollView>;
}

function AutoOperations({ team, p, navigation }: Pick<Props, "p" | "navigation"> & { team: AutoTeam }) {
  const { t } = useTranslation(teamText);
  const [width, setWidth] = useState(0);
  const [selected, select] = useScreenState<string | null>("auto-team:selected", null);
  const wide = width >= DETAILS_PANEL_MIN_SCREEN;
  const colors = roleColors(p);
  const slots = roleColorSlots(team.members.map(member => member.role));
  const items: Item[] = [team.leader, ...team.members].map(session => {
    const role = session.depth ? session.role || null : null;
    const slot = role ? slots.get(role) : undefined;
    return { id: session.id, parentId: session.parentId, groupKey: role, status: session.status, session,
      label: session.depth ? session.role || t("archiveUntitledSession") : t("leader"),
      statusLabel: t(TEAM_SESSION_STATUS[session.status]), roleColor: slot === undefined ? null : colors[slot] ?? null,
      subagents: session.subagentCount, provider: session.provider };
  });
  const { view, chooseView } = useMapView(items.length);
  const { activity } = summarizeAutoCard(team);
  const counts = countBuckets(items).counts;
  // Keep sibling groups addressable even when the detailed graph expands them. Resolve every
  // selection against the new snapshot so a removed session cannot leave a stale chat link.
  const nodes = groupMapItems(items);
  const group = nodes.find(node => node.id === selected && node.kind === "group");
  const details = group?.kind === "group" ? group.members : items.filter(item => item.id === selected);
  const inspecting = details.length > 0;
  const title = details[0]?.label ?? "";
  useEffect(() => { if (!inspecting) select(null); }, [inspecting]);
  useEffect(() => {
    if (!inspecting || !wide || Platform.OS !== "web") return;
    type KeyHandler = (event: { key: string }) => void;
    const doc = (globalThis as { document?: { addEventListener(type: string, fn: KeyHandler): void;
      removeEventListener(type: string, fn: KeyHandler): void } }).document;
    const close = ({ key }: { key: string }) => { if (key === "Escape") select(null); };
    doc?.addEventListener("keydown", close);
    return () => doc?.removeEventListener("keydown", close);
  }, [inspecting, wide]);
  const isSelected = (node: MapNode<Item>) => node.id === selected ||
    (node.kind === "group" && !node.expanded && node.members.some(member => member.id === selected));
  const allowed = useMotionAllowed();
  const previous = useRef(new Set<string>());
  const rows = nodes.map(node => {
    const sessions = node.kind === "group" ? node.members : [node.item];
    const first = sessions[0]!;
    const row = { key: node.id, kind: first.session.depth ? "role" as const : "leader" as const,
      role: { name: first.label }, sessions, ...countBuckets(sessions) };
    return { node, row, first, running: sessions.reduce((sum, item) => sum + item.session.subagentCount, 0) };
  });
  const animated = pickAnimated(rows.map(({ row, first }) => ({ id: row.key, running: row.top === "running", depth: first.session.depth })),
    { budget: MOTION_BUDGET.map, keep: previous.current, reduced: !allowed });
  useEffect(() => { previous.current = animated; });
  const beside = wide && inspecting;
  const mapWidth = width - (beside ? DETAILS_PANEL_WIDTH + DETAILS_PANEL_GAP : 0);
  const compact = <View testID="team-map-compact" style={{ borderWidth: 1, borderRadius: RADIUS.lg, borderColor: p.guide, overflow: "hidden" }}>
    {rows.map(({ row, node, first, running }, index) => <CompactRoleRow key={node.id} row={row} p={p}
      wide={mapWidth >= COMPACT_MAP_WIDTH} first={index === 0} animate={animated.has(node.id)} subagentsRunning={running}
      selected={isSelected(node)} bar={first.roleColor} onPress={() => select(node.id)} />)}
  </View>;
  const inspector = <View style={{ gap: SPACE.lg }}>
    {details.map(({ session, statusLabel, label }) => <View key={session.id} style={{ gap: SPACE.sm }}>
      <Text selectable style={{ color: p.foreground, ...TYPE.body }}>{session.title || label}</Text>
      <Text style={{ color: sessionTone(session.status, p), ...TYPE.meta }}>{[statusLabel,
        session.subagentCount ? t("mapSubagentsRunning", { n: session.subagentCount }) : "",
        session.backgroundCount ? t("backgroundWork") + " " + session.backgroundCount : ""].filter(Boolean).join(" · ")}</Text>
      {navigation && <Action p={p} primary label={t("openConversation")} onPress={() => {
        select(null);
        navigation.openAgent({ serverId: session.hostId, agentId: session.id });
      }} />}
    </View>)}
  </View>;
  return <View onLayout={event => setWidth(Math.floor(event.nativeEvent.layout.width))} style={{ gap: SPACE.xl }}>
    <View accessibilityRole="tablist" style={{ borderBottomWidth: 1, borderColor: p.guide, flexDirection: "row" }}>
      <View accessibilityRole="tab" accessibilityState={{ selected: true }} aria-selected={true} accessibilityLabel={t("operateTab")}
        style={{ borderBottomWidth: 2, borderColor: p.foreground, paddingBottom: SPACE.sm }}>
        <Text style={{ color: p.foreground, ...TYPE.control }}>{t("operateTab")}</Text>
      </View>
    </View>
    <View style={{ gap: SPACE.sm }}>
      <Text accessibilityRole="header" selectable style={{ color: p.foreground, ...(wide ? TYPE.display : TYPE.title) }}>
        {team.leader.title || team.leader.role || t("archiveUntitledSession")}
      </Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: SPACE.sm }}>
        <View style={{ backgroundColor: p.hover, borderRadius: RADIUS.sm, paddingHorizontal: SPACE.sm, paddingVertical: SPACE.xxs }}>
          <Text style={{ color: p.foreground, ...TYPE.caption }}>{t("directoryAuto")}</Text>
        </View>
        {activity !== "idle" && <Text style={{ color: p[TEAM_ACTIVITY[activity].tone], ...TYPE.meta }}>{t(TEAM_ACTIVITY[activity].label)}</Text>}
        {counts.map(({ bucket, count }) => <Text key={bucket} style={{ color: sessionTone(bucket, p), ...TYPE.meta }}>
          {t(TEAM_SESSION_STATUS[bucket]) + " " + count}
        </Text>)}
      </View>
    </View>
    <View style={{ flexDirection: beside ? "row" : "column", alignItems: beside ? "flex-start" : "stretch", gap: DETAILS_PANEL_GAP }}>
      <View style={{ flex: beside ? 1 : undefined, minWidth: 0, gap: SPACE.md }}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: SPACE.sm }}>
          <Text accessibilityRole="header" style={{ color: p.foreground, ...TYPE.heading }}>{t("teamGraph")}</Text>
          <MapViewToggle view={view} p={p} onChange={chooseView} />
        </View>
        {view === "compact" ? compact : <NodeGraph items={items} p={p} isSelected={isSelected} onOpen={node => select(node.id)}
          modeReserve={wide && !inspecting ? DETAILS_PANEL_WIDTH + DETAILS_PANEL_GAP : 0} fallback={compact} />}
      </View>
      {beside && <View testID="team-session-inspector" style={{ width: DETAILS_PANEL_WIDTH, padding: SPACE.lg, gap: SPACE.md,
        borderWidth: 1, borderColor: p.guide, borderRadius: RADIUS.lg }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm }}>
          <Text accessibilityRole="header" numberOfLines={1} style={{ flex: 1, color: p.foreground, ...TYPE.heading }}>{title}</Text>
          <Pressable accessibilityRole="button" accessibilityLabel={t("closeDetails")} onPress={() => select(null)}
            style={{ width: TOUCH_TARGET, height: TOUCH_TARGET, alignItems: "center", justifyContent: "center" }}>
            <Icon name="X" size={16} color={p.muted} />
          </Pressable>
        </View>
        {inspector}
      </View>}
    </View>
    <AutoBackgroundWork team={team} p={p} />
    <Modal title={title} open={!wide && inspecting} onOpenChange={open => { if (!open) select(null); }}>
      <Modal.Content>{!wide && inspector}</Modal.Content>
    </Modal>
  </View>;
}
