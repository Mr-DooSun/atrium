// A fresh install picks Atrium's sidebar view once per device, and never again after that.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { shouldAutoSelect, type SidebarViewController } from "../client/sidebar-auto-select-logic.ts";
import { sidebarSettings } from "../shared/sidebar/settings.ts";

const controller: SidebarViewController = { select: async () => {} };
const ready = (values: { sidebarViewChosen?: boolean }, saving = false) => ({ status: "ready" as const, saving, values });

describe("sidebar auto-select", () => {
  test("picks on a device that never recorded a pick", () => {
    assert.equal(shouldAutoSelect(ready({ sidebarViewChosen: false }), controller, false), true);
  });

  test("settings saved by earlier releases read as not yet picked", () => {
    const parsed = sidebarSettings.schema.parse({ collapseParentsByDefault: true });
    assert.equal(parsed.sidebarViewChosen, false);
    assert.equal(shouldAutoSelect(ready(parsed), controller, false), true);
  });

  test("leaves the view alone once picked, so a switch back to Paseo's default sticks", () => {
    assert.equal(shouldAutoSelect(ready({ sidebarViewChosen: true }), controller, false), false);
  });

  test("waits for settings and does nothing on hosts without the sidebar view controller", () => {
    assert.equal(shouldAutoSelect({ status: "loading" }, controller, false), false);
    assert.equal(shouldAutoSelect({ status: "error" }, controller, false), false);
    assert.equal(shouldAutoSelect(ready({}, true), controller, false), false);
    assert.equal(shouldAutoSelect(ready({}), null, false), false);
  });

  test("picks once per JS realm even with several header rows mounted", () => {
    assert.equal(shouldAutoSelect(ready({}), controller, true), false);
  });
});
