// One chat column: header (provider, title, status, actions) over the agent's timeline.
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ActivityIndicator, PanResponder, Platform, Pressable, Text, View, type GestureResponderEvent, type NativeSyntheticEvent, type TextInputKeyPressEventData } from "react-native";
import { getPaseoClient, useAgent, useHosts, useRpc, useSubscription, useTranslation, useWorkspace, type AgentRef, type PluginSubscriptionState, type WorkspaceRef } from "@getpaseo/plugin/client";
import { FlatList, Icon, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { chatOlder, chatSend, chatTimelines, type ChatItem } from "../../shared/chat/rpc";
import { panesText } from "../chat-strings";
import { TITLE_LINE, type Palette } from "../look";
import { SPACE, TOUCH_TARGET, TYPE } from "../tokens";
import { ProviderMark, StatusMark, agentBucket, isAgentTurnActive } from "../marks";
import { ProjectTile } from "../project-tile";
import { useHoldScreen, useScreenScroll, useScreenState } from "../screen-stack";
import { readableOn } from "./layout";
import { applyOlder, applyTimelineEvent, clearTimelineError, displayItems, errorBanner, groupTools, reuseEntries, AUTO_RETRY_DELAY_MS, armAutoRetry, autoRetryDue, unavailableReason, type AgentTimeline, type DisplayEntry, type Timelines, type UnavailableReason } from "./timeline";
import { ChatRow } from "./chat-rows";
import { PermissionCard } from "./permission-card";
import type { PermissionRequest } from "../pending-permissions";
import { paneGone, paneTitle, showHostRefused } from "./pane-state";
import { observeRemoteTimeline, remoteOlder, remoteSend, type SendAnswer } from "./remote-chat";

export interface PaneLink {
  /** Family color shared by every pane of the family. */
  color: string;
  /** Members in this family block (1 = alone, no link drawn). */
  size: number;
  /** Position within the family block. */
  index: number;
  depth: number;
  /** The nearest open ancestor, for the "sub-agent of" line. */
  parent: AgentRef | null;
  /** Whether the family block has another block on that side to swap with. */
  canMoveLeft: boolean;
  canMoveRight: boolean;
}

export interface PaneProps {
  agent: AgentRef;
  width: number;
  gap: number;
  p: Palette;
  link: PaneLink;
  /**
   * The agent's host id when it is another host than the plugin's. The plugin's chat RPCs only see
   * its own daemon, so such a pane reads and sends through that host's client API instead.
   */
  otherHost?: string | null;
  /** The agent has a permission request open (the sidebar's source, not the snapshot alone). */
  waitingPermission?: boolean;
  /** The agent's open permission requests, answered in the pane. */
  requests?: readonly PermissionRequest[];
  onClose(agent: AgentRef): void;
  selected?: boolean;
  maximized?: boolean;
  onSelect?(agent: AgentRef): void;
  onMaximize?(agent: AgentRef): void;
  onOpen(agent: AgentRef): void;
  /** Swap the family with its neighbor. Omitted (tiled layout): no move buttons. */
  onMoveFamily?(agent: AgentRef, delta: -1 | 1): void;
  /** Draw the family band above the pane (the row layout); the tiled layout leaves it out. */
  band?: boolean;
  /** Touch layout (compact or native): header buttons get a 44pt target (standards §8.3). */
  touch?: boolean;
  /** Drag-to-reorder from the header grip, in page coordinates. Omitted: no grip. */
  reorder?: PaneReorderHandlers;
  /** Resize from the right-edge handle. Omitted: no handle. */
  onResize?(agent: AgentRef, change: PaneResize): void;
  /** This pane is the one being dragged. */
  dragging?: boolean;
}

/**
 * live: the handle is being dragged (not saved); commit: released after a real drag, save it;
 * reset: double-click/tap, back to the default width; cancel: nothing changed, save nothing.
 */
export type PaneResize =
  | { kind: "live"; width: number }
  | { kind: "commit"; width: number }
  | { kind: "reset" }
  | { kind: "cancel" };

export interface PaneReorderHandlers {
  onStart(agent: AgentRef, pageX: number, pageY: number): void;
  onMove(pageX: number, pageY: number): void;
  /** null: the gesture was cancelled. */
  onEnd(pageX: number | null, pageY: number | null): void;
}

export const PANE_BAND = 24;
const NO_REQUESTS: readonly PermissionRequest[] = [];
/** Rows per snapshot and per older page. */
export const TAIL = 100;

export const Pane = memo(function Pane({
  agent,
  width,
  gap,
  p,
  link,
  otherHost,
  waitingPermission = false,
  requests = NO_REQUESTS,
  onClose,
  selected,
  maximized,
  onSelect,
  onMaximize,
  onOpen,
  onMoveFamily,
  reorder,
  onResize,
  dragging,
  band = true,
  touch = false,
}: PaneProps) {
  const { t } = useTranslation(panesText);
  const info = useAgent(agent, (a) => ({
    title: a.title,
    provider: a.provider,
    status: a.status,
    requiresAttention: a.requiresAttention,
    attentionReason: a.attentionReason,
    backgroundWork: a.backgroundWork,
  }), shallowEqual);
  // Gone from the host's snapshot (archived, or its workspace or project removed), or the server
  // refused a message for that reason: the pane stays readable but takes no input.
  const missing = useMissingAgent(agent, info !== null);
  const [refused, setRefused] = useState<UnavailableReason | null>(null);
  // The server could not confirm the agent is on its host (host_unknown / host_mismatch): nothing
  // was sent, and the source chat on the agent's own host is the way on.
  const [hostRefused, setHostRefused] = useState(false);
  const onHostRefused = useCallback(() => setHostRefused(true), []);
  const gone = paneGone({ refused, present: info !== null, missing });
  // The title it had while it was in the snapshot, so an archived pane keeps its name; a pane
  // restored after a reload never saw one and says what state it is in instead.
  const lastTitle = useRef<string | null>(null);
  if (info?.title) lastTitle.current = info.title;
  const title = paneTitle({
    gone,
    title: info?.title,
    lastTitle: lastTitle.current,
    untitled: t("untitled"),
    goneTitles: { archived: t("goneArchivedTitle"), removed: t("goneTitle") },
  });
  const linked = link.size > 1;
  const first = link.index === 0;
  // Questions, plans and tool permissions are answered right here, above the composer.
  const card = info && !gone && requests.length > 0 ? <PermissionCard agent={agent} requests={requests} p={p} onOpen={() => onOpen(agent)} /> : null;
  const last = link.index === link.size - 1;
  // Close stays; moving, maximizing and opening in Paseo show on hover or once the pane is
  // selected (a tap, a click or keyboard focus selects it), so a quiet pane has one button.
  const [hovered, setHovered] = useState(false);
  const showControls = hovered || selected || !!maximized;

  return (
    <View
      onTouchStart={() => onSelect?.(agent)}
      {...(Platform.OS === "web" ? {
        dataSet: { atriumPaneKey: agent.key },
        onPointerDownCapture: () => onSelect?.(agent),
        onFocusCapture: () => onSelect?.(agent),
        onPointerEnter: () => setHovered(true),
        onPointerLeave: () => setHovered(false),
      } as object : {})}
      style={{ width, height: "100%", opacity: dragging ? 0.45 : 1 }}
    >
      {/* Family band: one color across the whole family, bridging the gaps between its panes. */}
      {band ? (
      <View style={{ height: PANE_BAND, justifyContent: "center" }}>
        {linked ? (
          <View
            style={{
              position: "absolute",
              left: first ? 0 : -gap,
              right: 0,
              top: PANE_BAND / 2 - 1,
              height: 2,
              backgroundColor: link.color,
              opacity: 0.7,
            }}
          />
        ) : null}
        {linked && first ? (
          <View style={{ alignSelf: "flex-start", marginLeft: 8, paddingHorizontal: 8, borderRadius: 10, backgroundColor: link.color }}>
            <Text numberOfLines={1} style={{ color: readableOn(link.color), fontSize: 11, lineHeight: 18, fontWeight: "600" }}>
              {t("family", { n: link.size })}
            </Text>
          </View>
        ) : null}
        {linked && !last ? (
          <View style={{ position: "absolute", right: -gap / 2 - 4, top: PANE_BAND / 2 - 4, width: 8, height: 8, borderRadius: 4, backgroundColor: link.color }} />
        ) : null}
      </View>
      ) : null}
      <View
        style={{
          flex: 1,
          minHeight: 0,
          borderWidth: selected ? 2 : 1,
          // The family color is the top bar only; a colored frame would read as a status.
          borderColor: selected ? p.running : p.guide,
          borderTopColor: linked ? link.color : selected ? p.running : p.guide,
          borderTopWidth: linked ? 3 : selected ? 2 : 1,
          borderRadius: 10,
          backgroundColor: p.background,
          overflow: "hidden",
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8, paddingHorizontal: 12, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: p.guide }}>
          {reorder ? <DragGrip agent={agent} handlers={reorder} label={first && band ? t("dragFamily") : t("drag")} p={p} /> : null}
          <View style={{ paddingLeft: Math.min(link.depth, 4) * 8 }}>
            {gone ? (
              <View style={{ width: 16, height: TITLE_LINE, alignItems: "center", justifyContent: "center" }}>
                <Icon name="Archive" size={13} color={p.muted} />
              </View>
            ) : (
              <ProviderMark provider={info?.provider ?? ""} p={p} />
            )}
          </View>
          <Pressable testID="atrium-pane-select" accessibilityRole="button" accessibilityLabel={t("selectPane", { title })} accessibilityState={{ selected }} onPress={() => onSelect?.(agent)} onFocus={() => onSelect?.(agent)} style={{ flex: 1, minWidth: 0 }}>
            <Text numberOfLines={1} style={{ color: gone ? p.muted : p.foreground, fontSize: 14, lineHeight: TITLE_LINE, fontWeight: "600", textAlign: "left" }}>
              {title}
            </Text>
            {info ? <PlaceLine agent={agent} p={p} gone={gone !== null} /> : null}
            {link.parent ? <ParentLine parent={link.parent} p={p} /> : null}
          </Pressable>
          {info && !gone ? <StatusMark bucket={agentBucket(info, waitingPermission)} p={p} /> : null}
          {showControls && first && onMoveFamily ? (
            <>
              <HeaderButton icon="ChevronLeft" label={t("moveLeft")} p={p} touch={touch} disabled={!link.canMoveLeft} onPress={() => onMoveFamily(agent, -1)} />
              <HeaderButton icon="ChevronRight" label={t("moveRight")} p={p} touch={touch} disabled={!link.canMoveRight} onPress={() => onMoveFamily(agent, 1)} />
            </>
          ) : null}
          {showControls && onMaximize ? <HeaderButton icon={maximized ? "Minimize2" : "Maximize2"} label={t(maximized ? "restorePane" : "maximizePane")} p={p} touch={touch} onPress={() => onMaximize(agent)} /> : null}
          {showControls ? <HeaderButton icon="ExternalLink" label={t("openInPaseo")} p={p} touch={touch} onPress={() => onOpen(agent)} /> : null}
          <HeaderButton icon="X" label={t("close")} p={p} touch={touch} onPress={() => onClose(agent)} />
        </View>
        {showHostRefused(hostRefused, gone) ? <HostRefusedBanner onOpen={() => onOpen(agent)} onDismiss={() => setHostRefused(false)} p={p} /> : null}
        {/* Waiting with nothing to answer here (the request hasn't arrived yet): point to Paseo. */}
        {!card && info && !gone && agentBucket(info, waitingPermission) === "needs_input" ? (
          <PermissionBanner onOpen={() => onOpen(agent)} p={p} />
        ) : null}
        <PaneBody agent={agent} p={p} remoteHost={otherHost ?? null} gone={gone} onUnavailable={setRefused} onHostRefused={onHostRefused} footer={card} waitingPermission={waitingPermission || requests.length > 0} />
      </View>
      {onResize ? <ResizeHandle agent={agent} width={width} gap={gap} onResize={onResize} label={t("resize")} p={p} /> : null}
    </View>
  );
});

/**
 * Web only: a handle must never start or carry a text selection. Pressing on selected text makes
 * the browser start a native drag, and react-native-web ends the responder on `dragstart` no
 * matter what onPanResponderTerminationRequest says, so the gesture would be dropped silently.
 */
export const NO_TEXT_SELECT: object = Platform.OS === "web" ? { userSelect: "none" } : {};

/** Web only: drops any text selection left on the page (see NO_TEXT_SELECT). */
function clearTextSelection(): void {
  if (Platform.OS !== "web") return;
  try {
    (globalThis as { getSelection?(): { removeAllRanges(): void } | null }).getSelection?.()?.removeAllRanges();
  } catch {
    // No selection API here: nothing to clear.
  }
}

function pageXOf(e: GestureResponderEvent): number {
  return e.nativeEvent.pageX;
}

function pageYOf(e: GestureResponderEvent): number {
  return e.nativeEvent.pageY;
}

/** Header grip: press and drag sideways to move the pane (a family's first pane moves the family). */
function DragGrip({ agent, handlers, label, p }: { agent: AgentRef; handlers: PaneReorderHandlers; label: string; p: Palette }) {
  const latest = useRef({ agent, handlers });
  latest.current = { agent, handlers };
  const lastX = useRef(0);
  const lastY = useRef(0);
  const grip = useRef<View>(null);
  const dragging = useRef(false);
  const responder = useMemo(
    () =>
      PanResponder.create({
        // Only a press that starts on the handle: a text-selection drag that merely crosses it
        // must not be taken over.
        onStartShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: (e) => {
          clearTextSelection();
          dragging.current = true;
          if (Platform.OS === "web") (grip.current as unknown as { focus?(): void } | null)?.focus?.();
          lastX.current = pageXOf(e);
          lastY.current = pageYOf(e);
          latest.current.handlers.onStart(latest.current.agent, lastX.current, lastY.current);
        },
        onPanResponderMove: (e) => {
          if (!dragging.current) return;
          lastX.current = pageXOf(e);
          lastY.current = pageYOf(e);
          latest.current.handlers.onMove(lastX.current, lastY.current);
        },
        onPanResponderRelease: () => { if (dragging.current) latest.current.handlers.onEnd(lastX.current, lastY.current); dragging.current = false; },
        onPanResponderTerminate: () => { if (dragging.current) latest.current.handlers.onEnd(null, null); dragging.current = false; },
      }),
    [],
  );
  const [hovered, setHovered] = useState(false);
  return (
    <View ref={grip}
      {...responder.panHandlers}
      {...(Platform.OS === "web" ? { tabIndex: -1, onKeyDown: (e: { key: string; preventDefault(): void; stopPropagation(): void }) => {
        if (e.key !== "Escape" || !dragging.current) return;
        dragging.current = false; latest.current.handlers.onEnd(null, null); e.preventDefault(); e.stopPropagation();
      }} as object : {})}
      accessible
      accessibilityLabel={label}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      style={{ width: 14, height: TITLE_LINE, marginLeft: -4, alignItems: "center", justifyContent: "center", borderRadius: 4, backgroundColor: hovered ? p.hover : "transparent", cursor: "grab", ...NO_TEXT_SELECT } as object}
    >
      <Icon name="GripVertical" size={13} color={p.muted} />
    </View>
  );
}

const DOUBLE_TAP_MS = 300;

/** Thin handle on the right edge: drag to resize, double-click/tap to reset. */
function ResizeHandle({
  agent,
  width,
  gap,
  onResize,
  label,
  p,
}: {
  agent: AgentRef;
  width: number;
  gap: number;
  onResize(agent: AgentRef, change: PaneResize): void;
  label: string;
  p: Palette;
}) {
  const latest = useRef({ agent, width, onResize });
  latest.current = { agent, width, onResize };
  const start = useRef(0);
  const lastTap = useRef(0);
  const [active, setActive] = useState(false);
  const responder = useMemo(
    () =>
      PanResponder.create({
        // Only a press that starts on the handle: a text-selection drag that merely crosses it
        // must not be taken over.
        onStartShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: () => {
          clearTextSelection();
          start.current = latest.current.width;
          setActive(true);
        },
        onPanResponderMove: (_e, g) =>
          latest.current.onResize(latest.current.agent, { kind: "live", width: start.current + g.dx }),
        onPanResponderRelease: (_e, g) => {
          setActive(false);
          const { agent, onResize } = latest.current;
          if (Math.abs(g.dx) < 3) {
            // A click, not a drag: never save (that would freeze the default width).
            const now = Date.now();
            const double = now - lastTap.current < DOUBLE_TAP_MS;
            lastTap.current = double ? 0 : now;
            onResize(agent, double ? { kind: "reset" } : { kind: "cancel" });
            return;
          }
          onResize(agent, { kind: "commit", width: start.current + g.dx });
        },
        onPanResponderTerminate: () => {
          setActive(false);
          latest.current.onResize(latest.current.agent, { kind: "cancel" });
        },
      }),
    [],
  );
  const [hovered, setHovered] = useState(false);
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
        top: PANE_BAND,
        bottom: 0,
        right: -(gap / 2) - 4,
        width: 8,
        alignItems: "center",
        justifyContent: "center",
        cursor: "col-resize",
        ...NO_TEXT_SELECT,
      } as object}
    >
      <View style={{ width: lit ? 3 : 1, height: lit ? "100%" : 32, borderRadius: 2, backgroundColor: lit ? p.running : p.guide }} />
    </View>
  );
}

/**
 * Project and workspace under the title, as the sidebar names them, so a pane (titled after its
 * agent) can be matched to its sidebar row (titled after its workspace). Only mounted while the
 * agent is in the snapshot, so a gone pane whose agent has left the snapshot shows no tile at all.
 */
function PlaceLine({ agent, p, gone }: { agent: AgentRef; p: Palette; gone: boolean }) {
  const workspace = useAgent(agent, (a) => a.workspace);
  return workspace ? <WorkspacePlace workspace={workspace} p={p} gone={gone} /> : null;
}

function WorkspacePlace({ workspace, p, gone }: { workspace: WorkspaceRef; p: Palette; gone: boolean }) {
  const place = useWorkspace(workspace, (w) => ({ project: w.projectDisplayName, name: w.title ?? w.name }), shallowEqual);
  // The tile resolves its color through the project ref, not w.projectRootPath, so it hashes the
  // exact same input as the sidebar header (which keys on the project snapshot). Comparing by key
  // keeps a fresh but equal ref from re-rendering the line.
  const project = useWorkspace(workspace, (w) => w.project, (a, b) => a?.key === b?.key);
  if (!place) return null;
  const parts = [place.project, place.name].filter((part, i, all) => part && all.indexOf(part) === i);
  if (parts.length === 0 && !project) return null;
  // A row so the tile sits before the text. The tile never shrinks, so on a narrow (compact)
  // pane the text truncates first and the color that matches the sidebar stays visible. The
  // tile shows even when dedup drops the project name, because it alone still names the project.
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 4, minWidth: 0 }}>
      {project ? <ProjectTile project={project} p={p} size={14} faded={gone} /> : null}
      {parts.length > 0 ? (
        <Text numberOfLines={1} style={{ flexShrink: 1, color: p.muted, fontSize: 11, textAlign: "left" }}>
          {parts.join(" · ")}
        </Text>
      ) : null}
    </View>
  );
}

/** Only mounted when the agent has a parent pane, so useAgent never sees an empty ref. */
function ParentLine({ parent, p }: { parent: AgentRef; p: Palette }) {
  const { t } = useTranslation(panesText);
  const title = useAgent(parent, (a) => a.title);
  return (
    <Text numberOfLines={1} style={{ color: p.muted, fontSize: 11, textAlign: "left" }}>
      {"↳ "}
      {t("childOf", { title: title || t("untitled") })}
    </Text>
  );
}

/**
 * The live part of a pane: its own timeline subscription (so scrolling only adds or removes this
 * one), its rows (dropped when the pane unmounts), and the composer. Memoised: resizing a pane
 * changes only the frame around it.
 */
const PaneBody = memo(function PaneBody(props: {
  agent: AgentRef;
  p: Palette;
  /** Set for another host's agent: read and send through that host's API (remote-chat.ts). */
  remoteHost: string | null;
  gone: UnavailableReason | null;
  onUnavailable(reason: UnavailableReason): void;
  onHostRefused(): void;
  /** Shown between the rows and the composer (an open permission request). */
  footer?: ReactNode;
  waitingPermission?: boolean;
}) {
  // Retry = remount: a fresh subscription, without touching the input schema. The rows live here,
  // above the remount, so older pages already loaded survive a retry: the new snapshot has the
  // same epoch and is stitched onto them (applyTimelineEvent).
  const [nonce, setNonce] = useState(0);
  // Timelines map of one entry, so the shared pure reducers apply unchanged.
  // Kept while the screen is down if the user paged back: the snapshot on return is stitched on,
  // as after a retry. The last `TAIL` rows alone come with that snapshot anyway.
  const agentId = props.agent.id;
  const [state, setState] = useScreenState<Timelines>(`rows:${props.agent.hostId}:${agentId}`, () => new Map(),
    (rows) => (rows.get(agentId)?.items.length ?? 0) > TAIL);
  // The live generation. A replaced LiveBody's subscription can still deliver an event already in
  // flight (and its older-page request can still resolve): those must not touch the rows.
  const generation = useRef(0);
  const update = useCallback((gen: number, change: (prev: Timelines) => Timelines) => {
    if (gen === generation.current) setState(change);
  }, []);
  const onRetry = useCallback(() => {
    generation.current += 1;
    // The old error would otherwise stay up (with its retry button) while the new one connects.
    setState((s) => clearTimelineError(s, agentId));
    setNonce(generation.current);
  }, [agentId]);
  const body = { ...props, state, update: (change: (prev: Timelines) => Timelines) => update(nonce, change), onRetry };
  return props.remoteHost ? <RemoteLiveBody key={nonce} {...body} remoteHost={props.remoteHost} /> : <OwnLiveBody key={nonce} {...body} />;
});

type LiveBodyProps = {
  agent: AgentRef;
  p: Palette;
  remoteHost: string | null;
  gone: UnavailableReason | null;
  onUnavailable(reason: UnavailableReason): void;
  onHostRefused(): void;
  footer?: ReactNode;
  waitingPermission?: boolean;
  state: Timelines;
  /** Changes the rows, unless this body's generation was replaced by a retry. */
  update(change: (prev: Timelines) => Timelines): void;
  onRetry(): void;
};
type OlderInput = { agentId: string; beforeSeq: number; limit: number; epoch?: string };

/** An own-host pane: the plugin's `chatTimelines` subscription and `chatOlder` pages. */
function OwnLiveBody(props: LiveBodyProps) {
  const { agent, update: setState } = props;
  const input = useMemo(() => ({ agentIds: [agent.id], tail: TAIL }), [agent.id]);
  const live = useSubscription(chatTimelines, input, (event) => setState((s) => applyTimelineEvent(s, event)));
  const fetchOlder = useRpc(chatOlder);
  return <LiveBody {...props} live={live} fetchOlder={fetchOlder} />;
}

/**
 * Another host's pane: the same events, read from that host's API. Its observer retries by itself
 * and reports failures as timeline errors (the reconnecting/loadFailed banners), so the state is
 * "live" from the start; it is stopped when the pane unmounts or retries.
 */
function RemoteLiveBody(props: LiveBodyProps & { remoteHost: string }) {
  const { agent, remoteHost, update: setState } = props;
  const latest = useRef(setState);
  latest.current = setState;
  useEffect(
    () => observeRemoteTimeline(() => getPaseoClient(remoteHost), agent.id, TAIL, (event) => latest.current((s) => applyTimelineEvent(s, event))),
    [remoteHost, agent.id],
  );
  const fetchOlder = useCallback((input: OlderInput) => remoteOlder(getPaseoClient(remoteHost), input), [remoteHost]);
  return <LiveBody {...props} live={REMOTE_LIVE} fetchOlder={fetchOlder} />;
}
const REMOTE_LIVE: PluginSubscriptionState = { status: "live" };

function LiveBody({
  agent,
  remoteHost,
  p,
  gone,
  onUnavailable,
  onHostRefused,
  state,
  update: setState,
  onRetry,
  footer,
  waitingPermission,
  live,
  fetchOlder,
}: LiveBodyProps & {
  live: PluginSubscriptionState;
  fetchOlder(input: OlderInput): Promise<{ items: ChatItem[]; hasMore: boolean }>;
}) {
  const { t } = useTranslation(panesText);
  const timeline: AgentTimeline | undefined = state.get(agent.id);
  // After a plugin reload, daemon restart or a rejected event the subscription ends: say so
  // instead of spinning forever or silently showing stale rows. The user sees a translated line;
  // the raw error (daemon or transport wording, often English) goes to the log.
  const lost = live.status === "error" || live.status === "closed";
  const liveError = live.status === "error" ? live.error : null;
  useEffect(() => {
    if (liveError) console.warn(`[atrium] chat pane ${agent.id}: live updates stopped`, liveError);
  }, [liveError, agent.id]);
  const timelineError = timeline?.error ?? null;
  const banner = errorBanner(lost, timelineError, (timeline?.items.length ?? 0) > 0);
  // When the host comes back online (daemon restart, network drop), a pane whose subscription
  // ended reconnects by itself, once (armAutoRetry / autoRetryDue). The arm lives in this body,
  // so the retry's fresh body starts unarmed and a failing retry does not repeat.
  const hostStatus = useHosts().find((h) => h.serverId === agent.hostId)?.status;
  const armed = useRef(false);
  useEffect(() => {
    armed.current = armAutoRetry(armed.current, hostStatus);
  }, [hostStatus]);
  useEffect(() => {
    if (!autoRetryDue(armed.current, hostStatus, banner)) return;
    const timer = setTimeout(() => {
      armed.current = false;
      onRetry();
    }, AUTO_RETRY_DELAY_MS);
    // Unmounted, or the host dropped again or the pane recovered within the delay: not now.
    return () => clearTimeout(timer);
  }, [hostStatus, banner, onRetry]);
  useEffect(() => {
    if (timelineError) console.warn(`[atrium] chat pane ${agent.id}: timeline error: ${timelineError}`);
  }, [timelineError, agent.id]);

  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderFailed, setOlderFailed] = useState(false);
  const list = useRef<{ scrollToOffset(to: { offset: number; animated: boolean }): void }>(null);
  const scroll = useScreenScroll(`chat:${agent.hostId}:${agent.id}`, (offset) => list.current?.scrollToOffset({ offset, animated: false }));
  const latest = useRef(timeline);
  latest.current = timeline;
  // A ref, not the state: onEndReached can fire twice before the re-render that would show
  // `loadingOlder`, and both calls would otherwise request the same page.
  const inFlight = useRef(false);
  const loadOlder = useCallback(
    (force = false) => {
      const tl = latest.current;
      const oldest = tl?.items[0];
      if (!tl || !oldest || !tl.hasMore || inFlight.current) return;
      // After a failure, only the retry button tries again (not every scroll to the top).
      if (olderFailed && !force) return;
      inFlight.current = true;
      setLoadingOlder(true);
      setOlderFailed(false);
      fetchOlder({ agentId: agent.id, beforeSeq: oldest.seq, limit: TAIL, ...(tl.epoch ? { epoch: tl.epoch } : {}) })
        // Dropped if a snapshot replaced the rows while the page was in flight.
        .then((page) => setState((s) => applyOlder(s, agent.id, tl.epoch, page, oldest.seq)))
        .catch((error: unknown) => {
          console.warn(`[atrium] chat pane ${agent.id}: older messages failed`, error);
          setOlderFailed(true);
        })
        .finally(() => {
          inFlight.current = false;
          setLoadingOlder(false);
        });
    },
    [agent.id, fetchOlder, olderFailed],
  );

  // Streamed replies arrive as one row per chunk; join them for display. Newest first for the
  // inverted list, which starts at the bottom and grows upward.
  // Runs of tool calls fold into one line each (groupTools).
  // Rows that did not change keep the object last drawn, so ChatRow (memo) skips them.
  const drawn = useRef<readonly DisplayEntry[]>([]);
  const data = useMemo(() => (timeline ? reuseEntries(drawn.current, groupTools(displayItems(timeline.items)).reverse()) : []), [timeline]);
  // Set once shown, not while rendering: an abandoned render must not count as drawn.
  useEffect(() => { drawn.current = data; }, [data]);
  const renderItem = useCallback(({ item }: { item: DisplayEntry }) => <ChatRow owner={agent.id} entry={item} p={p} />, [agent.id, p]);

  return (
    <>
        {banner ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingVertical: 8 }}>
            <Text style={{ flex: 1, color: banner === "reconnecting" ? p.muted : p.danger, fontSize: 12 }}>{t(banner)}</Text>
            {banner === "reconnecting" ? null : <TextButton label={t("retry")} onPress={onRetry} p={p} />}
          </View>
        ) : null}
        {!timeline && lost ? (
          <View style={{ flex: 1 }} />
        ) : !timeline ? (
          <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
            <ActivityIndicator color={p.muted} />
          </View>
        ) : data.length === 0 ? (
          <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 16 }}>
            <Text style={{ color: p.muted, fontSize: 12 }}>{t("noMessages")}</Text>
          </View>
        ) : (
          <View style={{ flex: 1, minHeight: 0 }}>
          <FlatList
            ref={list as never}
            {...scroll}
            inverted
            data={data}
            keyExtractor={(item) => item.id}
            renderItem={renderItem}
            onEndReached={() => loadOlder()}
            onEndReachedThreshold={0.5}
            initialNumToRender={20}
            windowSize={7}
            contentContainerStyle={{ paddingHorizontal: 12, paddingVertical: 8 }}
            ListFooterComponent={
              loadingOlder ? (
                <View style={{ paddingVertical: 8, alignItems: "center" }}>
                  <Text style={{ color: p.muted, fontSize: 11 }}>{t("loadingOlder")}</Text>
                </View>
              ) : olderFailed ? (
                <View style={{ flexDirection: "row", paddingVertical: 8, alignItems: "center", justifyContent: "center", gap: 8 }}>
                  <Text style={{ color: p.muted, fontSize: 11 }}>{t("olderFailed")}</Text>
                  <TextButton label={t("retry")} onPress={() => loadOlder(true)} p={p} />
                </View>
              ) : null
            }
          />
          </View>
        )}
      {footer}
      {gone ? <GoneNotice reason={gone} p={p} /> : <Composer agent={agent} p={p} remoteHost={remoteHost} waitingPermission={waitingPermission} onUnavailable={onUnavailable} onHostRefused={onHostRefused} />}
    </>
  );
}

function TextButton({ label, onPress, p }: { label: string; onPress(): void; p: Palette }) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      hitSlop={4}
      style={({ pressed }) => ({ paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6, backgroundColor: pressed ? p.pressed : p.hover })}
    >
      <Text style={{ color: p.foreground, fontSize: 11, fontWeight: "600" }}>{label}</Text>
    </Pressable>
  );
}

/** react-native-web passes these DOM KeyboardEvent fields through on `nativeEvent`. */
type KeyPress = TextInputKeyPressEventData & { shiftKey?: boolean; isComposing?: boolean; keyCode?: number };

/**
 * The agent waits on a permission request. Panes cannot answer one (Paseo's chat can), so say so
 * plainly, in the sidebar's color for the same state, with the way to answer it.
 */
function PermissionBanner({ onOpen, p }: { onOpen(): void; p: Palette }) {
  const { t } = useTranslation(panesText);
  return (
    <View
      accessibilityRole="alert"
      style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: p.guide }}
    >
      <Icon name="CircleAlert" size={14} color={p.warning} />
      <Text style={{ flex: 1, color: p.foreground, fontSize: 12, lineHeight: 17 }}>{t("permissionWaiting")}</Text>
      <TextButton label={t("permissionAnswer")} onPress={onOpen} p={p} />
    </View>
  );
}

/** The server would not send because it could not place the agent on its own host. */
function HostRefusedBanner({ onOpen, onDismiss, p }: { onOpen(): void; onDismiss(): void; p: Palette }) {
  const { t } = useTranslation(panesText);
  return (
    <View
      accessibilityRole="alert"
      style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: p.guide }}
    >
      <Icon name="ServerOff" size={14} color={p.warning} />
      <Text style={{ flex: 1, color: p.foreground, fontSize: 12, lineHeight: 17 }}>{t("hostRefused")}</Text>
      <TextButton label={t("openInPaseo")} onPress={onOpen} p={p} />
      <HeaderButton icon="X" label={t("close")} p={p} touch={Platform.OS !== "web"} onPress={onDismiss} />
    </View>
  );
}

/** In place of the composer once the session is gone: history stays, input does not. */
function GoneNotice({ reason, p }: { reason: UnavailableReason; p: Palette }) {
  const { t } = useTranslation(panesText);
  return (
    <View
      accessibilityRole="text"
      style={{ flexDirection: "row", alignItems: "center", gap: 8, padding: 12, borderTopWidth: 1, borderTopColor: p.guide }}
    >
      <Icon name="Archive" size={14} color={p.muted} />
      <Text style={{ flex: 1, color: p.muted, fontSize: 12, lineHeight: 17 }}>
        {t(reason === "archived" ? "goneArchivedNotice" : "goneNotice")}
      </Text>
    </View>
  );
}

/** How long a pane waits, with its host online, before taking a missing agent as gone. */
const MISSING_GRACE_MS = 3000;

/**
 * True once the agent has been absent from its host's snapshot for a while with the host online.
 * Right after (re)connecting the snapshot can still be filling in, so absence alone is not enough.
 */
function useMissingAgent(agent: AgentRef, present: boolean): boolean {
  const online = useHosts().find((h) => h.serverId === agent.hostId)?.status === "online";
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    setMissing(false);
    if (present || !online) return;
    const timer = setTimeout(() => setMissing(true), MISSING_GRACE_MS);
    return () => clearTimeout(timer);
  }, [present, online]);
  return missing && !present && online;
}

function Composer({
  agent,
  p,
  remoteHost = null,
  waitingPermission = false,
  onUnavailable,
  onHostRefused,
}: {
  agent: AgentRef;
  p: Palette;
  /** Another host's agent: the same checks and send, done through that host's API. */
  remoteHost?: string | null;
  waitingPermission?: boolean;
  onUnavailable(reason: UnavailableReason): void;
  onHostRefused(): void;
}) {
  const { t } = useTranslation(panesText);
  const sendChat = useRpc(chatSend);
  const working = useAgent(agent, (a) => isAgentTurnActive(a.status)) ?? false;
  const toast = useToast();
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const canSend = text.trim().length > 0 && !sending;
  useHoldScreen(text !== "" || sending);

  // Every pane message goes through chat.send (another host's: remoteSend, the same checks): the
  // agent, its workspace and its project are checked before sending, so an archived or orphaned
  // agent can't be woken from here (U-4).
  // Panes send plain text and always steer, never interrupt: a side pane must not cut off a running
  // turn. Attachments and interrupting need Paseo's own chat.
  const send = () => {
    if (!canSend) return;
    const message = text;
    setSending(true);
    const request: Promise<SendAnswer> = remoteHost
      ? Promise.resolve().then(() => remoteSend(getPaseoClient(remoteHost), agent.id, message))
      : sendChat({ agentId: agent.id, hostId: agent.hostId, text: message });
    request
      .then((answer) => {
        if (answer.ok) {
          setText((cur) => (cur === message ? "" : cur));
          return;
        }
        const reason = unavailableReason(answer);
        if (reason) {
          onUnavailable(reason);
          return;
        }
        if (answer.error.code === "agent_unavailable") {
          // host_unknown / host_mismatch: the text stays in the box for the source chat.
          onHostRefused();
          return;
        }
        console.warn(`[atrium] chat pane ${agent.id}: send refused (${answer.error.code}): ${answer.error.message}`);
        toast.error(t("sendFailed"));
      })
      .catch((error: unknown) => {
        console.warn(`[atrium] chat pane ${agent.id}: send failed`, error);
        const reason = unavailableReason(error);
        if (reason) onUnavailable(reason);
        else toast.error(t("sendFailed"));
      })
      .finally(() => setSending(false));
  };

  // Desktop: Enter sends, Shift+Enter breaks the line. Touch keyboards keep Enter as a newline.
  const onKeyPress = (e: NativeSyntheticEvent<KeyPress>) => {
    const k = e.nativeEvent;
    if (Platform.OS !== "web" || k.key !== "Enter" || k.shiftKey) return;
    // Enter that confirms an IME composition (Korean, Japanese, Chinese) is not a send.
    if (k.isComposing || k.keyCode === 229) return;
    // Keep the newline out of the box (react-native-web forwards preventDefault to the DOM).
    (e as { preventDefault?(): void }).preventDefault?.();
    send();
  };

  return (
    <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 8, paddingHorizontal: 12, paddingVertical: 8, borderTopWidth: 1, borderTopColor: p.guide }}>
      <TextInput
        testID="atrium-pane-composer"
        multiline
        value={text}
        onChangeText={setText}
        onKeyPress={onKeyPress}
        editable={!sending}
        placeholder={waitingPermission ? t("composerPermission") : working ? t("composerSteer") : t("composerPlaceholder")}
        placeholderTextColor={p.muted}
        accessibilityLabel={t("composerPlaceholder")}
        style={{
          flex: 1,
          minHeight: 36,
          maxHeight: 120,
          paddingHorizontal: 12,
          paddingVertical: 8,
          borderRadius: 8,
          borderWidth: 1,
          borderColor: p.guide,
          color: p.foreground,
          fontSize: 13,
          lineHeight: 18,
          opacity: sending ? 0.6 : 1,
        }}
      />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("send")}
        accessibilityState={{ disabled: !canSend, busy: sending }}
        disabled={!canSend}
        onPress={send}
        style={({ pressed }) => ({
          width: 34,
          height: 34,
          borderRadius: 8,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: canSend ? p.running : p.hover,
          opacity: canSend && pressed ? 0.85 : 1,
        })}
      >
        {sending ? <ActivityIndicator size="small" color={p.muted} /> : <Icon name="ArrowUp" size={16} color={canSend ? readableOn(p.running) : p.muted} />}
      </Pressable>
    </View>
  );
}

function HeaderButton({ icon, label, p, onPress, disabled = false, touch = false }: { icon: string; label: string; p: Palette; onPress(): void; disabled?: boolean; touch?: boolean }) {
  const [hovered, setHovered] = useState(false);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      aria-disabled={disabled}
      disabled={disabled}
      hitSlop={touch ? 0 : 4}
      onPress={onPress}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      style={({ pressed }) => ({
        // Touch: a 44pt square, pulled back by negative margins so the header keeps its height.
        width: touch ? TOUCH_TARGET : 22,
        height: touch ? TOUCH_TARGET : TITLE_LINE,
        ...(touch ? { marginVertical: -(TOUCH_TARGET - TITLE_LINE) / 2, marginHorizontal: -8 } : {}),
        borderRadius: 5,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: disabled ? "transparent" : pressed ? p.pressed : hovered ? p.hover : "transparent",
        opacity: disabled ? 0.35 : 1,
      })}
    >
      <Icon name={icon} size={13} color={p.muted} />
    </Pressable>
  );
}

function shallowEqual<T extends Record<string, unknown>>(a: T | null, b: T | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((k) => Object.is(a[k], b[k]));
}
