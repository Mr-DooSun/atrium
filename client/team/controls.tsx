import { Pressable, Text, View } from "react-native";
import { TextInput } from "@getpaseo/plugin/client/ui";
import type { Palette } from "../theme";

export function Action({ label, onPress, p, disabled = false, danger = false }: { label: string; onPress(): void; p: Palette; disabled?: boolean; danger?: boolean }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={onPress}
    style={({ pressed }) => ({ alignSelf: "flex-start", paddingHorizontal: 12, paddingVertical: 8, borderRadius: 6, backgroundColor: pressed ? p.pressed : p.hover, borderWidth: 1, borderColor: p.guide, opacity: disabled ? 0.5 : 1 })}>
    <Text style={{ color: danger ? p.danger : p.foreground, fontWeight: "600" }}>{label}</Text>
  </Pressable>;
}

export function Field({ label, value, onChange, p, multiline = false, numeric = false, disabled = false }: {
  label: string; value: string; onChange(value: string): void; p: Palette; multiline?: boolean; numeric?: boolean; disabled?: boolean;
}) {
  return <View style={{ gap: 6, paddingVertical: 6 }}>
    <Text style={{ color: p.foreground, fontSize: 13, fontWeight: "600" }}>{label}</Text>
    <TextInput accessibilityLabel={label} value={value} onChangeText={onChange} editable={!disabled} multiline={multiline}
      keyboardType={numeric ? "numeric" : "default"} style={{
        borderColor: p.guide, borderWidth: 1, borderRadius: 6, paddingHorizontal: 9, paddingVertical: 8,
        color: p.foreground, backgroundColor: p.background, width: "100%", minHeight: multiline ? 80 : 36,
        opacity: disabled ? 0.65 : 1, ...(multiline ? { textAlignVertical: "top" } : {}),
      }} />
  </View>;
}

export function Note({ children, p, error = false }: { children: string; p: Palette; error?: boolean }) {
  return <Text accessibilityRole={error ? "alert" : undefined} style={{ color: error ? p.danger : p.muted, fontSize: 13, lineHeight: 19 }}>{children}</Text>;
}
