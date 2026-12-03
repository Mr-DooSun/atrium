// Small motion helpers shared by the row and tiled pane layouts.
import { useEffect, useRef, type ReactNode } from "react";
import { Animated, Platform, type StyleProp, type ViewStyle } from "react-native";

/** Web-only transition for a pane's place (React Native's types leave these styles out). */
export const SLIDE = { transitionProperty: "left", transitionDuration: "180ms", transitionTimingFunction: "ease-out" } as unknown as ViewStyle;

/** Like SLIDE, for panes whose size changes too (the tiled layout). */
export const SLIDE_BOX = {
  transitionProperty: "left, top, width, height",
  transitionDuration: "180ms",
  transitionTimingFunction: "ease-out",
} as unknown as ViewStyle;

/** A transition style on the web, nothing elsewhere. */
export function webOnly(style: ViewStyle): ViewStyle | null {
  return Platform.OS === "web" ? style : null;
}

/** One pane's place. A pane dropped in just now fades and rises in once, on mount. */
export function Slot({ fresh, style, children }: { fresh: boolean; style: StyleProp<ViewStyle>; children: ReactNode }) {
  const appear = useRef(new Animated.Value(fresh ? 0 : 1)).current;
  useEffect(() => {
    // Only the first render decides.
    if (fresh) Animated.timing(appear, { toValue: 1, duration: 200, useNativeDriver: false }).start();
  }, []);
  return (
    <Animated.View
      style={[
        style,
        { opacity: appear, transform: [{ translateY: appear.interpolate({ inputRange: [0, 1], outputRange: [10, 0] }) }] },
      ]}
    >
      {children}
    </Animated.View>
  );
}
