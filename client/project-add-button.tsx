import { useRef, useState } from "react";
import { Modal as NativeModal, Pressable, Text, View, useWindowDimensions } from "react-native";
import { useTranslation } from "@getpaseo/plugin/client";
import { Icon, Modal } from "@getpaseo/plugin/client/ui";
import { sidebarText } from "./sidebar-strings";
import { teamText } from "./team/strings";
import { PROJECT_POPUP, projectAddPosition, type PopupAnchor } from "./project-add-position";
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
  const [popupHeight, setPopupHeight] = useState<number>(PROJECT_POPUP.height);
  const [highlight, setHighlight] = useState<string | null>(null);
  const generation = useRef(0);
  const close = () => { ++generation.current; setOpen(false); setHighlight(null); };
  const show = () => {
    if (!onTeam) { onChat(); return; }
    const attempt = ++generation.current;
    setAnchor(null);
    setPopupHeight(PROJECT_POPUP.height);
    setHighlight(null);
    setOpen(true);
    button.current?.measureInWindow((x, y, w, h) => {
      if (attempt === generation.current && w > 0 && h > 0) setAnchor({ x, y, width: w, height: h });
    });
  };
  const item = (icon: string, label: string, action: () => void) =>
    <Pressable accessibilityRole="button" accessibilityLabel={label}
      onPress={() => { close(); action(); }}
      onPointerEnter={() => setHighlight(icon)} onPointerLeave={() => setHighlight((value) => value === icon ? null : value)}
      onFocus={() => setHighlight(icon)} onBlur={() => setHighlight((value) => value === icon ? null : value)}
      style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 8, minHeight: compact ? 40 : 34,
        paddingHorizontal: 8, paddingVertical: 5, borderRadius: 5,
        backgroundColor: pressed ? p.pressed : highlight === icon ? p.selected : "transparent" })}>
      <Icon name={icon} size={15} color={highlight === icon ? p.foreground : p.muted} />
      <Text style={{ flex: 1, minWidth: 0, color: p.foreground, fontSize: 13, lineHeight: 18 }}>{label}</Text>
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
          justifyContent: "center", backgroundColor: pressed || open ? p.pressed : "transparent" })}>
        <Icon name="Plus" size={14} color={open ? p.foreground : p.muted} />
      </Pressable>
    </View>
    {compact ? <Modal title={t("newWorkspaceIn", { name })} open={open} onOpenChange={(next) => { if (!next) close(); }}>
      <Modal.Content contentContainerStyle={{ padding: 8, gap: 4 }}>{choices}</Modal.Content>
    </Modal> : open ? <NativeModal visible transparent animationType="none" onRequestClose={close}>
      <View style={{ flex: 1 }}>
        <Pressable accessibilityRole="button" accessibilityLabel={t("close")} onPress={close}
          style={{ position: "absolute", left: 0, right: 0, top: 0, bottom: 0 }} />
        <View accessibilityViewIsModal onLayout={({ nativeEvent }) => {
          const measured = Math.ceil(nativeEvent.layout.height);
          if (measured > 0) setPopupHeight(measured);
        }} style={{ position: "absolute", ...projectAddPosition(anchor, width, height, popupHeight),
          padding: 4, gap: 1, backgroundColor: p.hover, borderWidth: 1, borderColor: p.guide,
          borderRadius: 7, shadowColor: "#000", shadowOpacity: 0.2, shadowRadius: 7, shadowOffset: { width: 0, height: 3 } }}>
          {choices}
        </View>
      </View>
    </NativeModal> : null}
  </>;
}
