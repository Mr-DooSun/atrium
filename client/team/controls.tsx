import { useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { TextInput } from "@getpaseo/plugin/client/ui";
import type { Palette } from "../theme";

/** Form cards are deliberately not SettingsCard: that component owns row separators,
 * but has no padding for arbitrary form fields or custom content. */
export function TeamCard({ children, p, compact = false }: { children: ReactNode; p: Palette; compact?: boolean }) {
  return <View style={{ borderWidth: 1, borderColor: p.guide, borderRadius: 12, padding: compact ? 12 : 20, gap: compact ? 8 : 16, backgroundColor: p.background, minWidth: 0 }}>{children}</View>;
}

export function TeamSection({ title, children, p }: { title: string; children: ReactNode; p: Palette }) {
  return <View style={{ gap: 8, minWidth: 0 }}>
    <Text accessibilityRole="header" style={{ color: p.foreground, fontSize: 15, fontWeight: "700", lineHeight: 22 }}>{title}</Text>
    {children}
  </View>;
}

export function Action({ label, onPress, p, disabled = false, danger = false, primary = false, compact = false, quiet = false }: { label: string; onPress(): void; p: Palette; disabled?: boolean; danger?: boolean; primary?: boolean; compact?: boolean; quiet?: boolean }) {
  const [focused, setFocused] = useState(false);
  const filled = primary && !danger;
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
    onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
    style={({ pressed }) => ({ alignSelf: "flex-start", maxWidth: "100%", minHeight: compact ? 36 : 44, justifyContent: "center", paddingHorizontal: compact ? 10 : 16, paddingVertical: compact ? 5 : 8, borderRadius: 10,
      backgroundColor: filled ? disabled ? p.pressed : p.foreground : pressed ? p.pressed : "transparent",
      borderWidth: 1, borderColor: focused ? p.running : filled && !disabled ? p.foreground : quiet ? "transparent" : p.guide, opacity: disabled ? 0.65 : 1 })}>
    <Text style={{ color: filled ? disabled ? p.muted : p.background : danger ? p.danger : quiet ? p.muted : p.foreground, fontSize: 13, lineHeight: 18, fontWeight: "600", textAlign: "center" }}>{label}</Text>
  </Pressable>;
}

export function Field({ label, value, onChange, p, multiline = false, numeric = false, disabled = false, error, placeholder, requiredMessage, maxLength, large = false }: {
  label: string; value: string; onChange(value: string): void; p: Palette; multiline?: boolean; numeric?: boolean; disabled?: boolean; error?: string; placeholder?: string; requiredMessage?: string; maxLength?: number; large?: boolean;
}) {
  const [focused, setFocused] = useState(false);
  const [touched, setTouched] = useState(false);
  const fieldError = error ?? (touched && !disabled && !value.trim() ? requiredMessage : undefined);
  return <View style={{ gap: 8, minWidth: 0 }}>
    <Text style={{ color: p.foreground, fontSize: 13, fontWeight: "600", lineHeight: 18 }}>{label}</Text>
    <TextInput accessibilityLabel={label} value={value} onChangeText={onChange} maxLength={maxLength} editable={!disabled} multiline={multiline}
      placeholder={placeholder} placeholderTextColor={p.muted} onFocus={() => setFocused(true)} onBlur={() => { setFocused(false); setTouched(true); }}
      keyboardType={numeric ? "numeric" : "default"} style={{
        borderColor: fieldError ? p.danger : focused ? p.running : p.guide, borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 12,
        fontSize: large ? 16 : 14, lineHeight: large ? 24 : 20, color: p.foreground, backgroundColor: p.hover, width: "100%", minHeight: multiline ? large ? 160 : 104 : 44,
        opacity: disabled ? 0.75 : 1, ...(multiline ? { textAlignVertical: "top" } : {}),
      }} />
    {fieldError && <Note p={p} error>{fieldError}</Note>}
  </View>;
}

export function Note({ children, p, error = false }: { children: string; p: Palette; error?: boolean }) {
  return <Text accessibilityRole={error ? "alert" : undefined} style={{ color: error ? p.danger : p.muted, fontSize: 13, lineHeight: 20, flexShrink: 1 }}>{children}</Text>;
}
