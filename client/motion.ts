// Looping motion for the marks that show work in progress. On the web, React Native's Animated redraws
// the mark through React on every frame, for as long as anything runs. There the browser plays the loop
// by itself instead (Web Animations), which adds no style sheet and leaves nothing behind once stopped.
// Phones keep Animated: its native driver already runs off the JS thread.
import { useEffect, useRef } from "react";
import { Animated, Easing, Platform, type View } from "react-native";

const nativeDriver = Platform.OS !== "web";

export type Frame = { offset?: number; opacity?: number; transform?: string; easing?: string };
type WebAnimation = { cancel(): void };
type WebNode = { animate?(frames: Frame[], options: { duration: number; iterations: number }): WebAnimation };

/** Plays `frames` on the element behind `node` and returns what stops it, back to the element's own
 * style. Null where the browser cannot (and on phones): the caller then uses Animated. */
export function playOnWeb(node: unknown, frames: readonly Frame[], duration: number, iterations = Infinity): (() => void) | null {
  if (Platform.OS !== "web") return null;
  const element = node as WebNode | null;
  if (typeof element?.animate !== "function") return null;
  const animation = element.animate([...frames], { duration, iterations });
  return () => animation.cancel();
}

const TURN: readonly Frame[] = [{ transform: "rotate(0deg)" }, { transform: "rotate(360deg)" }];

/** A steady turn, one per `duration` ms, while `spinning`; upright otherwise. Give `ref` and
 * `transform` to the Animated.View that turns. */
export function useSpin(spinning: boolean, duration: number) {
  const ref = useRef<View>(null);
  const spin = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!spinning) { spin.setValue(0); return; }
    const stop = playOnWeb(ref.current, TURN, duration);
    if (stop) return stop;
    const loop = Animated.loop(Animated.timing(spin, { toValue: 1, duration, easing: Easing.linear, useNativeDriver: nativeDriver }));
    loop.start();
    return () => loop.stop();
  }, [spin, spinning, duration]);
  return { ref, transform: [{ rotate: spin.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "360deg"] }) }] };
}

/** One breath: opacity 1 → 0.45 → 1, each half eased like Easing.inOut(Easing.sin). */
export const BREATH: readonly Frame[] = [
  { opacity: 1, easing: "cubic-bezier(0.37, 0, 0.63, 1)" },
  { opacity: 0.45, easing: "cubic-bezier(0.37, 0, 0.63, 1)" },
  { opacity: 1 },
];

/** Two short blinks, each step eased like Animated.timing's default (Easing.inOut(Easing.ease)). */
export const BLINK: readonly Frame[] = [1, 0.25, 1, 0.25, 1].map(opacity => ({ opacity, easing: "ease-in-out" }));

const STEPS = 24;

/** The dot that travels along `path` (its corners at `stops`, 0 to 1), fading in and out at the ends, for
 * `moving` ms, then rests unseen for `rest` ms. The easing is Easing.inOut(Easing.quad); frames sit on
 * every corner too, so the dot never cuts one. */
export function flowFrames(path: readonly { x: number; y: number }[], stops: readonly number[], offset: number, moving: number, rest: number): Frame[] {
  const eased = (t: number) => t < 0.5 ? 2 * t * t : 1 - 2 * (1 - t) * (1 - t);
  const timeOf = (progress: number) => progress < 0.5 ? Math.sqrt(progress / 2) : 1 - Math.sqrt((1 - progress) / 2);
  const times = [...Array.from({ length: STEPS + 1 }, (_, step) => step / STEPS), ...[...stops, 0.08, 0.92].map(timeOf)];
  const at = (progress: number, axis: "x" | "y") => {
    const next = Math.max(1, stops.findIndex(stop => stop >= progress - 1e-9));
    const from = stops[next - 1]!;
    const share = Math.min(1, (progress - from) / (stops[next]! - from || 1));
    return path[next - 1]![axis] + (path[next]![axis] - path[next - 1]![axis]) * share + offset;
  };
  const frames = [...new Set(times)].sort((a, b) => a - b).map((time): Frame => {
    const progress = eased(time);
    return {
      offset: time * moving / (moving + rest),
      opacity: Math.max(0, Math.min(1, progress / 0.08, (1 - progress) / 0.08)),
      transform: `translateX(${at(progress, "x")}px) translateY(${at(progress, "y")}px)`,
    };
  });
  return [...frames, { ...frames[frames.length - 1]!, offset: 1 }];
}
