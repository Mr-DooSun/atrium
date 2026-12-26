// What one session left running in the background, opened from its line in the sidebar: each shell or
// monitor with its command and age, the ones that only watch for something marked, and a stop for each.
import { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { getPaseoClient, useTranslation, type AgentRef } from "@getpaseo/plugin/client";
import { Icon, Modal, ScrollView } from "@getpaseo/plugin/client/ui";
import type { Palette } from "./look";
import { sidebarText } from "./sidebar-strings";
import {
  backgroundCommand, backgroundElapsed, backgroundItemKey, canStopBackgroundItem, isWatchLoop,
  summarizeBackgroundWork, type BackgroundAgent, type PaseoBackgroundItem,
} from "./team/background-work-logic";
import { Action, Note } from "./team/controls";
import { teamText } from "./team/strings";
import { SPACE, TYPE } from "./tokens";

const elapsedText = {
  seconds: "backgroundSeconds", minutes: "backgroundMinutes", hours: "backgroundHours", days: "backgroundDays",
} as const;

/** Stops exactly the item that was confirmed: refused when the host no longer lists it as it was. */
export async function stopListedWork(agent: Pick<BackgroundAgent, "backgroundWork">, selected: PaseoBackgroundItem) {
  const key = backgroundItemKey(selected);
  const match = (await agent.backgroundWork.list()).find((item) => backgroundItemKey(item) === key);
  if (!match || !canStopBackgroundItem(match)) throw new Error("Background work changed");
  await agent.backgroundWork.stop(match);
}

/** Mounted only while open, so a session's list is read only when someone looks at it. */
export function BackgroundTasksModal({ agent, name, p, onClose, onOpenParent }: {
  agent: AgentRef; name: string; p: Palette; onClose(): void; onOpenParent(): void;
}) {
  const { t } = useTranslation(teamText);
  const { t: tSidebar } = useTranslation(sidebarText);
  const [items, setItems] = useState<readonly PaseoBackgroundItem[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [now, setNow] = useState(Date.now);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);
  const [stopFailed, setStopFailed] = useState(false);
  const alive = useRef(false);
  const { hostId, id } = agent;

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  useEffect(() => {
    let active = true;
    let unsubscribe: (() => void) | undefined;
    const fail = () => { if (active) setFailed(true); };
    setFailed(false);
    try {
      unsubscribe = getPaseoClient(hostId).agents.ref(id).backgroundWork.subscribe((next) => {
        if (active) { setItems(next); setFailed(false); }
      }, { onError: fail });
    } catch { fail(); }
    return () => { active = false; unsubscribe?.(); };
  }, [hostId, id, attempt]);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);

  const stop = async (item: PaseoBackgroundItem) => {
    if (stopping) return;
    setStopping(true);
    setStopFailed(false);
    try {
      await stopListedWork(getPaseoClient(hostId).agents.ref(id), item);
      const key = backgroundItemKey(item);
      if (alive.current) setItems((current) => current?.filter((other) => backgroundItemKey(other) !== key) ?? null);
    } catch {
      if (alive.current) setStopFailed(true);
    } finally {
      if (alive.current) { setStopping(false); setConfirming(null); }
    }
  };

  // Oldest first: what has run longest is the likeliest to be forgotten.
  const rows = items
    ? summarizeBackgroundWork([{ key: agent.key, title: name, scope: { hostId, agentId: id, workspaceId: "" }, items }], "all").groups[0]?.rows ?? []
    : [];
  return (
    <Modal title={`${t("backgroundWork")} · ${name}`} icon={<Icon name="Terminal" size={16} color={p.foreground} />} open
      onOpenChange={(open) => { if (!open && !stopping) onClose(); }}>
      <Modal.Content scrollable={false}>
        <ScrollView style={{ flexShrink: 1, minHeight: 0 }} contentContainerStyle={{ gap: SPACE.sm }}>
          {rows.length ? <Note p={p}>{t("backgroundWorkHint")}</Note> : null}
          {failed ? <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: SPACE.sm }}>
            <Note error p={p}>{t("backgroundUnavailable")}</Note>
            <Action label={t("retry")} p={p} onPress={() => setAttempt((n) => n + 1)} />
          </View> : items === null ? <Note p={p}>{t("backgroundLoading")}</Note>
            : rows.length === 0 ? <Note p={p}>{t("backgroundNone")}</Note> : null}
          {stopFailed ? <Note error p={p}>{tSidebar("backgroundStopFailed")}</Note> : null}
          {rows.map(({ key, item }) => {
            const elapsed = backgroundElapsed(item, now);
            const watching = isWatchLoop(item);
            return (
              <View key={key} style={{ borderTopWidth: 1, borderTopColor: p.guide, paddingTop: SPACE.sm, gap: SPACE.xs, minWidth: 0 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm, minWidth: 0 }}>
                  <Text style={{ color: p.foreground, ...TYPE.control }}>
                    {elapsed ? t(elapsedText[elapsed.unit], { count: elapsed.count }) : "—"}
                  </Text>
                  <Text style={{ flex: 1, minWidth: 0, color: watching ? p.warning : p.muted, ...TYPE.meta }}>
                    {watching ? tSidebar("backgroundWatching") : t("backgroundRunning")}
                  </Text>
                  {canStopBackgroundItem(item) && confirming !== key
                    ? <Action label={tSidebar("backgroundStopShort")} p={p} disabled={stopping} onPress={() => setConfirming(key)} /> : null}
                </View>
                {item.command?.trim() && item.description?.trim()
                  ? <Text style={{ color: p.foreground, ...TYPE.body }}>{item.description.trim()}</Text> : null}
                <Text selectable numberOfLines={confirming === key ? undefined : 4} style={{ color: p.muted, ...TYPE.meta }}>
                  {backgroundCommand(item, t("backgroundRunning"))}
                </Text>
                {confirming === key ? <View style={{ gap: SPACE.xs }}>
                  <Note p={p}>{t("backgroundStopHint")}</Note>
                  <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: SPACE.sm }}>
                    <Action label={t("cancel")} p={p} quiet disabled={stopping} onPress={() => setConfirming(null)} />
                    <Action label={tSidebar("backgroundStopShort")} p={p} danger disabled={stopping} onPress={() => void stop(item)} />
                  </View>
                </View> : null}
              </View>
            );
          })}
        </ScrollView>
        <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
          <Action label={tSidebar("subagentOpenParent", { name })} p={p} quiet disabled={stopping} onPress={() => { onClose(); onOpenParent(); }} />
        </View>
      </Modal.Content>
    </Modal>
  );
}
