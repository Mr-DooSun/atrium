import assert from "node:assert/strict";
import { test } from "node:test";
import { COMPACT_FLOATING_CLEARANCE, SPACE, floatingClearance } from "../client/tokens.ts";

test("the compact native app keeps room for Paseo's floating buttons under the General panel", () => {
  assert.equal(floatingClearance({ compact: true, platform: "ios" }), COMPACT_FLOATING_CLEARANCE);
  assert.equal(floatingClearance({ compact: true, platform: "android" }), COMPACT_FLOATING_CLEARANCE);
});

test("the web client and wide layouts dock their buttons elsewhere, so the panel keeps its small margin", () => {
  assert.equal(floatingClearance({ compact: true, platform: "web" }), SPACE.sm);
  assert.equal(floatingClearance({ compact: false, platform: "ios" }), SPACE.sm);
  assert.equal(floatingClearance({ compact: false, platform: "web" }), SPACE.sm);
});
