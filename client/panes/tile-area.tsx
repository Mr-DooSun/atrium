// The tiled pane layout of wide screens: every open pane on screen at once, no scrolling. A
// session dropped on a pane's edge (or a pane moved by its grip) splits that pane; the lines
// between panes drag to resize and double-click to share the space equally.
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PanResponder, Text, View, type LayoutChangeEvent } from "react-native";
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
  const tree = useMemo(() => reconcileTiles(saved, keys, parentOf), [saved, keys, parentOf]);
  useEffect(() => {
    if (serializeTiles(tree) !== serializeTiles(saved)) setTiles(tree);
  }, [tree, saved]);

  // ── Geometry ──
  const [size, setSize] = useState({ width: 0, height: 0 });
  const onLayout = (e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    setSize((s) => (s.width === width && s.height === height ? s : { width, height }));
  };
  /** Shares of one split while its divider is dragged; saved on release. */
  const [live, setLive] = useState<{ path: number[]; sizes: number[] } | null>(null);
  const shown = useMemo(() => (live ? setSplitSizes(tree, live.path, live.sizes) : tree), [tree, live]);
  const area: TileRect = { x: pad, y: pad, width: Math.max(0, size.width - pad * 2), height: Math.max(0, size.height - pad * 2) };
  const { rects, dividers } = useMemo(
    () => layoutTiles(shown, area, gap),
    // area is rebuilt every render; its numbers are what matter.
    [shown, area.x, area.y, area.width, area.height, gap],
  );

  // ── Hit testing in page coordinates ──
  const areaRef = useRef<View>(null);
  const origin = useRef<{ x: number; y: number } | null>(null);
  const measure = (then?: () => void) =>
    areaRef.current?.measureInWindow((x, y) => {
      origin.current = { x, y };
      then?.();
    });
  const latest = useRef({ tree, rects, gap, onAdd: props.onAdd });
  latest.current = { tree, rects, gap, onAdd: props.onAdd };
  /** The drop target for a pointer at page (x, y); `self` is the pane being moved (never its own target). */
  const hoverAt = useCallback((x: number, y: number, self: string | null): TileHover | null => {
    const o = origin.current;
    if (!o) return null;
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
          if (target?.ok) setTiles(moveTile(tree, key, target.key, target.side));
          return;
        }
        // The preview said there is no room there: nothing happens. Off every pane (none yet,
        // or measuring failed) it opens at the right end, as a pane added any other way.
        if (target && !target.ok) return;
        if (target) setTiles(insertTile(tree, key, target.key, target.side));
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
        if (target?.ok) setTiles(moveTile(latest.current.tree, key, target.key, target.side));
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
  const onDivider = useCallback((divider: TileDivider, change: DividerChange) => {
    const { tree, gap } = latest.current;
    const split = splitAt(tree, divider.path);
    if (!split) return;
    if (change.kind === "reset") {
      setLive(null);
      setTiles(setSplitSizes(tree, divider.path, split.children.map(() => 1)));
      return;
    }
    if (change.kind === "cancel") {
      setLive(null);
      return;
    }
    const sizes = dragDivider(
      split.sizes,
      divider.index,
      change.delta,
      divider.span,
      minTileSize(split.children[divider.index], divider.dir, gap),
      minTileSize(split.children[divider.index + 1], divider.dir, gap),
    );
    if (change.kind === "live") setLive({ path: divider.path, sizes });
    else {
      setLive(null);
      setTiles(setSplitSizes(tree, divider.path, sizes));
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
        const rect = rects.get(pane.key);
        if (!rect) return null;
        return (
          <Slot
            key={pane.key}
            fresh={props.fresh.has(pane.key)}
            style={[{ position: "absolute", left: rect.x, top: rect.y, width: rect.width, height: rect.height }, slide]}
          >
            <Pane
              agent={props.refFor(pane)}
              width={rect.width}
              gap={gap}
              p={p}
              link={props.linkOf.get(pane.key) ?? props.noLink}
              otherHost={pane.hostId === props.ownHost ? null : pane.hostId}
              waitingPermission={props.permissionRequests.get(pane.hostId)?.has(pane.id) ?? false}
              requests={props.permissionRequests.get(pane.hostId)?.get(pane.id)}
              onClose={props.onClose}
              onOpen={props.onOpen}
              reorder={panes.length > 1 ? reorder : undefined}
              dragging={movingKey === pane.key}
              band={false}
            />
          </Slot>
        );
      }) : null}
      {dividers.map((d) => (
        <DividerHandle key={`${d.path.join(".")}:${d.index}`} divider={d} p={p} label={t("resize")} onChange={onDivider} />
      ))}
      {previewRect && hover ? (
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
              gap: 6,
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

type DividerChange = { kind: "live"; delta: number } | { kind: "commit"; delta: number } | { kind: "reset" } | { kind: "cancel" };

const DOUBLE_TAP_MS = 300;

/** The line between two panes: drag to resize them, double-click to share the space equally. */
const DividerHandle = memo(function DividerHandle({
  divider,
  p,
  label,
  onChange,
}: {
  divider: TileDivider;
  p: Palette;
  label: string;
  onChange(divider: TileDivider, change: DividerChange): void;
}) {
  const latest = useRef({ divider, onChange });
  latest.current = { divider, onChange };
  const lastTap = useRef(0);
  const moved = useRef(false);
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
          setActive(true);
        },
        onPanResponderMove: (_, g) => {
          const delta = latest.current.divider.dir === "row" ? g.dx : g.dy;
          if (Math.abs(delta) > 2) moved.current = true;
          if (moved.current) latest.current.onChange(latest.current.divider, { kind: "live", delta });
        },
        onPanResponderRelease: (_, g) => {
          setActive(false);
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
  const lit = active || hovered;
  return (
    <View
      {...responder.panHandlers}
      accessible
      accessibilityLabel={label}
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
