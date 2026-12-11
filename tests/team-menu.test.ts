// The team ⋯ menu itself (docs/design/ui-ux-standards.md §3, §8.3): it opens from its labelled
// button, lists entries by accessible name, keeps dangerous entries last, honours disabled entries,
// closes after a choice, and gives touch layouts 44pt rows.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createReact, findAll, loadClient } from "./helpers/client-sandbox.ts";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const p = { foreground: "fg", muted: "muted", danger: "red", guide: "guide", hover: "hover", pressed: "pressed", running: "blue" };

function render(platform: "web" | "ios", width: number, hostCompact = false) {
  const { react, mount } = createReact();
  const reactNative = new Proxy({} as Record<string, unknown>, {
    get: (_t, key) => key === "__esModule" ? true : key === "Platform" ? { OS: platform } : key === "useWindowDimensions" ? () => ({ width, height: 900 }) : String(key),
  });
  const { ActionMenu, TeamCompactContext } = loadClient<Any>("client/team/menu.tsx", [], {
    react,
    modules: {
      "react-native": reactNative,
      "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string) => key }) },
      "../project-add-position": { projectAddPosition: () => ({ left: 0, top: 0, width: 232 }) },
    },
  });
  // What a team screen's root provides from the host's layout.compact.
  TeamCompactContext._currentValue = hostCompact;
  const calls: string[] = [];
  const items = [
    { label: "Delete record", icon: "Trash2", danger: true, onPress: () => calls.push("delete") },
    { label: "Clone team", icon: "Copy", onPress: () => calls.push("clone") },
    false,
    { label: "Inspect worktrees", icon: "SearchCheck", disabled: true, onPress: () => calls.push("inspect") },
  ];
  const view = mount(ActionMenu, { items, p, label: "More actions · Alpha" });
  const byLabel = (label: string) => findAll(view.tree(), el => el.props.accessibilityLabel === label)[0];
  const entries = () => findAll(view.tree(), el => el.props.accessibilityRole === "menuitem");
  return { view, byLabel, entries, calls };
}

test("the button opens the menu; entries are found by name, dangerous last, disabled respected", () => {
  const h = render("web", 1440);
  const trigger = h.byLabel("More actions · Alpha");
  assert.equal(trigger.props.accessibilityRole, "button");
  assert.equal(trigger.props.accessibilityState.expanded, false);
  assert.equal(h.entries().length, 0);
  trigger.props.onPress();
  assert.equal(h.byLabel("More actions · Alpha").props.accessibilityState.expanded, true);
  assert.equal(h.entries().map(el => el.props.accessibilityLabel).join(" | "), "Clone team | Inspect worktrees | Delete record");
  const inspect = h.byLabel("Inspect worktrees");
  assert.equal(inspect.props.accessibilityState.disabled, true);
  assert.equal(inspect.props.disabled, true);
  h.byLabel("Clone team").props.onPress();
  assert.deepEqual(h.calls, ["clone"]);
  // A choice closes the menu.
  assert.equal(h.entries().length, 0);
  h.byLabel("More actions · Alpha").props.onPress();
  h.byLabel("Delete record").props.onPress();
  assert.deepEqual(h.calls, ["clone", "delete"]);
});

test("menu rows are 44pt on touch layouts and compact on a wide web window; the trigger is always 44", () => {
  const height = (platform: "web" | "ios", width: number, hostCompact = false) => {
    const h = render(platform, width, hostCompact);
    assert.equal(h.byLabel("More actions · Alpha").props.style({ pressed: false }).height, 44);
    h.byLabel("More actions · Alpha").props.onPress();
    return h.byLabel("Clone team").props.style({ pressed: false }).minHeight;
  };
  assert.equal(height("web", 1440), 36);
  assert.equal(height("web", 390), 44);
  assert.equal(height("ios", 1024), 44);
  // A wide web window that the host lays out compact (standards §8.1) is touch too.
  assert.equal(height("web", 1024, true), 44);
});

test("a menu with nothing to offer draws no button", () => {
  const { react, mount } = createReact();
  const { ActionMenu } = loadClient<Any>("client/team/menu.tsx", [], {
    react, modules: {
      "react-native": new Proxy({} as Record<string, unknown>, { get: (_t, key) => key === "__esModule" ? true : key === "Platform" ? { OS: "web" } : key === "useWindowDimensions" ? () => ({ width: 1440, height: 900 }) : String(key) }),
      "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string) => key }) },
    },
  });
  assert.equal(mount(ActionMenu, { items: [false, null], p }).tree(), null);
});
