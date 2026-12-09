import assert from "node:assert/strict";
import { test } from "node:test";
import { projectAddPosition } from "../client/project-add-position.ts";

test("project plus popup aligns with its anchor and flips at the bottom", () => {
  const anchor = { x: 278, y: 100, width: 24, height: 24 };
  assert.deepEqual(projectAddPosition(anchor, 1000, 800), { left: 82, top: 129, width: 220 });
  assert.deepEqual(projectAddPosition({ ...anchor, y: 760 }, 1000, 800), { left: 82, top: 659, width: 220 });
});
test("project plus popup clamps to a narrow viewport and handles missing anchor", () => {
  assert.deepEqual(projectAddPosition({ x: 0, y: 0, width: 24, height: 24 }, 180, 300), { left: 8, top: 29, width: 164 });
  assert.deepEqual(projectAddPosition(null, 1000, 800), { left: 390, top: 352, width: 220 });
});
