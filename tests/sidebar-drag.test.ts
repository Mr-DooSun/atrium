import assert from "node:assert/strict";
import { test } from "node:test";
import * as projectGroups from "../shared/project-groups";
import * as projectOrder from "../shared/project-order";
import * as sessionGroups from "../shared/session-groups";
import * as sidebarSettingsLogic from "../shared/sidebar/settings-logic";
import * as sidebarTree from "../shared/tree";
import * as teamView from "../shared/team/view";
import * as sidebarCollapse from "../client/collapse-logic";
import * as sidebarDrag from "../client/sidebar-drag";
import * as sidebarSubagents from "../client/subagent-rows-logic";
import * as sidebarVisibility from "../client/sidebar-visibility";
import * as teamSidebarLogic from "../client/team/sidebar-logic";
import { createReact, findAll, loadClient, plain, stubModule, typeName } from "./helpers/client-sandbox";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const { createDragStore, projectOrderKey } = { ...sidebarDrag, ...projectOrder };

/** Repeatable random numbers, so a failure names the seed that shows it. */
function random(seed: number) {
  let state = seed * 7919 + 13;
  const next = () => (state = (state * 48271) % 2147483647) / 2147483647;
  next(); next();
  return { next, int: (max: number) => Math.floor(next() * max), pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]! };
}

test("the drag store tells its listeners only what changed, and only while they listen", () => {
  const store = createDragStore(), other = createDragStore();
  let told = 0;
  const stop = store.subscribe(() => told++);
  const drag = { group: "g", key: "a", dy: 3 }, mark = { group: "g", key: "b", edge: "top" as const };
  store.set({ drag, mark });
  store.set({ drag: { ...drag }, mark: { ...mark } });
  assert.equal(told, 1, "the same drag again is no news");
  assert.equal(store.read().drag, drag, "and keeps the object rows compare");
  store.set({ drag: { ...drag, dy: 4 } });
  store.set({ mark: { ...mark, edge: "bottom" } });
  store.set({ drag: { ...drag, dy: 4, intoGroup: "x" } });
  store.set({ pane: { group: "g", key: "a" } });
  store.set({ drag: null, mark: null, pane: null });
  store.set({ drag: null, mark: null, pane: null });
  assert.equal(told, 6);
  assert.deepEqual(other.read(), { drag: null, mark: null, pane: null }, "another sidebar has its own");
  stop();
  store.set({ drag });
  assert.equal(told, 6);
});

const HEADER = 40;
/** The real sidebar, its rows stood in for by boxes on a page: 600 high, the list from 100 to 500. */
function sidebar() {
  const { react, mount } = createReact({ runEffects: true });
  const ref = (hostId: string, id: string) => ({ hostId, id, key: `${hostId}:${id}` });
  const project = (hostId: string, id: string) => ({ ...ref(hostId, id), rootPath: "/" + id, displayName: id });
  const projects = [...[0, 1, 2, 3, 4, 5].map(i => project("a", "p" + i)), ...[0, 1, 2, 3].map(i => project("b", "q" + i))];
  const workspace = (at: ReturnType<typeof project>, id: string) => ({ ref: ref(at.hostId, id), project: at, directory: at.rootPath, projectRootPath: at.rootPath });
  const workspaces = [...projects.map(p => workspace(p, "only-" + p.id)), ...[0, 1, 2, 3, 4].map(i => workspace(projects[0]!, "w" + i)),
    ...[0, 1, 2].flatMap(i => [workspace(projects[1]!, "g" + i), workspace(projects[7]!, "g" + i)])];
  const query = (rows: Any[], opts: Any = {}) => {
    const visible = opts.where ? rows.filter(opts.where) : rows, groups = new Map<string, Any[]>();
    if (!opts.groupBy) return visible.map(row => row.ref ?? row);
    for (const row of visible) groups.set(opts.groupBy(row), [...(groups.get(opts.groupBy(row)) ?? []), row.ref ?? row]);
    return [...groups].map(([key, items]) => ({ key, items }));
  };
  const saves: Any[] = [];
  const order = {
    saved: projects.map(p => projectOrderKey(p.hostId, p.rootPath)), nodes: {}, projectNames: {}, hidden: [],
    groups: [{ id: "s", name: "Picked", members: ["a:g0", "b:g0", "a:g1", "b:g1", "a:g2", "b:g2"] }],
    projectGroups: [{ id: "ga", name: "A", hostId: "a", members: ["/p4", "/p5"] }, { id: "gb", name: "B", hostId: "b", members: ["/q2", "/q3"] }],
    save: (next: Any) => saves.push(["projects", next]), saveNodes: (group: string, next: Any) => saves.push([group, next]),
    saveGroups: (next: Any) => saves.push(["groups", next]), saveProjectGroups: (change: Any) => saves.push(["folders", change(order.projectGroups)]),
  };
  let gesture: Any;
  const timers = new Map<number, () => void>();
  let timerId = 0;
  const panes = { began: 0, ended: [] as Any[], zones: false };
  const hosts = ["a", "b"].map(serverId => ({ serverId, label: serverId, status: "online" }));
  const { NestedSidebar } = loadClient("client/nested-sidebar.tsx", [], {
    react,
    globals: { setInterval: (tick: () => void) => { timers.set(++timerId, tick); return timerId; }, clearInterval: (id: number) => timers.delete(id) },
    modules: {
      "react-native": { ...Object.fromEntries(["View", "ScrollView", "Text", "Pressable"].map(name => [name, name])), PanResponder: { create: (config: Any) => { gesture ??= config; return { panHandlers: {} }; } } },
      "@getpaseo/plugin/client": stubModule({
        useHosts: () => hosts, useProjects: (opts: Any) => query(projects, opts), useWorkspaces: (opts: Any) => query(workspaces, opts), useAgents: () => [],
        useSettings: () => ({ status: "ready", values: { showPanes: true } }), useTranslation: () => ({ t: (key: string) => key }), useToast: () => ({ show() {}, error() {} }),
      }),
      "./collapsed-store": stubModule({ useCollapsed: () => [new Set(), () => {}], useExpanded: () => new Set() }),
      "./own-host": { useOwnHost: () => "a" },
      "./archiving-store": { useArchiving: () => new Set(), isArchiving: () => false },
      "./sidebar-directory": { useSidebarDirectory: () => ({ hasAgent: () => true, hasWorkspace: () => true }) },
      "./team/host-routes": stubModule({ useTeamHosts: () => [] }),
      "./look": stubModule({ palette: () => ({}) }),
      "./worktrees": { useWorktrees: () => new Map() },
      "./subagent-feed": { useSubagentMap: () => ({ map: new Map() }) },
      "./team/directory-subagents": { useRemoteSubagents: () => () => new Map() },
      "./project-order": stubModule({ useProjectOrder: () => order, ...paneRules }),
      "./panes/drop-bus": stubModule({ hasDropZones: () => panes.zones, beginSessionDrag: () => { panes.began++; }, endSessionDrag: async (x: Any, y: Any) => { panes.ended.push([x, y]); return true; } }),
      "./sidebar-drag": sidebarDrag,
      "../shared/tree": sidebarTree, "../shared/project-order": projectOrder, "../shared/project-groups": projectGroups, "../shared/session-groups": sessionGroups,
      "../shared/team/view": teamView, "../shared/sidebar/settings-logic": sidebarSettingsLogic, "./team/sidebar-logic": teamSidebarLogic,
      "./sidebar-visibility": sidebarVisibility, "./collapse-logic": sidebarCollapse, "./subagent-rows-logic": sidebarSubagents,
    },
  });
  const view = mount(NestedSidebar, { active: {}, theme: { colors: {} }, layout: { compact: false }, navigation: {} });
  const list = findAll(view.tree(), el => typeName(el) === "ScrollView")[0]!.props;
  const frame = findAll(view.tree(), el => el.props.children?.type === "ScrollView")[0]!.props;
  let scroll = 0;
  const box = (y: number, height: number, moves = true) => ({ measureInWindow: (answer: Any) => answer(0, y - (moves ? scroll : 0), 300, height) });
  list.ref.current = { scrollTo: ({ y }: { y: number }) => { scroll = y; } };
  frame.ref.current = box(100, 400, false);
  list.onContentSizeChange(300, 1600);
  const ctx = () => findAll(view.tree(), el => typeName(el) === "ProjectBlock")[0]!.props.ctx;
  const laid: { group: string; key: string }[] = [];
  const event = (x: number, y: number) => ({ nativeEvent: { pageX: x, pageY: y } });
  return {
    view, ctx, saves, timers, panes, order,
    scroll: () => scroll,
    setScroll(y: number) { scroll = y; list.onScroll({ nativeEvent: { contentOffset: { y } } }); },
    /** Lays these items out from the top of the page, each a header with its rows under it. */
    lay(group: string, items: readonly { key: string; y: number; height: number }[]) {
      for (const target of laid.splice(0)) for (const part of ["item", "head"]) ctx().register(target, part, null);
      this.add(group, items);
    },
    add(group: string, items: readonly { key: string; y: number; height: number }[]) {
      laid.push(...items.map(({ key }) => ({ group, key })));
      for (const { key, y, height } of items) { ctx().register({ group, key }, "item", box(y, height)); ctx().register({ group, key }, "head", box(y, HEADER)); }
    },
    press(target: Any, x: number, y: number) { gesture.onStartShouldSetPanResponderCapture(event(x, y)); ctx().pressed(target); },
    grab(x: number, y: number) { gesture.onPanResponderGrant(event(x, y)); },
    move(x: number, y: number) { gesture.onPanResponderMove(event(x, y)); },
    release() { gesture.onPanResponderRelease(); },
    cancel() { gesture.onPanResponderTerminate(); },
    tick() { for (const tick of [...timers.values()]) tick(); },
  };
}
const paneRules = (() => {
  const { isPaneDrag, outsideSidebar } = loadClient("client/project-order.tsx");
  return { isPaneDrag, outsideSidebar };
})();

const MEMBERS = "__projects__\u0000members:";
test("a drag lands where its line was, for every kind of item, however the list scrolled", () => {
  const seen = { saved: 0, stayed: 0, cancelled: 0, scrolled: 0, folders: 0 };
  const s = sidebar();
  for (let seed = 1; seed <= 400; seed++) {
    const r = random(seed), at = `seed ${seed}`;
    s.saves.length = 0;
    const a = s.ctx().projectsGroup("a:p0"), b = s.ctx().projectsGroup("b:q0");
    assert.notEqual(a, b, "each host's projects move apart");
    const folder = projectGroups.projectGroupKey;
    const kinds: [string, string[]][] = [
      [a, ["a:p0", "a:p1", "a:p2", "a:p3", folder("ga")]], [b, ["b:q0", "b:q1", folder("gb")]], [MEMBERS + "ga", ["a:p4", "a:p5"]],
      [s.ctx().rootGroup("a:p0"), ["a:only-p0", "a:w0", "a:w1", "a:w2", "a:w3", "a:w4"]], ["__session-group__\u0000s", ["a:g0", "b:g0", "a:g1", "b:g1", "a:g2", "b:g2"]],
    ];
    const [group, keys] = r.pick(kinds);
    s.setScroll(r.next() < 0.5 ? r.int(300) : 0);
    // Items of any length; a folded one is only its header.
    let y = 120;
    const items = keys.map(key => { const height = HEADER + (r.next() < 0.4 ? 0 : r.int(260)); const item = { key, y, height }; y += height; return item; });
    s.lay(group, items);
    const me = r.pick(items), start = me.y - s.scroll() + 10, from = s.scroll(), renders = s.view.renders();
    s.press({ group, key: me.key }, 20, start);
    let pointer = start + r.pick([-12, 12]);
    s.grab(20, pointer);
    for (let i = r.int(6); i >= 0; i--) {
      pointer = r.next() < 0.3 ? r.pick([90, 110, 480, 520]) : 100 + r.int(400);
      s.move(20, pointer);
      if (r.next() < 0.4) for (let t = r.int(15); t > 0; t--) s.tick();
    }
    assert.equal(s.view.renders(), renders, at + ": the sidebar itself does not redraw while an item moves");
    assert.equal(s.timers.size, 1, at);
    if (s.scroll() !== from) seen.scrolled++;
    const { drag, mark } = s.ctx().drags.read();
    // Where the header's middle is now, against the others' middles, worked out from the page alone.
    const dy = pointer - start + s.scroll() - from;
    assert.deepEqual(plain({ group: drag.group, key: drag.key, dy: drag.dy }), { group, key: me.key, dy }, at);
    const others = items.filter(item => item !== me), before = others.filter(item => item.y < me.y + dy);
    const expected = [...before, me, ...others.filter(item => !before.includes(item))].map(item => item.key);
    const stays = expected.join() === keys.join();
    // The order the line promises: just before the item it is on top of, or after the last one.
    const promised = others.map(item => item.key);
    if (drag.intoGroup) { seen.folders++; assert.equal(mark, null); s.cancel(); continue; }
    if (mark) promised.splice(mark.edge === "top" ? promised.indexOf(mark.key) : promised.length, 0, me.key);
    assert.deepEqual(mark ? promised : keys, stays ? keys : expected, at + ": the line");
    const cancel = r.next() < 0.15;
    if (cancel) s.cancel(); else s.release();
    assert.deepEqual(plain(s.ctx().drags.read()), { drag: null, mark: null, pane: null }, at);
    assert.equal(s.timers.size, 0, at + ": scrolling stops with the drag");
    if (cancel || stays) { cancel ? seen.cancelled++ : seen.stayed++; assert.deepEqual(s.saves, [], at); continue; }
    seen.saved++;
    assert.equal(s.saves.length, 1, at);
    const [what, saved] = plain(s.saves[0]);
    if (group === s.ctx().rootGroup("a:p0")) assert.deepEqual([what, saved], [group, expected], at);
    else if (what === "groups") assert.deepEqual(saved[0].members, expected, at);
    else {
      const roots = (key: string) => key === folder("ga") ? ["/p4", "/p5"] : key === folder("gb") ? ["/q2", "/q3"] : ["/" + key.slice(2)];
      const host = group === b ? "b" : "a", hostOf = (key: string) => JSON.parse(key)[0];
      const moved = expected.flatMap(roots), all = group.startsWith(MEMBERS) ? ["/p0", "/p1", "/p2", "/p3", ...moved] : moved;
      assert.deepEqual(saved.filter((key: string) => hostOf(key) === host), all.map(root => projectOrderKey(host, root)), at);
      assert.deepEqual(saved.filter((key: string) => hostOf(key) !== host), s.order.saved.filter(key => hostOf(key) !== host), at + ": the other host keeps its order");
    }
  }
  for (const [what, count] of Object.entries(seen)) assert.ok(what === "folders" || count > 20, `${what}: ${count}`);
});

test("a project dropped on a folder's header joins it, folded or not, but never another host's", () => {
  for (const [into, joins] of [["ga", true], ["gb", false]] as const) {
    const s = sidebar(), group = s.ctx().projectsGroup("a:p0"), key = projectGroups.projectGroupKey(into);
    s.lay(group, [{ key: "a:p0", y: 120, height: HEADER }, { key: "a:p1", y: 160, height: HEADER }]);
    // Folded: the header is all there is of it.
    s.add(s.ctx().projectsGroup(key), [{ key, y: 300, height: HEADER }]);
    s.press({ group, key: "a:p0" }, 20, 130);
    s.grab(20, 145);
    s.move(20, 320);
    const { drag, mark } = s.ctx().drags.read();
    assert.equal(drag.intoGroup, joins ? "ga" : undefined);
    if (joins) assert.equal(mark, null, "no line in the list while a folder takes it");
    s.release();
    const folders = plain(s.saves).filter(([what]: Any) => what === "folders");
    assert.deepEqual(folders.map(([, next]: Any) => next.find((g: Any) => g.id === "ga").members), joins ? [["/p4", "/p5", "/p0"]] : []);
    assert.equal(s.timers.size, 0);
  }
});

test("a drag that ends with the sidebar, or with its own session, leaves nothing running", () => {
  const left = sidebar(), root = left.ctx().rootGroup("a:p0"), rows = [{ key: "a:w0", y: 120, height: HEADER }, { key: "a:w1", y: 160, height: HEADER }];
  left.lay(root, rows);
  left.press({ group: root, key: "a:w0" }, 20, 130);
  left.grab(20, 150);
  assert.equal(left.timers.size, 1);
  left.view.unmount();
  assert.equal(left.timers.size, 0, "the sidebar went away mid-drag");

  const s = sidebar(), agent = { hostId: "a", id: "x", key: "a:x" };
  s.lay(root, rows);
  s.ctx().setPayload("a:w0", { kind: "atrium.session", agent });
  s.press({ group: root, key: "a:w0" }, 20, 130);
  s.grab(20, 145);
  s.move(400, 150);
  assert.deepEqual([s.panes.began, plain(s.ctx().drags.read())], [1, { drag: null, mark: null, pane: { group: root, key: "a:w0" } }]);
  // Archived elsewhere while it is pulled toward the panes.
  s.ctx().setPayload("a:w0", null);
  s.move(410, 150);
  assert.equal(s.ctx().drags.read().pane, null);
  assert.deepEqual(s.panes.ended, [[null, null]]);
  s.release();
  // The next drag is its own: it ends when it is let go.
  s.press({ group: root, key: "a:w1" }, 20, 170);
  s.grab(20, 155);
  s.move(20, 125);
  s.release();
  assert.deepEqual(plain(s.saves), [[root, ["a:w1", "a:w0"]]]);
  assert.equal(s.ctx().drags.read().drag, null);
  assert.equal(s.timers.size, 0);
});
