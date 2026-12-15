// The detailed team map as a node graph (docs/design/team-live-view.md §11). It knows nothing of team
// records or team actions: a screen gives it items (sessions and unheld roles with their labels and
// role colors), says which node is selected, and is told when a node is opened. The Atrium team screen
// and the read-only screen of a team detected from a session's children draw the same map.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { PanResponder, Platform, Pressable, Text, View, useWindowDimensions, type LayoutChangeEvent, type ViewStyle } from "react-native";
import { useTranslation } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { Palette } from "../theme";
import { RADIUS, SPACE, TYPE } from "../tokens";
import { mapMotion, motionChanges, sessionTone, statusDots, MOTION_MS } from "./dashboard-logic";
import {
  clampCamera, fitMap, groupMapItems, mapFocusOrder, mapNodeSubagents, panCamera, revealInCamera, zoomCamera,
  type MapBox, type MapCamera, type MapFit, type MapItem, type MapNode, type MapPlacement,
} from "./team-map-logic";
import { Appear, LiveDot, LiveEdge, LivePulse, useMotionAllowed, useReducedMotion } from "./activity-indicator";
import { teamText } from "./strings";
import { alpha, canvas, glow, ProviderGlyph, web } from "./map-look";

/** One session (or unheld role) as the map shows it. */
export type NodeGraphItem = MapItem & {
  /** The node's one line: the role's name, or the lead. */
  label: string;
  /** The state in words, for the accessibility label (the node shows only its dot). */
  statusLabel: string;
  /** The role's color for the node's border and the edge into it; null draws the neutral color. */
  roleColor: string | null;
  /** The provider profile the session runs on (or the role would start on): its mark on the node. */
  provider?: string | null;
};

/** Padding inside the map's frame. */
const FRAME = SPACE.md;
/** Room the clip leaves around the map so a live node's glow is not cut square (inside FRAME). */
const BLEED = SPACE.sm;
/** Zoom buttons multiply or divide the scale by this. */
const ZOOM_STEP = 1.25;
/** The room the map may take on screen: this share of the window's height, at least `MIN_BOX`. */
const BOX_SHARE = 0.6;
const MIN_BOX = 240;

/** Web only: colors change over MOTION_MS.transition instead of at once (none with reduce motion). */
const COLOR_TRANSITION = Platform.OS === "web"
  ? { transitionProperty: "border-color, background-color, box-shadow, transform", transitionDuration: MOTION_MS.transition + "ms", transitionTimingFunction: "ease-out" } as unknown as ViewStyle
  : null;
/** Web only: a grab cursor and no text selection while the map can be dragged. */
const DRAGGABLE = Platform.OS === "web" ? { cursor: "grab", userSelect: "none" } as unknown as ViewStyle : null;

/** The web reads selection and expansion from these attributes: react-native-web drops
 * accessibilityState's `selected` and `expanded` on a button. Native reads accessibilityState. */
const webState = (selected: boolean, expanded: boolean | undefined) =>
  ({ ...(selected ? { "aria-current": "true" } : {}), ...(expanded === undefined ? {} : { "aria-expanded": expanded }) }) as object;

const nodeRunning = (node: MapNode) => node.kind === "item" ? node.item.status === "running" : node.members.some(member => member.status === "running");

/** "Running 2 · Failed 1": each state in words with how many members are in it, first seen first. */
function stateCounts(members: readonly NodeGraphItem[]): string {
  const counts = new Map<string, number>();
  for (const member of members) counts.set(member.statusLabel, (counts.get(member.statusLabel) ?? 0) + 1);
  return [...counts].map(([label, count]) => label + " " + count).join(" · ");
}

/** The node graph. Sized to show the whole team in its frame; zoom, drag and "Show all" appear only
 * when that would make the nodes too small to read. Below 520px it runs top to bottom, and where even
 * that does not fit it shows `fallback` (the compact rows). Same-role siblings are one "role ×N" node;
 * pressing it opens or closes it and calls `onOpen` with it. */
export function NodeGraph<T extends NodeGraphItem>({ items, p, isSelected, onOpen, modeReserve = 0, accessory, fallback, leadColor }: {
  items: readonly T[]; p: Palette;
  /** The leads' hue (the project's color on the Agent Teams list); the foreground when absent. */
  leadColor?: string;
  /** Whether a node shows what the details show (marked with a border and aria-current). */
  isSelected(node: MapNode<T>): boolean;
  /** A node was pressed (or Enter on it): show its details. */
  onOpen(node: MapNode<T>): void;
  /** Room a closed details panel would take when it opens: the arrangement is chosen as if it were
   * open, so opening it only changes the scale. */
  modeReserve?: number;
  /** Something small after an item's label (a mark for a session on a switched AI). */
  accessory?(item: T): ReactNode;
  /** What to show when the map does not fit even top to bottom. */
  fallback: ReactNode;
}) {
  const { t } = useTranslation(teamText);
  const window = useWindowDimensions();
  const [width, setWidth] = useState(0);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  // null: "Show all". Kept only while the map can be zoomed.
  const [camera, setCamera] = useState<MapCamera | null>(null);
  const nodes = groupMapItems(items, expanded);
  // Inside the frame's padding and 1px border.
  const inner = Math.max(0, width - 2 * (FRAME + 1));
  const fit: MapFit<MapNode<T>> = fitMap(nodes, { width: inner, height: Math.max(MIN_BOX, Math.round(window.height * BOX_SHARE)) },
    Math.max(0, inner - modeReserve));
  const { layout } = fit;
  const box: MapBox = { width: inner, height: fit.boxHeight };
  const view = fit.zoomable && camera ? clampCamera(camera, layout, box, fit.fitScale, fit.maxScale) : fit.camera;

  // Dragging moves the map (only while it can be zoomed). A press without movement still reaches the node.
  const live = useRef({ fit, view, box });
  live.current = { fit, view, box };
  const dragFrom = useRef<MapCamera | null>(null);
  const pan = useRef<ReturnType<typeof PanResponder.create> | null>(null);
  if (!pan.current) {
    const moving = (_: unknown, g: { dx: number; dy: number }) => live.current.fit.zoomable && Math.abs(g.dx) + Math.abs(g.dy) > 4;
    pan.current = PanResponder.create({
      onMoveShouldSetPanResponder: moving, onMoveShouldSetPanResponderCapture: moving,
      onPanResponderGrant: () => { dragFrom.current = live.current.view; },
      onPanResponderMove: (_, g) => {
        const from = dragFrom.current;
        if (!from) return;
        const { fit: current, box: frame } = live.current;
        setCamera(panCamera(from, g.dx, g.dy, current.layout, frame, current.fitScale, current.maxScale));
      },
      onPanResponderRelease: () => { dragFrom.current = null; },
      onPanResponderTerminate: () => { dragFrom.current = null; },
    });
  }
  const zoom = (factor: number) => setCamera(zoomCamera(view, factor, { x: box.width / 2, y: box.height / 2 }, layout, box, fit.fitScale, fit.maxScale));
  // Tab onto a node outside the frame brings it into view.
  const reveal = (placement: MapPlacement) => {
    if (!fit.zoomable) return;
    const rect = { x: placement.x, y: placement.y, width: placement.width + (placement.mark?.width ?? 0), height: placement.height };
    const next = revealInCamera(view, rect, layout, box, fit.fitScale, fit.maxScale);
    if (next.x !== view.x || next.y !== view.y) setCamera(next);
  };

  // Motion (team-live-view.md §5, §11.5): within the map's budget, none with reduce motion or while the
  // screen is hidden. Running dots turn, running edges carry a flow dot; the rest stand still.
  const allowed = useMotionAllowed();
  const reduced = useReducedMotion();
  const runningSince = useRef(new Map<string, number>());
  const running = new Set(layout.placements.filter(({ node }) => nodeRunning(node)).map(({ node }) => node.id));
  for (const id of [...runningSince.current.keys()]) if (!running.has(id)) runningSince.current.delete(id);
  for (const id of running) if (!runningSince.current.has(id)) runningSince.current.set(id, Date.now());
  const selectedId = layout.placements.find(({ node }) => isSelected(node))?.node.id ?? null;
  const kept = useRef<{ flows: Set<string>; pulses: Set<string> }>({ flows: new Set(), pulses: new Set() });
  const motion = mapMotion(layout.placements.map(({ node, depth }) => ({ id: node.id, running: running.has(node.id), depth,
    changedAt: runningSince.current.get(node.id), card: node.kind === "item" && !node.item.historical && !node.item.waiting })),
  { reduced: !allowed, selected: selectedId, keep: kept.current });
  useEffect(() => { kept.current = motion; });
  const statuses = new Map(layout.placements.map(({ node }) => [node.id, node.kind === "item" ? node.item.status : "group"] as const));
  const previous = useRef<ReadonlyMap<string, string> | null>(null);
  const changes = reduced ? { appear: new Set<string>(), flash: new Set<string>() } : motionChanges(previous.current, statuses);
  useEffect(() => { previous.current = statuses; });

  const onLayout = (event: LayoutChangeEvent) => {
    const next = Math.floor(event.nativeEvent.layout.width);
    if (next > 0 && next !== width) setWidth(next);
  };
  if (width > 0 && fit.fallback) return <View onLayout={onLayout}>{fallback}</View>;

  const colorOf = (node: MapNode<T>) => (node.kind === "item" ? node.item.roleColor : node.members[0]?.roleColor) ?? p.muted;
  // Neutral edges first, so a shared run never hides a running one.
  const edges = [...layout.edges].sort((a, b) => Number(running.has(a.childId)) - Number(running.has(b.childId)));
  const byId = new Map(layout.placements.map(placement => [placement.node.id, placement]));
  const { scale } = view;
  // Transforms scale about the content's middle; move it so its top-left lands on the camera.
  const shift = (offset: number, size: number) => offset - (1 - scale) * size / 2;
  return <View onLayout={onLayout} testID="team-node-graph" style={{ alignSelf: "stretch", minWidth: 0, padding: FRAME, borderRadius: RADIUS.lg, borderWidth: 1,
    borderColor: alpha(p.foreground, 0.08), backgroundColor: p.background, ...canvas(p) }}>
    {/* Above the map, never over it: a short map's box would otherwise hide its corner node. */}
    {width > 0 && fit.zoomable && <View testID="team-node-graph-zoom" style={{ flexDirection: "row", justifyContent: "flex-end", gap: SPACE.xxs, marginBottom: SPACE.xs }}>
      <MapButton label={t("mapZoomOut")} icon="Minus" p={p} disabled={view.scale <= fit.fitScale + 1e-6} onPress={() => zoom(1 / ZOOM_STEP)} />
      <MapButton label={t("mapZoomIn")} icon="Plus" p={p} disabled={view.scale >= fit.maxScale - 1e-6} onPress={() => zoom(ZOOM_STEP)} />
      <MapButton label={t("mapShowAll")} p={p} disabled={camera === null} onPress={() => setCamera(null)} />
    </View>}
    {width > 0 && <View testID="team-node-graph-frame" {...(fit.zoomable ? pan.current.panHandlers : {})}
      style={{ height: fit.boxHeight + 2 * BLEED, margin: -BLEED, overflow: "hidden", position: "relative", ...(fit.zoomable ? DRAGGABLE : null) }}>
      <View style={{ position: "absolute", left: BLEED, top: BLEED, width: layout.width, height: layout.height,
        transform: [{ translateX: shift(view.x, layout.width) }, { translateY: shift(view.y, layout.height) }, { scale }] }}>
        {edges.map(edge => {
          const child = byId.get(edge.childId);
          const lit = running.has(edge.childId);
          return <Appear key={"edge:" + edge.childId} fresh={changes.appear.has(edge.childId)} rise={false} passThrough
            style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0 }}>
            <LiveEdge segments={edge.segments} color={alpha(leadColor ?? p.foreground, 0.85)} endColor={child ? colorOf(child.node) : undefined} running={lit} animate={motion.flows.has(edge.childId)} />
          </Appear>;
        })}
        {/* Drawn in Tab order: branch by branch, parents first. */}
        {mapFocusOrder(layout).map(node => {
          const placement = byId.get(node.id)!;
          return <Appear key={node.id} fresh={changes.appear.has(node.id)}
            style={{ position: "absolute", left: placement.x, top: placement.y, width: placement.width + (placement.mark?.width ?? 0), height: placement.height }}>
            <View style={{ flexDirection: "row", alignItems: "center" }}>
              <GraphPill node={node} placement={placement} p={p} borderColor={colorOf(node)} leadColor={leadColor} selected={isSelected(node)}
                spin={motion.pulses.has(node.id)} flash={changes.flash.has(node.id)} transition={!reduced}
                accessory={node.kind === "item" ? accessory?.(node.item) : null}
                onFocus={() => reveal(placement)}
                onPress={() => {
                  if (node.kind === "group") setExpanded(open => {
                    const next = new Set(open);
                    if (next.has(node.id)) next.delete(node.id); else next.add(node.id);
                    return next;
                  });
                  onOpen(node);
                }} />
              {placement.mark && <SubagentMark count={mapNodeSubagents(node)} p={p} width={placement.mark.width} />}
            </View>
          </Appear>;
        })}
      </View>
    </View>}
  </View>;
}

function MapButton({ label, icon, p, disabled, onPress }: { label: string; icon?: string; p: Palette; disabled: boolean; onPress(): void }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
    hitSlop={{ top: 6, bottom: 6, left: 2, right: 2 }}
    style={({ pressed }) => ({ minWidth: 28, height: 28, paddingHorizontal: icon ? 0 : SPACE.sm, borderRadius: RADIUS.sm, alignItems: "center", justifyContent: "center",
      backgroundColor: pressed ? p.pressed : "transparent", opacity: disabled ? 0.5 : 1 })}>
    {icon ? <Icon name={icon} size={14} color={p.foreground} />
      : <Text maxFontSizeMultiplier={1.3} numberOfLines={1} style={{ color: p.foreground, ...TYPE.meta, fontWeight: "600" }}>{label}</Text>}
  </Pressable>;
}

/** The AI app's own subagents under a node: a small running dot and how many. */
function SubagentMark({ count, p, width }: { count: number; p: Palette; width: number }) {
  return <View accessible={false} pointerEvents="none" testID="team-node-subagents"
    style={{ width, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 4 }}>
    <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: p.running }} />
    <Text maxFontSizeMultiplier={1.2} numberOfLines={1} style={{ color: p.muted, ...TYPE.caption }}>{count}</Text>
  </View>;
}

/** A pill: the state dot (or dots, for a role group), the label on one line, and for a group "×N" and
 * a chevron. Its size never changes with its state: the border is always 2px and only colors change.
 * Selected: foreground border and the selected background, never the running color. */
function GraphPill<T extends NodeGraphItem>({ node, placement, p, borderColor, leadColor, selected, spin, flash, transition, accessory, onFocus, onPress }: {
  node: MapNode<T>; placement: MapPlacement; p: Palette;
  borderColor: string; leadColor?: string; selected: boolean;
  /** Its running ring turns (within the map's motion budget). */
  spin: boolean;
  /** It just arrived in a state that needs attention: the dot brightens twice. */
  flash: boolean; transition: boolean; accessory: ReactNode; onFocus(): void; onPress(): void;
}) {
  const { t } = useTranslation(teamText);
  const [focused, setFocused] = useState(false);
  const [hovered, setHovered] = useState(false);
  const group = node.kind === "group" ? node : null;
  const item = node.kind === "item" ? node.item : null;
  const label = item ? item.label : group!.members[0]?.label ?? "";
  const subagents = mapNodeSubagents(node);
  const words = [group ? label + " ×" + group.members.length : label, (item ?? group!.members[0])?.provider ?? "",
    ...(group ? [t("roleGroupSessions", { n: group.members.length }), stateCounts(group.members)] : [item!.statusLabel]),
    subagents > 0 ? t("mapSubagentsRunning", { n: subagents }) : ""].filter(Boolean).join(" · ");
  const quiet = !!item && (item.waiting || item.historical);
  const dots = group ? statusDots(group.members, 4) : null;
  // One provider for the node: the item's, or the group's when all its members share it.
  const providers = new Set((group ? group.members : [item!]).map(member => member.provider ?? ""));
  const provider = providers.size === 1 ? [...providers][0] : "";
  const lead = !!item && item.parentId === null && !quiet;
  const running = item ? item.status === "running" : group!.members.some(member => member.status === "running");
  // The role's color tints the glass; the lead is drawn in the foreground, a step brighter.
  const hue = lead ? leadColor ?? p.foreground : borderColor;
  const edge = selected ? p.foreground : focused ? p.running : quiet ? alpha(p.muted, 0.6) : alpha(hue, hovered ? 1 : lead && !leadColor ? 0.55 : 0.8);
  const fill = quiet ? alpha(p.background, 0.6) : alpha(hue, lead ? 0.16 : 0.14);
  return <Pressable testID="team-node" accessibilityRole="button" accessibilityLabel={words}
    accessibilityState={{ selected, ...(group ? { expanded: group.expanded } : {}) }} {...webState(selected, group ? group.expanded : undefined)}
    onPress={onPress} onFocus={() => { setFocused(true); onFocus(); }} onBlur={() => setFocused(false)}
    onHoverIn={() => setHovered(true)} onHoverOut={() => setHovered(false)}
    style={({ pressed }) => ({ width: placement.width, height: placement.height, borderRadius: placement.height / 2, borderWidth: 1.5,
      borderStyle: quiet && !selected ? "dashed" : "solid",
      borderColor: edge,
      backgroundColor: pressed ? p.pressed : selected ? p.selected : hovered ? alpha(hue, 0.2) : fill,
      flexDirection: "row", alignItems: "center", gap: SPACE.xs + 1, paddingLeft: SPACE.sm - 2, paddingRight: SPACE.sm,
      ...(quiet ? null : web({ backgroundImage: `linear-gradient(180deg, ${alpha(p.foreground, 0.07)}, ${alpha(p.foreground, 0.01)})`,
        boxShadow: `inset 0 1px 0 ${alpha(p.foreground, 0.08)}, 0 4px 14px rgba(0, 0, 0, 0.35)` })),
      ...(running && !quiet && !selected ? glow(lead ? p.running : hue, hovered ? 1.4 : 1) : null),
      ...(hovered && !quiet ? web({ transform: "translateY(-1px)" }) : null),
      ...(transition ? COLOR_TRANSITION : null) })}>
    {group ? <View accessible={false} style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 }}>
      {dots!.shown.map(member => <View key={member.id} style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: sessionTone(member.status, p) }} />)}
      {dots!.more > 0 && <Text maxFontSizeMultiplier={1.2} style={{ color: p.muted, ...TYPE.caption }}>{"+" + dots!.more}</Text>}
    </View>
      : item!.waiting ? <Icon name="CircleDashed" size={13} color={p.muted} />
        : <LivePulse animate={false} flash={flash} flashKey={item!.status}>
          <LiveDot color={item!.historical ? p.muted : sessionTone(item!.status, p)} running={item!.status === "running"} animate={spin} />
        </LivePulse>}
    {provider ? <ProviderGlyph provider={provider} p={p} size={12} /> : null}
    <Text maxFontSizeMultiplier={1.2} numberOfLines={1} style={{ flex: 1, minWidth: 0, color: quiet ? p.muted : p.foreground, ...TYPE.meta, fontWeight: lead ? "700" : "600" }}>{label}</Text>
    {group && <Text maxFontSizeMultiplier={1.2} numberOfLines={1} style={{ flexShrink: 0, color: p.muted, ...TYPE.meta }}>{"×" + group.members.length}</Text>}
    {accessory}
    {group && <Icon name={group.expanded ? "ChevronLeft" : "ChevronRight"} size={12} color={p.muted} />}
  </Pressable>;
}
