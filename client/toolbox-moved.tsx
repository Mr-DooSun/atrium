// One-time notice: /mcp, /plugins and the usage limits left Atrium for the Atrium Toolbox plugin.
// Shown at the top of the sidebar until dismissed; the dismissal is kept in the sidebar settings
// (device scope), like "Start parent rows collapsed". Remove it, with its strings and the
// `toolboxMovedDismissed` setting, when CHANGELOG.md says so.
import { useTranslation } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { Palette } from "./look";
import { sidebarText } from "./sidebar-strings";
import { RADIUS, SPACE, TOUCH_TARGET, TYPE } from "./tokens";

/** One line until opened (standards §2.1): the title says what changed, the body how to get it back. */
export function ToolboxMovedNotice({ p, onDismiss, touch = false }: { p: Palette; onDismiss(): void; /** Compact or native: 44pt targets (standards §8.3). */ touch?: boolean }) {
  const { t } = useTranslation(sidebarText);
  const [open, setOpen] = useState(false);
  return (
    <View
      accessibilityRole="summary"
      style={{ marginHorizontal: SPACE.xs, marginBottom: SPACE.sm, paddingVertical: SPACE.xs, paddingHorizontal: SPACE.sm, borderRadius: RADIUS.md, borderWidth: 1, borderColor: p.guide, gap: SPACE.xs }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("toolboxMovedTitle")}
          accessibilityState={{ expanded: open }}
          onPress={() => setOpen(value => !value)}
          style={({ pressed }) => ({ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: SPACE.sm, minHeight: touch ? TOUCH_TARGET : 24, borderRadius: RADIUS.sm, backgroundColor: pressed ? p.pressed : "transparent" })}
        >
          <Icon name="PackageOpen" size={14} color={p.muted} />
          <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: p.foreground, ...TYPE.meta, fontWeight: "600" }}>{t("toolboxMovedTitle")}</Text>
          <Icon name={open ? "ChevronUp" : "ChevronDown"} size={14} color={p.muted} />
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("toolboxMovedDismiss")}
          hitSlop={touch ? 0 : 6}
          onPress={onDismiss}
          style={({ pressed }) => ({ width: touch ? TOUCH_TARGET : 20, height: touch ? TOUCH_TARGET : 20, ...(touch ? { marginVertical: -SPACE.sm, marginRight: -SPACE.sm } : {}), alignItems: "center", justifyContent: "center", borderRadius: RADIUS.sm, backgroundColor: pressed ? p.pressed : "transparent" })}
        >
          <Icon name="X" size={13} color={p.muted} />
        </Pressable>
      </View>
      {open ? <Text style={{ color: p.muted, ...TYPE.meta, paddingLeft: 22, paddingBottom: SPACE.xs }}>{t("toolboxMovedBody")}</Text> : null}
    </View>
  );
}
