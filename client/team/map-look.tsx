// Provider marks for the team maps and the Agent Teams list: which AI a session runs on.
import { Text, View } from "react-native";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { Palette } from "../theme";
import { providerMark } from "../provider-icons";
import { TYPE } from "../tokens";
export { providerCounts } from "./project-map-logic";

/** A provider's mark at a small size, in its brand color; a generic bot for providers without one. */
export function ProviderGlyph({ provider, p, size = 12 }: { provider: string; p: Palette; size?: number }) {
  const mark = providerMark(provider);
  return <View accessible={false} pointerEvents="none" style={{ width: size + 2, height: size + 2, alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
    {mark ? <Icon icon={{ svg: mark.svg }} size={size} color={mark.color ?? p.foreground} />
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
      <Text style={{ color: p.muted, ...TYPE.meta, fontVariant: ["tabular-nums"] }}>{n}</Text>
    </View>)}
  </View>;
}
