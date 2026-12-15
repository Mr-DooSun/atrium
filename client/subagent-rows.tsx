// Subagent lines under an agent row: in the project tree and under General chats. They are light
// rows hanging off their parent, not sessions: no menu, drag, fold or chevron of their own. Each
// opens the parent; in panes a running one also asks to show its tool call.
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useAgent, useTranslation, type AgentRef } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { SubagentSummary } from "../shared/subagents/rpc";
import { ROW, type Palette } from "./look";
import { StatusMark } from "./marks";
import { openInPanes } from "./panes/drop-bus";
import { sidebarText } from "./sidebar-strings";
import { type SoloNode, moreRunning, soloShown, subagentChatRowId, subagentRowText } from "./subagent-rows-logic";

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
  solo: allSolo,
  childRowsBelow = false,
  parent,
  placement,
  p,
  guard = (fn) => fn,
  onOpenParent,
}: {
  summary: SubagentSummary | null;
  solo?: readonly SoloNode[];
  /** The parent's child sessions are drawn as rows right below (the project tree). */
  childRowsBelow?: boolean;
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
  // A running row also opens its subagent in the parent pane's read-only dock.
  const open = (focus?: string, subagent?: { id: string; label: string }) =>
    guard(onOpenParent ?? (() => openInPanes({
      kind: "atrium.session", agent: parent, title: name || undefined, ...(focus ? { focus } : {}), ...(subagent ? { subagent } : {}),
    })));
  const action = t(onOpenParent ? "subagentOpenParent" : "subagentOpenParentInPanes", { name });
  const more = summary ? moreRunning(summary) : 0;
  const solo = soloShown(allSolo, childRowsBelow);
  const activity = solo.map(node => t(node.kind, { n: node.count })).join(" · ");
  const line = { placement, p };
  return (
    <View>
      {activity ? (
        <SubagentLine kind="activity" text={activity} label={`${activity} · ${action}`} onPress={open()} {...line} />
      ) : null}
      {summary?.running.map((row) => {
        const text = subagentRowText(row);
        return (
          <SubagentLine
            key={`running:${row.id}`}
            kind="running"
            text={text}
            label={t("subagentRunningRow", { label: text, action })}
            onPress={open(subagentChatRowId(row.id), { id: row.id, label: text })}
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
  text,
  label,
  onPress,
  placement,
  p,
}: {
  kind: "running" | "more" | "activity";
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
        gap: 8,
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
      <View style={{ width: 16, height: SUBAGENT_ROW.line, alignItems: "center", justifyContent: "center" }}>
        {kind === "more" ? null : <StatusMark bucket="running" p={p} />}
      </View>
      <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 4, opacity: hovered ? 0.85 : SUBAGENT_ROW.opacity }}>
        <Icon name="Bot" size={12} color={p.muted} />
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
