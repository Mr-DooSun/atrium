// Sidebar device settings saved by earlier Atrium releases still read after a field is dropped.
// Paseo parses the stored values with the plugin's schema; z.object strips keys it does not know.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { sidebarSettings } from "../shared/sidebar/settings.ts";

describe("stored sidebar settings", () => {
  test("a document with the retired toolboxMovedDismissed key still parses and keeps the other values", () => {
    const stored = { collapseParentsByDefault: true, toolboxMovedDismissed: true };
    const result = sidebarSettings.schema.safeParse(stored);
    assert.ok(result.success, result.success ? "" : result.error.message);
    assert.equal(result.data.collapseParentsByDefault, true);
    assert.equal("toolboxMovedDismissed" in result.data, false);
  });

  test("version stays 1, so stored documents need no migration", () => {
    assert.equal(sidebarSettings.version, 1);
  });
});
