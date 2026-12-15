// The Agent Teams list's and the team map's finish: soft glows, a dotted canvas, glassy panels and
// the provider marks on nodes. Shadows and gradients are web-only extras (react-native-web passes
// them to CSS); native draws the same views without them, so nothing depends on them to read.
import { Platform, Text, View, type ViewStyle } from "react-native";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { Palette } from "../theme";
import { providerMark } from "../provider-icons";
import { TYPE } from "../tokens";
export { providerCounts } from "./project-map-logic";

/** `color` at `opacity` as rgba; colors it cannot read come back unchanged. */
export function alpha(color: string, opacity: number): string {
  const rgb = readRgb(color);
  return rgb ? `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${Math.max(0, Math.min(1, opacity))})` : color;
}

function readRgb(color: string): [number, number, number] | null {
  const text = color.trim();
  const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(text);
  if (hex) {
    const h = hex[1];
    const full = h.length <= 4 ? [...h].map(c => c + c).join("") : h;
    return [0, 2, 4].map(at => parseInt(full.slice(at, at + 2), 16)) as [number, number, number];
  }
  const fn = /^rgba?\(([^)]*)\)$/i.exec(text);
  if (!fn) return null;
  const parts = fn[1].split(/[\s,/]+/).filter(Boolean).slice(0, 3).map(Number);
  return parts.length === 3 && parts.every(Number.isFinite) ? parts as [number, number, number] : null;
}

/** A style only the web draws (box shadows, gradients, backdrop blur). */
export const web = (style: Record<string, string | number>): ViewStyle | null =>
  Platform.OS === "web" ? style as unknown as ViewStyle : null;

/** A soft colored glow around something live. */
export const glow = (color: string, strength = 1): ViewStyle | null =>
  web({ boxShadow: `0 0 0 1px ${alpha(color, 0.18 * strength)}, 0 0 18px ${alpha(color, 0.32 * strength)}` });

/** The map's canvas: a faint dot grid with a light falling from the top. */
export const canvas = (p: Palette): ViewStyle | null => web({
  backgroundImage: `radial-gradient(${alpha(p.foreground, 0.09)} 1px, transparent 1.2px), radial-gradient(120% 80% at 50% 0%, ${alpha(p.foreground, 0.035)}, transparent 70%)`,
  backgroundSize: "16px 16px, 100% 100%",
  backgroundPosition: "8px 8px, 0 0",
  boxShadow: `inset 0 1px 0 ${alpha(p.foreground, 0.04)}, inset 0 0 40px rgba(0, 0, 0, 0.18)`,
});

/** A raised glass surface: a thin top highlight and a deep, soft shadow. */
export const raised = (p: Palette): ViewStyle | null => web({
  boxShadow: `inset 0 1px 0 ${alpha(p.foreground, 0.06)}, 0 1px 2px rgba(0, 0, 0, 0.24), 0 16px 40px -16px rgba(0, 0, 0, 0.5)`,
});

/** The color a provider's mark is drawn in: its brand color, or the foreground for marks without one. */
export function providerColor(provider: string, p: Palette): string {
  return providerMark(provider)?.color ?? p.foreground;
}

/** A provider's mark at a small size; a generic bot for providers without one. */
export function ProviderGlyph({ provider, p, size = 12 }: { provider: string; p: Palette; size?: number }) {
  const mark = providerMark(provider);
  return <View accessible={false} pointerEvents="none" style={{ width: size + 2, height: size + 2, alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
    {mark ? <Icon icon={{ svg: mark.svg }} size={size} color={mark.color ?? p.foreground} />
      : <Icon name="Bot" size={size} color={p.muted} />}
  </View>;
}

/** Which providers a project's teams run on: each mark with its count, in one quiet pill. */
export function ProviderStack({ counts, p }: { counts: readonly { provider: string; n: number }[]; p: Palette }) {
  if (!counts.length) return null;
  return <View accessible accessibilityLabel={counts.map(({ provider, n }) => provider + " " + n).join(", ")} testID="team-provider-stack"
    style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 8, minHeight: 22, borderRadius: 999,
      borderWidth: 1, borderColor: alpha(p.foreground, 0.1), backgroundColor: alpha(p.foreground, 0.04) }}>
    {counts.map(({ provider, n }) => <View key={provider} style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
      <ProviderGlyph provider={provider} p={p} size={11} />
      <Text style={{ color: p.foreground, ...TYPE.caption, fontWeight: "600", fontVariant: ["tabular-nums"] }}>{n}</Text>
    </View>)}
  </View>;
}
