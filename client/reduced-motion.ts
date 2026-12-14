// Motion preferences shared by the sidebar's marks and the team screens
// (docs/design/team-live-view.md §5.3). Kept free of team code so any screen can use it.
import { useEffect, useState } from "react";
import { AccessibilityInfo, AppState, Platform } from "react-native";

type MotionQuery = { matches: boolean; addEventListener?(type: "change", listener: (event: { matches: boolean }) => void): void;
  removeEventListener?(type: "change", listener: (event: { matches: boolean }) => void): void };
type VisibilityDocument = { visibilityState?: string; addEventListener(type: "visibilitychange", listener: () => void): void;
  removeEventListener(type: "visibilitychange", listener: () => void): void };

/** The system's "reduce motion" setting, kept current: the browser's prefers-reduced-motion on the
 * web, the accessibility setting on iOS and Android. False until it is known. */
export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    if (Platform.OS === "web") {
      const matchMedia = (globalThis as { matchMedia?: (query: string) => MotionQuery }).matchMedia;
      const query = typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : null;
      if (!query) return;
      setReduced(query.matches);
      const change = (event: { matches: boolean }) => setReduced(event.matches);
      query.addEventListener?.("change", change);
      return () => query.removeEventListener?.("change", change);
    }
    let alive = true;
    AccessibilityInfo.isReduceMotionEnabled().then(value => { if (alive) setReduced(value); }, () => {});
    const subscription = AccessibilityInfo.addEventListener("reduceMotionChanged", value => setReduced(!!value));
    return () => { alive = false; subscription?.remove(); };
  }, []);
  return reduced;
}

/** Whether anyone can see the screen: the browser tab is shown, or the app is in front. Looping
 * motion stops while it is not. True until known otherwise. */
export function useScreenVisible(): boolean {
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    if (Platform.OS === "web") {
      const doc = (globalThis as { document?: VisibilityDocument }).document;
      if (!doc) return;
      const change = () => setVisible(doc.visibilityState !== "hidden");
      change();
      doc.addEventListener("visibilitychange", change);
      return () => doc.removeEventListener("visibilitychange", change);
    }
    setVisible(AppState.currentState !== "background" && AppState.currentState !== "inactive");
    const subscription = AppState.addEventListener("change", state => setVisible(state === "active"));
    return () => subscription.remove();
  }, []);
  return visible;
}

/** Looping motion may run: reduce motion is off and the screen is seen. */
export function useMotionAllowed(): boolean {
  const reduced = useReducedMotion();
  const visible = useScreenVisible();
  return !reduced && visible;
}
