import { useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { TextInput } from "@getpaseo/plugin/client/ui";
import type { Palette } from "../theme";
import { DISABLED_OPACITY, RADIUS, SPACE, TOUCH_TARGET, TYPE } from "../tokens";

/** Form cards are deliberately not SettingsCard: that component owns row separators,
 * but has no padding for arbitrary form fields or custom content. */
export function TeamCard({ children, p, compact = false }: { children: ReactNode; p: Palette; compact?: boolean }) {
  return <View style={{ borderWidth: 1, borderColor: p.guide, borderRadius: RADIUS.lg, padding: compact ? SPACE.md : SPACE.lg, gap: compact ? SPACE.sm : SPACE.lg, backgroundColor: p.background, minWidth: 0 }}>{children}</View>;
}

export function TeamSection({ title, children, p }: { title: string; children: ReactNode; p: Palette }) {
  return <View style={{ gap: SPACE.sm, minWidth: 0 }}>
    <Text accessibilityRole="header" style={{ color: p.foreground, ...TYPE.heading }}>{title}</Text>
    {children}
  </View>;
}

export function Action({ label, onPress, p, disabled = false, danger = false, primary = false, compact = false, quiet = false }: { label: string; onPress(): void; p: Palette; disabled?: boolean; danger?: boolean; primary?: boolean; compact?: boolean; quiet?: boolean }) {
  const [focused, setFocused] = useState(false);
  const filled = primary && !danger;
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
    onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
    style={({ pressed }) => ({ alignSelf: "flex-start", maxWidth: "100%", minHeight: compact ? 36 : TOUCH_TARGET, justifyContent: "center", paddingHorizontal: compact ? SPACE.md : SPACE.lg, paddingVertical: compact ? SPACE.xs : SPACE.sm, borderRadius: RADIUS.md,
      backgroundColor: filled ? disabled ? p.pressed : p.foreground : pressed ? p.pressed : "transparent",
      borderWidth: 1, borderColor: focused ? p.running : filled && !disabled ? p.foreground : quiet ? "transparent" : p.guide, opacity: disabled ? DISABLED_OPACITY : 1 })}>
    <Text style={{ color: filled ? disabled ? p.muted : p.background : danger ? p.danger : quiet ? p.muted : p.foreground, ...TYPE.control, textAlign: "center" }}>{label}</Text>
  </Pressable>;
}

export function Field({ label, value, onChange, p, multiline = false, numeric = false, disabled = false, error, placeholder, requiredMessage, maxLength, large = false }: {
  label: string; value: string; onChange(value: string): void; p: Palette; multiline?: boolean; numeric?: boolean; disabled?: boolean; error?: string; placeholder?: string; requiredMessage?: string; maxLength?: number; large?: boolean;
}) {
  const [focused, setFocused] = useState(false);
  const [touched, setTouched] = useState(false);
  const fieldError = error ?? (touched && !disabled && !value.trim() ? requiredMessage : undefined);
  return <View style={{ gap: SPACE.sm, minWidth: 0 }}>
    <Text style={{ color: p.foreground, ...TYPE.control }}>{label}</Text>
    <TextInput accessibilityLabel={label} value={value} onChangeText={onChange} maxLength={maxLength} editable={!disabled} multiline={multiline}
      placeholder={placeholder} placeholderTextColor={p.muted} onFocus={() => setFocused(true)} onBlur={() => { setFocused(false); setTouched(true); }}
      keyboardType={numeric ? "numeric" : "default"} style={{
        borderColor: fieldError ? p.danger : focused ? p.running : p.guide, borderWidth: 1, borderRadius: RADIUS.md, paddingHorizontal: SPACE.md, paddingVertical: SPACE.md,
        fontSize: large ? TYPE.heading.fontSize : TYPE.body.fontSize, lineHeight: large ? TYPE.heading.lineHeight : TYPE.body.lineHeight, color: p.foreground, backgroundColor: p.hover, width: "100%", minHeight: multiline ? large ? 160 : 104 : TOUCH_TARGET,
        opacity: disabled ? DISABLED_OPACITY : 1, ...(multiline ? { textAlignVertical: "top" } : {}),
      }} />
    {fieldError && <Note p={p} error>{fieldError}</Note>}
  </View>;
}

export function Note({ children, p, error = false }: { children: string; p: Palette; error?: boolean }) {
  return <Text accessibilityRole={error ? "alert" : undefined} style={{ color: error ? p.danger : p.muted, fontSize: TYPE.control.fontSize, lineHeight: TYPE.control.lineHeight, flexShrink: 1 }}>{children}</Text>;
}
