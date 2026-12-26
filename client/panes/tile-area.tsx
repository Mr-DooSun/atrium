// The tiled pane layout of wide screens: every open pane on screen at once, no scrolling. A
// session dropped on a pane's edge (or a pane moved by its grip) splits that pane; the lines
// between panes drag to resize and double-click to share the space equally.
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PanResponder, Platform, Text, View, type LayoutChangeEvent } from "react-native";
import { useTranslation, type AgentRef } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { panesText } from "../chat-strings";
import type { Palette } from "../look";
import { registerDropZone, type SessionDragPayload } from "./drop-bus";
import type { PermissionRequests } from "../pending-permissions";
import type { PaneRef } from "./layout";
import { SLIDE_BOX, Slot, webOnly } from "./motion";
import { NO_TEXT_SELECT, Pane, type PaneLink, type PaneReorderHandlers } from "./pane";
import { setTiles, useTiles } from "./store";
import {
  canSplit,
  dragDivider,
  dropSide,
  insertTile,
  layoutTiles,
  minTileSize,
  moveTile,
  reconcileTiles,
  placeTiles,
  settleTiles,
  segmentDivider,
  type Tile,
  serializeTiles,
  setSplitSizes,
  sideRect,
  splitAt,
  tileAt,
  type TileDivider,
  type TileRect,
  type TileSide,
} from "./tiles";

let zoneSeq = 0;

/** Where a drop would go: beside `key` on `side`; `ok` false when that pane is too small to split. */
interface TileHover {
  key: string;
  side: TileSide;
  ok: boolean;
}

export interface TileAreaProps {
  panes: readonly PaneRef[];
  parentOf(key: string): string | null;
  linkOf: ReadonlyMap<string, PaneLink>;
  noLink: PaneLink;
  refFor(pane: PaneRef): AgentRef;
  p: Palette;
  ownHost: string;
  permissionRequests: PermissionRequests;
  gap: number;
  pad: number;
  /** Panes that just opened and fade in once. */
  fresh: ReadonlySet<string>;
  /** The session drag in progress, for the preview's title. */
  dragging: SessionDragPayload | null;
  onClose(agent: AgentRef): void;
  focusedKey: string | null;
  maximizedKey: string | null;
  onSelect(agent: AgentRef): void;
  onMaximize(agent: AgentRef): void;
  onOpen(agent: AgentRef): void;
  /** Adds a dropped session to the open panes (its place in the tree is set already). */
  onAdd(payload: SessionDragPayload): void;
}

export function TileArea(props: TileAreaProps) {
  const { panes, parentOf, p, gap, pad } = props;
  const { t } = useTranslation(panesText);
  const saved = useTiles();
  const keys = useMemo(() => panes.map((x) => x.key), [panes]);
  // The saved tree fitted to the open panes: closed ones leave, new ones find a place.
  const tree = useMemo(() => settleTiles(saved, reconcileTiles(saved, keys, parentOf), parentOf), [saved, keys, parentOf]);
  useEffect(() => {
    if (serializeTiles(tree) !== serializeTiles(saved)) setTiles(tree);
  }, [tree, saved]);

  // ── Geometry ──
  const [size, setSize] = useState({ width: 0, height: 0 });
  const onLayout = (e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    // Covered by another screen on the web. Keep the panes: one may have a half-typed message.
    if (width <= 0 || height <= 0) return;
    setSize((s) => (s.width === width && s.height === height ? s : { width, height }));
  };
  /** Shares of one split while its divider is dragged; saved on release. */
  const [live, setLive] = useState<Tile | null>(null);
  const shown = live ?? tree;
  const area: TileRect = { x: pad, y: pad, width: Math.max(0, size.width - pad * 2), height: Math.max(0, size.height - pad * 2) };
  const { rects } = useMemo(
    () => layoutTiles(shown, area, gap),
    // area is rebuilt every render; its numbers are what matter.
    [shown, area.x, area.y, area.width, area.height, gap],
  );

  // Split an aligned full-width/full-height divider into independently resizable segments.
  // The starting handles stay mounted during the drag, even after a transposition.
  const dividers = useMemo(() => layoutTiles(tree, area, gap).dividers.flatMap((divider): SegmentHandle[] => {
    const split = splitAt(tree, divider.path);
    const first = split?.children[0];
    if (first?.kind !== "split") return [divider];
    const segments: SegmentHandle[] = [];
    for (let segment = 0; segment < first.children.length; segment++) {
      const result = segmentDivider(tree, divider.path, divider.index, segment);
      if (result.root === tree) return [divider];
      const target = layoutTiles(result.root, area, gap).dividers.find(d =>
        d.index === result.index && d.dir === divider.dir && d.path.join(".") === result.path.join("."));
      if (!target) return [divider];
      segments.push({ ...divider, rect: target.rect, span: target.span, segment });
    }
    return segments;
  }), [tree, area.x, area.y, area.width, area.height, gap]);

  // ── Hit testing in page coordinates ──
  const areaRef = useRef<View>(null);
  const origin = useRef<{ x: number; y: number } | null>(null);
  const measure = (then?: () => void) =>
    areaRef.current?.measureInWindow((x, y) => {
      origin.current = { x, y };
      then?.();
    });
  const latest = useRef({ tree, rects, gap, onAdd: props.onAdd, maximizedKey: props.maximizedKey });
  latest.current = { tree, rects, gap, onAdd: props.onAdd, maximizedKey: props.maximizedKey };
  /** The drop target for a pointer at page (x, y); `self` is the pane being moved (never its own target). */
  const hoverAt = useCallback((x: number, y: number, self: string | null): TileHover | null => {
    const o = origin.current;
    if (!o || latest.current.maximizedKey) return null;
    const { rects, gap } = latest.current;
    const lx = x - o.x;
    const ly = y - o.y;
    const key = tileAt(rects, lx, ly);
    if (!key || key === self) return null;
    const rect = rects.get(key)!;
    const side = dropSide(rect, lx, ly);
    return { key, side, ok: canSplit(rect, side, gap) };
  }, []);
  const [hover, setHover] = useState<TileHover | null>(null);
  /** The pane being moved by its grip (a ref for the handlers, state for rendering). */
  const moving = useRef<string | null>(null);
  const [movingKey, setMovingKey] = useState<string | null>(null);

  // ── Sessions dropped from the sidebar ──
  useEffect(() => {
    const id = `atrium.tiles.${++zoneSeq}`;
    return registerDropZone({
      id,
      measure: () =>
        new Promise((resolve) => {
          const node = areaRef.current;
          if (!node) return resolve(null);
          node.measureInWindow((x, y, width, height) => {
            origin.current = { x, y };
            resolve({ x, y, width, height });
          });
        }),
      onHover: (payload, at) => {
        const next = payload && at ? hoverAt(at.x, at.y, payload.agent.key) : null;
        setHover(next);
        return next ? next.ok : undefined;
      },
      onDrop: (payload, at) => {
        setHover(null);
        const target = hoverAt(at.x, at.y, payload.agent.key);
        const { tree, onAdd } = latest.current;
        const key = payload.agent.key;
        if (latest.current.rects.has(key)) {
          // Already on screen: dropping it on another pane moves it there.
          if (target?.ok) setTiles(placeTiles(tree, moveTile(tree, key, target.key, target.side)));
          props.onSelect(payload.agent);
          return;
        }
        // The preview said there is no room there: nothing happens. Off every pane (none yet,
        // or measuring failed) it opens at the right end, as a pane added any other way.
        if (target && !target.ok) return;
        if (target) setTiles(placeTiles(tree, insertTile(tree, key, target.key, target.side)));
        onAdd(payload);
      },
    });
  }, [hoverAt]);
  useEffect(() => {
    if (!props.dragging) setHover((h) => (moving.current ? h : null));
  }, [props.dragging]);

  // ── Moving a pane by its header grip ──
  const reorder: PaneReorderHandlers = useMemo(
    () => ({
      onStart: (agent, x, y) => {
        moving.current = agent.key;
        setMovingKey(agent.key);
        measure(() => {
          if (moving.current === agent.key) setHover(hoverAt(x, y, agent.key));
        });
      },
      onMove: (x, y) => {
        if (moving.current) setHover(hoverAt(x, y, moving.current));
      },
      onEnd: (x, y) => {
        const key = moving.current;
        moving.current = null;
        setMovingKey(null);
        setHover(null);
        if (!key || x === null || y === null) return;
        const target = hoverAt(x, y, key);
        if (target?.ok) setTiles(placeTiles(latest.current.tree, moveTile(latest.current.tree, key, target.key, target.side)));
      },
    }),
    [hoverAt],
  );
  // The moved pane can close mid-gesture ("close all", another window): drop the gesture.
  useEffect(() => {
    if (movingKey && !keys.includes(movingKey)) {
      moving.current = null;
      setMovingKey(null);
      setHover(null);
    }
  }, [movingKey, keys]);

  // ── Dividers ──
  const dragBase = useRef<{ original: Tile | null; root: Tile | null; path: readonly number[]; index: number } | null>(null);
  const onDivider = useCallback((divider: SegmentHandle, change: DividerChange) => {
    const { tree, gap } = latest.current;
    const base = () => {
      const target = divider.segment === undefined ? { root: tree, path: divider.path, index: divider.index } : segmentDivider(tree, divider.path, divider.index, divider.segment);
      return { original: tree, ...target };
    };
    if (change.kind === "start") { dragBase.current = base(); return; }
    if (change.kind === "cancel") { dragBase.current = null; setLive(null); return; }
    const target = dragBase.current ?? base();
    if (target.original !== tree) { dragBase.current = null; setLive(null); return; }
    const { root, path, index } = target;
    const split = splitAt(root, path);
    if (!split) return;
    if (change.kind === "reset") {
      setLive(null);
      dragBase.current = null;
      setTiles(setSplitSizes(root, path, split.children.map(() => 1)));
      return;
    }
    const sizes = dragDivider(
      split.sizes,
      index,
      change.delta,
      divider.span,
      minTileSize(split.children[index], divider.dir, gap),
      minTileSize(split.children[index + 1], divider.dir, gap),
    );
    if (change.kind === "live") setLive(setSplitSizes(root, path, sizes));
    else {
      setLive(null);
      dragBase.current = null;
      setTiles(setSplitSizes(root, path, sizes));
    }
  }, []);

  // Panes ease into new places, but not on the first layout (they would grow out of nothing)
  // and not while a divider or a pane follows the pointer.
  const measured = size.width > 0 && size.height > 0;
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    if (!measured || settled) return;
    const timer = setTimeout(() => setSettled(true), 50);
    return () => clearTimeout(timer);
  }, [measured, settled]);
  const still = live !== null || movingKey !== null;
  const slide = still || !settled ? null : webOnly(SLIDE_BOX);
  const preview = hover ? rects.get(hover.key) : undefined;
  const previewRect = hover && preview ? sideRect(preview, hover.side, gap) : null;
  const previewTitle = movingKey ? null : props.dragging?.title;

  return (
    <View ref={areaRef} onLayout={onLayout} style={[{ flex: 1 }, still ? NO_TEXT_SELECT : null]}>
      {measured ? panes.map((pane) => {
        const rect = props.maximizedKey === pane.key ? area : rects.get(pane.key);
        if (!rect) return null;
        return (
          <Slot
            key={pane.key}
            fresh={props.fresh.has(pane.key)}
            style={[{ position: "absolute", left: rect.x, top: rect.y, width: rect.width, height: rect.height, display: props.maximizedKey && props.maximizedKey !== pane.key ? "none" : "flex" }, slide]}
          >
            <Pane
              touch={Platform.OS !== "web"}
              agent={props.refFor(pane)}
              width={rect.width}
              gap={gap}
              p={p}
              link={props.linkOf.get(pane.key) ?? props.noLink}
              otherHost={pane.hostId === props.ownHost ? null : pane.hostId}
              waitingPermission={props.permissionRequests.get(pane.hostId)?.has(pane.id) ?? false}
              requests={props.permissionRequests.get(pane.hostId)?.get(pane.id)}
              onClose={props.onClose}
              selected={props.focusedKey === pane.key}
              maximized={props.maximizedKey === pane.key}
              onSelect={props.onSelect}
              onMaximize={props.onMaximize}
              onOpen={props.onOpen}
              reorder={panes.length > 1 && !props.maximizedKey ? reorder : undefined}
              dragging={movingKey === pane.key}
              band={false}
            />
          </Slot>
        );
      }) : null}
      {!props.maximizedKey && dividers.map((d) => (
        <DividerHandle key={`${d.path.join(".")}:${d.index}:${d.segment ?? "all"}`} divider={d} p={p} label={t("resize")} onChange={onDivider} />
      ))}
      {!props.maximizedKey && previewRect && hover ? (
        <View
          pointerEvents="none"
          style={[
            {
              position: "absolute",
              left: previewRect.x,
              top: previewRect.y,
              width: previewRect.width,
              height: previewRect.height,
              borderRadius: 10,
              borderWidth: 2,
              borderStyle: "dashed",
              borderColor: hover.ok ? p.running : p.danger,
              backgroundColor: p.hover,
              opacity: 0.92,
              alignItems: "center",
              justifyContent: "center",
              gap: 8,
              padding: 12,
            },
            webOnly(SLIDE_BOX),
          ]}
        >
          <Icon name={hover.ok ? "PanelRightOpen" : "Ban"} size={20} color={hover.ok ? p.running : p.danger} />
          {hover.ok && previewTitle ? (
            <Text numberOfLines={2} style={{ color: p.foreground, fontSize: 13, fontWeight: "500", textAlign: "center" }}>
              {previewTitle}
            </Text>
          ) : null}
          <Text style={{ color: hover.ok ? p.running : p.danger, fontSize: 12, textAlign: "center" }}>
            {!hover.ok ? t("noRoom") : movingKey ? t("moveHere") : t("dropHere")}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

interface SegmentHandle extends TileDivider { segment?: number; }
type DividerChange = { kind: "start" } | { kind: "live"; delta: number } | { kind: "commit"; delta: number } | { kind: "reset" } | { kind: "cancel" };

const DOUBLE_TAP_MS = 300;

/** The line between two panes: drag to resize them, double-click to share the space equally. */
const DividerHandle = memo(function DividerHandle({
  divider,
  p,
  label,
  onChange,
}: {
  divider: SegmentHandle;
  p: Palette;
  label: string;
  onChange(divider: SegmentHandle, change: DividerChange): void;
}) {
  const latest = useRef({ divider, onChange });
  latest.current = { divider, onChange };
  const lastTap = useRef(0);
  const moved = useRef(false);
  const cancelled = useRef(false);
  const handleRef = useRef<View>(null);
  const [focused, setFocused] = useState(false);
  const [active, setActive] = useState(false);
  const [hovered, setHovered] = useState(false);
  const row = divider.dir === "row";
  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: () => {
          moved.current = false;
          cancelled.current = false;
          if (Platform.OS === "web") (handleRef.current as unknown as { focus?(): void } | null)?.focus?.();
          latest.current.onChange(latest.current.divider, { kind: "start" });
          setActive(true);
        },
        onPanResponderMove: (_, g) => {
          if (cancelled.current) return;
          const delta = latest.current.divider.dir === "row" ? g.dx : g.dy;
          if (Math.abs(delta) > 2) moved.current = true;
          if (moved.current) latest.current.onChange(latest.current.divider, { kind: "live", delta });
        },
        onPanResponderRelease: (_, g) => {
          setActive(false);
          if (cancelled.current) return;
          const { divider, onChange } = latest.current;
          if (moved.current) {
            onChange(divider, { kind: "commit", delta: divider.dir === "row" ? g.dx : g.dy });
            return;
          }
          const now = Date.now();
          if (now - lastTap.current < DOUBLE_TAP_MS) {
            lastTap.current = 0;
            onChange(divider, { kind: "reset" });
          } else {
            lastTap.current = now;
            onChange(divider, { kind: "cancel" });
          }
        },
        onPanResponderTerminate: () => {
          setActive(false);
          latest.current.onChange(latest.current.divider, { kind: "cancel" });
        },
      }),
    [],
  );
  const { rect } = divider;
  const lit = active || hovered || focused;
  return (
    <View
      ref={handleRef}
      {...responder.panHandlers}
      accessible
      accessibilityLabel={label}
      accessibilityRole="adjustable"
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
      onAccessibilityAction={(e) => onChange(divider, { kind: "commit", delta: divider.span * (e.nativeEvent.actionName === "increment" ? .05 : -.05) })}
      {...(Platform.OS === "web" ? { tabIndex: 0, role: "separator", "aria-orientation": row ? "vertical" : "horizontal",
        onFocus: () => setFocused(true), onBlur: () => setFocused(false),
        onKeyDown: (e: { key: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; isComposing?: boolean; nativeEvent?: { isComposing?: boolean; keyCode?: number }; preventDefault(): void; stopPropagation(): void }) => {
        if (e.isComposing || e.nativeEvent?.isComposing || e.nativeEvent?.keyCode === 229 || e.ctrlKey || e.metaKey || e.altKey) return;
        if (e.key === "Escape" && active) { e.preventDefault(); e.stopPropagation(); cancelled.current = true; moved.current = false; setActive(false); onChange(divider, { kind: "cancel" }); return; }
        const negative = row ? "ArrowLeft" : "ArrowUp";
        const positive = row ? "ArrowRight" : "ArrowDown";
        if (e.key !== negative && e.key !== positive && e.key !== "Enter") return;
        e.preventDefault(); e.stopPropagation();
        onChange(divider, e.key === "Enter" ? { kind: "reset" } : { kind: "commit", delta: divider.span * (e.key === negative ? -.05 : .05) });
      }} as object : {})}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      style={{
        position: "absolute",
        left: rect.x,
        top: rect.y,
        width: rect.width,
        height: rect.height,
        alignItems: "center",
        justifyContent: "center",
        cursor: row ? "col-resize" : "row-resize",
        ...NO_TEXT_SELECT,
      } as object}
    >
      <View
        style={{
          width: row ? 2 : "100%",
          height: row ? "100%" : 2,
          borderRadius: 1,
          backgroundColor: lit ? p.running : "transparent",
        }}
      />
    </View>
  );
});
