import { useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { TextInput } from "@getpaseo/plugin/client/ui";
import type { Palette } from "../theme";

/** Form cards are deliberately not SettingsCard: that component owns row separators,
 * but has no padding for arbitrary form fields or custom content. */
export function TeamCard({ children, p, compact = false }: { children: ReactNode; p: Palette; compact?: boolean }) {
  return <View style={{ borderWidth: 1, borderColor: p.guide, borderRadius: 10, padding: compact ? 12 : 16, gap: compact ? 8 : 12, backgroundColor: p.hover, minWidth: 0 }}>{children}</View>;
}

export function TeamSection({ title, children, p }: { title: string; children: ReactNode; p: Palette }) {
  return <View style={{ gap: 8, minWidth: 0 }}>
    <Text accessibilityRole="header" style={{ color: p.foreground, fontSize: 16, fontWeight: "600", lineHeight: 22 }}>{title}</Text>
    {children}
  </View>;
}

export function Action({ label, onPress, p, disabled = false, danger = false, primary = false, compact = false }: { label: string; onPress(): void; p: Palette; disabled?: boolean; danger?: boolean; primary?: boolean; compact?: boolean }) {
  const [focused, setFocused] = useState(false);
  const filled = primary && !danger && !disabled;
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
    onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
    style={({ pressed }) => ({ alignSelf: "flex-start", maxWidth: "100%", minHeight: compact ? 34 : 40, justifyContent: "center", paddingHorizontal: compact ? 10 : 16, paddingVertical: compact ? 5 : 8, borderRadius: 8,
      backgroundColor: filled ? p.foreground : pressed ? p.pressed : p.background,
      borderWidth: 1, borderColor: focused ? p.running : filled ? p.foreground : p.guide, opacity: disabled ? 0.55 : 1 })}>
    <Text style={{ color: filled ? p.background : danger ? p.danger : p.foreground, fontSize: 13, lineHeight: 18, fontWeight: "600", textAlign: "center" }}>{label}</Text>
  </Pressable>;
}

export function Field({ label, value, onChange, p, multiline = false, numeric = false, disabled = false, error, placeholder, requiredMessage, maxLength }: {
  label: string; value: string; onChange(value: string): void; p: Palette; multiline?: boolean; numeric?: boolean; disabled?: boolean; error?: string; placeholder?: string; requiredMessage?: string; maxLength?: number;
}) {
  const [focused, setFocused] = useState(false);
  const [touched, setTouched] = useState(false);
  const fieldError = error ?? (touched && !disabled && !value.trim() ? requiredMessage : undefined);
  return <View style={{ gap: 8, minWidth: 0 }}>
    <Text style={{ color: p.foreground, fontSize: 13, fontWeight: "600", lineHeight: 18 }}>{label}</Text>
    <TextInput accessibilityLabel={label} value={value} onChangeText={onChange} maxLength={maxLength} editable={!disabled} multiline={multiline}
      placeholder={placeholder} placeholderTextColor={p.muted} onFocus={() => setFocused(true)} onBlur={() => { setFocused(false); setTouched(true); }}
      keyboardType={numeric ? "numeric" : "default"} style={{
        borderColor: fieldError ? p.danger : focused ? p.running : p.guide, borderWidth: 1, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 12,
        fontSize: 14, lineHeight: 20, color: p.foreground, backgroundColor: p.background, width: "100%", minHeight: multiline ? 104 : 44,
        opacity: disabled ? 0.75 : 1, ...(multiline ? { textAlignVertical: "top" } : {}),
      }} />
    {fieldError && <Note p={p} error>{fieldError}</Note>}
  </View>;
}

export function Note({ children, p, error = false }: { children: string; p: Palette; error?: boolean }) {
  return <Text accessibilityRole={error ? "alert" : undefined} style={{ color: error ? p.danger : p.muted, fontSize: 13, lineHeight: 20, flexShrink: 1 }}>{children}</Text>;
}
