import assert from "node:assert/strict";
import { test } from "node:test";
import { sidebarSettings } from "../shared/sidebar/settings.ts";
import { sidebarFeatures, type SidebarFeature } from "../shared/sidebar/settings-logic.ts";
import { createReact, findAll, loadClient, typeName } from "./helpers/client-sandbox.ts";
import { message } from "./helpers/contributions.ts";

const toggles: readonly SidebarFeature[] = ["showSubagents", "showWorktreeBadges", "showPanes"];
const allOn = { showSubagents: true, showWorktreeBadges: true, showPanes: true };

test("empty and legacy version 1 settings enable all current features", () => {
  assert.deepEqual(sidebarFeatures({ status: "ready", values: {} }), allOn);
  assert.deepEqual(sidebarSettings.schema.parse({}), { collapseParentsByDefault: false, sidebarViewChosen: false, sidebarViewActive: false, ...allOn });
  // Version 1 settings may still carry retired flags.
  assert.deepEqual(sidebarSettings.schema.parse({ toolboxMovedDismissed: true, showRecentlyArchived: false, collapseParentsByDefault: true }), {
    collapseParentsByDefault: true, sidebarViewChosen: false, sidebarViewActive: false, ...allOn,
  });
});

test("each switch controls only its feature and saves the rest of the device settings", () => {
  let values = sidebarSettings.schema.parse({ collapseParentsByDefault: true, toolboxMovedDismissed: true });
  const original = values;
  let revision = 0;
  const { react, mount } = createReact();
  const { SidebarSettings } = loadClient("client/sidebar-settings.tsx", [], {
    react,
    modules: {
      "@getpaseo/plugin/client": {
        useSettings: () => ({
          status: "ready", values, revision: String(revision), saving: false,
          save(next: typeof values, expectedRevision: string) {
            assert.equal(expectedRevision, String(revision++));
            values = sidebarSettings.schema.parse(next);
          },
        }),
        useTranslation: () => ({ t: message.message }),
      },
      "../shared/sidebar/settings": { sidebarSettings },
      "../shared/sidebar/settings-logic": { sidebarFeatures },
    },
  });
  const screen = mount(SidebarSettings, {});
  const switches = () => findAll(screen.tree(), (el) => typeName(el) === "SettingsSwitch");
  assert.deepEqual(switches().map((el) => el.props.label), [...toggles, "collapseParentsByDefault"]);
  for (const key of toggles) {
    const toggle = () => switches().find((el) => el.props.label === key)!.props;
    assert.equal(toggle().value, true);
    toggle().onValueChange(false);
    screen.update({});
    assert.equal(toggle().value, false);
    assert.deepEqual(sidebarFeatures({ status: "ready", values }), { ...allOn, [key]: false });
    assert.deepEqual(values, { ...original, [key]: false });
    toggle().onValueChange(true);
    screen.update({});
    assert.equal(toggle().value, true);
    assert.deepEqual(values, original);
  }
  const collapse = () => switches().find((el) => el.props.label === "collapseParentsByDefault")!.props;
  assert.equal(collapse().value, true);
  collapse().onValueChange(false);
  screen.update({});
  assert.equal(collapse().value, false);
  assert.deepEqual(values, { ...original, collapseParentsByDefault: false });
});

test("loading and unreadable settings keep all current features on while showing any error once", () => {
  let status: "loading" | "error" | "invalid" | "ready" = "loading";
  const { react, mount } = createReact();
  const { SidebarSettings } = loadClient("client/sidebar-settings.tsx", [], {
    react,
    modules: {
      "@getpaseo/plugin/client": {
        useSettings: () => ({
          status,
          values: sidebarSettings.schema.parse(status === "ready" ? {} : Object.fromEntries(toggles.map((key) => [key, false]))),
          error: "Settings could not be read",
          saveError: status === "ready" ? "Settings could not be saved" : null,
        }),
        useTranslation: () => ({ t: message.message }),
      },
      "../shared/sidebar/settings-logic": { sidebarFeatures },
    },
  });
  const screen = mount(SidebarSettings, {});
  for (const next of ["loading", "error", "invalid", "ready"] as const) {
    status = next;
    screen.update({});
    const switches = findAll(screen.tree(), (el) => typeName(el) === "SettingsSwitch");
    assert.deepEqual(switches.map((el) => el.props.value), [...toggles.map(() => true), false]);
    assert.ok(switches.every((el) => el.props.error === undefined));
    const alerts = findAll(screen.tree(), (el) => el.props.accessibilityRole === "alert");
    assert.equal(alerts.length, next === "loading" ? 0 : 1);
    if (next !== "loading") {
      assert.equal(alerts[0].props.children.props.label, next === "ready" ? "Settings could not be saved" : "Settings could not be read");
    }
  }
});

test("the Panes button disappears and returns with its existing pane count", () => {
  const panes = Object.freeze([{ key: "review-session" }]);
  let showPanes: boolean | undefined;
  const { PanesSidebarItem } = loadClient("client/panes/index.tsx", ["PanesSidebarItem"], {
    modules: {
      "@getpaseo/plugin/client": {
        useSettings: () => ({ status: "ready", values: { showPanes } }),
        useTranslation: () => ({ t: () => "Panes" }),
      },
      "../../shared/sidebar/settings-logic": { sidebarFeatures },
      "./store": { usePanes: () => panes },
    },
  });
  const props = { currentScreen: null, openScreen() {} };
  assert.equal(PanesSidebarItem(props).props.label, "Panes · 1");
  showPanes = false;
  assert.equal(PanesSidebarItem(props), null);
  showPanes = true;
  assert.equal(PanesSidebarItem(props).props.label, "Panes · 1");
});
