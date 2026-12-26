// Paseo opens a plugin screen by putting a new one on top of the others, every time, and keeps the
// ones below mounted and running. Going back and forth in the sidebar therefore piled up screens
// that nobody sees. `stackedScreen` takes the content of covered screens down until they are shown
// again; what the user typed or chose there is kept (see the hooks below).
// Imports only React and React Native, so any plugin can use a copy of it.
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentType } from "react";
import { Platform, View, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent } from "react-native";

/** Screens from the top that keep their content while we do not know whether they are covered. The
 * web tells us (see `onLayout` below), so this is a phone's rule: the top screen, and the one below
 * it, which shows while the user swipes back. */
export const LIVE_SCREENS = Platform.OS === "web" ? 1 : 2;

/** Which screens keep their content. Screens are numbered as they are first drawn, so a higher
 * number is nearer the top whatever order their effects run in. */
export function createScreenStack(limit = LIVE_SCREENS) {
  const screens = new Set<number>();
  /** Known to be on screen or covered: by its size on the web, by a touch on a phone. */
  const shown = new Map<number, boolean>();
  /** How many parts of a screen hold it. */
  const holds = new Map<number, number>();
  const listeners = new Set<() => void>();
  let last = 0;
  const notify = () => { for (const listener of [...listeners]) listener(); };
  return {
    /** A number for a screen being drawn for the first time. */
    next: () => ++last,
    add(id: number) {
      screens.add(id);
      // A phone never says a screen was covered; a new one on top is how we know.
      if (Platform.OS !== "web") shown.clear();
      notify();
      return () => { screens.delete(id); shown.delete(id); notify(); };
    },
    /** One not (yet) added keeps its content: never blank a screen we know nothing about. */
    isLive(id: number): boolean {
      if (!screens.has(id) || holds.has(id)) return true;
      const known = shown.get(id);
      if (known !== undefined) return known;
      let above = 0;
      for (const other of screens) if (other > id) above++;
      return above < limit;
    },
    setShown(id: number, value: boolean) {
      // No size before the first one is a screen still being laid out, not a covered one.
      if (!screens.has(id) || (shown.get(id) ?? false) === value) return;
      shown.set(id, value);
      notify();
    },
    /** Keeps the content of a screen however deep it is, until the returned function is called. */
    hold(id: number) {
      holds.set(id, (holds.get(id) ?? 0) + 1);
      notify();
      let held = true;
      return () => {
        if (!held) return;
        held = false;
        const left = holds.get(id)! - 1;
        if (left > 0) holds.set(id, left); else holds.delete(id);
        notify();
      };
    },
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    size: () => screens.size,
  };
}
export type ScreenStack = ReturnType<typeof createScreenStack>;

/** One screen's place in the stack, and what its content left behind when it was taken down. */
interface Place { stack: ScreenStack; id: number; kept: Map<string, unknown>; down: boolean }
export const PlaceContext = createContext<Place | null>(null);

/** Module state, so each installed plugin (a release and a development copy) counts its own. */
const shared = createScreenStack();

/** A screen whose content is taken down while it is deep under other screens of this plugin. */
export function stackedScreen<P extends object>(Component: ComponentType<P>, stack: ScreenStack = shared): ComponentType<P> {
  function Stacked(props: P) {
    const [place] = useState<Place>(() => ({ stack, id: stack.next(), kept: new Map(), down: false }));
    const live = useSyncExternalStore(stack.subscribe, () => stack.isLive(place.id), () => true);
    // Layout effects: they run before the effects of the content, which hold the screen when it is
    // drawn and save its state when it is taken down.
    useLayoutEffect(() => stack.add(place.id), [place]);
    useLayoutEffect(() => { place.down = !live; }, [place, live]);
    // The web client gives covered screens no size, whatever covers them; a tiny window leaves a
    // width. A phone does not tell; there we count, and touching an empty screen brings it back.
    const onLayout = useCallback((event: LayoutChangeEvent) => {
      const { width, height } = event.nativeEvent.layout;
      if (Platform.OS === "web") stack.setShown(place.id, width > 0 || height > 0);
    }, [place]);
    return <View style={{ flex: 1, minHeight: 0 }} onLayout={onLayout} onTouchStart={live ? undefined : () => stack.setShown(place.id, true)}>
      {live ? <PlaceContext.Provider value={place}><Component {...props} /></PlaceContext.Provider> : null}
    </View>;
  }
  Stacked.displayName = `stackedScreen(${Component.displayName ?? Component.name ?? "Component"})`;
  return Stacked;
}

/**
 * `useState` for what a screen shows (a filter, an open section, a picked node): kept when the
 * content is taken down and back when it returns. `name` is unique within the screen. The value
 * goes with the component in every other case, as with `useState`; outside a stacked screen it is
 * just that. What the user typed belongs in `useHoldScreen` instead. `worth` may decline a value
 * that the screen can get again by itself.
 */
export function useScreenState<T>(name: string, initial: T | (() => T), worth?: (value: T) => boolean) {
  const place = useContext(PlaceContext);
  const [value, setValue] = useState<T>(() => place?.kept.has(name) ? place.kept.get(name) as T
    : typeof initial === "function" ? (initial as () => T)() : initial);
  const latest = useRef({ value, initial, worth });
  useEffect(() => { latest.current = { value, initial, worth }; });
  useEffect(() => () => {
    const last = latest.current;
    if (place?.down && last.value !== last.initial && last.worth?.(last.value) !== false) place.kept.set(name, last.value);
    else place?.kept.delete(name);
  }, [place, name]);
  return [value, setValue] as const;
}

/** Keeps this screen's content while `active`, however many screens cover it: something typed and
 * not sent or saved, an open dialog, a request on its way. */
export function useHoldScreen(active: boolean): void {
  const place = useContext(PlaceContext);
  useEffect(() => active && place ? place.stack.hold(place.id) : undefined, [active, place]);
}

/** The position of a returning screen is put back until its content has not grown for this long. */
const RESTORE_MS = 1000;

/** Props for the screen's own vertical scroll view (or list), which put it back where it was. */
export function useScreenScroll(name: string, scrollTo: (y: number) => void) {
  const [at] = useScreenState(name, () => ({ y: 0 }), (last) => last.y > 0);
  const restore = useRef<{ y: number; seen: number; height: number; timer?: ReturnType<typeof setTimeout> } | null>(at.y > 0 ? { y: at.y, seen: 0, height: 0 } : null);
  const move = useRef(scrollTo);
  useEffect(() => { move.current = scrollTo; });
  useEffect(() => () => clearTimeout(restore.current?.timer), []);
  return useMemo(() => {
    const stop = () => { clearTimeout(restore.current?.timer); restore.current = null; };
    return {
      onScroll(event: NativeSyntheticEvent<NativeScrollEvent>) {
        const { y } = event.nativeEvent.contentOffset;
        // Restoring only moves down. Anything else is the user (a wheel starts no drag): let go.
        if (restore.current && y < restore.current.seen) stop();
        if (restore.current) restore.current.seen = y;
        else at.y = y;
      },
      onScrollBeginDrag: stop,
      // The content comes back in steps, a list a few rows at a time as it is scrolled, and has no
      // height at all while the screen is covered.
      onContentSizeChange(_width: number, height: number) {
        const target = restore.current;
        if (!target || height <= 0) return;
        if (height < target.height) target.seen = 0;
        target.height = height;
        clearTimeout(target.timer);
        target.timer = setTimeout(stop, RESTORE_MS);
        move.current(target.y);
      },
    };
  }, [at]);
}
