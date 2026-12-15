// A built-in subagent, live and read-only, docked in its parent's pane above the composer. Opened
// by a running subagent row in the sidebar. It shows what the subagent says and does (the server
// keeps that, see shared/subagents/transcript.ts), has no composer of its own, and goes away a few
// seconds after the subagent finishes, unless kept open. A failed one stays until closed.
import { useEffect, useMemo, useReducer, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useSubscription, useTranslation, type AgentRef } from "@getpaseo/plugin/client";
import { FlatList, Icon } from "@getpaseo/plugin/client/ui";
import { subagentTranscript } from "../../shared/subagents/rpc";
import { panesText } from "../chat-strings";
import type { Palette } from "../look";
import { StatusMark } from "../marks";
import { SPACE, TYPE } from "../tokens";
import { ChatRow } from "./chat-rows";
import { closeSubagentDock, useSubagentDock, type SubagentDock as Dock } from "./subagent-dock-store";
import { DOCK_CLOSE_MS, EMPTY_DOCK, applyDockEvent, dockPhase, dockStatusKey } from "./subagent-dock-logic";
import { displayItems, groupTools } from "./timeline";

/** The dock of this parent pane, when a subagent was opened in it. */
export function SubagentDock({ agent, p }: { agent: AgentRef; p: Palette }) {
  const dock = useSubagentDock(agent.key);
  if (!dock) return null;
  // A new open (another subagent, or the same one again) starts a fresh subscription and timer.
  return <DockBody key={dock.seq} dock={dock} parentId={agent.id} p={p} />;
}

function DockBody({ dock, parentId, p }: { dock: Dock; parentId: string; p: Palette }) {
  const { t } = useTranslation(panesText);
  const [state, dispatch] = useReducer(applyDockEvent, EMPTY_DOCK);
  const input = useMemo(() => ({ parentId, id: dock.id }), [parentId, dock.id]);
  const live = useSubscription(subagentTranscript, input, dispatch);
  const lost = live.status === "error" || live.status === "closed";
  const [keptOpen, setKeptOpen] = useState(false);
  const phase = dockPhase(state.status, keptOpen);
  const close = () => closeSubagentDock(dock.agentKey, dock.seq);
  useEffect(() => {
    if (phase !== "closing") return;
    const timer = setTimeout(() => closeSubagentDock(dock.agentKey, dock.seq), DOCK_CLOSE_MS);
    return () => clearTimeout(timer);
  }, [phase, dock.agentKey, dock.seq]);
  // Newest first for the inverted list, like the pane's own rows.
  const data = useMemo(() => groupTools(displayItems(state.items)).reverse(), [state.items]);
  const bucket = state.status === "running" ? "running" : state.status === "failed" ? "failed" : state.status === "unknown" ? null : "done";
  const note = !state.loaded ? null : lost ? t("subagentLost") : !state.fromStart && data.length > 0 ? t("subagentEarlier") : null;
  return (
    // Sized to what it shows, up to under half the pane: an empty or short panel never pushes the
    // parent's chat away. One line on top; the composer's own line closes it below.
    <View
      accessibilityLabel={`${t("subagentTitle")}: ${dock.label}`}
      style={{ flexShrink: 1, minHeight: 0, maxHeight: "45%", borderTopWidth: 1, borderColor: p.guide, backgroundColor: p.panel }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm, paddingHorizontal: SPACE.md, paddingVertical: SPACE.sm }}>
        <View style={{ width: 16, alignItems: "center" }}>
          {bucket ? <StatusMark bucket={bucket} p={p} /> : <Icon name="Bot" size={12} color={p.muted} />}
        </View>
        <Text numberOfLines={1} style={{ ...TYPE.meta, color: p.muted, flexShrink: 0 }}>{t("subagentTitle")}</Text>
        <Text numberOfLines={1} style={{ ...TYPE.meta, color: p.foreground, fontWeight: "600", flex: 1, minWidth: 0 }}>{dock.label}</Text>
        <Text numberOfLines={1} style={{ ...TYPE.meta, color: state.status === "failed" ? p.danger : state.status === "running" ? p.running : p.muted, flexShrink: 0 }}>
          {phase === "closing" ? `${t(dockStatusKey(state.status))} · ${t("subagentClosing")}` : t(dockStatusKey(state.status))}
        </Text>
        {phase === "closing" ? (
          <Pressable accessibilityRole="button" onPress={() => setKeptOpen(true)} hitSlop={12}>
            <Text style={{ ...TYPE.meta, color: p.running, fontWeight: "600" }}>{t("subagentKeepOpen")}</Text>
          </Pressable>
        ) : null}
        {/* 14px icon + 4px padding + 12px slop on each side: a 44px touch target (standards §8.3). */}
        <Pressable accessibilityRole="button" accessibilityLabel={t("subagentClose")} onPress={close} hitSlop={12}
          style={({ pressed }) => ({ padding: SPACE.xs, marginRight: -SPACE.xs, borderRadius: 6, backgroundColor: pressed ? p.pressed : "transparent" })}>
          <Icon name="X" size={14} color={p.muted} />
        </Pressable>
      </View>
      {note ? <Text style={{ ...TYPE.meta, color: p.muted, paddingHorizontal: SPACE.md, paddingBottom: SPACE.xs }}>{note}</Text> : null}
      {data.length === 0 ? (
        <Text style={{ ...TYPE.meta, color: p.muted, paddingHorizontal: SPACE.md, paddingVertical: SPACE.sm }}>
          {lost ? t("subagentLost") : t("subagentWaiting")}
        </Text>
      ) : (
        <FlatList
          inverted
          style={{ flexGrow: 0, flexShrink: 1, minHeight: 0 }}
          data={data}
          keyExtractor={(item) => item.id}
          renderItem={({ item }) => <ChatRow entry={item} p={p} />}
          initialNumToRender={20}
          windowSize={7}
          contentContainerStyle={{ paddingHorizontal: SPACE.md, paddingVertical: SPACE.xs }}
        />
      )}
      <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.xs, paddingHorizontal: SPACE.md, paddingTop: SPACE.xs, paddingBottom: SPACE.sm }}>
        <Icon name="Lock" size={12} color={p.muted} />
        <Text numberOfLines={2} style={{ ...TYPE.meta, color: p.muted, flex: 1 }}>{t("subagentReadOnly")}</Text>
      </View>
    </View>
  );
}
