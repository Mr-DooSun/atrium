// One-time notice: /mcp, /plugins and the usage limits left Atrium for the Atrium Toolbox plugin.
// Shown at the top of the sidebar until dismissed; the dismissal is kept in the sidebar settings
// (device scope), like "Start parent rows collapsed". Remove it, with its strings and the
// `toolboxMovedDismissed` setting, when CHANGELOG.md says so.
import { useTranslation } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { Pressable, Text, View } from "react-native";
import type { Palette } from "./look";
import { sidebarText } from "./sidebar-strings";

export function ToolboxMovedNotice({ p, onDismiss }: { p: Palette; onDismiss(): void }) {
  const { t } = useTranslation(sidebarText);
  return (
    <View
      accessibilityRole="summary"
      style={{ flexDirection: "row", alignItems: "flex-start", gap: 8, marginHorizontal: 4, marginBottom: 8, padding: 10, borderRadius: 8, borderWidth: 1, borderColor: p.guide, backgroundColor: p.hover }}
    >
      <Icon name="PackageOpen" size={14} color={p.muted} />
      <View style={{ flex: 1, gap: 4 }}>
        <Text style={{ color: p.foreground, fontSize: 13, fontWeight: "600" }}>{t("toolboxMovedTitle")}</Text>
        <Text style={{ color: p.muted, fontSize: 12, lineHeight: 17 }}>{t("toolboxMovedBody")}</Text>
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("toolboxMovedDismiss")}
        hitSlop={6}
        onPress={onDismiss}
        style={({ pressed }) => ({ width: 20, height: 20, alignItems: "center", justifyContent: "center", borderRadius: 4, backgroundColor: pressed ? p.pressed : "transparent" })}
      >
        <Icon name="X" size={13} color={p.muted} />
      </Pressable>
    </View>
  );
}
