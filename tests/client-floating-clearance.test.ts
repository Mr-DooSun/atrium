import assert from "node:assert/strict";
import { test } from "node:test";
import { floatingClearance } from "../client/tokens.ts";

test("the sidebar adds clearance when the plugin view reaches under the floating controls", () => {
  assert.equal(floatingClearance(0), 108);
  assert.equal(floatingClearance(24), 108);
});

test("the sidebar reuses space already reserved by the host for its floating controls", () => {
  assert.equal(floatingClearance(56), 0);
  assert.equal(floatingClearance(90), 0);
});
