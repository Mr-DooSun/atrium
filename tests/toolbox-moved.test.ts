// The one-time "moved to Atrium Toolbox" notice: its text, its dismiss button, and the device setting
// that keeps it closed without losing the other sidebar setting.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { sidebarSettings } from "../shared/sidebar/settings.ts";
import { sidebarText } from "../client/sidebar-strings.ts";
import { createReact, findAll, loadClient, textOf } from "./helpers/client-sandbox.ts";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const p = { foreground: "fg", muted: "muted", guide: "guide", hover: "hover", pressed: "pressed" };

describe("toolbox moved notice", () => {
  test("is one line until opened, then shows the body; the close button dismisses it", () => {
    let dismissed = 0;
    const { react, mount } = createReact();
    const { ToolboxMovedNotice } = loadClient<Any>("client/toolbox-moved.tsx", [], {
      react,
      modules: { "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string) => key }) } },
    });
    const h = mount(ToolboxMovedNotice, { p, onDismiss: () => dismissed++ });
    assert.match(textOf(h.tree()), /toolboxMovedTitle/);
    assert.doesNotMatch(textOf(h.tree()), /toolboxMovedBody/);
    const button = (label: string) => findAll(h.tree(), (el) => el.props.accessibilityRole === "button" && el.props.accessibilityLabel === label)[0];
    assert.equal(button("toolboxMovedTitle").props.accessibilityState.expanded, false);
    button("toolboxMovedTitle").props.onPress();
    assert.match(textOf(h.tree()), /toolboxMovedBody/);
    assert.equal(button("toolboxMovedTitle").props.accessibilityState.expanded, true);
    button("toolboxMovedDismiss").props.onPress();
    assert.equal(dismissed, 1);
  });

  test("the English text names the plugin and what moved", () => {
    const en = sidebarText.resources.en;
    assert.match(en.toolboxMovedTitle, /Atrium Toolbox/);
    for (const part of ["/mcp", "/plugins", "usage limits", "Atrium Toolbox"]) assert.ok(en.toolboxMovedBody.includes(part), part);
  });

  test("every language keeps the plugin's name and the slash commands untranslated", () => {
    for (const [lang, table] of Object.entries(sidebarText.resources) as [string, Record<string, string>][]) {
      assert.match(table.toolboxMovedTitle, /Atrium Toolbox/, lang);
      for (const part of ["/mcp", "/plugins", "Atrium Toolbox"]) assert.ok(table.toolboxMovedBody.includes(part), `${lang}: ${part}`);
    }
  });
});

describe("the dismissal setting", () => {
  test("defaults to not dismissed, also for a document saved before the field existed", () => {
    assert.equal(sidebarSettings.schema.parse({}).toolboxMovedDismissed, false);
    const legacy = sidebarSettings.schema.parse({ collapseParentsByDefault: true });
    assert.equal(legacy.collapseParentsByDefault, true);
    assert.equal(legacy.toolboxMovedDismissed, false);
  });

  test("the sidebar saves the whole document, so dismissing keeps Start parent rows collapsed and the other way round", () => {
    const source = readFileSync(join(import.meta.dirname, "..", "client/nested-sidebar.tsx"), "utf8");
    const saves = [...source.matchAll(/sidebarPrefs\.save\(\{([^}]*)\}/g)].map((m) => m[1]);
    assert.equal(saves.length, 2, "one save for each setting");
    for (const body of saves) assert.match(body, /^\s*\.\.\.sidebarPrefs\.values,/, body);
    assert.match(source, /!sidebarPrefs\.values\.toolboxMovedDismissed \? \(\s*<ToolboxMovedNotice/);
  });
});

describe("touch targets (standards §8.3)", () => {
  test("on touch layouts both buttons are at least 44pt; the desktop look is unchanged", () => {
    const size = (touch: boolean) => {
      const { react, mount } = createReact();
      const { ToolboxMovedNotice } = loadClient<Any>("client/toolbox-moved.tsx", [], {
        react,
        modules: { "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string) => key }) } },
      });
      const tree = mount(ToolboxMovedNotice, { p, onDismiss() {}, touch }).tree();
      return findAll(tree, (el) => el.props.accessibilityRole === "button").map((el) => {
        const style = el.props.style({ pressed: false });
        return { label: el.props.accessibilityLabel, width: style.width, height: style.height ?? style.minHeight, hitSlop: el.props.hitSlop };
      });
    };
    const touch = size(true);
    assert.ok(touch.every((b) => b.height >= 44), JSON.stringify(touch));
    assert.equal(touch.find((b) => b.label === "toolboxMovedDismiss")!.width, 44);
    const desk = size(false);
    assert.equal(desk.find((b) => b.label === "toolboxMovedDismiss")!.width, 20);
    assert.equal(desk.find((b) => b.label === "toolboxMovedDismiss")!.hitSlop, 6);
  });
});
