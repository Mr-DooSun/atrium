import assert from "node:assert/strict";
import { test } from "node:test";
import { projectAddPosition } from "../client/project-add-position.ts";

test("project plus popup aligns with its anchor and flips at the bottom", () => {
  const anchor = { x: 278, y: 100, width: 24, height: 24 };
  assert.deepEqual(projectAddPosition(anchor, 1000, 800), { left: 118, top: 127, width: 184 });
  assert.deepEqual(projectAddPosition({ ...anchor, y: 760 }, 1000, 800), { left: 118, top: 677, width: 184 });
});
test("project plus popup clamps to a narrow viewport and handles missing anchor", () => {
  assert.deepEqual(projectAddPosition({ x: 0, y: 0, width: 24, height: 24 }, 180, 300), { left: 8, top: 27, width: 164 });
  assert.deepEqual(projectAddPosition(null, 1000, 800), { left: 408, top: 360, width: 184 });
});

test("the measured height is used when wrapping labels near the bottom", () => {
  assert.deepEqual(projectAddPosition({ x: 278, y: 700, width: 24, height: 24 }, 1000, 800, 110), { left: 118, top: 587, width: 184 });
});

test("project settings popup has room for detail labels and clamps even on a compact viewport", () => {
  const anchor = { x: 278, y: 100, width: 24, height: 24 };
  assert.deepEqual(projectAddPosition(anchor, 1000, 800, 154, 246), { left: 56, top: 127, width: 246 });
  assert.deepEqual(projectAddPosition(anchor, 200, 300, 154, 246), { left: 8, top: 127, width: 184 });
});
