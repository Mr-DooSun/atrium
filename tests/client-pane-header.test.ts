// Pane header buttons: a 44pt target on touch layouts, the compact desktop look otherwise
// (docs/design/ui-ux-standards.md §8.3).
import assert from "node:assert/strict";
import { test } from "node:test";
import { createReact, loadClient } from "./helpers/client-sandbox.ts";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

test("pane header buttons are 44pt on touch and unchanged on desktop", () => {
  const { react, mount } = createReact();
  const { HeaderButton } = loadClient<Any>("client/panes/pane.tsx", ["HeaderButton"], { react, modules: { "../look": { TITLE_LINE: 20 } } });
  const p = { pressed: "pressed", hover: "hover", muted: "muted" };
  const style = (touch: boolean) => {
    const el = mount(HeaderButton, { icon: "X", label: "close", p, onPress() {}, touch }).tree();
    return { ...el.props.style({ pressed: false }), hitSlop: el.props.hitSlop };
  };
  const touch = style(true);
  assert.equal(touch.width, 44);
  assert.equal(touch.height, 44);
  // Negative margins keep the header row the same height.
  assert.equal(touch.marginVertical, -12);
  const desk = style(false);
  assert.equal(desk.width, 22);
  assert.equal(desk.hitSlop, 4);
});
