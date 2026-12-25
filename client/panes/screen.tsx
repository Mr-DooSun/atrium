// The panes screen: many chats side by side, families linked, sessions dropped in from the
// sidebar. Only panes near the viewport mount and subscribe, so there is no fixed limit.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Animated, Platform, Pressable, Text, View, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent } from "react-native";
import { useQuery } from "@tanstack/react-query";
import {
  useAgent,
  useAgents,
  useRpc,
  useTranslation,
  type AgentRef,
  type PluginScreenProps,
} from "@getpaseo/plugin/client";
import { Icon, Modal, ScrollView } from "@getpaseo/plugin/client/ui";
import { chatLinks } from "../../shared/chat/rpc";
import { panesText } from "../chat-strings";
import { palette, type Palette } from "../look";
import { useSidebarDirectory } from "../sidebar-directory";
import { RADIUS, SPACE, TYPE } from "../tokens";
import { useHoldScreen, useScreenState } from "../screen-stack";
import { onOpenInPanes, registerDropZone, useSessionDrag, type Rect, type SessionDragPayload } from "./drop-bus";
import {
  addFamilyMembers,
  addPane,
  arrangeByFamily,
  familyOfferChildren,
  edgeScrollDelta,
  familyMoves,
  groupByFamily,
  insertionIndex,
  moveGroup,
  paneOffsets,
  paneWidth,
  PANE_MAX_WIDTH,
  PANE_MIN_WIDTH,
  parsePanes,
  addPanes,
  removePane,
  readableOn,
  reorderTarget,
  resolveWidths,
  rootOf,
  visibleRange,
  type PaneRef,
} from "./layout";
import { NO_TEXT_SELECT, PANE_BAND, Pane, type PaneLink, type PaneReorderHandlers, type PaneResize } from "./pane";
import { setPaneWidth, setPanes, usePaneWidths, usePanes, setFocusedKey, useFocusedKey, getTiles, setTiles, useTiles, noteOpen, layoutSnapshot, replaceLayout, useReturnHistory, pushReturnLayout, popReturnLayout } from "./store";
import { SLIDE, Slot } from "./motion";
import { GroupsMenu } from "./groups-menu";
import { migratePaneLayout, type PaneLayout } from "../../shared/panes/layout-rpc";
import { serializePanes } from "./layout";
import { usePanePersistence } from "./persistence";
import { adjacentTile, gridTiles, minTileSize, layoutTiles, parseTiles, TILE_MIN_WIDTH, TILE_MIN_HEIGHT, reconcileTiles, settleTiles, tileKeys, resolveFocusedKey, serializeTiles, type TileSide } from "./tiles";
import { TileArea } from "./tile-area";
import { usePermissionRequests } from "../pending-permissions";

const GAP = 12;
/** Quiet time after the last scroll event before compact web snaps to a pane. */
const WEB_SNAP_SETTLE_MS = 140;
const PAD = 12;
const FAMILY_COLORS = ["#7c6cf2", "#e0739a", "#2fa59a", "#d98a2b", "#4c8fd6", "#a25bd1", "#5aa84a", "#c9574a"];

function familyColor(rootKey: string): string {
  let h = 0;
  for (let i = 0; i < rootKey.length; i++) h = (h * 31 + rootKey.charCodeAt(i)) | 0;
  return FAMILY_COLORS[Math.abs(h) % FAMILY_COLORS.length];
}

function toRef(a: PaneRef | AgentRef): AgentRef {
  return { kind: "agent", key: a.key, hostId: a.hostId, id: a.id };
}

let zoneSeq = 0;

/** Pane without a linked family: nothing is drawn from it, so one shared object will do. */
const NO_LINK: PaneLink = { color: "transparent", size: 1, index: 0, depth: 0, parent: null, canMoveLeft: false, canMoveRight: false };

/** `params.agents` values already applied: remounting with the same params must not resurrect
 *  panes the user closed since. */
const appliedParams = new Set<string>();

export function PanesScreen(props: PluginScreenProps) {
  const p = useMemo(() => palette(props.theme.colors), [props.theme.colors]);
  const { t } = useTranslation(panesText);
  const panes = usePanes();
  // The same source the sidebar uses, so a pane and its row agree on "waiting for permission".
  // Open requests by host and agent: a pane shows its agent's and answers them.
  const permissionRequests = usePermissionRequests();
  // Timelines and links come from the plugin's own host; other hosts' panes show a notice.
  const ownHost = props.host.id;
  const { ready, failed } = usePanePersistence(ownHost);
  const focusedKey = useFocusedKey();
  const focusedKeyRef = useRef(focusedKey);
  focusedKeyRef.current = focusedKey;
  const [maximizedKey, setMaximizedKey] = useScreenState<string | null>("maximized", null);
  const history = useReturnHistory();
  const switchSplit = (layout: PaneLayout) => {
    const before = layoutSnapshot();
    const previous = migratePaneLayout(before.panes, before.tiles, before.focusedKey);
    if (JSON.stringify(previous) === JSON.stringify(layout)) return;
    pushReturnLayout(previous);
    replaceLayout(layout);
    setMaximizedKey(null);
  };
  const returnSplit = () => {
    const previous = popReturnLayout();
    if (!previous) return;
    replaceLayout(previous);
    setMaximizedKey(null);
  };
  const solo = () => {
    const pane = panes.find(p => p.key === focusedKey);
    if (pane) switchSplit({ version: 1, panes: serializePanes([pane]), tiles: JSON.stringify(pane.key), focusedKey: pane.key });
  };
  const selectKey = useCallback((key: string | null) => {
    if (!key) return;
    setFocusedKey(key);
    setMaximizedKey(prev => prev ? key : null);
  }, []);
  const onSelect = useCallback((agent: AgentRef) => selectKey(agent.key), [selectKey]);
  const onMaximize = useCallback((agent: AgentRef) => {
    setFocusedKey(agent.key);
    setMaximizedKey(prev => prev === agent.key ? null : agent.key);
  }, []);

  // Panes passed in the screen's params (`agents`, the persisted form) open once.
  const paramAgents = props.params.agents;
  useEffect(() => {
    if (!paramAgents || appliedParams.has(paramAgents)) return;
    appliedParams.add(paramAgents);
    const incoming = parsePanes(paramAgents);
    if (incoming.length > 0) { incoming.forEach(noteOpen); setPanes((prev) => addPanes(prev, incoming)); setFocusedKey(incoming[incoming.length - 1].key); }
  }, [paramAgents]);

  // ── Family links: live parent map from client state, chatLinks for the rest ──
  // An agent archived from another client can linger in the SDK's rows; the host's own directory
  // decides, or the family offer would add a pane for a session that is gone.
  const directory = useSidebarDirectory();
  const byParent = useAgents({ where: (a) => !a.background && directory.hasAgent(a.ref), groupBy: (a) => a.parentAgent?.key ?? "" });
  const { parentByKey, allAgents, keyById } = useMemo(() => {
    const parentByKey = new Map<string, string>();
    const allAgents: AgentRef[] = [];
    const keyById = new Map<string, string>();
    for (const group of byParent) {
      for (const ref of group.items) {
        allAgents.push(ref);
        keyById.set(`${ref.hostId}\u0000${ref.id}`, ref.key);
        if (group.key) parentByKey.set(ref.key, group.key);
      }
    }
    return { parentByKey, allAgents, keyById };
  }, [byParent]);

  const fetchLinks = useRpc(chatLinks);
  const unknownIds = useMemo(
    () => [...new Set(panes.filter((pane) => pane.hostId === ownHost && !keyById.has(`${pane.hostId}\u0000${pane.id}`)).map((pane) => pane.id))].sort().slice(0, 256),
    [panes, keyById, ownHost],
  );
  const links = useQuery({
    queryKey: ["atrium", "panes", "links", ownHost, unknownIds],
    queryFn: () => fetchLinks({ agentIds: unknownIds }),
    enabled: unknownIds.length > 0,
    staleTime: 60_000,
    // Opening one more unknown pane changes the key: keep the old links until the new ones
    // arrive, or every family resolved through them falls apart (and flickers back) meanwhile.
    placeholderData: (previous) => previous,
  });
  const parentOf = useCallback(
    (key: string): string | null => {
      const live = parentByKey.get(key);
      if (live) return live;
      const pane = panes.find((x) => x.key === key);
      if (!pane || pane.hostId !== ownHost) return null;
      const link = links.data?.links.find((l) => l.agentId === pane.id);
      if (!link?.parentAgentId) return null;
      return keyById.get(`${pane.hostId}\u0000${link.parentAgentId}`)
        ?? panes.find((x) => x.hostId === pane.hostId && x.id === link.parentAgentId)?.key
        ?? null;
    },
    [parentByKey, panes, links.data, keyById, ownHost],
  );

  const groups = useMemo(() => groupByFamily(panes, parentOf), [panes, parentOf]);
  const arranged = useMemo(() => groups.flatMap((g) => g.panes), [groups]);
  const tree = useTiles();
  useEffect(() => {
    if (!ready) return;
    const next = settleTiles(tree, reconcileTiles(tree, arranged.map(p => p.key), parentOf), parentOf);
    if (serializeTiles(next) !== serializeTiles(tree)) setTiles(next);
    const focus = resolveFocusedKey(next, focusedKey, tree);
    if (focus !== focusedKey) setFocusedKey(focus);
    if (maximizedKey && !arranged.some(p => p.key === maximizedKey)) setMaximizedKey(null);
    else if (maximizedKey && focusedKey && maximizedKey !== focusedKey) setMaximizedKey(focusedKey);
  }, [ready, tree, arranged, parentOf, focusedKey, maximizedKey]);
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const available = { x: 0, y: 0, width: Math.max(0, viewport.width - PAD * 2), height: Math.max(0, viewport.height - PAD * 2 - 44) };
  const compact = props.layout.compact || !!(tree && viewport.width > 0 &&
    (minTileSize(tree, "row", GAP) > available.width || minTileSize(tree, "col", GAP) > available.height ||
      [...layoutTiles(tree, available, GAP).rects.values()].some(rect => rect.width < TILE_MIN_WIDTH - .01 || rect.height < TILE_MIN_HEIGHT - .01)));
  const tileOrder = tileKeys(tree);
  const order = compact ? arranged.map(p => p.key) : tileOrder.length ? tileOrder : arranged.map(p => p.key);
  const cycle = (delta: number) => {
    if (!order.length) return;
    const index = order.indexOf(focusedKey ?? "");
    selectKey(order[(index + delta + order.length) % order.length]);
  };
  type Keyboard = { key: string; code?: string; ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean; altKey?: boolean; isComposing?: boolean; keyCode?: number;
    nativeEvent?: { keyCode?: number; isComposing?: boolean; code?: string }; target?: { closest?(selector: string): unknown }; preventDefault(): void; stopPropagation(): void };
  const focusAfterKeyboard = useRef<string | null>(null);
  const requestFocus = (key: string | null) => {
    if (!key) return;
    focusAfterKeyboard.current = key;
    selectKey(key);
    setTimeout(() => focusSelected(key), 30);
  };
  const focusSelected = (key: string) => {
    if (Platform.OS !== "web" || focusAfterKeyboard.current !== key) return;
    type WebNode = { getAttribute?(name: string): string | null; querySelector?(selector: string): { focus?(): void } | null; querySelectorAll?(selector: string): ArrayLike<WebNode> };
    const frame = frameRef.current as unknown as WebNode | null;
    const node = Array.from(frame?.querySelectorAll?.("[data-atrium-pane-key]") ?? []).find(node => node.getAttribute?.("data-atrium-pane-key") === key);
    if (!node) return;
    const target = node.querySelector?.('textarea[data-testid="atrium-pane-composer"]:not([disabled]), input[data-testid="atrium-pane-composer"]:not([disabled])') ?? node.querySelector?.('[data-testid="atrium-pane-select"]');
    if (target?.focus) { target.focus(); focusAfterKeyboard.current = null; }
  };
  const onKeyboard = (event: Keyboard) => {
    if (event.isComposing || event.nativeEvent?.isComposing || event.keyCode === 229 || event.nativeEvent?.keyCode === 229 || event.target?.closest?.('[role="dialog"]')) return;
    if (!ready) return;
    if (event.key === "Escape" && reorderKey.current) {
      reorderKey.current = null; pointerX.current = null; setReordering(null); setHoverIndex(null);
      event.preventDefault(); event.stopPropagation(); return;
    }
    if (event.key === "Escape" && maximizedKey) { setMaximizedKey(null); event.preventDefault(); event.stopPropagation(); return; }
    if (!(event.ctrlKey || event.metaKey) || event.altKey && !event.shiftKey) return;
    const key = event.key;
    if (!event.shiftKey && !event.altKey && /^[1-9]$/.test(key) && order[Number(key) - 1]) requestFocus(order[Number(key) - 1]);
    else if (event.shiftKey && !event.altKey && (["BracketLeft", "BracketRight"].includes(event.code ?? event.nativeEvent?.code ?? "") || ["[", "]", "{", "}"].includes(key))) {
      if (!order.length) return;
      const delta = (event.code ?? event.nativeEvent?.code) === "BracketRight" || key === "]" || key === "}" ? 1 : -1;
      requestFocus(order[(order.indexOf(focusedKey ?? "") + delta + order.length) % order.length]);
    }
    else if (event.shiftKey && event.altKey && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(key)) {
      if (compact) cycle(key === "ArrowLeft" || key === "ArrowUp" ? -1 : 1);
      else requestFocus(adjacentTile(tree, focusedKey, ({ ArrowLeft: "left", ArrowRight: "right", ArrowUp: "top", ArrowDown: "bottom" } as Record<string, TileSide>)[key]));
    } else return;
    event.preventDefault(); event.stopPropagation();
  };
  const linkOf = useMemo(() => {
    const out = new Map<string, PaneLink>();
    groups.forEach((g, groupIndex) => {
      const color = familyColor(g.rootKey);
      // A family moves as one block, among the other blocks.
      const { canMoveLeft, canMoveRight } = familyMoves(groupIndex, groups.length);
      const present = new Set(g.panes.map((x) => x.key));
      g.panes.forEach((pane, index) => {
        let parent: AgentRef | null = null;
        let cur = parentOf(pane.key);
        const seen = new Set<string>();
        while (cur && !seen.has(cur)) {
          if (present.has(cur)) {
            const hit = g.panes.find((x) => x.key === cur);
            parent = hit ? toRef(hit) : null;
            break;
          }
          seen.add(cur);
          cur = parentOf(cur);
        }
        out.set(pane.key, { color, size: g.panes.length, index, depth: g.depths[index], parent, canMoveLeft, canMoveRight });
      });
    });
    return out;
  }, [groups, parentOf]);

  // ── Geometry & virtualization ──

  const [scrollX, setScrollX] = useState(0);
  const [scrollHeight, setScrollHeight] = useState(0);

  // Wide screens tile the panes to fit (tile-area.tsx); phones page through a row of them.
  const tiled = !compact;
  useEffect(() => { if (compact) setMaximizedKey(null); }, [compact]);
  const width = compact ? Math.max(1, viewport.width - PAD * 2) : paneWidth(viewport.width - PAD * 2, GAP);
  const savedWidths = usePaneWidths();
  // Live width while a resize handle is being dragged; committed to the store on release.
  const [resizing, setResizing] = useState<{ key: string; width: number } | null>(null);
  const customWidths = useMemo(() => {
    // Phones page one pane at a time: every pane takes the viewport's width.
    if (compact) return new Map<string, number>();
    if (!resizing) return savedWidths;
    const next = new Map(savedWidths);
    next.set(resizing.key, resizing.width);
    return next;
  }, [compact, savedWidths, resizing]);
  const widths = useMemo(() => resolveWidths(arranged, customWidths, width), [arranged, customWidths, width]);
  const { offsets, total } = useMemo(() => paneOffsets(widths, GAP), [widths]);
  const range = visibleRange(widths, GAP, scrollX - PAD, viewport.width, 1);
  // ── Reorder drag state (declared here: the dragged pane must stay mounted) ──
  const [reordering, setReordering] = useState<string | null>(null);
  const mounted = useMemo(() => {
    const out = arranged.slice(range.start, range.end).map((pane, i) => ({ pane, index: range.start + i }));
    if (reordering) {
      const at = arranged.findIndex((x) => x.key === reordering);
      if (at >= 0 && (at < range.start || at >= range.end)) out.push({ pane: arranged[at], index: at });
    }
    return out;
  }, [arranged, range.start, range.end, reordering]);

  // Each mounted pane subscribes to its own timeline (pane.tsx), so scrolling only adds or
  // removes the panes that scroll in or out of view.

  // ── Mutations (always kept in family order) ──
  // The agent whose family is offered; what to add is recomputed live, minus panes already open.
  const [offerAgent, setOfferAgent] = useState<AgentRef | null>(null);
  const offerChildren = useMemo(
    () => (offerAgent ? familyOfferChildren(offerAgent.key, allAgents, panes, parentOf) : []),
    [offerAgent, allAgents, panes, parentOf],
  );
  // Gone when its pane closes (or "close all"), or when the whole family is already open.
  const familyOffer = offerAgent && panes.some((x) => x.key === offerAgent.key) && offerChildren.length > 0
    ? { agent: offerAgent, children: offerChildren }
    : null;
  useEffect(() => {
    if (offerAgent && !familyOffer) setOfferAgent(null);
  }, [offerAgent, familyOffer]);
  // Panes just dropped in fade in once; any later mount (scrolling back into view) does not.
  const fresh = useRef(new Set<string>());
  const markFresh = useCallback((key: string) => {
    fresh.current.add(key);
    setTimeout(() => fresh.current.delete(key), 1000);
  }, []);
  const latest = useRef({ arranged, parentOf, allAgents, widths, scrollX, contentWidth: total + PAD * 2 });
  latest.current = { arranged, parentOf, allAgents, widths, scrollX, contentWidth: total + PAD * 2 };

  const open = useCallback((payload: SessionDragPayload, index?: number) => {
    const { parentOf, allAgents } = latest.current;
    const ref = toRef(payload.agent);
    markFresh(ref.key);
    noteOpen(ref);
    setFocusedKey(ref.key);
    setMaximizedKey(null);
    setPanes((prev) => arrangeByFamily(addPane(arrangeByFamily(prev, parentOf), ref, index), parentOf));
    setOfferAgent(ref);
  }, [markFresh]);

  const onClose = useCallback((agent: AgentRef) => {
    const tree = getTiles();
    const next = settleTiles(tree, reconcileTiles(tree, latest.current.arranged.filter(p => p.key !== agent.key).map(p => p.key), latest.current.parentOf), latest.current.parentOf);
    setFocusedKey(resolveFocusedKey(next, focusedKeyRef.current, tree));
    setPanes((prev) => removePane(prev, agent.key));
    setTiles(next);
  }, []);
  const onMoveFamily = useCallback((agent: AgentRef, delta: -1 | 1) => {
    const { parentOf } = latest.current;
    setPanes((prev) => moveGroup(arrangeByFamily(prev, parentOf), parentOf, rootOf(agent.key, parentOf), delta));
  }, []);
  const navigation = props.navigation;
  // Made outside the component: with "parentOf", which changes at other times, each would keep
  // the render the other was made in, and that one an older one still.
  const onOpen = useMemo(() => makeOnOpen(navigation, ownHost), [navigation, ownHost]);

  // The global listener (index.tsx) adds the pane and opens this screen; here only offer the
  // family, so a queued request is never added twice.
  useEffect(
    () =>
      onOpenInPanes((payload) => setOfferAgent(toRef(payload.agent))),
    [],
  );

  // ── Drop zone ──
  const frameRef = useRef<View>(null);
  const rectRef = useRef<Rect | null>(null);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const dragging = useSessionDrag();
  // With panes on screen the tiled layout takes drops itself (it knows which pane is under the
  // pointer); this zone covers the empty screen and the row layout.
  const tileZone = tiled && arranged.length > 0;
  useEffect(() => {
    if (tileZone || !ready) return;
    const id = `atrium.panes.${++zoneSeq}`;
    const indexAt = (x: number) => {
      const rect = rectRef.current;
      const { widths } = latest.current;
      return insertionIndex(widths, GAP, x - (rect?.x ?? 0) + scrollXRef.current - PAD);
    };
    return registerDropZone({
      id,
      measure: () =>
        new Promise((resolve) => {
          const node = frameRef.current;
          if (!node) return resolve(null);
          node.measureInWindow((x, y, w, h) => {
            const rect = { x, y, width: w, height: h };
            rectRef.current = rect;
            resolve(rect);
          });
        }),
      onHover: (payload, at) => setHoverIndex(payload && at ? indexAt(at.x) : null),
      onDrop: (payload, at) => {
        setHoverIndex(null);
        open(payload, indexAt(at.x));
      },
    });
  }, [open, tileZone, ready]);
  useEffect(() => {
    if (!dragging) setHoverIndex(null);
  }, [dragging]);

  // ── Reorder by dragging a pane's header grip ──
  const scrollRef = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const scrollXRef = useRef(0);
  const pointerX = useRef<number | null>(null);
  const reorderKey = useRef<string | null>(null);
  const contentIndexAt = (pageX: number) => {
    const rect = rectRef.current;
    const { widths } = latest.current;
    return insertionIndex(widths, GAP, pageX - (rect?.x ?? 0) + scrollXRef.current - PAD);
  };
  const indexAtRef = useRef(contentIndexAt);
  indexAtRef.current = contentIndexAt;
  const measureFrame = (then?: () => void) =>
    frameRef.current?.measureInWindow((x, y, w, h) => {
      rectRef.current = { x, y, width: w, height: h };
      then?.();
    });
  const reorder: PaneReorderHandlers = useMemo(
    () => ({
      onStart: (agent, pageX) => {
        reorderKey.current = agent.key;
        pointerX.current = pageX;
        setReordering(agent.key);
        // Before the first measurement there is no frame origin, and an index computed from 0
        // would put the drop bar in the wrong place: place it once the frame is measured (and
        // right away too when an earlier measurement exists, then correct it).
        if (rectRef.current) setHoverIndex(indexAtRef.current(pageX));
        measureFrame(() => {
          const x = pointerX.current;
          if (reorderKey.current === agent.key && x !== null) setHoverIndex(indexAtRef.current(x));
        });
      },
      onMove: (pageX) => {
        pointerX.current = pageX;
        setHoverIndex(indexAtRef.current(pageX));
      },
      onEnd: (pageX) => {
        const key = reorderKey.current;
        reorderKey.current = null;
        pointerX.current = null;
        setReordering(null);
        setHoverIndex(null);
        if (!key || pageX === null) return;
        const to = indexAtRef.current(pageX);
        const { parentOf } = latest.current;
        setPanes((prev) => reorderTarget(prev, parentOf, key, to));
      },
    }),
    [],
  );
  // The dragged or resized pane can vanish mid-gesture ("close all", another window's save):
  // its handle unmounts and never reports the end, which would leave scrolling disabled and the
  // auto-scroll timer running. Drop the gesture state instead.
  useEffect(() => {
    if (reordering && (arranged.length < 2 || !arranged.some((x) => x.key === reordering))) {
      reorderKey.current = null;
      pointerX.current = null;
      setReordering(null);
      setHoverIndex(null);
    }
  }, [reordering, arranged]);
  useEffect(() => {
    if (resizing && !arranged.some((x) => x.key === resizing.key)) setResizing(null);
  }, [resizing, arranged]);

  // Auto-scroll while the pointer is near the left or right edge.
  useEffect(() => {
    if (!reordering) return;
    const timer = setInterval(() => {
      const rect = rectRef.current;
      const x = pointerX.current;
      if (!rect || x === null) return;
      const delta = edgeScrollDelta(x, rect.x, rect.x + rect.width);
      if (delta === 0) return;
      const max = Math.max(0, latest.current.contentWidth - rect.width);
      const next = Math.max(0, Math.min(max, scrollXRef.current + delta));
      if (next === scrollXRef.current) return;
      scrollXRef.current = next;
      scrollRef.current?.scrollTo({ x: next, animated: false });
      setHoverIndex(indexAtRef.current(x));
    }, 16);
    return () => clearInterval(timer);
  }, [reordering]);

  // ── Resize from a pane's right edge ──
  const onResize = useCallback((agent: AgentRef, change: PaneResize) => {
    if (change.kind === "live") {
      setResizing({ key: agent.key, width: Math.max(PANE_MIN_WIDTH, Math.min(PANE_MAX_WIDTH, change.width)) });
      return;
    }
    setResizing(null);
    // Only a real drag saves a width; a click or cancelled gesture keeps following the default.
    if (change.kind === "commit") setPaneWidth(agent.key, change.width);
    else if (change.kind === "reset") setPaneWidth(agent.key, null);
  }, []);

  // With no panes the ScrollView unmounts; the next one starts at offset 0, so must we, or
  // visibleRange and drop indexes would use the old offset.
  const empty = arranged.length === 0;
  useEffect(() => {
    if (!empty) return;
    scrollXRef.current = 0;
    setScrollX(0);
  }, [empty]);

  const onLayout = (e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    setViewport((v) => (v.width === width && v.height === height ? v : { width, height }));
  };
  // snapToInterval only works natively. On compact web the scroll would stop with a pane cut in
  // half, so once scrolling settles it eases to the nearest pane.
  const snapTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (snapTimer.current) clearTimeout(snapTimer.current);
  }, []);
  useEffect(() => {
    if (!compact || !focusedKey || reordering || resizing) return;
    const index = arranged.findIndex(p => p.key === focusedKey);
    if (index >= 0 && Math.abs(scrollXRef.current - offsets[index]) > 2) {
      scrollRef.current?.scrollTo({ x: offsets[index], animated: false });
    }
  }, [compact, focusedKey, arranged, offsets, reordering, resizing]);
  useEffect(() => { if (focusAfterKeyboard.current) focusSelected(focusAfterKeyboard.current); }, [focusedKey, mounted]);
  const onScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const x = e.nativeEvent.contentOffset.x;
    scrollXRef.current = x;
    setScrollX(x);
    if (Platform.OS !== "web" || !compact || reordering || resizing) return;
    if (snapTimer.current) clearTimeout(snapTimer.current);
    snapTimer.current = setTimeout(() => {
      snapTimer.current = null;
      const step = width + GAP;
      const target = Math.round(scrollXRef.current / step) * step;
      if (Math.abs(target - scrollXRef.current) > 1) scrollRef.current?.scrollTo({ x: target, animated: true });
      const pane = latest.current.arranged[Math.round(target / step)];
      if (pane) setFocusedKey(pane.key);
      if (focusAfterKeyboard.current) focusSelected(focusAfterKeyboard.current);
    }, WEB_SNAP_SETTLE_MS);
  };
  // Stable AgentRef per pane key, so memo(Pane) holds across scroll and resize renders.
  const refCache = useRef(new Map<string, AgentRef>());
  const refFor = (pane: PaneRef): AgentRef => {
    const hit = refCache.current.get(pane.key);
    if (hit && hit.hostId === pane.hostId && hit.id === pane.id) return hit;
    const ref = toRef(pane);
    refCache.current.set(pane.key, ref);
    return ref;
  };
  useEffect(() => {
    const keys = new Set(panes.map((x) => x.key));
    for (const key of refCache.current.keys()) if (!keys.has(key)) refCache.current.delete(key);
  }, [panes]);

  // A session dragged in from the sidebar opens a gap where it would land (the panes after it
  // slide right); reordering a pane by its grip shows a bar instead.
  const insertAt = dragging && hoverIndex !== null ? Math.min(hoverIndex, arranged.length) : null;
  const slot = width + GAP;
  const leftOf = (index: number) => offsets[index] + (insertAt !== null && index >= insertAt ? slot : 0);
  const contentWidth = total + (insertAt !== null ? slot : 0);
  const gapLeft = insertAt === null ? null : insertAt >= arranged.length ? total + GAP : offsets[insertAt];
  const hoverX = dragging || hoverIndex === null ? null : hoverIndex >= arranged.length ? total + GAP / 2 : (offsets[hoverIndex] ?? 0) - GAP / 2;
  // Panes slide into place on the web; not while a pane is resized or moved, which must track
  // the pointer exactly.
  const slide = Platform.OS === "web" && !reordering && !resizing ? SLIDE : null;

  return (
    <View ref={frameRef} onLayout={onLayout} {...(Platform.OS === "web" ? { onKeyDown: onKeyboard } as object : {})} style={{ flex: 1, backgroundColor: p.background }}>
      <Toolbar count={ready ? arranged.length : 0} p={p} position={Math.max(0, order.indexOf(focusedKey ?? "")) + 1}
        onPrevious={() => cycle(-1)} onNext={() => cycle(1)} compact={props.layout.compact}
        onRestore={maximizedKey ? () => setMaximizedKey(null) : undefined}
        groups={ready ? <GroupsMenu p={p} compact={props.layout.compact} count={arranged.length} canReturn={history.length > 0} canSolo={arranged.length > 1 && !!focusedKey} onSwitch={switchSplit} onSolo={solo} onReturn={returnSplit} canDock={layout => {
          if (props.layout.compact) return true;
          const tree = parseTiles(layout.tiles);
          const { rects } = layoutTiles(tree, { x: 0, y: 0, width: Math.max(0, viewport.width - PAD * 2), height: Math.max(0, viewport.height - PAD * 2 - 44 - (familyOffer ? 40 : 0)) }, GAP);
          return [...rects.values()].every(rect => rect.width >= TILE_MIN_WIDTH && rect.height >= TILE_MIN_HEIGHT);
        }} /> : null}
        onRebalance={() => { setTiles(gridTiles(reconcileTiles(getTiles(), arranged.map(p => p.key), parentOf), parentOf)); setMaximizedKey(null); }}
        onCloseAll={() => { setPanes([]); setTiles(null); setFocusedKey(null); setMaximizedKey(null); }} />
      {failed ? <Text style={{ color: p.danger, paddingHorizontal: PAD }}>{t("layoutSaveFailed")}</Text> : null}
      {ready && familyOffer ? (
        <FamilyOffer
          offer={familyOffer}
          p={p}
          onAccept={() => {
            const { parentOf } = latest.current;
            const { agent, children } = familyOffer;
            setMaximizedKey(null);
            setPanes((prev) => addFamilyMembers(prev, parentOf, agent.key, children.map(toRef)));
            setOfferAgent(null);
          }}
          onDismiss={() => setOfferAgent(null)}
        />
      ) : null}
      {!ready ? <Text style={{ color: p.muted, padding: PAD }}>{t("loading")}</Text> : arranged.length === 0 ? (
        <View
          style={{
            flex: 1,
            margin: PAD,
            // The drop outline appears only while something is being dragged in (standards §6).
            borderRadius: RADIUS.lg,
            borderWidth: 2,
            borderStyle: "dashed",
            borderColor: dragging ? p.running : "transparent",
            alignItems: "center",
            justifyContent: "center",
            padding: SPACE.xl,
            gap: SPACE.sm,
          }}
        >
          <Icon name="Columns3" size={20} color={dragging ? p.running : p.muted} />
          <Text style={{ color: dragging ? p.running : p.muted, ...TYPE.body, textAlign: "center", maxWidth: 520 }}>
            {dragging ? t("dropHere") : t(compact ? "emptyCompact" : "empty")}
          </Text>
        </View>
      ) : tiled ? (
        <TileArea
          panes={arranged}
          parentOf={parentOf}
          linkOf={linkOf}
          noLink={NO_LINK}
          refFor={refFor}
          p={p}
          ownHost={ownHost}
          permissionRequests={permissionRequests}
          gap={GAP}
          pad={PAD}
          fresh={fresh.current}
          dragging={dragging}
          onClose={onClose}
          focusedKey={focusedKey}
          maximizedKey={maximizedKey}
          onSelect={onSelect}
          onMaximize={onMaximize}
          onOpen={onOpen}
          onAdd={open}
        />
      ) : (
        <ScrollView
          ref={scrollRef}
          horizontal
          scrollEnabled={!reordering && !resizing}
          onScroll={onScroll}
          onMomentumScrollEnd={(e) => {
            if (!compact) return;
            const index = Math.max(0, Math.min(arranged.length - 1, Math.round(e.nativeEvent.contentOffset.x / (width + GAP))));
            if (arranged[index]) setFocusedKey(arranged[index].key);
          }}
          onLayout={(e) => setScrollHeight(e.nativeEvent.layout.height)}
          scrollEventThrottle={32}
          snapToInterval={compact ? width + GAP : undefined}
          decelerationRate={compact ? "fast" : undefined}
          style={{ flex: 1 }}
          contentContainerStyle={{ padding: PAD, gap: 0 }}
        >
          {/* Panes sit at their offsets, so any subset can mount: the visible ones plus the one
              being dragged, which must not unmount mid-gesture. */}
          {/* No text selection while a pane is moved or resized: dragging over the chats would
              select them, and a selection under the pointer can end the gesture (NO_TEXT_SELECT). */}
          <View style={[{ width: contentWidth, height: Math.max(240, scrollHeight - PAD * 2) }, reordering || resizing ? NO_TEXT_SELECT : null]}>
            {mounted.map(({ pane, index }) => (
              <Slot key={pane.key} fresh={fresh.current.has(pane.key)} style={[{ position: "absolute", left: leftOf(index), top: 0, bottom: 0, width: widths[index] }, slide]}>
                <Pane
                  touch={compact || Platform.OS !== "web"}
                  agent={refFor(pane)}
                  width={widths[index]}
                  gap={GAP}
                  p={p}
                  link={linkOf.get(pane.key) ?? NO_LINK}
                  otherHost={pane.hostId === ownHost ? null : pane.hostId}
                  waitingPermission={permissionRequests.get(pane.hostId)?.has(pane.id) ?? false}
                  requests={permissionRequests.get(pane.hostId)?.get(pane.id)}
                  selected={focusedKey === pane.key}
                  onSelect={onSelect}
                  onClose={onClose}
                  onOpen={onOpen}
                  onMoveFamily={onMoveFamily}
                  reorder={arranged.length > 1 ? reorder : undefined}
                  onResize={compact ? undefined : onResize}
                  dragging={reordering === pane.key}
                />
              </Slot>
            ))}
            {gapLeft !== null && dragging ? (
              <DropSlot left={gapLeft} width={width} title={dragging.title} p={p} />
            ) : null}
            {hoverX !== null ? (
              <View
                pointerEvents="none"
                style={{ position: "absolute", left: hoverX - 2, top: 0, bottom: 0, width: 4, borderRadius: 2, backgroundColor: p.running }}
              />
            ) : null}
          </View>
        </ScrollView>
      )}
      {dragging && arranged.length > 0 ? (
        <View
          pointerEvents="none"
          style={{ position: "absolute", left: 0, right: 0, top: 0, bottom: 0, borderWidth: 2, borderColor: p.running, borderRadius: 8 }}
        />
      ) : null}
    </View>
  );
}

/** Opens a pane's chat in Paseo. It holds only what it is given, not a render of the screen. */
function makeOnOpen(navigation: PluginScreenProps["navigation"], ownHost: string) {
  return (agent: AgentRef) => {
    if (!navigation) return;
    // Paseo 0.17.1+: opening a chat on another host can also switch the sidebar to that host,
    // or the chat opens under a sidebar still showing this one. Only asked for across hosts:
    // focusing clears the sidebar's project and label filters, which a same-host open must keep.
    // The 0.16 SDK types lack both fields, hence the widened type.
    const nav = navigation as typeof navigation & { supportsFocusHost?: boolean };
    const focusHost = nav.supportsFocusHost === true && agent.hostId !== ownHost;
    const input = { agentId: agent.id, serverId: agent.hostId, ...(focusHost ? { focusHost: true } : {}) };
    navigation.openAgent(input);
  };
}

/** The gap a dragged session would open into: a dashed outline with its title. */
function DropSlot({ left, width, title, p }: { left: number; width: number; title?: string; p: Palette }) {
  const { t } = useTranslation(panesText);
  const appear = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.timing(appear, { toValue: 1, duration: 160, useNativeDriver: false }).start();
  }, [appear]);
  return (
    <Animated.View
      pointerEvents="none"
      style={[
        // Below the family band, level with the panes' cards.
        { position: "absolute", left, top: PANE_BAND, bottom: 0, width, opacity: appear },
        Platform.OS === "web" ? SLIDE : null,
      ]}
    >
      <View
        style={{
          flex: 1,
          borderRadius: 12,
          borderWidth: 2,
          borderStyle: "dashed",
          borderColor: p.running,
          backgroundColor: p.hover,
          alignItems: "center",
          justifyContent: "center",
          gap: 8,
          padding: 16,
        }}
      >
        <Icon name="PanelRightOpen" size={22} color={p.running} />
        <Text numberOfLines={2} style={{ color: p.foreground, fontSize: 13, fontWeight: "500", textAlign: "center" }}>
          {title || t("untitled")}
        </Text>
        <Text style={{ color: p.running, fontSize: 12 }}>{t("dropHere")}</Text>
      </View>
    </Animated.View>
  );
}

function Toolbar({ count, p, onCloseAll, position, compact, onPrevious, onNext, onRebalance, onRestore, groups }: {
  count: number; p: Palette; onCloseAll(): void; position: number; compact: boolean; groups: React.ReactNode;
  onPrevious(): void; onNext(): void; onRebalance(): void; onRestore?(): void;
}) {
  const { t } = useTranslation(panesText);
  const [confirming, setConfirming] = useState(false);
  useHoldScreen(confirming);
  return (
    <View style={{ height: 44, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: PAD, borderBottomWidth: 1, borderBottomColor: p.guide }}>
      {/* No "0 panes": the empty screen below already says so. */}
      {count > 0 ? <Icon name="Columns3" size={15} color={p.muted} /> : null}
      <Text style={{ flex: 1, color: p.muted, ...TYPE.control, fontWeight: "400", textAlign: "left" }}>{count > 0 ? t("count", { n: count }) : ""}</Text>
      {groups}
      {onRestore ? <Pressable accessibilityRole="button" accessibilityLabel={t("restorePane")} onPress={onRestore} hitSlop={6}><Icon name="Minimize2" size={18} color={p.foreground} /></Pressable> : null}
      {count > 1 ? <>
        <Pressable accessibilityRole="button" accessibilityLabel={t("previousPane")} accessibilityHint={t("paneShortcuts")} onPress={onPrevious} hitSlop={6}><Icon name="ChevronLeft" size={18} color={p.foreground} /></Pressable>
        <Text style={{ color: p.muted, fontSize: 12 }}>{position}/{count}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel={t("nextPane")} accessibilityHint={t("paneShortcuts")} onPress={onNext} hitSlop={6}><Icon name="ChevronRight" size={18} color={p.foreground} /></Pressable>
        {!compact ? <Pressable accessibilityRole="button" accessibilityLabel={t("rebalance")} onPress={onRebalance} hitSlop={6}><Icon name="LayoutGrid" size={18} color={p.foreground} /></Pressable> : null}
      </> : null}
      {count > 0 ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => setConfirming(true)}
          style={({ pressed }) => ({ paddingHorizontal: 12, paddingVertical: 4, borderRadius: 6, backgroundColor: pressed ? p.pressed : p.hover })}
        >
          <Text style={{ color: p.foreground, fontSize: 12 }}>{t("closeAll")}</Text>
        </Pressable>
      ) : null}
      <Modal
        title={t("closeAllTitle")}
        icon={<Icon name="Columns3" size={16} color={p.foreground} />}
        open={confirming}
        onOpenChange={setConfirming}
      >
        <Modal.Content>
          <Text style={{ color: p.muted, fontSize: 13, lineHeight: 19 }}>{t("closeAllBody", { n: count })}</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 8, marginTop: 4 }}>
            <Pressable
              accessibilityRole="button"
              onPress={() => setConfirming(false)}
              style={({ pressed }) => ({
                paddingHorizontal: 16,
                paddingVertical: 8,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: p.guide,
                backgroundColor: pressed ? p.pressed : "transparent",
              })}
            >
              <Text style={{ color: p.foreground, fontSize: 13 }}>{t("cancel")}</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                setConfirming(false);
                onCloseAll();
              }}
              style={({ pressed }) => ({
                paddingHorizontal: 16,
                paddingVertical: 8,
                borderRadius: 8,
                backgroundColor: p.danger,
                opacity: pressed ? 0.85 : 1,
              })}
            >
              <Text style={{ color: readableOn(p.danger), fontSize: 13, fontWeight: "600" }}>{t("closeAll")}</Text>
            </Pressable>
          </View>
        </Modal.Content>
      </Modal>
    </View>
  );
}

function FamilyOffer({
  offer,
  p,
  onAccept,
  onDismiss,
}: {
  offer: { agent: AgentRef; children: AgentRef[] };
  p: Palette;
  onAccept(): void;
  onDismiss(): void;
}) {
  const { t } = useTranslation(panesText);
  const title = useAgent(offer.agent, (a) => a.title) || t("untitled");
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginHorizontal: PAD, marginTop: 8, padding: 8, borderRadius: 8, backgroundColor: p.hover }}>
      <Icon name="GitFork" size={14} color={p.muted} />
      <Text numberOfLines={1} style={{ flex: 1, color: p.foreground, fontSize: 12 }}>
        {t("addFamilyTitle", { title })}
      </Text>
      <Pressable
        accessibilityRole="button"
        onPress={onAccept}
        style={({ pressed }) => ({ paddingHorizontal: 12, paddingVertical: 4, borderRadius: 6, backgroundColor: p.running, opacity: pressed ? 0.85 : 1 })}
      >
        <Text style={{ color: readableOn(p.running), fontSize: 12, fontWeight: "600" }}>{t("addFamily", { n: offer.children.length })}</Text>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={t("dismiss")} onPress={onDismiss} hitSlop={6}>
        <Icon name="X" size={14} color={p.muted} />
      </Pressable>
    </View>
  );
}
