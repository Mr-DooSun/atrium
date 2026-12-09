import assert from "node:assert/strict";
import { test } from "node:test";
import { CONNECT, INDENT, connectorX, slotX } from "../client/look.ts";

test("project rail stays at the chevron, and the first session clears the project title", () => {
  assert.equal(connectorX(0), CONNECT.x0);
  // Header starts at padding 8, chevron 16, gap 8, tile 16, gap 8.
  const projectTitle = 56;
  const sessionTitle = slotX(0) + 16 + 8;
  assert.equal(sessionTitle - projectTitle, INDENT.firstExtra);
  assert.ok(sessionTitle > projectTitle);
});

test("descendant slots, drag insets and guide columns share the same geometry", () => {
  for (let depth = 0; depth < 5; depth++) {
    assert.equal(slotX(depth) + 8, connectorX(depth + 1));
    assert.equal(slotX(depth + 1) - slotX(depth), INDENT.step);
    assert.ok(slotX(depth) - connectorX(depth) - 2 > 0);
  }
});
