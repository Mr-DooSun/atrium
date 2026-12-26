// A count inside a turning ring: "this many are at work". The ring turns only while motion is
// allowed; with reduce motion (or a hidden screen) the arc stands still and still reads as running.
import { Animated, Text, View } from "react-native";
import { useSpin } from "../motion";
import { useMotionAllowed } from "../reduced-motion";

const SIZE = 18;

/** Up to 99; more reads "99+" in a ring that widens into a pill. */
export function CountRing({ count, color, testID }: { count: number; color: string; testID?: string }) {
  const { ref, transform } = useSpin(useMotionAllowed(), 1100);
  const label = count > 99 ? "99+" : String(count);
  const ring = { width: SIZE, height: SIZE, borderRadius: SIZE / 2, borderWidth: 1.5 } as const;
  return <View testID={testID} pointerEvents="none" style={{ width: SIZE, height: SIZE, alignItems: "center", justifyContent: "center" }}>
    <View style={{ ...ring, position: "absolute", borderColor: color, opacity: 0.25 }} />
    <Animated.View ref={ref} testID="count-ring-arc" style={{ position: "absolute", width: SIZE, height: SIZE, transform }}>
      <View style={{ ...ring, borderColor: "transparent", borderTopColor: color, borderRightColor: color }} />
    </Animated.View>
    <Text numberOfLines={1} maxFontSizeMultiplier={1.2} style={{ color, fontSize: label.length > 2 ? 7 : label.length > 1 ? 9 : 10, lineHeight: 12,
      fontWeight: "700", fontVariant: ["tabular-nums"], textAlign: "center" }}>{label}</Text>
  </View>;
}
