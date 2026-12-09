import { useRef, useState } from "react";
import { Modal as NativeModal, Pressable, Text, View, useWindowDimensions } from "react-native";
import { useTranslation } from "@getpaseo/plugin/client";
import { Icon, Modal } from "@getpaseo/plugin/client/ui";
import { sidebarText } from "./sidebar-strings";
import { teamText } from "./team/strings";
import { projectAddPosition, type PopupAnchor } from "./project-add-position";
import type { Palette } from "./look";

export function ProjectAddButton({ name, p, compact, guard, onChat, onTeam }: {
  name: string; p: Palette; compact: boolean; guard: (action: () => void) => () => void; onChat(): void; onTeam?: () => void;
}) {
  const { t } = useTranslation(sidebarText);
  const { t: teamT } = useTranslation(teamText);
  const { width, height } = useWindowDimensions();
  const button = useRef<View>(null);
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<PopupAnchor | null>(null);
  const generation = useRef(0);
  const close = () => { ++generation.current; setOpen(false); };
  const show = () => {
    if (!onTeam) { onChat(); return; }
    const attempt = ++generation.current;
    setAnchor(null);
    setOpen(true);
    button.current?.measureInWindow((x, y, w, h) => {
      if (attempt === generation.current && w > 0 && h > 0) setAnchor({ x, y, width: w, height: h });
    });
  };
  const item = (icon: string, label: string, action: () => void) =>
    <Pressable accessibilityRole="button" accessibilityLabel={label}
      onPress={() => { close(); action(); }}
      style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 10, minHeight: 40,
        paddingHorizontal: 10, borderRadius: 6, backgroundColor: pressed ? p.pressed : "transparent" })}>
      <Icon name={icon} size={16} color={p.muted} />
      <Text style={{ flex: 1, color: p.foreground, fontSize: 14 }}>{label}</Text>
    </Pressable>;
  const choices = <>
    {item("MessageSquarePlus", t("startChat"), onChat)}
    {onTeam ? item("Users", teamT("createTeam"), onTeam) : null}
  </>;
  return <>
    <View ref={button} style={{ position: "absolute", right: 6, top: 6 }}>
      <Pressable accessibilityRole="button" accessibilityLabel={t("newWorkspaceIn", { name })}
        accessibilityState={{ expanded: open }} hitSlop={6} onPress={guard(show)}
        style={({ pressed }) => ({ width: 24, height: 24, borderRadius: 6, alignItems: "center",
          justifyContent: "center", backgroundColor: pressed ? p.pressed : "transparent" })}>
        <Icon name="Plus" size={14} color={p.muted} />
      </Pressable>
    </View>
    {compact ? <Modal title={t("newWorkspaceIn", { name })} open={open} onOpenChange={(next) => { if (!next) close(); }}>
      <Modal.Content contentContainerStyle={{ padding: 8, gap: 4 }}>{choices}</Modal.Content>
    </Modal> : open ? <NativeModal visible transparent animationType="none" onRequestClose={close}>
      <View style={{ flex: 1 }}>
        <Pressable accessibilityRole="button" accessibilityLabel={t("close")} onPress={close}
          style={{ position: "absolute", left: 0, right: 0, top: 0, bottom: 0 }} />
        <View accessibilityViewIsModal style={{ position: "absolute", ...projectAddPosition(anchor, width, height),
          padding: 6, gap: 2, backgroundColor: p.background, borderWidth: 1, borderColor: p.guide,
          borderRadius: 9, shadowColor: "#000", shadowOpacity: 0.3, shadowRadius: 12, shadowOffset: { width: 0, height: 4 } }}>
          {choices}
        </View>
      </View>
    </NativeModal> : null}
  </>;
}
