// A fresh install picks Atrium's sidebar view once per device, and never again after that.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { autoSelectAction, shouldAutoSelect, type SidebarViewController } from "../client/sidebar-auto-select-logic.ts";
import { sidebarSettings } from "../shared/sidebar/settings.ts";

const controller: SidebarViewController = { select: async () => {} };
const ready = (values: { sidebarViewChosen?: boolean; sidebarViewActive?: boolean }, saving = false) => ({ status: "ready" as const, saving, values });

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

  test("puts Atrium back when Paseo fell back while Atrium was down, but not after a seen switch", () => {
    const showing = (active: boolean): SidebarViewController => ({ select: async () => {}, isActive: () => active, subscribe: () => () => {} });
    // Showing last time, default now, no switch recorded: Paseo's fallback during a failed build.
    assert.equal(autoSelectAction(ready({ sidebarViewChosen: true, sidebarViewActive: true }), showing(false), false), "restore");
    // The user switched away while Atrium ran, which recorded it.
    assert.equal(autoSelectAction(ready({ sidebarViewChosen: true, sidebarViewActive: false }), showing(false), false), null);
    // Already showing, or a Paseo without isActive: nothing to do.
    assert.equal(autoSelectAction(ready({ sidebarViewChosen: true, sidebarViewActive: true }), showing(true), false), null);
    assert.equal(autoSelectAction(ready({ sidebarViewChosen: true, sidebarViewActive: true }), controller, false), null);
    // Once per realm, and never while settings are saving.
    assert.equal(autoSelectAction(ready({ sidebarViewChosen: true, sidebarViewActive: true }), showing(false), true), null);
    assert.equal(autoSelectAction(ready({ sidebarViewChosen: true, sidebarViewActive: true }, true), showing(false), false), null);
  });

  test("settings saved before this change never restore on their own", () => {
    const parsed = sidebarSettings.schema.parse({ sidebarViewChosen: true });
    assert.equal(parsed.sidebarViewActive, false);
    assert.equal(autoSelectAction(ready(parsed), { select: async () => {}, isActive: () => false, subscribe: () => () => {} }, false), null);
  });
});
