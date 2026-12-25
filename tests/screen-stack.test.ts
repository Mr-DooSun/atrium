// Covered plugin screens: Paseo mounts a new screen on every open and keeps the old ones running,
// so client/screen-stack.tsx takes down the covered ones without losing what the user left there.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createReact, findAll, loadClient, plain } from "./helpers/client-sandbox.ts";
import { pluginRoot } from "./helpers/plugin-root.ts";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

/** The module on a small React of its own whose stores and layout effects work. */
function load(os = "web") {
  const { react, mount } = createReact({ runEffects: true });
  const full = {
    ...react,
    useLayoutEffect: react.useEffect,
    useSyncExternalStore<T>(subscribe: (listener: () => void) => () => void, read: () => T): T {
      const [, draw] = react.useState(0);
      react.useEffect(() => subscribe(() => draw(n => n + 1)), []);
      return read();
    },
  };
  const module = loadClient<Any>("client/screen-stack.tsx",
    ["createScreenStack", "stackedScreen", "useScreenState", "useHoldScreen", "useScreenScroll", "PlaceContext"],
    { react: full, modules: { "react-native": { Platform: { OS: os }, View: "View" } } });
  return { ...module, mount };
}
const Content = () => null;
/** Opens a screen on `stack`; `live` is whether its content is there. */
function open(stack: Any, os?: string) {
  const m = load(os);
  const view = m.mount(m.stackedScreen(Content, stack), {});
  const provider = () => findAll(view.tree(), el => (el.type as Any) === m.PlaceContext.Provider)[0];
  return { live: () => !!provider(), place: provider().props.value, frame: () => view.tree().props, close: () => view.unmount() };
}
const layout = (width: number, height: number) => ({ nativeEvent: { layout: { width, height } } });

for (const [os, limit] of [["web", 1], ["ios", 2]] as const) {
  test(`fifty openings keep the content of the top ${limit} on ${os}`, () => {
    const stack = load(os).createScreenStack();
    const covered = Array.from({ length: 45 }, () => { const id = stack.next(); stack.add(id); return id; });
    const screens = Array.from({ length: 5 }, () => open(stack, os));
    const top = () => screens.map((_, i) => i >= screens.length - limit);
    assert.deepEqual(covered.filter(stack.isLive), []);
    assert.deepEqual(screens.map(screen => screen.live()), top());
    assert.equal(stack.size(), 50);
    screens.pop()!.close();
    assert.deepEqual(screens.map(screen => screen.live()), top(), "the next one is back");
    for (const screen of screens) screen.close();
    assert.equal(stack.size(), 45, "a closed screen leaves nothing behind");
  });
}

test("the top screen has its content whatever order screens register in", () => {
  const stack = load().createScreenStack();
  const ids = [stack.next(), stack.next(), stack.next(), stack.next()];
  for (const id of ids) assert.equal(stack.isLive(id), true, "a screen not registered yet is never blank");
  const remove = new Map([3, 0, 2, 1].map(i => [i, stack.add(ids[i])]));
  assert.deepEqual(ids.map(stack.isLive), [false, false, false, true]);
  // A lower screen mounted again (StrictMode, an error above it) does not cover the top.
  remove.get(0)!(); remove.set(0, stack.add(ids[0]));
  assert.deepEqual(ids.map(stack.isLive), [false, false, false, true]);
  // Replaced on top: the old one goes, the new one is newer.
  remove.get(3)!(); const next = stack.next(); stack.add(next);
  assert.equal(stack.isLive(next), true);
});

test("on the web the size decides: even the top screen goes when something else covers it", () => {
  const stack = load().createScreenStack();
  const [low, top] = [open(stack), open(stack)];
  top.frame().onLayout(layout(0, 0));
  assert.equal(top.live(), true, "not laid out yet is not covered");
  top.frame().onLayout(layout(800, 600));
  assert.deepEqual([low.live(), top.live()], [false, true]);
  top.frame().onLayout(layout(800, 0));
  assert.equal(top.live(), true, "a window too low for it is not covered");
  top.frame().onLayout(layout(0, 0));
  assert.deepEqual([low.live(), top.live()], [false, false], "one of Paseo's own screens is on top");
  low.frame().onLayout(layout(800, 600));
  assert.deepEqual([low.live(), top.live()], [true, false]);
  low.frame().onLayout(layout(0, 0)); top.frame().onLayout(layout(800, 600));
  assert.deepEqual([low.live(), top.live()], [false, true]);
});

test("on a phone a size says nothing, and touching an empty screen brings it back", () => {
  const stack = load("ios").createScreenStack();
  const [low] = [open(stack, "ios"), open(stack, "ios"), open(stack, "ios")];
  low.frame().onLayout(layout(400, 800));
  assert.equal(low.live(), false);
  low.frame().onTouchStart();
  assert.equal(low.live(), true);
  assert.equal(low.frame().onTouchStart, undefined);
  open(stack, "ios");
  assert.equal(low.live(), false, "covered again by the next screen");
});

test("a held screen keeps its content until the hold ends", () => {
  const stack = load().createScreenStack();
  const low = open(stack);
  const m = load();
  m.PlaceContext._currentValue = low.place;
  const input = m.mount(({ text }: { text: string }) => { m.useHoldScreen(text !== ""); return null; }, { text: "" });
  input.update({ text: "half a message" });
  open(stack); open(stack);
  assert.equal(low.live(), true);
  input.update({ text: "" });
  assert.equal(low.live(), false, "taken down once the message is sent");
  input.update({ text: "again" });
  input.unmount();
  assert.equal(low.live(), false, "a closed field holds nothing");
});

test("choices return with the content, and go with it in every other case", () => {
  const stack = load().createScreenStack();
  const low = open(stack);
  const mount = () => {
    const m = load();
    m.PlaceContext._currentValue = low.place;
    let set: Any;
    const view = m.mount(() => { const [value, change] = m.useScreenState("query", "none"); set = change; return value; }, {});
    return { value: () => view.tree(), set: (value: string) => set(value), unmount: () => view.unmount() };
  };
  const closed = mount();
  closed.set("typed"); closed.unmount();
  assert.equal(mount().value(), "none", "closing a part of a live screen forgets it, like useState");
  const covered = mount();
  covered.set("typed");
  const top = open(stack);
  assert.equal(low.live(), false);
  covered.unmount();
  top.close();
  assert.equal(low.live(), true);
  assert.equal(mount().value(), "typed");
  assert.equal(open(stack).place.kept.size, 0, "each screen keeps its own");
});

test("outside a stacked screen the hooks are plain state", () => {
  const m = load();
  const view = m.mount(() => { m.useHoldScreen(true); return m.useScreenState("a", () => 1)[0]; }, {});
  assert.equal(view.tree(), 1);
  view.unmount();
});

test("scroll is put back while the content grows, and never against the user", (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const stack = load().createScreenStack();
  const low = open(stack);
  const mount = (moves: number[]) => {
    const m = load();
    m.PlaceContext._currentValue = low.place;
    const view = m.mount(() => m.useScreenScroll("scroll", (y: number) => moves.push(y)), {});
    const scroll = (y: number) => view.tree().onScroll({ nativeEvent: { contentOffset: { y } } });
    return { size: (height: number) => view.tree().onContentSizeChange(0, height), scroll, unmount: () => view.unmount() };
  };
  /** Covers the screen, and brings it back with a new content. */
  const again = (before: { unmount(): void }, moves: number[]) => { const top = open(stack); before.unmount(); top.close(); return mount(moves); };
  const first: number[] = [];
  const before = mount(first);
  before.size(2000); before.scroll(640);
  assert.deepEqual(first, [], "nothing to put back on a new screen");
  const moves: number[] = [];
  const list = again(before, moves);
  list.size(0);
  assert.deepEqual(moves, [], "no content yet");
  // A list grows a few rows at a time; slow steps are still one restoration.
  for (const height of [300, 500, 900]) { list.size(height); list.scroll(Math.min(640, height - 200)); context.mock.timers.tick(700); }
  assert.deepEqual(plain(moves), [640, 640, 640]);
  context.mock.timers.tick(400);
  list.size(2000);
  assert.equal(moves.length, 3, "once it is quiet, new content no longer moves it");
  // The user scrolls up with the wheel while it is being put back.
  const other: number[] = [];
  const wheel = again(list, other);
  wheel.size(400); wheel.scroll(200); wheel.scroll(150); wheel.size(2000);
  assert.deepEqual(plain(other), [640]);
  const kept: number[] = [];
  again(wheel, kept).size(2000);
  assert.deepEqual(plain(kept), [150], "and where the user went is what is kept");
});

// What a screen loses when its content is taken down. A new text field, or a new screen, fails
// here until its author decides: hold the screen while there is something typed (useHoldScreen),
// or note below why nothing is lost.
const INPUTS: Record<string, [count: number, why: string]> = {
  "client/panes/groups-menu.tsx": [1, "held while the dialog is open"],
  "client/panes/pane.tsx": [1, "message: held while there is text or it is being sent"],
  "client/panes/permission-card.tsx": [1, "answer: held once an option is picked or text typed"],
  "client/team/controls.tsx": [1, "Field itself: its users are counted by their own <Field"],
  "client/team/directory.tsx": [3, "search: kept (useScreenState); host and project search: held while their dialog is open"],
  "client/team/management-panel.tsx": [1, "message to a session: held while there is text, or while its sheet is open"],
  "client/team/planner-questions.tsx": [1, "answers: kept for the app's life in `typed`"],
  "client/team/proposal-overview.tsx": [5, "team form: TeamEditor holds while it differs from the saved team (dirty)"],
  "client/team/refinement.tsx": [1, "request to the planner: TeamEditor holds while it is open or has text"],
  "client/team/screen.tsx": [7, "goal, name, attached conversation, images: held while dirty (TeamEditor)"],
};
test("every text field under a stacked screen is held, kept or has nothing to lose", () => {
  const found: Record<string, number> = {};
  for (const dir of ["client/team", "client/panes"]) for (const name of readdirSync(join(pluginRoot, dir))) {
    if (!name.endsWith(".tsx")) continue;
    const count = readFileSync(join(pluginRoot, dir, name), "utf8").match(/<(?:TextInput|Field)\b/g)?.length ?? 0;
    if (count) found[`${dir}/${name}`] = count;
  }
  assert.deepEqual(found, Object.fromEntries(Object.entries(INPUTS).map(([file, [count]]) => [file, count])));
  const source = (file: string) => readFileSync(join(pluginRoot, file), "utf8");
  assert.match(source("client/panes/pane.tsx"), /useHoldScreen\(text !== "" \|\| sending\)/);
  assert.match(source("client/panes/permission-card.tsx"), /useHoldScreen\(picks\.length > 0 \|\| typed\.length > 0\)/);
  assert.match(source("client/panes/groups-menu.tsx"), /useHoldScreen\(open\)/);
  assert.match(source("client/team/directory.tsx"), /useHoldScreen\(busy \|\| creating \|\| picker !== null \|\| confirmation !== null \|\| temp\.active\)/);
  assert.match(source("client/team/management-panel.tsx"), /useHoldScreen\(message !== ""\)/);
  assert.match(source("client/team/screen.tsx"), /useHoldScreen\(dirty \|\| busy \|\| requestingProposal \|\| refinementOpen \|\| message !== "" \|\| confirm !== null\)/);
});
// Paseo gives a covered web screen no size. The panes were drawn only while there was one, so a
// half-typed message in them was gone after a look at another screen.
test("panes stay while their screen is covered, with what is typed in them", () => {
  const { react, mount } = createReact();
  const pane = { key: "h:a", hostId: "h", id: "a" };
  const tile = { tiles: "h:a" };
  const rect = { x: 0, y: 0, width: 400, height: 300 };
  const { TileArea } = loadClient<Any>("client/panes/tile-area.tsx", ["TileArea"], { react, modules: {
    "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string) => key }) },
    "./store": { useTiles: () => tile, setTiles() {} },
    "./tiles": new Proxy({}, { get: (_t, key) => key === "layoutTiles" ? () => ({ rects: new Map([[pane.key, rect]]), dividers: [] }) : () => tile }),
  } });
  const view = mount(TileArea, { panes: [pane], parentOf: () => null, linkOf: new Map(), refFor: () => pane, p: {}, permissionRequests: new Map(), fresh: new Set(), gap: 8, pad: 8 } as Any);
  const panes = () => findAll(view.tree(), el => (el.props as Any).agent === pane).length;
  const size = (width: number, height: number) => view.tree().props.onLayout(layout(width, height));
  assert.equal(panes(), 0, "not before there is room for them");
  size(800, 600);
  assert.equal(panes(), 1);
  size(0, 0);
  assert.equal(panes(), 1);
});
test("every screen is registered through stackedScreen", () => {
  for (const file of ["client/team/index.tsx", "client/panes/index.tsx"]) {
    const text = readFileSync(join(pluginRoot, file), "utf8");
    assert.equal(text.match(/addScreen\(/g)?.length, text.match(/addScreen\(\{[^\n]*Component: stackedScreen\(/g)?.length, file);
  }
});
