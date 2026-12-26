// The detailed team map as a node graph (docs/design/team-live-view.md §11). It knows nothing of team
// records or team actions: a screen gives it items (sessions and unheld roles with their labels and
// role colors), says which node is selected, and is told when a node is opened. The Atrium team screen
// and the read-only screen of a team detected from a session's children draw the same map.
import { useEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { PanResponder, Platform, Pressable, Text, View, useWindowDimensions, type LayoutChangeEvent, type ViewStyle } from "react-native";
import { useTranslation } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { Palette } from "../theme";
import { RADIUS, SPACE, TYPE } from "../tokens";
import { useScreenState } from "../screen-stack";
import { mapMotion, motionChanges, sessionTone, statusDots, MOTION_MS } from "./dashboard-logic";
import {
  canvasFit, clampCamera, fitMap, groupMapItems, MAP_CANVAS, MAP_REGION, plainFit, regionLayout, mapFocusOrder, mapNodeSubagents, panCamera, revealInCamera, zoomCamera,
  type CanvasFit, type MapBox, type MapCamera, type MapItem, type MapNode, type MapPlacement,
} from "./team-map-logic";
import { packRegions, type MapPlan } from "./map-pack";
import { createMapCamera, useMapCamera, type MapCameraStore } from "./map-camera";
import { Appear, LiveDot, LiveEdge, LivePulse, useMotionAllowed, useReducedMotion } from "./activity-indicator";
import { teamText } from "./strings";
import { alpha, MONO, ProviderGlyph } from "./map-look";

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
/** Zoom buttons multiply or divide the scale by this. */
const ZOOM_STEP = 1.25;
/** The DOM pieces the web's wheel zoom uses (the plugin compiles without the DOM types). */
type WheelInput = { ctrlKey: boolean; metaKey: boolean; deltaY: number; clientX: number; clientY: number; preventDefault(): void };
type WheelHost = {
  addEventListener(type: "wheel", listener: (event: WheelInput) => void, options: { passive: boolean }): void;
  removeEventListener(type: "wheel", listener: (event: WheelInput) => void): void;
  getBoundingClientRect(): { left: number; top: number };
};
/** A canvas grid cell at scale 1. */
const GRID = 24;
/** The room the map may take on screen: this share of the window's height, at least `MIN_BOX`. */
const BOX_SHARE = 0.6;
/** A canvas shows several projects at once, so it may take more. */
const CANVAS_SHARE = 0.8;
const MIN_BOX = 240;

/** Web only: colors change over MOTION_MS.transition instead of at once (none with reduce motion). */
const COLOR_TRANSITION = Platform.OS === "web"
  ? { transitionProperty: "border-color, background-color", transitionDuration: MOTION_MS.transition + "ms", transitionTimingFunction: "ease-out" } as unknown as ViewStyle
  : null;
/** Web only: a grab cursor and no text selection while the map can be dragged. */
const DRAGGABLE = Platform.OS === "web" ? { cursor: "grab", userSelect: "none" } as unknown as ViewStyle : null;

/** The web reads selection and expansion from these attributes: react-native-web drops
 * accessibilityState's `selected` and `expanded` on a button. Native reads accessibilityState. */
const webState = (selected: boolean, expanded: boolean | undefined) =>
  ({ ...(selected ? { "aria-current": "true" } : {}), ...(expanded === undefined ? {} : { "aria-expanded": expanded }) }) as object;

const nodeRunning = (node: MapNode) => node.kind === "item" ? node.item.status === "running" : node.members.some(member => member.status === "running");

/** Waiting for the user's answer: the session itself, or one inside a closed role group (open, its
 * own node says so). */
const nodeAsking = (node: MapNode) => node.kind === "item" ? node.item.status === "blocked" && !node.item.historical
  : !node.expanded && node.members.some(member => member.status === "blocked");
/** The ring around a node waiting for an answer: its thickness, and on a canvas (which has room
 * around the map) how far outside the node it sits. Elsewhere the frame would cut it off. */
const ASK_RING = { width: 3, outset: 4 } as const;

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
export function NodeGraph<T extends NodeGraphItem>({ items, p, isSelected, onOpen, modeReserve = 0, accessory, fallback, bare = false, canvas = false, regions }: {
  items: readonly T[]; p: Palette;
  /** No frame of its own: the map sits straight in a panel that already has one. */
  bare?: boolean;
  /** A canvas: a grid behind the map, zoom and drag always on (the wheel or a pinch zooms on the web,
   * dragging moves the map anywhere that keeps some of it in view), every role group starts open, and
   * a lead's members always stand in one column. Its areas use the room side by side (map-pack.ts). */
  canvas?: boolean;
  /** Areas of one map: each item's area, and what an area shows in its name band and its color.
   * Items of one area should come together in `items`. `outer` draws a box around the areas that
   * belong together (a host around its projects); those areas should come together too. */
  regions?: { of(item: T): string; color(key: string): string; label(key: string): ReactNode;
    outer?: { of(key: string): string; label(key: string): ReactNode } };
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
  // Groups the user opened (or, on a canvas where all start open, closed).
  const [toggled, setToggled] = useScreenState<ReadonlySet<string>>("map:groups", () => new Set());
  // Not read while drawing: a move of the map must not draw its nodes again (see map-camera.ts).
  // The store itself is kept, so a map that was covered comes back where the user left it.
  const [camera] = useScreenState("map:camera", createMapCamera);
  const groupIds = canvas ? groupMapItems(items).flatMap(node => node.kind === "group" ? [node.id] : []) : [];
  const expanded = canvas ? new Set(groupIds.filter(id => !toggled.has(id))) : toggled;
  const nodes = groupMapItems(items, expanded);
  // Inside the frame's padding and 1px border; a canvas has no padding (the grid runs to its edge).
  const frame = canvas ? 0 : bare ? 0 : FRAME;
  const inner = Math.max(0, width - 2 * (frame + (canvas || !bare ? 1 : 0)));
  const room = Math.max(MIN_BOX, Math.round(window.height * (canvas ? CANVAS_SHARE : BOX_SHARE)));
  // Areas take room around their trees, so the trees are laid out that much narrower.
  const regionRoom = regions ? (regions.outer ? 4 : 2) * MAP_REGION.pad : 0;
  const plain = fitMap(nodes, { width: Math.max(0, inner - regionRoom), height: room }, Math.max(0, inner - regionRoom - modeReserve), canvas);
  // On a canvas trees and areas stand side by side where there is room; the plan is kept while it fits.
  const plan = useRef<MapPlan | null>(null);
  const down = plain.layout.direction === "down";
  const regionOf = (node: MapNode<T>) => regions!.of(node.kind === "item" ? node.item : node.members[0]!);
  const packed = regions && canvas && !down && inner > 0 ? packRegions(plain.layout, regionOf,
    { width: inner - 2 * MAP_CANVAS.pad, height: room - 2 * MAP_CANVAS.pad - MAP_CANVAS.controls }, regions.outer?.of, plan.current) : null;
  useEffect(() => { if (packed) plan.current = packed.plan; });
  const areas = packed ?? (regions ? regionLayout(plain.layout, regionOf, down ? 0 : inner, regions.outer?.of) : null);
  const base = areas ? { ...plain, layout: areas.layout, boxHeight: plain.layout.direction === "down" ? areas.layout.height : plain.boxHeight } : plain;
  const fit: CanvasFit<MapNode<T>> = canvas ? canvasFit(base, inner, room) : plainFit(base);
  const { layout } = fit;
  const box: MapBox = { width: inner, height: fit.boxHeight };

  // Dragging moves the map (only while it can be zoomed). A press without movement still reaches the node.
  const live = useRef({ fit, box });
  live.current = { fit, box };
  const viewNow = () => cameraView(live.current.fit, live.current.box, camera.read());
  const dragFrom = useRef<MapCamera | null>(null);
  const pan = useRef<ReturnType<typeof PanResponder.create> | null>(null);
  if (!pan.current) {
    const moving = (_: unknown, g: { dx: number; dy: number }) => live.current.fit.zoomable && Math.abs(g.dx) + Math.abs(g.dy) > 4;
    pan.current = PanResponder.create({
      onMoveShouldSetPanResponder: moving, onMoveShouldSetPanResponderCapture: moving,
      onPanResponderGrant: () => { dragFrom.current = viewNow(); },
      onPanResponderMove: (_, g) => {
        const from = dragFrom.current;
        if (!from) return;
        const { fit: current, box: frame } = live.current;
        camera.set(panCamera(from, g.dx, g.dy, current.layout, frame, current.minScale, current.maxScale, current.free));
      },
      onPanResponderRelease: () => { dragFrom.current = null; },
      onPanResponderTerminate: () => { dragFrom.current = null; },
    });
  }
  const zoom = (factor: number) => camera.set(zoomCamera(viewNow(), factor, { x: box.width / 2, y: box.height / 2 }, layout, box, fit.minScale, fit.maxScale, fit.free));
  // Web: the wheel (and a trackpad pinch) over the canvas zooms it at the pointer instead of scrolling the page.
  const wheelTarget = useRef<View>(null);
  useEffect(() => {
    const element = wheelTarget.current as unknown as WheelHost | null;
    if (!canvas || Platform.OS !== "web" || !element?.addEventListener) return;
    const onWheel = (event: WheelInput) => {
      event.preventDefault();
      const { fit: current, box: frame } = live.current;
      if (!current.zoomable) return;
      const rect = element.getBoundingClientRect();
      camera.set(zoomCamera(viewNow(), Math.exp(-event.deltaY * (event.ctrlKey ? 0.01 : 0.002)), { x: event.clientX - rect.left, y: event.clientY - rect.top },
        current.layout, frame, current.minScale, current.maxScale, current.free));
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [canvas, width > 0, camera]);
  // Tab onto a node outside the frame brings it into view.
  const reveal = (placement: MapPlacement) => {
    if (!fit.zoomable) return;
    const rect = { x: placement.x, y: placement.y, width: placement.width + (placement.mark?.width ?? 0), height: placement.height };
    const view = viewNow();
    const next = revealInCamera(view, rect, layout, box, fit.minScale, fit.maxScale, 8, fit.free);
    if (next.x !== view.x || next.y !== view.y) camera.set(next);
  };

  // Motion (team-live-view.md §5, §11.5): within the map's budget, none with reduce motion or while the
  // screen is hidden. Rings around nodes waiting for an answer breathe, running dots turn, running
  // edges carry a flow dot; the rest stand still.
  const allowed = useMotionAllowed();
  const reduced = useReducedMotion();
  const runningSince = useRef(new Map<string, number>());
  const running = new Set(layout.placements.filter(({ node }) => nodeRunning(node)).map(({ node }) => node.id));
  for (const id of [...runningSince.current.keys()]) if (!running.has(id)) runningSince.current.delete(id);
  for (const id of running) if (!runningSince.current.has(id)) runningSince.current.set(id, Date.now());
  const selectedId = layout.placements.find(({ node }) => isSelected(node))?.node.id ?? null;
  const kept = useRef<{ asks: Set<string>; flows: Set<string>; pulses: Set<string> }>({ asks: new Set(), flows: new Set(), pulses: new Set() });
  const motion = mapMotion(layout.placements.map(({ node, depth }) => ({ id: node.id, running: running.has(node.id), asking: nodeAsking(node), depth,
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
  const zoomBar = width > 0 && fit.zoomable && <MapZoomBar camera={camera} fit={fit} box={box} canvas={canvas} p={p} onZoom={zoom} />;
  return <View onLayout={onLayout} testID="team-node-graph" style={{ alignSelf: "stretch", minWidth: 0, padding: frame, borderRadius: RADIUS.lg,
    borderWidth: canvas || !bare ? 1 : 0, borderColor: p.guide, backgroundColor: bare && !canvas ? "transparent" : p.background, overflow: canvas ? "hidden" : undefined }}>
    {/* Above the map, never over it: a short map's box would otherwise hide its corner node. A canvas
        keeps room around the map, so its controls sit in a corner. */}
    {!canvas && zoomBar}
    {width > 0 && <MapFrame camera={camera} fit={fit} box={box} canvas={canvas} p={p} frameRef={wheelTarget} handlers={pan.current.panHandlers}>
        {/* Areas first, under everything: a tinted box in the area's color with its name on top. */}
        {areas?.regions.map(({ key, rect, outer }) => {
          const color = outer ? p.muted : regions!.color(key);
          return <View key={(outer ? "outer:" : "region:") + key} testID={outer ? "team-map-outer-region" : "team-map-region"} pointerEvents="box-none" style={{ position: "absolute", left: rect.x, top: rect.y, width: rect.width, height: rect.height,
            borderRadius: RADIUS.lg, borderWidth: 1, borderColor: alpha(color, 0.35), backgroundColor: alpha(color, 0.04) }}>
            <View style={{ height: MAP_REGION.header, flexDirection: "row", alignItems: "center", gap: SPACE.sm, paddingHorizontal: SPACE.md }}>{outer ? regions!.outer!.label(key) : regions!.label(key)}</View>
          </View>;
        })}
        {edges.map(edge => {
          const child = byId.get(edge.childId);
          const lit = running.has(edge.childId);
          return <Appear key={"edge:" + edge.childId} fresh={changes.appear.has(edge.childId)} rise={false} passThrough
            style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0 }}>
            <LiveEdge segments={edge.segments} color={lit ? p.running : p.muted} running={lit} animate={motion.flows.has(edge.childId)} />
          </Appear>;
        })}
        {/* Drawn in Tab order: branch by branch, parents first. */}
        {mapFocusOrder(layout).map(node => {
          const placement = byId.get(node.id)!;
          const outset = canvas ? ASK_RING.outset : 0;
          return <Appear key={node.id} fresh={changes.appear.has(node.id)}
            style={{ position: "absolute", left: placement.x, top: placement.y, width: placement.width + (placement.mark?.width ?? 0), height: placement.height }}>
            <View style={{ flexDirection: "row", alignItems: "center" }}>
              <GraphPill node={node} placement={placement} p={p} borderColor={colorOf(node)} selected={isSelected(node)}
                spin={motion.pulses.has(node.id)} flash={changes.flash.has(node.id)} transition={!reduced}
                accessory={node.kind === "item" ? accessory?.(node.item) : null}
                onFocus={() => reveal(placement)}
                onPress={() => {
                  if (node.kind === "group") setToggled(open => {
                    const next = new Set(open);
                    if (next.has(node.id)) next.delete(node.id); else next.add(node.id);
                    return next;
                  });
                  onOpen(node);
                }} />
              {nodeAsking(node) && <LivePulse animate={motion.asks.has(node.id)} style={{ position: "absolute", left: -outset, top: -outset,
                width: placement.width + 2 * outset, height: placement.height + 2 * outset }}>
                <View testID="team-node-asking" style={{ flex: 1, borderRadius: RADIUS.sm + outset, borderWidth: ASK_RING.width, borderColor: p.warning }} />
              </LivePulse>}
              {placement.mark && <SubagentMark count={mapNodeSubagents(node)} p={p} width={placement.mark.width} />}
            </View>
          </Appear>;
        })}
    </MapFrame>}
    {canvas && zoomBar}
  </View>;
}

/** Where the map stands now: where the user left it, held to the map's limits, or all of it. */
const cameraView = (fit: CanvasFit<MapNode>, box: MapBox, camera: MapCamera | null): MapCamera =>
  fit.zoomable && camera ? clampCamera(camera, fit.layout, box, fit.minScale, fit.maxScale, fit.free) : fit.camera;
type CameraProps = { camera: MapCameraStore; fit: CanvasFit<MapNode>; box: MapBox; canvas: boolean; p: Palette };

/** The map's window: moves and scales `children` (the map itself, drawn once by its owner) with the
 * camera. A move redraws only this. */
function MapFrame({ camera, fit, box, canvas, p, frameRef, handlers, children }: CameraProps & { frameRef: Ref<View>; handlers: object; children: ReactNode }) {
  const view = cameraView(fit, box, useMapCamera(camera));
  const { layout } = fit;
  const { scale } = view;
  // Transforms scale about the content's middle; move it so its top-left lands on the camera.
  const shift = (offset: number, size: number) => offset - (1 - scale) * size / 2;
  // The canvas's grid moves and scales with the map.
  const cell = GRID * scale;
  const grid = canvas && Platform.OS === "web" ? {
    backgroundImage: `linear-gradient(${alpha(p.foreground, 0.04)} 1px, transparent 1px), linear-gradient(90deg, ${alpha(p.foreground, 0.04)} 1px, transparent 1px)`,
    backgroundSize: `${cell}px ${cell}px`, backgroundPosition: `${view.x}px ${view.y}px`,
  } as unknown as ViewStyle : null;
  return <View testID="team-node-graph-frame" ref={frameRef} {...(fit.zoomable ? handlers : {})}
    style={{ height: fit.boxHeight, overflow: "hidden", position: "relative", ...(fit.zoomable ? DRAGGABLE : null), ...grid }}>
    <View style={{ position: "absolute", left: 0, top: 0, width: layout.width, height: layout.height,
      transform: [{ translateX: shift(view.x, layout.width) }, { translateY: shift(view.y, layout.height) }, { scale }] }}>
      {children}
    </View>
  </View>;
}

function MapZoomBar({ camera, fit, box, canvas, p, onZoom }: CameraProps & { onZoom(factor: number): void }) {
  const { t } = useTranslation(teamText);
  const moved = useMapCamera(camera);
  const { scale } = cameraView(fit, box, moved);
  return <View testID="team-node-graph-zoom" style={canvas
    ? { position: "absolute", right: SPACE.sm, bottom: SPACE.sm, flexDirection: "row", alignItems: "center", gap: SPACE.xxs, padding: SPACE.xxs,
      borderRadius: RADIUS.md, borderWidth: 1, borderColor: p.guide, backgroundColor: p.hover }
    : { flexDirection: "row", justifyContent: "flex-end", gap: SPACE.xxs, marginBottom: SPACE.xs }}>
    <MapButton label={t("mapZoomOut")} icon="Minus" p={p} disabled={scale <= fit.minScale + 1e-6} onPress={() => onZoom(1 / ZOOM_STEP)} />
    {canvas && <Text accessible={false} style={{ color: p.muted, ...TYPE.caption, fontFamily: MONO, minWidth: 34, textAlign: "center" }}>{Math.round(scale * 100) + "%"}</Text>}
    <MapButton label={t("mapZoomIn")} icon="Plus" p={p} disabled={scale >= fit.maxScale - 1e-6} onPress={() => onZoom(ZOOM_STEP)} />
    <MapButton label={t("mapShowAll")} icon={canvas ? "Maximize" : undefined} p={p} disabled={moved === null} onPress={() => camera.set(null)} />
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
function GraphPill<T extends NodeGraphItem>({ node, placement, p, borderColor, selected, spin, flash, transition, accessory, onFocus, onPress }: {
  node: MapNode<T>; placement: MapPlacement; p: Palette;
  borderColor: string; selected: boolean;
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
  // Not a session: a round outline with a bot, no role bar and no provider of its own.
  const subagent = !!item?.subagent;
  const asking = nodeAsking(node);
  const quiet = !!item && (item.waiting || item.historical || subagent);
  const dots = group ? statusDots(group.members, 4) : null;
  // One provider for the node: the item's, or the group's when all its members share it.
  const providers = new Set((group ? group.members : [item!]).map(member => member.provider ?? ""));
  const provider = providers.size === 1 ? [...providers][0] : "";
  // The lead is the tree's anchor: drawn inverted, foreground on background.
  const lead = !!item && item.parentId === null && !quiet;
  const ink = lead ? p.background : quiet ? p.muted : p.foreground;
  return <Pressable testID="team-node" accessibilityRole="button" accessibilityLabel={words}
    accessibilityState={{ selected, ...(group ? { expanded: group.expanded } : {}) }} {...webState(selected, group ? group.expanded : undefined)}
    onPress={onPress} onFocus={() => { setFocused(true); onFocus(); }} onBlur={() => setFocused(false)}
    onHoverIn={() => setHovered(true)} onHoverOut={() => setHovered(false)}
    style={({ pressed }) => ({ width: placement.width, height: placement.height, borderRadius: subagent ? placement.height / 2 : RADIUS.sm, borderWidth: 1, overflow: "hidden",
      borderStyle: quiet && !subagent && !selected ? "dashed" : "solid",
      borderColor: selected ? (lead ? p.running : p.foreground) : focused ? p.running : asking ? p.warning : lead ? p.foreground : hovered ? p.muted : subagent ? alpha(p.running, 0.5) : p.guide,
      backgroundColor: lead ? p.foreground : pressed ? p.pressed : selected || hovered ? p.selected : quiet ? "transparent" : asking ? alpha(p.warning, 0.18) : p.hover,
      opacity: lead && (pressed || hovered) ? 0.88 : 1,
      flexDirection: "row", alignItems: "center", gap: SPACE.xs + 2, paddingLeft: SPACE.sm + 2, paddingRight: SPACE.sm,
      ...(transition ? COLOR_TRANSITION : null) })}>
    {/* The role's color, as a bar down the left edge. */}
    {!lead && !quiet && <View testID="team-node-role" pointerEvents="none" style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: 3, backgroundColor: borderColor }} />}
    {group ? <View accessible={false} style={{ flexDirection: "row", alignItems: "center", gap: 3, flexShrink: 0 }}>
      {dots!.shown.map(member => <View key={member.id} style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: sessionTone(member.status, p) }} />)}
      {dots!.more > 0 && <Text maxFontSizeMultiplier={1.2} style={{ color: p.muted, ...TYPE.caption, fontFamily: MONO }}>{"+" + dots!.more}</Text>}
    </View>
      : subagent ? <Icon name="Bot" size={13} color={p.running} />
      : item!.waiting ? <Icon name="CircleDashed" size={12} color={p.muted} />
        : <LivePulse animate={false} flash={flash} flashKey={item!.status}>
          <LiveDot color={item!.historical ? p.muted : sessionTone(item!.status, p)} running={item!.status === "running"} animate={spin} size={12} />
        </LivePulse>}
    <Text maxFontSizeMultiplier={1.2} numberOfLines={1} style={{ flex: 1, minWidth: 0, color: ink, ...TYPE.meta, fontWeight: subagent ? "400" : "600" }}>{label}</Text>
    {group && <Text maxFontSizeMultiplier={1.2} numberOfLines={1} style={{ flexShrink: 0, color: p.muted, ...TYPE.caption, fontFamily: MONO }}>{"×" + group.members.length}</Text>}
    {accessory}
    {provider ? <ProviderGlyph provider={provider} p={p} size={12} color={lead ? p.background : undefined} /> : null}
    {group && <Icon name={group.expanded ? "ChevronLeft" : "ChevronRight"} size={12} color={p.muted} />}
  </Pressable>;
}
