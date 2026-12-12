// Subagent lines under an agent row: in the project tree and under General chats. They are light
// rows hanging off their parent, not sessions: no menu, drag, fold or chevron of their own. Each
// opens the parent; in panes a running or failed one also asks to show its tool call.
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useAgent, useTranslation, type AgentRef } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { SubagentSummary } from "../shared/subagents/rpc";
import { ROW, type Palette } from "./look";
import { StatusMark } from "./marks";
import { openInPanes } from "./panes/drop-bus";
import { sidebarText } from "./sidebar-strings";
import { doneLine, moreRunning, subagentChatRowId, subagentRowText } from "./subagent-rows-logic";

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
  parent,
  placement,
  p,
  guard = (fn) => fn,
  onOpenParent,
}: {
  summary: SubagentSummary;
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
  const more = moreRunning(summary);
  const done = doneLine(summary);
  const doneText = done
    ? done.completed > 0
      ? done.failed > 0
        ? `${t("subagentDone", { n: done.completed })} · ${t("subagentDoneFailed", { n: done.failed })}`
        : t("subagentDone", { n: done.completed })
      : t("subagentFailedOnly", { n: done.failed })
    : null;
  const line = { placement, p };
  return (
    <View>
      {summary.running.map((row) => {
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
      {summary.failed.map((row) => {
        const text = subagentRowText(row);
        return (
          <SubagentLine
            key={`failed:${row.id}`}
            kind="failed"
            text={text}
            label={t("subagentFailedRow", { label: text, action })}
            onPress={open(subagentChatRowId(row.id))}
            {...line}
          />
        );
      })}
      {doneText ? (
        <SubagentLine kind="done" text={doneText} label={`${doneText} · ${action}`} onPress={open()} {...line} />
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
  kind: "running" | "failed" | "more" | "done";
  text: string;
  label: string;
  onPress(): void;
  placement: SubagentPlacement;
  p: Palette;
}) {
  const [hovered, setHovered] = useState(false);
  const failed = kind === "failed";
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
      <View style={{ width: 16, height: SUBAGENT_ROW.line, alignItems: "center", justifyContent: "center" }}>
        {kind === "running" ? (
          <StatusMark bucket="running" p={p} />
        ) : failed ? (
          <StatusMark bucket="failed" p={p} />
        ) : kind === "done" ? (
          <View style={{ opacity: SUBAGENT_ROW.opacity }}>
            <Icon name="Check" size={12} color={p.muted} />
          </View>
        ) : null}
      </View>
      <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 4, opacity: hovered ? 0.85 : SUBAGENT_ROW.opacity }}>
        <Icon name="Bot" size={12} color={failed ? p.danger : p.muted} />
        <Text
          numberOfLines={1}
          selectable={false}
          style={{ flex: 1, minWidth: 0, fontSize: SUBAGENT_ROW.fontSize, lineHeight: SUBAGENT_ROW.line, color: failed ? p.danger : p.foreground, textAlign: "left" }}
        >
          {text}
        </Text>
      </View>
    </Pressable>
  );
}
