import assert from "node:assert/strict";
import { test } from "node:test";
import { createReact, loadClient } from "./helpers/client-sandbox.ts";

const { keyboardOverlap, revealOffset } = loadClient<{
  keyboardOverlap(boxBottom: number, keyboardTop: number): number;
  revealOffset(field: { top: number; bottom: number }, view: { top: number; bottom: number }, margin?: number): number;
}>("client/keyboard.tsx", [], {
  // Only the pure helpers are under test; the components need a real React runtime.
  react: { createContext: () => ({}), forwardRef: (render: unknown) => render, useContext() {}, useEffect() {}, useImperativeHandle() {}, useRef() {}, useState() {} },
});

test("a screen is lifted by the part of it the keyboard covers, and not at all when it ends above the keyboard", () => {
  assert.equal(keyboardOverlap(900, 560), 340);
  assert.equal(keyboardOverlap(500, 560), 0);
  assert.equal(keyboardOverlap(560.4, 560), 0);
});

test("a field below the visible area scrolls up until it clears the keyboard by the margin", () => {
  assert.equal(revealOffset({ top: 700, bottom: 800 }, { top: 0, bottom: 600 }, 16), 216);
});

test("a field above the visible area scrolls back into view", () => {
  assert.equal(revealOffset({ top: 50, bottom: 90 }, { top: 200, bottom: 600 }, 16), -166);
});

test("a field already in view does not scroll", () => {
  assert.equal(revealOffset({ top: 100, bottom: 200 }, { top: 0, bottom: 600 }, 16), 0);
});

test("a field taller than the view shows its bottom, where typing goes on", () => {
  assert.equal(revealOffset({ top: 0, bottom: 1000 }, { top: 0, bottom: 400 }, 16), 616);
});

test("a tall field whose end already shows is not pulled up to its start", () => {
  // Long instructions, read to the end and tapped there: the keyboard must not jump to the first line.
  assert.equal(revealOffset({ top: 0, bottom: 800 }, { top: 500, bottom: 900 }, 16), 0);
  assert.equal(revealOffset({ top: 1000, bottom: 1900 }, { top: 1600, bottom: 1950 }, 16), 0);
  // Scrolled wholly past it, its end comes back into view.
  assert.equal(revealOffset({ top: 0, bottom: 800 }, { top: 1000, bottom: 1400 }, 16), -584);
});

/** KeyboardScrollView with one focused field: each `event()` is a keyboardWillShow or
 * keyboardWillChangeFrame, and whatever it scrolls to is where the next one starts. */
function focusedScrollView(viewHeight: number) {
  const { react, mount } = createReact({ runEffects: true });
  const contexts: { _currentValue?: unknown }[] = [];
  const timers = new Map<number, () => void>();
  let timer = 0, focused: unknown = null, offset = 0, seq = 0;
  const { KeyboardScrollView } = loadClient<{ KeyboardScrollView: (props: object) => any }>("client/keyboard.tsx", [], {
    react: { ...react, forwardRef: (render: unknown) => render, useImperativeHandle() {},
      createContext: (value: unknown) => { const context = react.createContext(value); contexts.push(context); return context; } },
    modules: { "react-native": { TextInput: { State: { currentlyFocusedInput: () => focused } } } },
    globals: { setTimeout: (run: () => void) => { timers.set(++timer, run); return timer; }, clearTimeout: (id: number) => timers.delete(id) },
  });
  const view = mount(KeyboardScrollView, {});
  const scrollViewProps = () => view.tree().props;
  const scrollByHand = (y: number) => { offset = y; scrollViewProps().onScroll({ nativeEvent: { contentOffset: { y } } }); };
  scrollViewProps().ref.current = { scrollTo: ({ y }: { y: number }) => scrollByHand(y), getInnerViewRef: () => ({}) };
  const resize = (height: number) => scrollViewProps().onLayout({ nativeEvent: { layout: { height } } });
  resize(viewHeight);
  const keyboard = (value: unknown) => { contexts[0]!._currentValue = value; view.update({}); for (const run of timers.values()) run(); timers.clear(); };
  return {
    scrollByHand, resize,
    offset: () => offset,
    focus(top: number, height: number) {
      const field = { top, height, measureLayout: (_content: unknown, done: (x: number, y: number, w: number, h: number) => void) => done(0, field.top, 0, field.height) };
      focused = field;
      return field;
    },
    refocus(field: unknown) { focused = field; },
    event() { keyboard({ top: 500, seq: ++seq }); return offset; },
    dismiss() { keyboard(null); },
  };
}

test("repeated keyboard events scroll a field taller than the view once per focus", () => {
  const s = focusedScrollView(350);
  s.focus(1000, 900);
  s.scrollByHand(1400);
  // Its end is below the view: shown once, and later events (suggestion bar, input language) leave it.
  assert.deepEqual([s.event(), s.event(), s.event()], [1566, 1566, 1566]);
  // Scrolled back to edit the middle, the page is not pulled to the end again.
  s.scrollByHand(1200);
  assert.deepEqual([s.event(), s.event()], [1200, 1200]);
  // Scrolled wholly away from it, the next event brings its end back.
  s.scrollByHand(2500);
  assert.equal(s.event(), 1566);
});

test("a tall field is revealed again after the keyboard closed or another field had the focus", () => {
  const s = focusedScrollView(350);
  const long = s.focus(1000, 900);
  s.scrollByHand(1200);
  assert.equal(s.event(), 1566);
  s.dismiss();
  s.scrollByHand(1200);
  assert.equal(s.event(), 1566);
  s.focus(1300, 40);
  s.event();
  s.refocus(long);
  s.scrollByHand(1200);
  assert.equal(s.event(), 1566);
});

test("a field that fits the view is revealed on every event, as a growing keyboard can cover it", () => {
  const s = focusedScrollView(350);
  s.focus(1000, 100);
  s.scrollByHand(800);
  assert.equal(s.event(), 800);
  s.resize(280);
  assert.equal(s.event(), 1116 - 280);
});

test("a field that grows past the view while being typed in is not scrolled again", () => {
  const s = focusedScrollView(350);
  const field = s.focus(1000, 100);
  s.scrollByHand(900);
  s.event();
  field.height = 900;
  assert.equal(s.event(), 900);
});
