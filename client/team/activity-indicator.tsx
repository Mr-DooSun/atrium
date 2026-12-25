// Live activity marks shared by the team map, the team list and the sidebar's mini map
// (docs/design/team-live-view.md §6). Callers pick colors and which items may move
// (`pickAnimated` with their screen's `MOTION_BUDGET`); these only draw.
import { useEffect, useMemo, useRef, type ReactNode } from "react";
import { ActivityIndicator, Animated, Easing, Platform, View, type StyleProp, type ViewStyle } from "react-native";
import { BLINK, BREATH, flowFrames, playOnWeb, useSpin } from "../motion";
import { edgePath, MOTION_MS, pathStops, type EdgeSegment } from "./dashboard-logic";

/** Native and web spinner, drawn in the small space of a status marker. */
export function TeamGeneratingIndicator({ color, animate = true }: { color: string; animate?: boolean }) {
  return <View testID="team-generating-spinner" style={{ width: 13, height: 13, alignItems: "center", justifyContent: "center" }}>
    {animate ? <ActivityIndicator accessible={false} size="small" color={color} style={{ transform: [{ scale: 0.65 }] }} />
      : <View style={{ width: 8, height: 8, borderRadius: 4, borderWidth: 1.5, borderColor: color }} />}
  </View>;
}

/** Motion preferences live beside the sidebar's marks; re-exported here with the team's live marks. */
export { useMotionAllowed, useReducedMotion, useScreenVisible } from "../reduced-motion";

const nativeDriver = Platform.OS !== "web";

/** A state dot. Running draws the running ring (the sidebar's shape: a quarter arc on a faint track
 * around a dot); it turns only when `animate`, otherwise the arc stands still and still reads as
 * running. Not running: a filled dot. `size` is the square it takes (default 14). */
export function LiveDot({ color, running, animate, size = 14 }: { color: string; running: boolean; animate: boolean; size?: number }) {
  const spinning = running && animate;
  const { ref, transform } = useSpin(spinning, MOTION_MS.spin);
  const ring = Math.max(6, size - 2);
  const dot = Math.max(4, Math.round(size * (running ? 0.43 : 0.57)));
  const circle = { width: ring, height: ring, borderRadius: ring / 2, borderWidth: 1.5 } as const;
  return <View testID={running ? (spinning ? "live-dot-spinning" : "live-dot-still") : "live-dot"} pointerEvents="none"
    style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }}>
    {running && <View style={{ ...circle, position: "absolute", borderColor: color, opacity: 0.3 }} />}
    {running && <Animated.View ref={ref} style={{ position: "absolute", width: ring, height: ring, transform }}>
      <View style={{ ...circle, borderColor: "transparent", borderTopColor: color, opacity: 0.9 }} />
    </Animated.View>}
    <View style={{ width: dot, height: dot, borderRadius: dot / 2, backgroundColor: color }} />
  </View>;
}

const FLOW_DOT = 5;

/** One parent→child connection drawn from thin boxes (`segments`, parent end first, in the parent
 * view's coordinates). Running: thicker and stronger. Running and `animate`: a small dot travels
 * along it from parent to child, then rests. With `endColor`, the last run (the branch into the
 * child) and the dot take that color, at full strength; the runs it may share with its siblings keep
 * `color`. */
export function LiveEdge({ segments, color, endColor, running, animate }: {
  segments: readonly EdgeSegment[]; color: string; endColor?: string; running: boolean; animate: boolean;
}) {
  const thin = running ? 3 : 2;
  const flowing = running && animate && segments.length > 0;
  const key = segments.map(({ x, y, width, height }) => [x, y, width, height].join(",")).join("|");
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` spells out `segments`.
  const path = useMemo(() => edgePath(segments), [key]);
  const stops = pathStops(path);
  const offset = thin / 2 - FLOW_DOT / 2;
  const dot = useRef<View>(null);
  const travel = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!flowing || path.length < 2) { travel.setValue(0); return; }
    const stop = playOnWeb(dot.current, flowFrames(path, pathStops(path), offset, MOTION_MS.flow, MOTION_MS.flowRest), MOTION_MS.flow + MOTION_MS.flowRest);
    if (stop) return stop;
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(travel, { toValue: 1, duration: MOTION_MS.flow, easing: Easing.inOut(Easing.quad), useNativeDriver: nativeDriver }),
      Animated.delay(MOTION_MS.flowRest),
    ]));
    loop.start();
    return () => loop.stop();
  }, [travel, flowing, path, offset]);
  return <>
    {segments.map(({ x, y, width, height }, index) => {
      const end = !!endColor && index === segments.length - 1;
      return <View key={index} pointerEvents="none" style={{ position: "absolute", left: x, top: y,
        width: width <= 1 ? thin : width, height: height <= 1 ? thin : height, backgroundColor: end ? endColor : color, opacity: running || end ? 0.9 : 0.46 }} />;
    })}
    {flowing && path.length >= 2 && <Animated.View ref={dot} testID="live-edge-flow" pointerEvents="none" style={{ position: "absolute", left: 0, top: 0,
      width: FLOW_DOT, height: FLOW_DOT, borderRadius: FLOW_DOT / 2, backgroundColor: endColor ?? color,
      opacity: travel.interpolate({ inputRange: [0, 0.08, 0.92, 1], outputRange: [0, 1, 1, 0] }),
      transform: [
        { translateX: travel.interpolate({ inputRange: stops, outputRange: path.map(point => point.x + offset) }) },
        { translateY: travel.interpolate({ inputRange: stops, outputRange: path.map(point => point.y + offset) }) },
      ] }} />}
  </>;
}

/** A running mark that breathes (opacity 1 ↔ 0.45, one breath per MOTION_MS.pulse) while `animate`,
 * and stands still otherwise. When `flashKey` changes after it first drew and `flash` is set at that
 * moment, it brightens twice (MOTION_MS.emphasis): a state that needs attention has just arrived. */
export function LivePulse({ animate, flash = false, flashKey, style, children }: {
  animate: boolean; flash?: boolean; flashKey?: string; style?: StyleProp<ViewStyle>; children?: ReactNode;
}) {
  const mark = useRef<View>(null);
  const opacity = useRef(new Animated.Value(1)).current;
  const flashRef = useRef(flash);
  flashRef.current = flash;
  const lastKey = useRef(flashKey);
  const flashing = useRef<Animated.CompositeAnimation | null>(null);
  useEffect(() => {
    if (lastKey.current === flashKey) return;
    lastKey.current = flashKey;
    if (!flashRef.current) return;
    if (playOnWeb(mark.current, BLINK, MOTION_MS.emphasis, 1)) return;
    const half = MOTION_MS.emphasis / 4;
    const step = (toValue: number) => Animated.timing(opacity, { toValue, duration: half, useNativeDriver: nativeDriver });
    flashing.current?.stop();
    flashing.current = Animated.sequence([step(0.25), step(1), step(0.25), step(1)]);
    flashing.current.start(() => { flashing.current = null; });
  }, [flashKey, opacity]);
  useEffect(() => {
    if (!animate) {
      if (!flashing.current) opacity.setValue(1);
      return;
    }
    const stop = playOnWeb(mark.current, BREATH, MOTION_MS.pulse);
    if (stop) return stop;
    const half = MOTION_MS.pulse / 2;
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(opacity, { toValue: 0.45, duration: half, easing: Easing.inOut(Easing.sin), useNativeDriver: nativeDriver }),
      Animated.timing(opacity, { toValue: 1, duration: half, easing: Easing.inOut(Easing.sin), useNativeDriver: nativeDriver }),
    ]));
    loop.start();
    return () => { loop.stop(); opacity.setValue(1); };
  }, [animate, opacity]);
  return <Animated.View ref={mark} testID={animate ? "live-pulse" : undefined} pointerEvents="none" style={[style, { opacity }]}>{children}</Animated.View>;
}

/** Something that just joined fades in and, unless `rise` is false, rises 8px (MOTION_MS.appear).
 * Only the first render decides, so it plays once. */
export function Appear({ fresh, rise = true, passThrough = false, style, children }: {
  fresh: boolean; rise?: boolean;
  /** Presses go through to what is under it (a layer that only draws). */
  passThrough?: boolean; style?: StyleProp<ViewStyle>; children?: ReactNode;
}) {
  const appear = useRef(new Animated.Value(fresh ? 0 : 1)).current;
  useEffect(() => {
    if (fresh) Animated.timing(appear, { toValue: 1, duration: MOTION_MS.appear, easing: Easing.out(Easing.quad), useNativeDriver: nativeDriver }).start();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only the first render decides.
  }, []);
  return <Animated.View testID={fresh ? "appear-fresh" : undefined} pointerEvents={passThrough ? "none" : "auto"} style={[style, { opacity: appear,
    ...(rise ? { transform: [{ translateY: appear.interpolate({ inputRange: [0, 1], outputRange: [8, 0] }) }] } : {}) }]}>{children}</Animated.View>;
}
