// Common file (scripts/plugins.ts). The original is client/keyboard.tsx at the repository root, and every
// plugin under plugins/ keeps a byte-for-byte copy at the same path. Edit the original there, then
// run `npm run sync:common`. Import only host modules, Node built-ins and other common files here.
import { createContext, forwardRef, useContext, useEffect, useImperativeHandle, useRef, useState, type ComponentType, type ReactNode } from "react";
import { Keyboard, Platform, TextInput as NativeTextInput, View, type KeyboardEvent, type ScrollView as NativeScrollView, type ScrollViewProps } from "react-native";
import { ScrollView } from "@getpaseo/plugin/client/ui";

// Paseo keeps its own screens clear of the on-screen keyboard, but a plugin's screens and panels get
// no such help outside a Modal: the keyboard slides over them, hiding the field being typed in and
// any action bar pinned to the bottom. `avoidKeyboard` lifts a whole screen above the keyboard, and
// `KeyboardScrollView` then scrolls the focused field into the space that is left.

/** Gap kept between a revealed field and the keyboard or the scroll view's edge. */
const REVEAL_MARGIN = 16;
/** Time for the lifted layout to settle before the focused field is measured. */
const SETTLE_MS = 250;

/** How much of a box ending at `boxBottom` a keyboard whose top edge is at `keyboardTop` covers (window y). */
export function keyboardOverlap(boxBottom: number, keyboardTop: number): number {
  return Math.max(0, Math.round(boxBottom - keyboardTop));
}

/**
 * How far to scroll so a field spanning `field` shows inside `view` (same coordinates). Positive
 * scrolls down. A field taller than the view shows its bottom, where typing goes on, and is never
 * pulled back up to its start while any of it shows; 0 when in view.
 */
export function revealOffset(field: { top: number; bottom: number }, view: { top: number; bottom: number }, margin = REVEAL_MARGIN): number {
  if (field.bottom + margin > view.bottom) return field.bottom + margin - view.bottom;
  if (field.top - margin >= view.top) return 0;
  if (field.bottom - field.top + margin * 2 <= view.bottom - view.top) return field.top - margin - view.top;
  return field.bottom > view.top ? 0 : field.bottom + margin - view.bottom;
}

/** The keyboard's top edge in window y while it is shown, and a count of its show/move events. */
type KeyboardState = { top: number; seq: number } | null;
const KeyboardContext = createContext<KeyboardState>(null);

function KeyboardAvoiding({ children }: { children: ReactNode }) {
  const ref = useRef<View>(null);
  const [inset, setInset] = useState(0);
  const [state, setState] = useState<KeyboardState>(null);
  useEffect(() => {
    // The web client resizes its viewport for the keyboard itself.
    if (Platform.OS === "web") return;
    const show = (e: KeyboardEvent) => {
      const top = e.endCoordinates.screenY;
      ref.current?.measureInWindow((_x, y, _w, height) => {
        const overlap = keyboardOverlap(y + height, top);
        setInset(overlap);
        setState(overlap > 0 ? (prev) => ({ top, seq: (prev?.seq ?? 0) + 1 }) : null);
      });
    };
    const hide = () => {
      setInset(0);
      setState(null);
    };
    // iOS announces the keyboard before it moves; Android only after.
    const subs = Platform.OS === "ios"
      ? [Keyboard.addListener("keyboardWillShow", show), Keyboard.addListener("keyboardWillChangeFrame", show), Keyboard.addListener("keyboardWillHide", hide)]
      : [Keyboard.addListener("keyboardDidShow", show), Keyboard.addListener("keyboardDidHide", hide)];
    return () => subs.forEach((sub) => sub.remove());
  }, []);
  return (
    <View ref={ref} style={{ flex: 1, minHeight: 0, paddingBottom: inset }}>
      <KeyboardContext.Provider value={state}>{children}</KeyboardContext.Provider>
    </View>
  );
}

/** A screen or panel component that stays above the on-screen keyboard. Register this in its place. */
export function avoidKeyboard<P extends object>(Component: ComponentType<P>): ComponentType<P> {
  function Avoiding(props: P) {
    return (
      <KeyboardAvoiding>
        <Component {...props} />
      </KeyboardAvoiding>
    );
  }
  Avoiding.displayName = `avoidKeyboard(${Component.displayName ?? Component.name ?? "Component"})`;
  return Avoiding;
}

type Measurable = { measureLayout(relativeTo: unknown, onSuccess: (x: number, y: number, w: number, h: number) => void, onFail?: () => void): void };

/**
 * The host's ScrollView that, inside an `avoidKeyboard` screen, scrolls the focused field above the
 * keyboard when it opens or focus moves. A field taller than the view is scrolled to once per focus:
 * the keyboard also reports suggestion bar and input language changes, and the caret may be anywhere
 * in it. Fields outside this scroll view are left alone.
 */
export const KeyboardScrollView = forwardRef<NativeScrollView, ScrollViewProps>(function KeyboardScrollView({ onScroll, onLayout, ...props }, outer) {
  const inner = useRef<NativeScrollView>(null);
  useImperativeHandle(outer, () => inner.current as NativeScrollView, []);
  const offset = useRef(0);
  const height = useRef(0);
  /** The focused field already revealed since the keyboard opened. */
  const revealed = useRef<Measurable | null>(null);
  const keyboard = useContext(KeyboardContext);
  useEffect(() => {
    if (!keyboard) {
      revealed.current = null;
      return;
    }
    const timer = setTimeout(() => {
      const scroll = inner.current;
      const field = NativeTextInput.State.currentlyFocusedInput?.() as unknown as Measurable | null;
      const content = (scroll as unknown as { getInnerViewRef?(): unknown } | null)?.getInnerViewRef?.();
      if (!scroll || !field || !content) return;
      // Fails when the field is not inside this scroll view, e.g. in a Modal above it.
      field.measureLayout(content, (_x, y, _w, h) => {
        const again = revealed.current === field;
        revealed.current = field;
        const tall = h + REVEAL_MARGIN * 2 > height.current;
        if (again && tall && y < offset.current + height.current && y + h > offset.current) return;
        const delta = revealOffset({ top: y, bottom: y + h }, { top: offset.current, bottom: offset.current + height.current });
        if (delta !== 0) scroll.scrollTo({ y: Math.max(0, offset.current + delta), animated: true });
      }, () => {});
    }, SETTLE_MS);
    return () => clearTimeout(timer);
  }, [keyboard?.seq]);
  return (
    <ScrollView
      ref={inner}
      keyboardShouldPersistTaps="handled"
      scrollEventThrottle={16}
      {...props}
      onLayout={(e) => {
        height.current = e.nativeEvent.layout.height;
        onLayout?.(e);
      }}
      onScroll={(e) => {
        offset.current = e.nativeEvent.contentOffset.y;
        onScroll?.(e);
      }}
    />
  );
});
