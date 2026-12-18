import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { ancestorRows, effectiveCollapsed, foldRows, openParentRows, parentRowKeys, topLevelSessions } from "../client/collapse-logic.ts";
import type { TreeNode } from "../shared/tree.ts";
import { loadClient } from "./helpers/client-sandbox.ts";

const agent = (key: string, children: readonly TreeNode[] = []): TreeNode => ({
  kind: "agent",
  key,
  ownsWorkspace: false,
  children,
});

describe("parentRowKeys", () => {
  test("includes parents at every depth and rows with only built-in subagents", () => {
    const roots: TreeNode[] = [
      { kind: "workspace", key: "workspace", agentKey: "root", children: [agent("nested", [agent("leaf")]), agent("built-in")] },
      agent("ordinary"),
    ];
    assert.deepEqual(parentRowKeys(roots, (node) => node.key === "built-in"), ["workspace", "nested", "built-in"]);
  });
});

describe("topLevelSessions", () => {
  test("counts top-level sessions without counting their nested children", () => {
    const roots: TreeNode[] = [
      agent("parent", [agent("child", [agent("grandchild")])]),
      { kind: "workspace", key: "workspace", agentKey: "root-agent", children: [agent("nested")] },
      agent("other"),
    ];
    assert.equal(topLevelSessions(roots), 3);
  });

  test("empty workspaces do not count", () => {
    assert.equal(topLevelSessions([]), 0);
    assert.equal(topLevelSessions([{ kind: "workspace", key: "empty", agentKey: null, children: [] }]), 0);
  });

  test("a workspace containing several agents counts once", () => {
    const roots: TreeNode[] = [
      { kind: "workspace", key: "multi", agentKey: null, children: [agent("a"), agent("b")] },
      { kind: "workspace", key: "deep", agentKey: null, children: [
        { kind: "workspace", key: "nested", agentKey: null, children: [agent("c")] },
      ] },
    ];
    assert.equal(topLevelSessions(roots), 2);
  });
});

describe("ancestorRows", () => {
  const roots: TreeNode[] = [
    { kind: "workspace", key: "root", agentKey: "root-agent", children: [
      agent("parent", [
        { kind: "workspace", key: "nested", agentKey: "nested-agent", children: [agent("leaf")] },
      ]),
    ] },
  ];

  test("finds ancestors outermost first for both row keys and workspace agent keys", () => {
    assert.deepEqual(ancestorRows(roots, "leaf"), ["root", "parent", "nested"]);
    assert.deepEqual(ancestorRows(roots, "nested"), ["root", "parent"]);
    assert.deepEqual(ancestorRows(roots, "nested-agent"), ["root", "parent"]);
  });

  test("root rows and missing targets have no ancestors", () => {
    for (const key of ["root", "root-agent", "missing"]) assert.deepEqual(ancestorRows(roots, key), []);
  });
});

describe("openParentRows", () => {
  const roots = [agent("root", [agent("nested", [agent("leaf")]), agent("built-in")]), agent("other", [agent("child")]), agent("ordinary")];
  const hasSubagents = (node: TreeNode) => node.key === "built-in";

  test("includes visible open parents and skips folded subtrees", () => {
    assert.deepEqual(openParentRows(roots, hasSubagents, new Set()), ["root", "nested", "built-in", "other"]);
    assert.deepEqual(openParentRows(roots, hasSubagents, new Set(["root"])), ["other"]);
    assert.deepEqual(openParentRows(roots, hasSubagents, new Set(["nested", "other", "built-in"])), ["root"]);
  });
});

describe("effectiveCollapsed", () => {
  const collapsed = new Set(["project", "manual"]);
  const expanded = new Set(["opened"]);
  const parents = ["manual", "opened", "default"];

  test("default off preserves manual folds and the original reference", () => {
    assert.equal(effectiveCollapsed(collapsed, expanded, parents, false), collapsed);
  });

  test("default on folds parents unless explicitly expanded", () => {
    assert.deepEqual(effectiveCollapsed(collapsed, expanded, parents, true), new Set(["project", "manual", "default"]));
    assert.equal(effectiveCollapsed(collapsed, expanded, ["manual", "opened"], true), collapsed);
  });
});

describe("foldRows", () => {
  test("folding moves rows to the newest end and clears explicit expansions", () => {
    const initial = { collapsed: ["a", "project", "b"], expanded: ["c", "d"] };
    const folded = foldRows(initial, ["a", "c"], true, 10);
    assert.deepEqual(folded, { collapsed: ["project", "b", "a", "c"], expanded: ["d"] });
    assert.deepEqual(foldRows(folded, ["a", "c"], true, 10), folded);
    assert.deepEqual(initial, { collapsed: ["a", "project", "b"], expanded: ["c", "d"] });
  });

  test("unfolding clears folds and moves expansions to the newest end", () => {
    const initial = { collapsed: ["a", "project"], expanded: ["b", "c"] };
    const unfolded = foldRows(initial, ["b", "a"], false, 10);
    assert.deepEqual(unfolded, { collapsed: ["project"], expanded: ["c", "b", "a"] });
    assert.deepEqual(foldRows(unfolded, ["b", "a"], false, 10), unfolded);
  });

  test("bulk collapse keeps section keys and drops the oldest requested rows", () => {
    const initial = { collapsed: ["project", "group", "General", "a"], expanded: [] };
    assert.deepEqual(foldRows(initial, ["a", "b", "c"], true, 4), {
      collapsed: ["project", "group", "General", "c"],
      expanded: [],
    });
  });

  test("single collapse keeps the newest choice even at the cap", () => {
    const initial = { collapsed: ["project", "a"], expanded: ["b"] };
    assert.deepEqual(foldRows(initial, ["b"], true, 2, { bulk: false }), { collapsed: ["a", "b"], expanded: [] });
    assert.deepEqual(foldRows(initial, ["b"], true, 0, { bulk: false }), { collapsed: [], expanded: [] });
  });

  test("bulk collapse protects existing keys even with one requested row", () => {
    const initial = { collapsed: ["project", "group"], expanded: ["b"] };
    assert.deepEqual(foldRows(initial, ["b"], true, 2, { bulk: true }), { collapsed: ["project", "group"], expanded: [] });
  });

  test("opening without remembering leaves existing expansions in place", () => {
    const initial = { collapsed: ["a", "project"], expanded: ["b", "c"] };
    assert.deepEqual(foldRows(initial, ["b", "a"], false, 10, { remember: false }), {
      collapsed: ["project"], expanded: ["b", "c"],
    });
    assert.deepEqual(foldRows(initial, ["b"], true, 10, { remember: false }), {
      collapsed: ["a", "project", "b"], expanded: ["c"],
    });
  });

  test("expanded keys are capped oldest first", () => {
    const initial = { collapsed: ["c", "d"], expanded: ["a", "b"] };
    assert.deepEqual(foldRows(initial, ["c", "d"], false, 3), { collapsed: [], expanded: ["b", "c", "d"] });
  });
});

describe("row collapse store", () => {
  const collapsedKey = "atrium.sidebar.collapsed.v1";
  const expandedKey = "atrium.sidebar.expanded.v1";

  function load(saved: Map<string, string>) {
    return loadClient<typeof import("../client/collapsed-store")>("client/collapsed-store.ts", [], {
      modules: { "./collapse-logic": { foldRows } },
      globals: {
        localStorage: {
          getItem: (key: string) => saved.get(key) ?? null,
          setItem: (key: string, value: string) => void saved.set(key, value),
        },
      },
    });
  }

  test("row choices persist in both lists and survive reload", () => {
    const saved = new Map([[collapsedKey, '["project","a"]'], [expandedKey, '["b",1]']]);
    const store = load(saved);
    store.setRowCollapsed("a", false);
    store.setRowsCollapsed(["b", "c"], true);
    assert.equal(saved.get(collapsedKey), '["project","b","c"]');
    assert.equal(saved.get(expandedKey), '["a"]');
    const reloaded = load(saved);
    assert.deepEqual([...reloaded.useExpanded()], ["a"]);
    assert.deepEqual([...reloaded.useCollapsed()[0]], ["project", "b", "c"]);
  });

  test("section toggles cap memory and storage, and single-key bulk folds protect existing keys", () => {
    const saved = new Map<string, string>();
    const store = load(saved);
    const keys = Array.from({ length: store.MAX_COLLAPSED + 1 }, (_, i) => String(i));
    for (const key of keys) store.toggleCollapsed(key);
    const capped = keys.slice(1);
    assert.deepEqual([...store.useCollapsed()[0]], capped);
    assert.deepEqual([...load(saved).useCollapsed()[0]], capped);
    store.setRowsCollapsed(["bulk"], true);
    assert.deepEqual([...store.useCollapsed()[0]], capped);
    store.setRowCollapsed("single", true);
    assert.deepEqual([...store.useCollapsed()[0]], [...capped.slice(1), "single"]);
    assert.deepEqual([...load(saved).useCollapsed()[0]], [...capped.slice(1), "single"]);
  });

  test("both row APIs can open without remembering", () => {
    const saved = new Map([[collapsedKey, '["a","b"]'], [expandedKey, '["c","d"]']]);
    const store = load(saved);
    store.setRowCollapsed("a", false, { remember: false });
    store.setRowsCollapsed(["b", "c"], false, { remember: false });
    assert.deepEqual([...store.useCollapsed()[0]], []);
    assert.deepEqual([...store.useExpanded()], ["c", "d"]);
    assert.deepEqual([...load(saved).useExpanded()], ["c", "d"]);
  });

  test("installations sharing the device's storage keep each other's folds", () => {
    // Two hosts with Atrium: two bundles, both loaded before either folds anything.
    const saved = new Map<string, string>();
    const a = load(saved);
    const b = load(saved);
    const rowA = JSON.stringify(["host-a", "/repos/demo"]);
    const rowB = JSON.stringify(["host-b", "/repos/demo"]);
    a.setRowCollapsed(rowA, true);
    b.setRowCollapsed(rowB, true);
    assert.deepEqual(JSON.parse(saved.get(collapsedKey)!), [rowA, rowB]);
    assert.deepEqual([...load(saved).useCollapsed()[0]], [rowA, rowB]);
    // Toggles and expansions start from storage too.
    a.toggleCollapsed("atrium:general");
    b.setRowCollapsed(rowA, false);
    assert.deepEqual(JSON.parse(saved.get(collapsedKey)!), [rowB, "atrium:general"]);
    assert.deepEqual(JSON.parse(saved.get(expandedKey)!), [rowA]);
    a.setRowsCollapsed([rowB], false);
    assert.deepEqual(JSON.parse(saved.get(expandedKey)!), [rowA, rowB]);
    assert.deepEqual([...a.useExpanded()], [rowA, rowB]);
  });

  test("a sidebar shown again reads what another installation saved meanwhile", () => {
    const saved = new Map<string, string>();
    const subscribed: Array<() => void> = [];
    const react = {
      useSyncExternalStore: (subscribe: (listener: () => void) => () => void, get: () => unknown) => {
        subscribed.push(subscribe(() => {}));
        return get();
      },
      useCallback: <T>(fn: T) => fn,
    };
    const storage = { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => void saved.set(key, value) };
    const a = load(saved);
    // b is loaded (and its sidebar hidden) before a folds the row.
    const b = loadClient<typeof import("../client/collapsed-store")>("client/collapsed-store.ts", [], {
      react, modules: { "./collapse-logic": { foldRows } }, globals: { localStorage: storage },
    });
    a.setRowCollapsed("row", true);
    a.setRowCollapsed("open", false);
    assert.deepEqual([...b.useCollapsed()[0]], ["row"]);
    assert.deepEqual([...b.useExpanded()], ["open"]);
    for (const unsubscribe of subscribed) unsubscribe();
  });

  test("a failed write keeps the in-memory fold until someone else writes", () => {
    const saved = new Map<string, string>();
    let full = false;
    const storage = {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => { if (full) throw new Error("quota"); saved.set(key, value); },
    };
    const store = loadClient<typeof import("../client/collapsed-store")>("client/collapsed-store.ts", [], {
      modules: { "./collapse-logic": { foldRows } }, globals: { localStorage: storage },
    });
    full = true;
    store.setRowCollapsed("a", true);
    store.setRowCollapsed("b", true);
    assert.deepEqual([...store.useCollapsed()[0]], ["a", "b"]);
    full = false;
    saved.set(collapsedKey, '["z"]');
    store.setRowCollapsed("c", true);
    assert.deepEqual([...store.useCollapsed()[0]], ["z", "c"]);
  });

  test("expanded storage uses the same malformed input and cap rules", () => {
    const saved = new Map([[expandedKey, "not json"]]);
    const store = load(saved);
    assert.deepEqual([...store.useExpanded()], []);
    const rows = Array.from({ length: store.MAX_COLLAPSED + 1 }, (_, i) => String(i));
    store.setRowsCollapsed(rows, false);
    assert.deepEqual(JSON.parse(saved.get(expandedKey)!), rows.slice(1));
    assert.deepEqual([...store.useExpanded()], rows.slice(1));
    assert.deepEqual([...load(saved).useExpanded()], rows.slice(1));
  });
});
