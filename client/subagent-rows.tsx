// Subagent lines under an agent row: in the project tree and under General chats. They are light
// rows hanging off their parent, not sessions: no menu, drag, fold or chevron of their own. Each
// opens the parent; in panes a running one also asks to show its tool call.
import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { useAgent, useTranslation, type AgentRef } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { SubagentSummary } from "../shared/subagents/rpc";
import { ROW, type Palette } from "./look";
import { useMotionAllowed } from "./reduced-motion";
import { LiveDot, LiveEdge } from "./team/activity-indicator";
import { MOTION_BUDGET, pickAnimated } from "./team/dashboard-logic";
import { agentBucket, StatusMark } from "./marks";
import { openInPanes } from "./panes/drop-bus";
import { sidebarText } from "./sidebar-strings";
import { type SoloNode, moreRunning, subagentChatRowId, subagentRowText } from "./subagent-rows-logic";

/** Shorter than a session row, small and faded, so a line reads as part of its parent. */
export const SUBAGENT_ROW = { minHeight: 24, paddingVertical: 4, line: 16, fontSize: 12, opacity: 0.6 } as const;

/** How the lines sit in their list: where they start, the guide lines they carry, the lane bar. */
export interface SubagentPlacement {
  /** Left edge of the status slot. */
  indent: number;
  /** x of each vertical guide line drawn through every line (tree lines that continue past them). */
  guides: readonly number[];
  /** The parent's checkout bar continues to the row drawn after these lines: drawn through, in this color. */
  laneColor: string | null;
}

export function SubagentRows({
  summary,
  solo,
  parent,
  placement,
  p,
  guard = (fn) => fn,
  onOpenParent,
}: {
  summary: SubagentSummary | null;
  solo?: readonly SoloNode[];
  parent: AgentRef;
  placement: SubagentPlacement;
  p: Palette;
  /** Wraps a press handler (the tree drops the click that ends a drag). */
  guard?: (fn: () => void) => () => void;
  /** Open the parent in its regular chat when the sidebar's Panes shortcuts are hidden. */
  onOpenParent?: () => void;
}) {
  const { t } = useTranslation(sidebarText);
  const name = useAgent(parent, (a) => a.title ?? a.provider) ?? "";
  const open = (focus?: string) =>
    guard(onOpenParent ?? (() => openInPanes({ kind: "atrium.session", agent: parent, title: name || undefined, ...(focus ? { focus } : {}) })));
  const action = t(onOpenParent ? "subagentOpenParent" : "subagentOpenParentInPanes", { name });
  const more = summary ? moreRunning(summary) : 0;
  const activity = solo?.map(node => t(node.kind, { n: node.count })).join(" · ");
  const line = { placement, p };
  return (
    <View>
      {activity && solo ? (
        <SubagentLine kind="activity" text={activity} label={`${activity} · ${action}`} onPress={open()}
          map={<SoloMap parent={parent} nodes={solo} p={p} />} {...line} />
      ) : null}
      {summary?.running.map((row) => {
        const text = subagentRowText(row);
        return (
          <SubagentLine
            key={`running:${row.id}`}
            kind="running"
            text={text}
            label={t("subagentRunningRow", { label: text, action })}
            onPress={open(subagentChatRowId(row.id))}
            {...line}
          />
        );
      })}
      {more > 0 ? (
        <SubagentLine
          kind="more"
          text={t("subagentMoreRunning", { n: more })}
          label={`${t("subagentMoreRunning", { n: more })} · ${action}`}
          onPress={open()}
          {...line}
        />
      ) : null}
    </View>
  );
}

function SubagentLine({
  kind,
  map,
  text,
  label,
  onPress,
  placement,
  p,
}: {
  kind: "running" | "more" | "activity";
  map?: ReactNode;
  text: string;
  label: string;
  onPress(): void;
  placement: SubagentPlacement;
  p: Palette;
}) {
  const [hovered, setHovered] = useState(false);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      style={({ pressed }) => ({
        minHeight: SUBAGENT_ROW.minHeight,
        paddingVertical: SUBAGENT_ROW.paddingVertical,
        paddingLeft: placement.indent,
        paddingRight: 12,
        borderRadius: 6,
        marginBottom: ROW.gap,
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        backgroundColor: pressed ? p.pressed : hovered ? p.hover : "transparent",
      })}
    >
      {placement.guides.map((x) => (
        <View
          key={x}
          pointerEvents="none"
          style={{ position: "absolute", left: x - 0.5, top: -2, bottom: -2, width: 1, backgroundColor: p.guide }}
        />
      ))}
      {placement.laneColor ? (
        // Same place and look as WorktreeBar's joined middle: square ends, over the gap below.
        <View
          pointerEvents="none"
          style={{ position: "absolute", left: 2, top: 0, bottom: -ROW.gap, width: 3, backgroundColor: placement.laneColor, opacity: 0.8 }}
        />
      ) : null}
      {map ?? <View style={{ width: 16, height: SUBAGENT_ROW.line, alignItems: "center", justifyContent: "center" }}>
        {kind === "running" ? (
          <StatusMark bucket="running" p={p} />
        ) : null}
      </View>}
      <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 4, opacity: hovered ? 0.85 : SUBAGENT_ROW.opacity }}>
        {!map && <Icon name="Bot" size={12} color={p.muted} />}
        <Text
          numberOfLines={1}
          selectable={false}
          style={{ flex: 1, minWidth: 0, fontSize: SUBAGENT_ROW.fontSize, lineHeight: SUBAGENT_ROW.line, color: p.foreground, textAlign: "left" }}
        >
          {text}
        </Text>
      </View>
    </Pressable>
  );
}

const Motion = createContext<{
  register: (id: string, count: number) => () => void;
  animated: ReadonlySet<string>;
} | null>(null);

/** Register only mounted mini maps. A folded project, filtered chat or closed section uses no slots. */
export function SidebarMotion({ children }: { children: ReactNode }) {
  const allowed = useMotionAllowed();
  const [rows, setRows] = useState(() => new Map<string, number>());
  const register = useCallback((id: string, count: number) => {
    setRows(prev => new Map(prev).set(id, count));
    return () => setRows(prev => {
      const next = new Map(prev);
      next.delete(id);
      return next;
    });
  }, []);
  const previous = useRef(new Set<string>());
  const animated = useMemo(() => {
    const candidates = Array.from(rows, ([id, count]) =>
      Array.from({ length: count + 1 }, (_, i) => ({ id: id + "/" + i, running: true, depth: i }))).flat();
    return pickAnimated(candidates, { budget: MOTION_BUDGET.sidebar, reduced: !allowed, keep: previous.current });
  }, [rows, allowed]);
  useEffect(() => { previous.current = animated; }, [animated]);
  return <Motion.Provider value={{ register, animated }}>{children}</Motion.Provider>;
}

/** One short edge leads from the parent's actual state to a cluster of up to three running rings. */
function SoloMap({ parent, nodes, p }: { parent: AgentRef; nodes: readonly SoloNode[]; p: Palette }) {
  const bucket = useAgent(parent, a => agentBucket(a));
  const color = bucket === "running" ? p.running : bucket === "failed" ? p.danger
    : bucket === "needs_input" ? p.warning : bucket === "attention" ? p.success : p.idle;
  const motion = useContext(Motion);
  const id = useId();
  const register = motion?.register;
  useEffect(() => register?.(id, nodes.length), [register, id, nodes.length]);
  const moves = (slot: number) => motion?.animated.has(id + "/" + slot) ?? false;
  return <View testID="solo-activity-map" pointerEvents="none" style={{ flexDirection: "row", alignItems: "center", height: 16 }}>
    <LiveDot size={12} color={color} running={bucket === "running"} animate={false} />
    <View style={{ width: 14 }} />
    <LiveEdge segments={[{ x: 12, y: 6.5, width: 14, height: 1 }]} color={p.running} running animate={moves(1)} />
    {nodes.map((node, index) => (
      <LiveDot key={node.kind} size={12} color={p.running} running animate={moves(index === 0 ? 0 : index + 1)} />
    ))}
  </View>;
}
