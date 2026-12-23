import assert from "node:assert/strict";
import { test } from "node:test";
import { loadClient } from "./helpers/client-sandbox.ts";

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
