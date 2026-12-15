// How a pane draws its chat rows: messages as bubbles and Markdown, tool calls as one line each
// (what they ran or touched, and how it went), runs of tool calls as one line that opens, to-do
// lists as checklists, reasoning folded away until asked for.
import { memo, useEffect, useRef, useState } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import { useTranslation } from "@getpaseo/plugin/client";
import { Icon, Markdown } from "@getpaseo/plugin/client/ui";
import type { ChatItem } from "../../shared/chat/rpc";
import { splitTeamLaunchPrompt } from "../../shared/team/launch-prompt";
import { panesText } from "../chat-strings";
import type { Palette } from "../look";
import { TOUCH_TARGET } from "../tokens";
import { demoteHeadings, groupStatus, groupToolNames, rowWording, toolStatusText, type DisplayEntry, type ToolGroup } from "./timeline";

export const MONO = Platform.select({ web: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace", ios: "Menlo", default: "monospace" });

/** A tool's icon by what it did (its detail type), falling back on its name. */
export function toolIcon(item: Pick<ChatItem, "tool" | "toolName">): string {
  switch (item.tool?.type) {
    case "shell":
      return "Terminal";
    case "read":
      return "FileText";
    case "edit":
      return "FilePen";
    case "write":
      return "FilePlus";
    case "search":
      return "Search";
    case "fetch":
      return "Globe";
    case "sub_agent":
      return "Bot";
    case "plan":
      return "ListChecks";
    case "worktree_setup":
      return "GitBranch";
    default:
      return "Wrench";
  }
}

function statusColor(status: string | undefined, p: Palette): string {
  if (status === "running") return p.running;
  if (status === "failed") return p.danger;
  if (status === "canceled" || status === "cancelled") return p.muted;
  return p.success;
}

/** A small mark for a tool's state: a ring while it runs, a check, a cross. */
function StatusDot({ status, p }: { status: string | undefined; p: Palette }) {
  const { t } = useTranslation(panesText);
  const color = statusColor(status, p);
  const icon = status === "running" ? "LoaderCircle" : status === "failed" ? "CircleX" : status === "canceled" || status === "cancelled" ? "Ban" : "Check";
  return (
    <View accessibilityLabel={toolStatusText(status, t)}>
      <Icon name={icon} size={12} color={color} />
    </View>
  );
}

/** A row brought into view from outside (a subagent row in the sidebar); `seq` tells requests apart. */
export interface RowFocus {
  rowId: string;
  seq: number;
}

/** The requested call inside a group has laid out; the pane measures `row` to bring it into view. */
export type FocusReady = (seq: number, row: View) => void;

/** One tool call on one line: icon, name, what it ran or touched, edit counts, state. */
function ToolLine({
  item,
  p,
  inGroup = false,
  lit = false,
  onLaidOut,
  focusSeq,
}: {
  item: ChatItem;
  p: Palette;
  inGroup?: boolean;
  lit?: boolean;
  /**
   * Told when this line becomes the requested call (it may already be on screen, with no layout to
   * come) and each time it lays out after. Only the requested call inside a group passes it.
   */
  onLaidOut?: (row: View) => void;
  /** The request it is the call for; a new one is told again even if nothing moved. */
  focusSeq?: number;
}) {
  const { t } = useTranslation(panesText);
  const summary = item.tool?.summary;
  const ref = useRef<View>(null);
  const latest = useRef(onLaidOut);
  latest.current = onLaidOut;
  useEffect(() => {
    if (focusSeq !== undefined && ref.current) latest.current?.(ref.current);
  }, [focusSeq]);
  return (
    <View
      ref={ref}
      onLayout={onLaidOut ? () => ref.current && onLaidOut(ref.current) : undefined}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        minHeight: 24,
        paddingLeft: inGroup ? 20 : 0, // under the group title: chevron 12 + gap 8
        // Tinted while brought into view, so the call itself stands out, not only its group.
        borderRadius: 4,
        backgroundColor: lit ? p.selected : "transparent",
      }}
    >
      <Icon name={toolIcon(item)} size={13} color={p.muted} />
      <Text numberOfLines={1} style={{ color: p.foreground, fontSize: 12, fontWeight: "600", flexShrink: 0, maxWidth: "45%" }}>
        {item.toolName || t("tool")}
      </Text>
      {summary ? (
        <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: p.muted, fontSize: 11.5, fontFamily: MONO }}>
          {summary}
        </Text>
      ) : (
        <View style={{ flex: 1 }} />
      )}
      {item.tool?.added ? <Text style={{ color: p.success, fontSize: 11, fontFamily: MONO }}>+{item.tool.added}</Text> : null}
      {item.tool?.removed ? <Text style={{ color: p.danger, fontSize: 11, fontFamily: MONO }}>−{item.tool.removed}</Text> : null}
      <StatusDot status={item.status} p={p} />
    </View>
  );
}

/** Several tool calls in a row: one line naming them, opening to list each; the latest shows. */
function ToolGroupRow({ group, p, focus, onFocusReady }: { group: ToolGroup; p: Palette; focus?: RowFocus | null; onFocusReady?: FocusReady }) {
  const { t } = useTranslation(panesText);
  const [open, setOpen] = useState(false);
  // A call asked for from outside may be any of the group's, and folded only the last shows:
  // open the group so that call is on screen.
  const wanted = focus && group.items.some((item) => item.id === focus.rowId) ? focus : null;
  useEffect(() => {
    if (wanted) setOpen(true);
  }, [wanted]);
  const { names, more } = groupToolNames(group.items);
  const status = groupStatus(group.items);
  const last = group.items[group.items.length - 1];
  return (
    <View style={{ marginVertical: 4, borderRadius: 8, borderWidth: 1, borderColor: p.guide, paddingHorizontal: 8, paddingVertical: 4 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={open ? t("showLess") : t("showAll")}
        onPress={() => setOpen((o) => !o)}
        style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 24 }}
      >
        <Icon name={open ? "ChevronDown" : "ChevronRight"} size={12} color={p.muted} />
        <Text style={{ color: p.foreground, fontSize: 12, fontWeight: "600" }}>{t("toolCount", { n: group.items.length })}</Text>
        <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: p.muted, fontSize: 11.5 }}>
          {names.join(", ")}
          {more > 0 ? ` +${more}` : ""}
        </Text>
        <StatusDot status={status} p={p} />
      </Pressable>
      {open || wanted
        ? group.items.map((item) => {
            const lit = wanted?.rowId === item.id;
            return (
              <ToolLine
                key={item.id}
                item={item}
                p={p}
                inGroup
                lit={lit}
                onLaidOut={lit && wanted && onFocusReady ? (row) => onFocusReady(wanted.seq, row) : undefined}
                focusSeq={lit && wanted && onFocusReady ? wanted.seq : undefined}
              />
            );
          })
        : <ToolLine item={last} p={p} inGroup />}
    </View>
  );
}

/** A to-do list as a checklist, with how far along it is. */
function TodoRow({ todos, p }: { todos: NonNullable<ChatItem["todos"]>; p: Palette }) {
  const { t } = useTranslation(panesText);
  const done = todos.filter((x) => x.done).length;
  return (
    <View style={{ marginVertical: 4, borderRadius: 8, borderWidth: 1, borderColor: p.guide, paddingHorizontal: 12, paddingVertical: 8, gap: 4 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Icon name="ListChecks" size={13} color={p.muted} />
        <Text style={{ color: p.muted, fontSize: 11, fontWeight: "600" }}>{t("todoProgress", { done, total: todos.length })}</Text>
      </View>
      {todos.map((todo, i) => (
        <View key={i} style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
          <View style={{ paddingTop: 2 }}>
            <Icon name={todo.done ? "SquareCheck" : "Square"} size={13} color={todo.done ? p.success : p.muted} />
          </View>
          <Text
            style={{
              flex: 1,
              color: todo.done ? p.muted : p.foreground,
              fontSize: 12.5,
              lineHeight: 18,
              textDecorationLine: todo.done ? "line-through" : "none",
            }}
          >
            {todo.text}
          </Text>
        </View>
      ))}
    </View>
  );
}

/** Reasoning, folded to its first line until opened. */
function ReasoningRow({ text, p }: { text: string; p: Palette }) {
  const { t } = useTranslation(panesText);
  const [open, setOpen] = useState(false);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: open }}
      onPress={() => setOpen((o) => !o)}
      style={{ marginVertical: 4, flexDirection: "row", gap: 8, alignItems: "flex-start" }}
    >
      <View style={{ paddingTop: 2 }}>
        <Icon name="Brain" size={12} color={p.muted} />
      </View>
      <Text numberOfLines={open ? undefined : 1} style={{ flex: 1, color: p.muted, fontSize: 12, lineHeight: 17, fontStyle: "italic" }}>
        <Text style={{ fontWeight: "600", fontStyle: "normal" }}>{t("thinking")}</Text>
        {"  "}
        {text.trim()}
      </Text>
    </Pressable>
  );
}

/** `focus`: set only on the entry holding the row brought into view, so other rows don't re-render. */
export const ChatRow = memo(function ChatRow({
  entry,
  p,
  focus = null,
  onFocusReady,
}: {
  entry: DisplayEntry;
  p: Palette;
  focus?: RowFocus | null;
  onFocusReady?: FocusReady;
}) {
  const { t } = useTranslation(panesText);
  const [expandedPromptId, setExpandedPromptId] = useState<string | null>(null);
  if (entry.kind === "toolGroup") return <ToolGroupRow group={entry} p={p} focus={focus} onFocusReady={onFocusReady} />;
  const item = entry;
  const prompt = item.kind === "user" ? splitTeamLaunchPrompt(item.text) : null;
  const expanded = expandedPromptId === item.id;
  const messageStyle = { color: p.foreground, fontSize: 13, lineHeight: 19 };
  const messageBody = prompt ? (
    <View>
      <Text selectable numberOfLines={expanded ? undefined : 2} style={{ ...messageStyle, color: p.muted }}>
        {expanded ? prompt.common : prompt.common.split("\n\n")[0]}
      </Text>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded }}
        accessibilityLabel={t(expanded ? "collapseTeamInstructions" : "expandTeamInstructions")}
        onPress={() => setExpandedPromptId(expanded ? null : item.id)}
        style={({ pressed }) => ({ minHeight: TOUCH_TARGET, minWidth: TOUCH_TARGET, alignSelf: "flex-start", flexDirection: "row",
          alignItems: "center", gap: 4, paddingHorizontal: 4, borderRadius: 6, backgroundColor: pressed ? p.pressed : "transparent" })}>
        <Icon name={expanded ? "ChevronUp" : "ChevronDown"} size={14} color={p.muted} />
        <Text style={{ color: p.foreground, fontSize: 12, fontWeight: "600" }}>{t(expanded ? "collapseTeamInstructions" : "expandTeamInstructions")}</Text>
      </Pressable>
      <Text selectable style={messageStyle}>{prompt.assignment}</Text>
    </View>
  ) : <Text selectable style={messageStyle}>{item.text}</Text>;
  if (item.kind === "user" && item.senderName) {
    // An instruction another agent sent (agent_message): who sent it, over the text, on the left,
    // so a sub-agent's pane shows what it was asked to do and by whom.
    return (
      <View style={{ alignSelf: "flex-start", maxWidth: "88%", marginVertical: 4, gap: 4 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
          <Icon name="Bot" size={11} color={p.muted} />
          <Text numberOfLines={1} style={{ color: p.muted, fontSize: 11, fontWeight: "600", textAlign: "left" }}>
            {t("fromSender", { name: item.senderName })}
          </Text>
        </View>
        <View style={{ paddingHorizontal: 12, paddingVertical: 8, borderRadius: 12, borderTopLeftRadius: 4, borderWidth: 1, borderColor: p.guide }}>
          {messageBody}
        </View>
      </View>
    );
  }
  if (item.kind === "user") {
    return (
      <View
        style={{
          alignSelf: "flex-end",
          maxWidth: "88%",
          marginVertical: 8,
          paddingHorizontal: 12,
          paddingVertical: 8,
          borderRadius: 12,
          borderBottomRightRadius: 4,
          backgroundColor: p.selected,
        }}
      >
        {messageBody}
      </View>
    );
  }
  if (item.kind === "assistant") {
    return (
      <View style={{ marginVertical: 4 }}>
        <Markdown>{demoteHeadings(item.text)}</Markdown>
      </View>
    );
  }
  if (item.kind === "tool") return <View style={{ marginVertical: 2 }}><ToolLine item={item} p={p} /></View>;
  if (item.kind === "reasoning") return <ReasoningRow text={item.text} p={p} />;
  if (item.todos && item.todos.length > 0) return <TodoRow todos={item.todos} p={p} />;
  if (item.error) {
    return (
      <View style={{ marginVertical: 4, flexDirection: "row", gap: 8, alignItems: "flex-start", paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8, borderWidth: 1, borderColor: p.danger }}>
        <View style={{ paddingTop: 2 }}>
          <Icon name="TriangleAlert" size={13} color={p.danger} />
        </View>
        <Text selectable style={{ flex: 1, color: p.foreground, fontSize: 12, lineHeight: 17 }}>{item.text}</Text>
      </View>
    );
  }
  const { label, body } = rowWording(item, t);
  // Compaction, notifications, plugin and unknown items: a quiet centered line.
  return (
    <View style={{ flexDirection: "row", justifyContent: "center", gap: 8, marginVertical: 4 }}>
      {label ? <Text numberOfLines={1} style={{ color: p.muted, fontSize: 11, fontWeight: "600", maxWidth: "40%" }}>{label}</Text> : null}
      <Text numberOfLines={2} style={{ flexShrink: 1, color: p.muted, fontSize: 11, lineHeight: 16, textAlign: "center" }}>
        {body}
      </Text>
    </View>
  );
});
