// Functions written in one component share one set of that render's variables. When React keeps two
// of them that were made in different renders, each holds the other's render, and that one an older
// one still, so old renders pile up without end. In the panes screen those two were "which session is
// this one's parent" (changes with the sessions) and "open this chat in Paseo" (changes with Paseo's
// navigation). Paseo keeps one navigation per host today; this holds if it ever makes a new one.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import * as layout from "../client/panes/layout.ts";
import * as tiles from "../client/panes/tiles.ts";
import { createReact, findAll, loadClient, stubModule, typeName } from "./helpers/client-sandbox.ts";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc") as () => void;

/** The test React, with useMemo and useCallback that keep their value while the inputs are the same. */
function rememberingReact() {
  const { react, mount } = createReact();
  const useMemo = <T,>(make: () => T, deps?: readonly unknown[]): T => {
    const slot = react.useRef<{ deps?: readonly unknown[]; value: T } | null>(null);
    const kept = slot.current;
    if (!kept || !deps || !kept.deps || deps.length !== kept.deps.length || deps.some((dep, i) => !Object.is(dep, kept.deps![i]))) slot.current = { deps, value: make() };
    return slot.current!.value;
  };
  return { react: { ...react, useMemo, useCallback: <T,>(fn: T, deps?: readonly unknown[]) => useMemo(() => fn, deps) }, mount };
}

function panesScreen() {
  const { react, mount } = rememberingReact();
  const ref = (id: string, hostId = "h") => ({ kind: "agent", hostId, id, key: `${hostId}:${id}` });
  const panes = [ref("a"), ref("b")], tree = tiles.parseTiles(JSON.stringify(["row", ["h:a", "h:b"], [0.5, 0.5]])), requests = new Map(), widths = new Map(), none: Any[] = [];
  const opened: Any[] = [];
  const state = {
    families: [{ key: "h:a", items: [ref("b")] }, { key: "", items: [ref("a")] }],
    props: { theme: { colors: {} }, host: { id: "h" }, params: {}, layout: { compact: false }, navigation: { supportsFocusHost: true, openAgent: (input: Any) => { opened.push(input); } } },
  };
  const { PanesScreen } = loadClient("client/panes/screen.tsx", [], { react, modules: {
    "@getpaseo/plugin/client": stubModule({ useTranslation: () => ({ t: (key: string) => key }), useAgents: () => state.families }),
    "@tanstack/react-query": { useQuery: () => ({ data: undefined }) },
    "./persistence": { usePanePersistence: () => ({ ready: true, failed: false }) },
    "./store": stubModule({ usePanes: () => panes, useFocusedKey: () => "h:a", useReturnHistory: () => none, useTiles: () => tree, usePaneWidths: () => widths }),
    "./layout": layout, "./tiles": tiles,
    "../pending-permissions": { usePermissionRequests: () => requests },
    "../look": stubModule({ palette: () => ({}) }),
    "../sidebar-directory": { useSidebarDirectory: () => ({ hasAgent: () => true }) },
  } }) as Any;
  const screen = mount(PanesScreen, state.props);
  const tileArea = () => findAll(screen.tree(), el => typeName(el) === "TileArea")[0]!.props;
  return { state, ref, opened, tileArea, render: () => screen.update(state.props) };
}

test("the panes screen lets go of old renders when the sessions and Paseo's navigation change in turn", async () => {
  const { state, tileArea, render } = panesScreen();
  const kept: WeakRef<object>[] = [];
  for (let step = 0; step < 40; step++) {
    if (step % 2) state.props = { ...state.props, navigation: { ...state.props.navigation } };
    else { state.families = [...state.families]; kept.push(new WeakRef(state.families)); }
    render();
  }
  assert.equal(tileArea().parentOf("h:b"), "h:a", "the sessions really are in use");
  // A WeakRef holds its object until the current job ends, and one collection now and then misses a
  // render that nothing holds any more.
  for (let i = 0; i < 5; i++) { await delay(10); gc(); }
  const alive = kept.flatMap((families, i) => families.deref() ? [i] : []);
  assert.deepEqual(alive, [kept.length - 1], `of ${kept.length} session lists, only the last is held`);
});

test("a pane opens its chat with Paseo's latest navigation, and asks to show another host only across hosts", () => {
  const { state, ref, opened, tileArea, render } = panesScreen();
  const first = tileArea().onOpen;
  render();
  assert.equal(tileArea().onOpen, first, "the same function while nothing changed, so panes are not drawn again");
  first(ref("a"));
  tileArea().onOpen(ref("x", "other"));
  assert.deepEqual(opened.map(input => ({ ...input })), [{ agentId: "a", serverId: "h" }, { agentId: "x", serverId: "other", focusHost: true }]);
  const later: Any[] = [];
  state.props = { ...state.props, navigation: { supportsFocusHost: false, openAgent: (input: Any) => { later.push(input); } } };
  render();
  tileArea().onOpen(ref("x", "other"));
  assert.deepEqual(later.map(input => ({ ...input })), [{ agentId: "x", serverId: "other" }]);
});
