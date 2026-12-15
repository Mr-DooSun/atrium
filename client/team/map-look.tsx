// Provider marks for the team maps and the Agent Teams list: which AI a session runs on.
import { Platform, Text, View } from "react-native";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { Palette } from "../theme";
import { providerMark } from "../provider-icons";
import { TYPE } from "../tokens";
export { providerCounts } from "./project-map-logic";

/** `color` at `opacity` as rgba; colors it cannot read (not #rgb, #rrggbb or rgb()) come back unchanged. */
export function alpha(color: string, opacity: number): string {
  const fn = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i.exec(color.trim());
  if (fn) return `rgba(${fn[1]}, ${fn[2]}, ${fn[3]}, ${opacity})`;
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim());
  if (!hex) return color;
  const full = hex[1].length === 3 ? [...hex[1]].map(c => c + c).join("") : hex[1];
  const [r, g, b] = [0, 2, 4].map(at => parseInt(full.slice(at, at + 2), 16));
  return `rgba(${r}, ${g}, ${b}, ${opacity})`;
}

/** Numbers and ids line up in a monospace face. */
export const MONO = Platform.select({ ios: "Menlo", android: "monospace", default: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" });

/** A provider's mark at a small size, in its brand color (or `color` for marks without one); a
 * generic bot for providers without a mark. */
export function ProviderGlyph({ provider, p, size = 12, color }: { provider: string; p: Palette; size?: number; color?: string }) {
  const mark = providerMark(provider);
  return <View accessible={false} pointerEvents="none" style={{ width: size + 2, height: size + 2, alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
    {mark ? <Icon icon={{ svg: mark.svg }} size={size} color={mark.color ?? color ?? p.foreground} />
      : <Icon name="Bot" size={size} color={p.muted} />}
  </View>;
}

/** Which providers a project's teams run on: each mark with its count, as plain text. */
export function ProviderStack({ counts, p }: { counts: readonly { provider: string; n: number }[]; p: Palette }) {
  if (!counts.length) return null;
  return <View accessible accessibilityLabel={counts.map(({ provider, n }) => provider + " " + n).join(", ")} testID="team-provider-stack"
    style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
    {counts.map(({ provider, n }) => <View key={provider} style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
      <ProviderGlyph provider={provider} p={p} size={11} />
      <Text style={{ color: p.muted, ...TYPE.meta, fontFamily: MONO }}>{n}</Text>
    </View>)}
  </View>;
}
