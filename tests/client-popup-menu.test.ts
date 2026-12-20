import assert from "node:assert/strict";
import test from "node:test";
import { loadClient, plain } from "./helpers/client-sandbox.ts";

const { popupPosition } = loadClient<typeof import("../client/popup-menu")>("client/popup-menu.tsx");
const viewport = { width: 1000, height: 800 };
const anchor = { x: 200, y: 100, width: 40, height: 40 };

test("popup sits under its button, lined up with the start or the end edge", () => {
  assert.deepEqual(plain(popupPosition(anchor, viewport, { width: 240, height: 200 }, "start")), { left: 200, top: 143, width: 240 });
  assert.deepEqual(plain(popupPosition(anchor, viewport, { width: 240, height: 200 }, "end")), { left: 8, top: 143, width: 240 });
});

test("popup flips above its button near the bottom and stays inside the window", () => {
  const low = { ...anchor, y: 700 };
  assert.equal(popupPosition(low, viewport, { width: 240, height: 200 }, "start").top, 497);
  assert.equal(popupPosition({ ...anchor, x: 950 }, viewport, { width: 240, height: 200 }, "start").left, 752);
  assert.equal(popupPosition(anchor, { width: 200, height: 800 }, { width: 240, height: 200 }, "start").width, 184);
});

test("an unmeasured popup is centered", () => {
  assert.deepEqual(plain(popupPosition(null, viewport, { width: 240, height: 200 }, "end")), { left: 380, top: 300, width: 240 });
});

test("popup colors mix hex values and leave other formats alone", () => {
  const { mixHex } = loadClient<typeof import("../client/popup-menu")>("client/popup-menu.tsx");
  assert.equal(mixHex("#000000", "#ffffff", 0.5), "#808080");
  assert.equal(mixHex("#000", "#fff", 1), "#ffffff");
  assert.equal(mixHex("rgb(1,2,3)", "#fff", 0.5), "rgb(1,2,3)");
});
