// The one ⋯ menu every team screen uses for its secondary actions (docs/design/ui-ux-standards.md §3):
// one filled primary button stays on screen, everything else lives here, and dangerous entries sit
// last, under a divider, in the danger color. The same list serves mouse, keyboard and touch.
import { createContext, useContext, useRef, useState } from "react";
import { Modal as NativeModal, Platform, Pressable, Text, View, useWindowDimensions } from "react-native";
import { useTranslation } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { projectAddPosition, type PopupAnchor } from "../project-add-position";
import type { Palette } from "../theme";
import { RADIUS, SPACE, TOUCH_TARGET, TYPE } from "../tokens";
import { teamText } from "./strings";

/** The host's compact layout, set once at each team screen's root (standards §8.1: host
 * layout.compact, or a window under 600px). */
export const TeamCompactContext = createContext(false);

/** Touch layouts get 44pt targets (standards §8.3): the host's compact layout, a window under
 * 600px, or a native app. */
export function useTeamTouch(): boolean {
  const hostCompact = useContext(TeamCompactContext);
  const { width } = useWindowDimensions();
  return hostCompact || Platform.OS !== "web" || width < 600;
}

export interface MenuEntry {
  label: string;
  icon: string;
  onPress(): void;
  /** Destructive: drawn last, under a divider, in the danger color. */
  danger?: boolean;
  disabled?: boolean;
}

/** Danger entries go last whatever order the caller lists them in. */
export function orderMenu(items: readonly (MenuEntry | null | false | undefined)[]): { safe: MenuEntry[]; danger: MenuEntry[] } {
  const shown = items.filter((item): item is MenuEntry => !!item);
  return { safe: shown.filter(item => !item.danger), danger: shown.filter(item => item.danger) };
}

export function ActionMenu({ items, p, label, testID }: {
  items: readonly (MenuEntry | null | false | undefined)[]; p: Palette; label?: string; testID?: string;
}) {
  const { t } = useTranslation(teamText);
  const button = useRef<View>(null);
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<PopupAnchor | null>(null);
  const [focused, setFocused] = useState(false);
  const { width, height } = useWindowDimensions();
  const [measured, setMeasured] = useState(200);
  // Hooks run before the early return so a menu that gains its first item keeps the hook order.
  const hostCompact = useContext(TeamCompactContext);
  const { safe, danger } = orderMenu(items);
  if (!safe.length && !danger.length) return null;
  const name = label ?? t("moreActions");
  // Touch layouts get 44pt rows (standards §8.3): the host's compact layout, a window under
  // 600px, or a native app; the same compact judgement as the other team controls.
  const touch = hostCompact || Platform.OS !== "web" || width < 600;
  const close = () => { setOpen(false); setAnchor(null); };
  const show = () => {
    const node = button.current;
    // Anchor under the button when it can be measured; otherwise the popup centers itself.
    if (node && typeof node.measureInWindow === "function") node.measureInWindow((x, y, w, h) => { setAnchor({ x, y, width: w, height: h }); setOpen(true); });
    else { setAnchor(null); setOpen(true); }
  };
  const row = (item: MenuEntry) => <Pressable key={item.label} accessibilityRole="menuitem" accessibilityLabel={item.label}
    accessibilityState={{ disabled: !!item.disabled }} disabled={item.disabled}
    onPress={() => { close(); item.onPress(); }}
    style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: SPACE.sm, minHeight: touch ? TOUCH_TARGET : 36, paddingHorizontal: SPACE.sm,
      borderRadius: RADIUS.sm, backgroundColor: pressed ? p.pressed : "transparent", opacity: item.disabled ? 0.5 : 1 })}>
    <Icon name={item.icon} size={16} color={item.danger ? p.danger : p.foreground} />
    <Text style={{ ...TYPE.control, fontWeight: "400", color: item.danger ? p.danger : p.foreground, flexShrink: 1 }}>{item.label}</Text>
  </Pressable>;
  return <>
    <Pressable ref={button} testID={testID} accessibilityRole="button" accessibilityLabel={name} accessibilityState={{ expanded: open }}
      onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
      onPress={show}
      style={({ pressed }) => ({ width: TOUCH_TARGET, height: TOUCH_TARGET, borderRadius: RADIUS.md, alignItems: "center", justifyContent: "center",
        borderWidth: 1, borderColor: focused ? p.running : "transparent", backgroundColor: pressed ? p.pressed : "transparent" })}>
      <Icon name="Ellipsis" size={18} color={p.muted} />
    </Pressable>
    {open ? <NativeModal visible transparent animationType="none" onRequestClose={close}>
      <View style={{ flex: 1 }}>
        <Pressable accessibilityRole="button" accessibilityLabel={t("cancel")} onPress={close}
          style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0 }} />
        <View accessibilityRole="menu" accessibilityViewIsModal onLayout={({ nativeEvent }) => setMeasured(Math.ceil(nativeEvent.layout.height))}
          style={{ position: "absolute", ...projectAddPosition(anchor, width, height, measured, 232), padding: SPACE.xs, gap: 1,
            backgroundColor: p.hover, borderColor: p.guide, borderWidth: 1, borderRadius: RADIUS.md }}>
          {safe.map(row)}
          {danger.length > 0 && <View style={{ borderTopWidth: safe.length ? 1 : 0, borderTopColor: p.guide, marginTop: safe.length ? SPACE.xs : 0, paddingTop: safe.length ? SPACE.xs : 0 }}>
            {danger.map(row)}
          </View>}
        </View>
      </View>
    </NativeModal> : null}
  </>;
}
