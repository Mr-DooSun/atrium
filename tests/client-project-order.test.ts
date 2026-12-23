import "./helpers/isolated-home.ts";
import assert from "node:assert/strict";
import { beforeEach, describe, test } from "node:test";
import * as projectGroupsRpc from "../shared/project-groups.ts";
import * as orderRpc from "../shared/project-order.ts";
import * as settingsHosts from "../client/project-order-hosts.ts";
import { projectAddPosition } from "../client/project-add-position.ts";
import { createReact, loadClient, plain, findAll, textOf } from "./helpers/client-sandbox.ts";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const KEY = ["projectOrder", 2];
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const H1 = { hostId: "srv_a", projectId: "h1" };

describe("useProjectOrder: a failed save undoes only what it changed", () => {
  let cache: Any;
  let invalidated: unknown[];
  let toasts: string[];
  let sends: { rpc: string; input: Any; reject: (e?: Error) => void; resolve: () => void }[];
  let failNow: boolean;
  let feed: { input: Any; onEvent: (event: unknown) => void } | null;
  let query: Any;

  function hook() {
    const { react, mount } = createReact();
    const queryClient = {
      getQueryData: () => cache,
      setQueryData: (_key: unknown, value: Any) => { cache = typeof value === "function" ? value(cache) : value; },
      cancelQueries: async () => {},
      invalidateQueries: async (filter: { queryKey: unknown }) => { invalidated.push(filter.queryKey); },
    };
    const send = (rpc: string) => (input: Any) => new Promise<void>((resolve, reject) => {
      sends.push({ rpc, input, resolve: () => resolve(), reject: (e) => reject(e ?? new Error("down")) });
      if (failNow) reject(new Error("down"));
    });
    const mod = loadClient<Any>("client/project-order.tsx", ["useProjectOrder"], {
      react,
      modules: {
        "@tanstack/react-query": { useQuery: (options: Any) => { query = options; return { data: cache }; }, useQueries: () => [], useQueryClient: () => queryClient },
        // One daemon that has not named itself: every setting stays in its own file.
        "./own-host": { useOwnHost: () => null },
        "./team/host-routes": { getReadyAtriumRoute: () => null, useTeamHosts: () => [] },
        "./project-order-hosts": settingsHosts,
        "@getpaseo/plugin/client": {
          useRpc: (rpc: { name: string }) => rpc.name === "project.order.get" ? async () => ({ order: ["server"], nodes: {} }) : send(rpc.name),
          useSubscription: (_contract: unknown, input: Any, onEvent: (event: unknown) => void) => { feed = { input, onEvent }; return { status: "live" }; },
          useTranslation: () => ({ t: (key: string) => key }),
        },
        "@getpaseo/plugin/client/ui": { Icon: "Icon", Modal: "Modal", useToast: () => ({ error: (m: string) => toasts.push(m) }) },
        "../shared/project-order": orderRpc,
        "../shared/project-groups": projectGroupsRpc,
        "./look": { ROW: {}, TITLE_LINE: 1 },
        "./sidebar-strings": { sidebarText: {} },
      },
    });
    return mount(() => mod.useProjectOrder(), undefined);
  }

  beforeEach(() => {
    cache = { order: ["a", "b"], nodes: { g: ["x", "y"] }, hiddenProjects: [] };
    invalidated = []; toasts = []; sends = []; failNow = false; feed = null; query = null;
  });

  test("it reads the saved order, nodes and hidden list; hidden is [] from an older server", () => {
    const view = hook();
    assert.deepEqual(plain([view.tree().saved, view.tree().nodes, view.tree().hidden]), [["a", "b"], { g: ["x", "y"] }, []]);
    cache = { order: [], nodes: {} };
    assert.deepEqual(plain(hook().tree().hidden), []);
  });

  test("save shows the new order at once and sends exactly it", () => {
    hook().tree().save(["b", "a"]);
    assert.deepEqual(plain(cache.order), ["b", "a"]);
    assert.deepEqual(plain(sends.map((s) => [s.rpc, s.input])), [["project.order.set", { order: ["b", "a"], expected: ["a", "b"] }]]);
  });

  test("a successful save leaves the cache alone: no rollback, no refetch, no toast", async () => {
    hook().tree().save(["b", "a"]);
    sends[0].resolve();
    await flush();
    assert.deepEqual(plain(cache.order), ["b", "a"]);
    assert.deepEqual([invalidated, toasts], [[], []]);
  });

  test("save pending, a hide lands, the save is rejected: only the order rolls back; hiddenProjects stays; one refetch; one toast", async () => {
    hook().tree().save(["b", "a"]);
    cache = { ...cache, hiddenProjects: [H1] }; // project.hide answered meanwhile
    sends[0].reject();
    await flush();
    assert.deepEqual(plain(cache.order), ["a", "b"]);
    assert.deepEqual(plain(cache.hiddenProjects), [H1]);
    assert.deepEqual(plain(cache.nodes), { g: ["x", "y"] });
    assert.deepEqual(plain(invalidated), [KEY]);
    assert.deepEqual(toasts, ["orderFailed"]);
  });

  test("an unhide that lands meanwhile is not undone either", async () => {
    cache = { ...cache, hiddenProjects: [H1] };
    hook().tree().save(["b", "a"]);
    cache = { ...cache, hiddenProjects: [] };
    sends[0].reject();
    await flush();
    assert.deepEqual(plain(cache.hiddenProjects), []);
    assert.deepEqual(plain(cache.order), ["a", "b"]);
  });

  test("a failed save that happens instantly behaves the same", async () => {
    failNow = true;
    hook().tree().save(["b", "a"]);
    await flush();
    assert.deepEqual(plain(cache.order), ["a", "b"]);
    assert.deepEqual([invalidated.length, toasts], [1, ["orderFailed"]]);
  });

  test("saveNodes rolls back only its own group", async () => {
    const view = hook();
    view.tree().saveNodes("g", ["y", "x"]);
    cache = { ...cache, order: ["z"], nodes: { ...cache.nodes, other: ["o"] } }; // another save meanwhile
    assert.deepEqual(plain(sends[0].input), { group: "g", order: ["y", "x"] });
    sends[0].reject();
    await flush();
    assert.deepEqual(plain(cache.nodes), { g: ["x", "y"], other: ["o"] });
    assert.deepEqual(plain(cache.order), ["z"], "the order is not touched by a nodes rollback");
    assert.deepEqual([plain(invalidated), toasts], [[KEY], ["orderFailed"]]);
  });

  test("a nodes group that did not exist is removed again, not left empty", async () => {
    hook().tree().saveNodes("fresh", ["n1"]);
    assert.deepEqual(plain(cache.nodes.fresh), ["n1"]);
    sends[0].reject();
    await flush();
    assert.equal("fresh" in cache.nodes, false);
    assert.deepEqual(plain(cache.nodes), { g: ["x", "y"] });
  });

  test("two groups failing in turn roll back independently", async () => {
    const view = hook();
    view.tree().saveNodes("g", ["y", "x"]);
    view.tree().saveNodes("h", ["n"]);
    sends[1].reject();
    await flush();
    assert.deepEqual(plain(cache.nodes), { g: ["y", "x"] });
    sends[0].resolve();
    await flush();
    assert.deepEqual(plain(cache.nodes), { g: ["y", "x"] });
    assert.equal(toasts.length, 1);
  });

  test("a late failure of an older save does not undo a newer save of the same part", async () => {
    const view = hook();
    view.tree().save(["b", "a"]);
    view.tree().save(["a", "b", "c"]);
    sends[0].reject();
    await flush();
    assert.deepEqual(plain(cache.order), ["a", "b", "c"], "the newer order stays on screen");
    assert.deepEqual(toasts, ["orderFailed"]);
    assert.deepEqual(invalidated, [], "nothing is read back while a write is in flight");
    sends[1].resolve();
    await flush();
    assert.deepEqual(plain(invalidated), [KEY], "the daemon's copy is read once the writes settle");
  });

  test("another client's save is read at once; while this one writes, an older answer cannot replace the shown order", async () => {
    const view = hook();
    assert.ok(feed, "the sidebar watches the daemon's changes");
    feed!.onEvent({ boot: "b", revision: 3 });
    assert.deepEqual(plain(invalidated), [KEY]);
    invalidated = [];
    view.tree().save(["b", "a"]);
    // A read that started before the save answers with the old order.
    assert.deepEqual(plain((await query.queryFn()).order), ["b", "a"]);
    feed!.onEvent({ boot: "b", revision: 4 });
    assert.deepEqual(invalidated, []);
    sends[0].resolve();
    await flush();
    assert.deepEqual(plain(invalidated), [KEY]);
    assert.deepEqual(plain((await query.queryFn()).order), ["server"], "with nothing in flight the daemon's copy is taken");
  });

  test("project names hold reads back until the rename settles, then read the daemon's copy", async () => {
    const view = hook();
    const renamed = view.tree().saveProjectName("h1", "/repo", "Repo");
    assert.equal(sends[0].rpc, "project.name.set");
    feed!.onEvent({ boot: "b", revision: 1 });
    assert.deepEqual(invalidated, []);
    sends[0].resolve();
    await renamed.catch(() => {});
    assert.deepEqual(plain(invalidated), [KEY]);
  });

  test("each save names what it was made from: the shown order, including this client's own saves still in flight", () => {
    const view = hook();
    cache.groups = [{ id: "s", name: "S", members: ["a:1"] }];
    view.tree().save(["b", "a"]);
    view.tree().save(["a", "b", "c"]);
    view.tree().saveGroups([{ id: "s", name: "S", members: ["a:1", "b:2"] }]);
    assert.deepEqual(plain(sends.map((s) => s.input.expected)), [["a", "b"], ["b", "a"], [{ id: "s", name: "S", members: ["a:1"] }]]);
  });

  test("immediate project group changes use the latest cache and serialize rapid writes", async () => {
    const group = { id: "g", name: "Old", hostId: "h1", members: ["/a"] };
    cache.projectGroups = [group];
    const view = hook();
    const save = view.tree().saveProjectGroups;
    save((groups: Any[]) => groups.map((g) => ({ ...g, name: "New" })));
    save((groups: Any[]) => groups.map((g) => ({ ...g, members: [...g.members, "/b"] })));
    save((groups: Any[]) => groups.map((g) => ({ ...g, color: 4 })));
    const latest = [{ ...group, name: "New", members: ["/a", "/b"], color: 4 }];
    assert.deepEqual(plain(cache.projectGroups), latest);
    assert.equal(sends.length, 1);
    sends[0].resolve();
    await flush();
    // Made from what the first write confirmed, so another app's save in between is not dropped.
    assert.deepEqual(plain(sends[0].input.expected), [group]);
    assert.deepEqual(plain(sends[1].input), { groups: latest, expected: [{ ...group, name: "New" }] });
    sends[1].resolve();
    await flush();
    assert.deepEqual(plain(cache.projectGroups), latest);
    assert.deepEqual(toasts, []);
  });

  test("a failed latest group write restores the last confirmed snapshot only", async () => {
    const group = { id: "g", name: "Old", hostId: "h1", members: ["/a"] };
    cache.projectGroups = [group];
    const save = hook().tree().saveProjectGroups;
    save((groups: Any[]) => groups.map((g) => ({ ...g, name: "New" })));
    save((groups: Any[]) => groups.map((g) => ({ ...g, color: 4 })));
    sends[0].resolve();
    await flush();
    cache = { ...cache, hiddenProjects: [H1] };
    sends[1].reject();
    await flush();
    assert.deepEqual(plain(cache.projectGroups), [{ ...group, name: "New" }]);
    assert.deepEqual(cache.hiddenProjects, [H1]);
    assert.deepEqual(toasts, ["groupsFailed"]);
  });

});

describe("project actions popup", () => {
  function render(overrides: Any = {}) {
    const calls: string[] = [];
    const p = { foreground: "#eee", muted: "#aaa", guide: "#444", hover: "#111", selected: "#333", pressed: "#555", danger: "#f66" };
    const { ProjectMenu } = loadClient<Any>("client/project-order.tsx", [], {
      modules: {
        "react-native": { Modal: "Modal", Pressable: "Pressable", View: "View", Text: "Text", useWindowDimensions: () => ({ width: 800, height: 600 }) },
        "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string) => key }) },
        "@getpaseo/plugin/client/ui": { Icon: "Icon" },
        "./project-add-position": { projectAddPosition },
      },
    });
    const tree = ProjectMenu({ anchor: { x: 240, y: 100, width: 20, height: 20 }, open: true, name: "Repo",
      onClose: () => calls.push("close"), onRename: () => calls.push("rename"), onProjectGroup: () => calls.push("group"),
      onHide: () => calls.push("confirmHide"), p, ...overrides });
    const button = (label: string) => findAll(tree, el => el.props.accessibilityRole === "button" && el.props.accessibilityLabel === label)[0];
    return { tree, button, calls };
  }
  test("shows only available actions and current values; editing is not inline", () => {
    const { tree, button } = render();
    assert.ok(button("displayName: Repo"));
    assert.ok(button("projectGroupOptions: noProjectGroup"));
    assert.ok(button("hide"));
    assert.equal(button("hide").props.accessibilityHint, "hideBody");
    assert.doesNotMatch(textOf(tree), /dangerZone|projectGroupHint|renameFallbackProject|removeProjectHint|save/);
    assert.equal(findAll(tree, el => el.type === "TextInput").length, 0);
  });
  test("each action closes the menu then opens its existing dialog or picker", () => {
    const { button, calls } = render();
    button("displayName: Repo").props.onPress();
    button("projectGroupOptions: noProjectGroup").props.onPress();
    button("hide").props.onPress();
    assert.deepEqual(calls, ["close", "rename", "close", "group", "close", "confirmHide"]);
  });
  test("only shows allowed actions, including optional compact reorder", () => {
    const { tree, button, calls } = render({ group: { name: "Team", color: 0 }, onReorder: () => {}, onHide: () => {} });
    assert.match(textOf(tree), /Team/);
    assert.ok(button("projectGroupOptions: Team"));
    assert.ok(button("reorder"));
    assert.ok(button("hide"));
    assert.equal(button("removeProjectRegistration"), undefined);
    button("close").props.onPress();
    assert.deepEqual(calls, ["close"]);
    assert.equal(render({ open: false }).tree, null);
  });
});
