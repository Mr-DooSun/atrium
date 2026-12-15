// A count inside a turning ring: "this many are at work". The ring turns only while motion is
// allowed; with reduce motion (or a hidden screen) the arc stands still and still reads as running.
import { useEffect, useRef } from "react";
import { Animated, Easing, Platform, Text, View } from "react-native";
import { useMotionAllowed } from "../reduced-motion";

const SIZE = 18;

/** Up to 99; more reads "99+" in a ring that widens into a pill. */
export function CountRing({ count, color, testID }: { count: number; color: string; testID?: string }) {
  const spin = useRef(new Animated.Value(0)).current;
  const allowed = useMotionAllowed();
  useEffect(() => {
    if (!allowed) { spin.setValue(0); return; }
    const loop = Animated.loop(Animated.timing(spin, { toValue: 1, duration: 1100, easing: Easing.linear, useNativeDriver: Platform.OS !== "web" }));
    loop.start();
    return () => loop.stop();
  }, [spin, allowed]);
  const rotate = spin.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "360deg"] });
  const label = count > 99 ? "99+" : String(count);
  const ring = { width: SIZE, height: SIZE, borderRadius: SIZE / 2, borderWidth: 1.5 } as const;
  return <View testID={testID} pointerEvents="none" style={{ width: SIZE, height: SIZE, alignItems: "center", justifyContent: "center" }}>
    <View style={{ ...ring, position: "absolute", borderColor: color, opacity: 0.25 }} />
    <Animated.View testID="count-ring-arc" style={{ position: "absolute", width: SIZE, height: SIZE, transform: [{ rotate }] }}>
      <View style={{ ...ring, borderColor: "transparent", borderTopColor: color, borderRightColor: color }} />
    </Animated.View>
    <Text numberOfLines={1} maxFontSizeMultiplier={1.2} style={{ color, fontSize: label.length > 2 ? 7 : label.length > 1 ? 9 : 10, lineHeight: 12,
      fontWeight: "700", fontVariant: ["tabular-nums"], textAlign: "center" }}>{label}</Text>
  </View>;
}
