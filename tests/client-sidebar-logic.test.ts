import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { describe, test } from "node:test";
import { hiddenProjectKey } from "../shared/project-rpc.ts";
import { displayedOrder, hiddenKeySet, isHiddenProject, keepHiddenSlots, orderKeyHost, reorderSection, sectionSaved, visibleProjectBlocks } from "../client/sidebar-visibility.ts";
import { applyOrder, move, placeAt, projectOrderKey } from "../shared/project-order.ts";
import { createReact, findAll, loadClient, plain, popupStub, stubModule, textOf, typeName } from "./helpers/client-sandbox.ts";
import { createTeamDraft } from "../shared/team/lifecycle.ts";
import { chatSettings, DEFAULT_CHAT_LIMIT, MAX_CHAT_LIMIT } from "../shared/chat/settings.ts";

import * as sidebarTree from "../shared/tree.ts";
import * as projectOrder from "../shared/project-order.ts";
import * as projectGroups from "../shared/project-groups.ts";
import * as sessionGroups from "../shared/session-groups.ts";
import * as teamView from "../shared/team/view.ts";
import * as sidebarSettingsLogic from "../shared/sidebar/settings-logic.ts";
import * as teamSidebarLogic from "../client/team/sidebar-logic.ts";
import * as sidebarVisibility from "../client/sidebar-visibility.ts";
import * as sidebarCollapse from "../client/collapse-logic.ts";
import * as sidebarSubagents from "../client/subagent-rows-logic.ts";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
import * as naming from "../client/workspace-naming.ts";
const source = (file: string) => readFileSync(file, "utf8");
const keep = (next: string[], previous: string[], hidden: string[]) => plain(keepHiddenSlots(next, previous, new Set(hidden)));

describe("keepHiddenSlots: reordering the shown projects keeps hidden ones in place", () => {
  test("[a,H,b,c] with b moved first becomes [b,H,a,c]", () => {
    assert.deepEqual(keep(["b", "a", "c"], ["a", "H", "b", "c"], ["H"]), ["b", "H", "a", "c"]);
  });
  test("moving the last shown project to the front, and the first to the end", () => {
    assert.deepEqual(keep(["c", "a", "b"], ["a", "H", "b", "c"], ["H"]), ["c", "H", "a", "b"]);
    assert.deepEqual(keep(["b", "c", "a"], ["a", "H", "b", "c"], ["H"]), ["b", "H", "c", "a"]);
  });
  test("several hidden projects keep their own slots", () => {
    assert.deepEqual(keep(["c", "b", "a"], ["H1", "a", "H2", "b", "c"], ["H1", "H2"]), ["H1", "c", "H2", "b", "a"]);
  });
  test("a hidden project that is not in the saved order follows the shown ones; it is never lost", () => {
    assert.deepEqual(keep(["b", "a", "c"], ["a", "b", "c"], ["H"]), ["b", "a", "c"]);
    assert.deepEqual(keep(["b", "a", "H"], ["a", "b"], ["H"]), ["b", "a", "H"]);
    assert.deepEqual(keep(["b", "a", "c", "H"], ["a", "b"], ["H"]), ["b", "a", "c", "H"]);
  });
  test("shown projects missing from the saved order go after the filled slots", () => {
    assert.deepEqual(keep(["n1", "a", "n2"], ["a", "H"], ["H"]), ["n1", "H", "a", "n2"]);
  });
  test("nothing hidden: the new order is used as it is; an empty saved order is fine", () => {
    assert.deepEqual(keep(["b", "a"], ["a", "b"], []), ["b", "a"]);
    assert.deepEqual(keep(["b", "a"], [], ["H"]), ["b", "a"]);
  });
  test("every key appears exactly once, and the result never drops a shown key", () => {
    const out = keep(["x", "a", "b", "H"], ["a", "H", "H", "b", "gone"], ["H"]);
    assert.deepEqual([...out].sort(), ["H", "a", "b", "x"].sort());
    assert.equal(new Set(out).size, out.length);
  });
});

describe("hidden projects are scoped to their host", () => {
  test("the key separates the same project id on two hosts", () => {
    const hidden = new Set([hiddenProjectKey("srv_a", "same")]);
    assert.equal(hidden.has(hiddenProjectKey("srv_a", "same")), true);
    assert.equal(hidden.has(hiddenProjectKey("srv_b", "same")), false);
  });

  test("the sidebar hides projects without unregistering them and offers restoration", () => {
    const sidebar = source("client/nested-sidebar.tsx");
    assert.match(sidebar, /visibleProjectBlocks\(allBlocks, projectRefs, hiddenProjects\)/);
    assert.match(sidebar, /removedProjects=\{order.hidden\}/);
    assert.match(sidebar, /<HiddenProjects hidden=\{removedProjects\}/);
    assert.doesNotMatch(sidebar, /<HiddenProjects hidden=\{order.hidden\}/);
    assert.match(sidebar, /onHide=\{hide.begin\}/);
    assert.doesNotMatch(sidebar, /DeleteWorkspaceModal|canDeleteProject|kind: "project" as const/);
    assert.match(source("client/project-order.tsx"), /item\("FolderMinus", t\("hide"\), onHide/);
    for (const file of ["client/nested-sidebar.tsx", "client/project-order.tsx", "client/hide-project.tsx", "index.client.tsx"]) {
      assert.doesNotMatch(source(file), /remove-project|project\.remove|useRemoveProject/, file);
    }
  });
});

describe("folded rows persist across reloads (U-7)", () => {
  function fresh(initial?: string) {
    const store = new Map<string, string>(initial === undefined ? [] : [["atrium.sidebar.collapsed.v1", initial]]);
    const localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    const { react, mount } = createReact();
    const mod = loadClient<Any>("client/collapsed-store.ts", [], { react, globals: { localStorage } });
    return { mod, store, mount };
  }
  const saved = (store: Map<string, string>) => JSON.parse(store.get("atrium.sidebar.collapsed.v1") ?? "null");

  test("toggling writes the folded keys; a reload reads them back; toggling again unfolds", () => {
    const first = fresh();
    first.mod.toggleCollapsed("[\"srv_a\",\"p1\"]");
    first.mod.toggleCollapsed("atrium:general");
    assert.deepEqual(saved(first.store), ["[\"srv_a\",\"p1\"]", "atrium:general"]);
    const reloaded = fresh(first.store.get("atrium.sidebar.collapsed.v1"));
    const [collapsed, toggle] = reloaded.mount(() => reloaded.mod.useCollapsed(), undefined).tree();
    assert.deepEqual([...collapsed].sort(), ["[\"srv_a\",\"p1\"]", "atrium:general"]);
    toggle("atrium:general");
    assert.deepEqual(saved(reloaded.store), ["[\"srv_a\",\"p1\"]"]);
  });

  test("malformed saved text reads as nothing folded", () => {
    for (const text of ["", "not json", "{}", "null", "\"x\"", "[1,2]"]) {
      assert.deepEqual([...fresh().mod.parseCollapsed(text)], [], text);
    }
    assert.deepEqual([...fresh().mod.parseCollapsed("[\"a\",1,null,\"b\"]")], ["a", "b"]);
    const { mod } = fresh("not json");
    mod.toggleCollapsed("k");
    assert.deepEqual([...mod.parseCollapsed(JSON.stringify(["k"]))], ["k"]);
  });

  test("the saved set is capped, dropping the oldest keys", () => {
    const { mod, store } = fresh();
    const cap = mod.MAX_COLLAPSED;
    for (let i = 0; i < cap + 5; i++) mod.toggleCollapsed(`k${i}`);
    const list = saved(store);
    assert.equal(list.length, cap);
    assert.equal(list[0], "k5");
    assert.equal(list.at(-1), `k${cap + 4}`);
    assert.equal(mod.parseCollapsed(JSON.stringify(Array.from({ length: cap + 3 }, (_, i) => `x${i}`))).size, cap);
  });

  test("without localStorage (native) it still folds for the session and never throws", () => {
    const { react, mount } = createReact();
    const mod = loadClient<Any>("client/collapsed-store.ts", [], { react });
    mod.toggleCollapsed("k");
    const [collapsed] = mount(() => mod.useCollapsed(), undefined).tree();
    assert.deepEqual([...collapsed], ["k"]);
    const throwing = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("full"); } };
    const safe = loadClient<Any>("client/collapsed-store.ts", [], { react, globals: { localStorage: throwing } });
    assert.doesNotThrow(() => safe.toggleCollapsed("k"));
  });

  test("both the tree and the General section use the same persisted store (source check)", () => {
    assert.match(source("client/nested-sidebar.tsx"), /useCollapsed\(\)/);
    assert.match(source("client/chat.tsx"), /useCollapsed\(\)/);
    assert.doesNotMatch(source("client/nested-sidebar.tsx"), /useState<ReadonlySet<string>>/);
  });
});

describe("naming checks", () => {
  test("renameFallback: the branch when there is one, else the folder name (U-8)", () => {
    const { renameFallback } = loadClient<Any>("client/rename.tsx");
    assert.deepEqual(plain(renameFallback("feat/x", "/a/b")), { kind: "branch", name: "feat/x" });
    assert.deepEqual(plain(renameFallback(null, "/Users/me/work/atrium")), { kind: "folder", name: "atrium" });
    assert.deepEqual(plain(renameFallback(null, "C:\\work\\proj\\")), { kind: "folder", name: "proj" });
    assert.deepEqual(plain(renameFallback("", "/")), { kind: "folder", name: "/" });
  });

});

describe("sidebar visibility (U-1)", () => {
  const hidden = (...pairs: [string, string][]) => hiddenKeySet(pairs.map(([hostId, projectId]) => ({ hostId, projectId })));
  const ref = (hostId: string, id: string) => ({ hostId, id });

  test("hiddenKeySet is host scoped and tolerates duplicates and an empty list", () => {
    assert.equal(hiddenKeySet([]).size, 0);
    assert.equal(hidden(["a", "1"], ["a", "1"], ["b", "1"]).size, 2);
    assert.deepEqual([...hidden(["a", "1"])], [hiddenProjectKey("a", "1")]);
  });

  test("isHiddenProject: host AND id, never id alone", () => {
    const keys = hidden(["srv_a", "same"]);
    assert.equal(isHiddenProject(ref("srv_a", "same"), keys), true);
    assert.equal(isHiddenProject(ref("srv_b", "same"), keys), false, "same id on another host");
    assert.equal(isHiddenProject(ref("srv_a", "other"), keys), false);
    assert.equal(isHiddenProject(ref("srv_a", "same"), hidden()), false);
  });

  test("visibleProjectBlocks: the same projectId on two hosts, only the hidden one drops", () => {
    const blocks = [{ projectKey: "ka", n: 1 }, { projectKey: "kb", n: 2 }, { projectKey: "kc", n: 3 }];
    const refs = new Map([["ka", ref("srv_a", "same")], ["kb", ref("srv_b", "same")], ["kc", ref("srv_a", "other")]]);
    assert.deepEqual(visibleProjectBlocks(blocks, refs, hidden(["srv_a", "same"])).map((b) => b.n), [2, 3]);
    assert.deepEqual(visibleProjectBlocks(blocks, refs, hidden(["srv_b", "same"])).map((b) => b.n), [1, 3]);
    assert.deepEqual(visibleProjectBlocks(blocks, refs, hidden(["srv_a", "same"], ["srv_b", "same"])).map((b) => b.n), [3]);
  });

  test("visibleProjectBlocks: nothing hidden keeps every known block in order; blocks of unknown projects are dropped", () => {
    const blocks = [{ projectKey: "kb" }, { projectKey: "ghost" }, { projectKey: "ka" }];
    const refs = new Map([["ka", ref("h", "1")], ["kb", ref("h", "2")]]);
    assert.deepEqual(visibleProjectBlocks(blocks, refs, hidden()).map((b) => b.projectKey), ["kb", "ka"]);
    assert.deepEqual(visibleProjectBlocks([], refs, hidden(["h", "1"])), []);
  });

  test("unhiding brings the project back in its place", () => {
    const blocks = [{ projectKey: "ka" }, { projectKey: "kb" }];
    const refs = new Map([["ka", ref("h", "1")], ["kb", ref("h", "2")]]);
    assert.deepEqual(visibleProjectBlocks(blocks, refs, hidden(["h", "1"])).map((b) => b.projectKey), ["kb"]);
    assert.deepEqual(visibleProjectBlocks(blocks, refs, hidden()).map((b) => b.projectKey), ["ka", "kb"]);
  });
});

describe("workspace row naming (U-5)", () => {
  const { workspaceCustomTitle, workspaceRowLabel } = naming;

  test("workspaceCustomTitle: a title the user gave; null when unset or when it only mirrors the branch", () => {
    assert.equal(workspaceCustomTitle({ title: "Billing fix", branch: "main" }), "Billing fix");
    assert.equal(workspaceCustomTitle({ title: "main", branch: "main" }), null, "Paseo's own branch-derived name");
    assert.equal(workspaceCustomTitle({ title: null, branch: "main" }), null);
    assert.equal(workspaceCustomTitle({ title: "", branch: "main" }), null);
    assert.equal(workspaceCustomTitle({ title: "x", branch: null }), "x");
  });

  test("workspaceRowLabel: user title > the only agent's title > Paseo's name", () => {
    const base = { customTitle: null, name: "main", singleAgent: false, agentTitle: "Fix login" };
    assert.equal(workspaceRowLabel({ ...base, customTitle: "Mine", singleAgent: true }), "Mine");
    assert.equal(workspaceRowLabel({ ...base, singleAgent: true }), "Fix login");
    assert.equal(workspaceRowLabel(base), "main", "several agents: the workspace keeps its own name");
    assert.equal(workspaceRowLabel({ ...base, singleAgent: true, agentTitle: null }), "main");
    assert.equal(workspaceRowLabel({ ...base, singleAgent: true, agentTitle: undefined }), "main");
    assert.equal(workspaceRowLabel({ ...base, singleAgent: true, agentTitle: "" }), "main");
  });

  test("three workspaces on one branch read differently once they hold different agents", () => {
    const label = (agentTitle: string) => workspaceRowLabel({ customTitle: workspaceCustomTitle({ title: null, branch: "main" }), name: "main", singleAgent: true, agentTitle });
    assert.deepEqual(["A", "B", "C"].map(label), ["A", "B", "C"]);
  });
});

describe("reorderSection: one host's section at a time", () => {
  const key = (host: string, root: string) => projectOrderKey(host, root);
  const [A1, HA, A2, B1, B2] = [key("A", "/a1"), key("A", "/h"), key("A", "/a2"), key("B", "/b1"), key("B", "/b2")];
  const hiddenOf = (...keys: string[]) => new Set(keys);

  test("orderKeyHost and sectionSaved read the host a key names", () => {
    assert.equal(orderKeyHost(A1), "A");
    assert.equal(orderKeyHost("/legacy/root"), null);
    assert.equal(orderKeyHost("[odd folder"), null);
    assert.deepEqual(sectionSaved([A1, B1, A2, "/legacy"], "A"), [A1, A2]);
    assert.deepEqual(sectionSaved([A1, B1], null), [A1, B1], "no sections: the whole list");
  });

  test("repro: saved [A1,H(A),A2,B1,B2], H hidden, B2 moved up in B -> [A1,H,A2,B2,B1]", () => {
    const saved = [A1, HA, A2, B1, B2];
    const next = move([B1, B2], sectionSaved(saved, "B"), B2, -1);
    assert.deepEqual(reorderSection(saved, next, "B", hiddenOf(HA)), [A1, HA, A2, B2, B1]);
  });

  test("the same through a drag (placeAt)", () => {
    const saved = [A1, HA, A2, B1, B2];
    const next = placeAt([B1, B2], sectionSaved(saved, "B"), B2, 0);
    assert.deepEqual(reorderSection(saved, next, "B", hiddenOf(HA)), [A1, HA, A2, B2, B1]);
  });

  test("reordering A's shown projects keeps A's hidden slot and leaves B alone", () => {
    const saved = [A1, HA, A2, B1, B2];
    const viaMove = reorderSection(saved, move([A1, A2], sectionSaved(saved, "A"), A2, -1), "A", hiddenOf(HA));
    assert.deepEqual(viaMove, [A2, HA, A1, B1, B2]);
    const viaDrag = reorderSection(saved, placeAt([A1, A2], sectionSaved(saved, "A"), A2, 0), "A", hiddenOf(HA));
    assert.deepEqual(viaDrag, viaMove);
  });

  test("other hosts' hidden keys keep their slots too", () => {
    const HB = key("B", "/hb");
    const saved = [B1, HB, B2, A1, HA, A2];
    const out = reorderSection(saved, move([A1, A2], sectionSaved(saved, "A"), A2, -1), "A", hiddenOf(HA, HB));
    assert.deepEqual(out, [B1, HB, B2, A2, HA, A1]);
    const inB = reorderSection(saved, move([B1, B2], sectionSaved(saved, "B"), B2, -1), "B", hiddenOf(HA, HB));
    assert.deepEqual(inB, [B2, HB, B1, A1, HA, A2]);
  });

  test("a project new to the saved order goes to the front of its section, where it is shown", () => {
    const fresh = key("B", "/new");
    const saved = [A1, B1];
    assert.deepEqual(reorderSection(saved, [fresh, B1], "B", hiddenOf()), [A1, fresh, B1]);
    assert.deepEqual(reorderSection([A1], [fresh], "B", hiddenOf()), [A1, fresh], "an unseen section is appended");
    assert.deepEqual(reorderSection([], [fresh, B1], "B", hiddenOf()), [fresh, B1]);
  });

  test("host null (no sections) is exactly keepHiddenSlots", () => {
    const saved = ["a", "H", "b", "c"];
    for (const next of [["b", "a", "c"], ["c", "b", "a"], ["a", "b", "c", "n"]]) {
      assert.deepEqual(reorderSection(saved, next, null, hiddenOf("H")), keepHiddenSlots(next, saved, hiddenOf("H")));
    }
    assert.deepEqual(reorderSection(saved, ["b", "a", "c"], null, hiddenOf("H")), ["b", "H", "a", "c"]);
  });

  test("legacy root-only keys belong to no host section and are never moved by one", () => {
    const saved = ["/legacy", A1, B1, A2];
    assert.deepEqual(reorderSection(saved, [A2, A1], "A", hiddenOf()), ["/legacy", A2, B1, A1]);
  });

  test("every key appears once and nothing is lost", () => {
    const saved = [A1, HA, A2, B1, B2];
    const out = reorderSection(saved, [B2, B1, key("B", "/n")], "B", hiddenOf(HA));
    assert.equal(new Set(out).size, out.length);
    for (const k of saved) assert.ok(out.includes(k), k);
  });
});

describe("the other-host hide notices are gone", () => {
  test("hideOtherHost and hideHostUnknown appear nowhere in the shipped code or strings", () => {
    const files = [...readdirSync(".", { recursive: true, encoding: "utf8" })]
      .filter((f) => /^(client|server|shared)\//.test(f) && /\.(ts|tsx)$/.test(f))
      .concat(["index.client.tsx", "index.server.ts"]);
    assert.ok(files.length > 50);
    for (const file of files) assert.doesNotMatch(readFileSync(file, "utf8"), /hideOtherHost|hideHostUnknown/, file);
  });

  test("every language of the sidebar strings still has the hide keys it uses", async () => {
    const { sidebarText } = await import("../client/sidebar-strings.ts");
    const keys = ["hide", "hideTitle", "hideBody", "hideConfirm", "hiding", "hideFailed", "unhide", "unhideFailed", "hiddenProjects", "hiddenMissing", "orderFailed"];
    for (const key of keys) assert.ok((sidebarText.message as Any)(key, { n: 1, id: "x", name: "x" }), key);
  });
});

describe("displayedOrder: reordering starts from what the sidebar shows", () => {
  test("keys the saved order does not name come first, in their default order; the saved order follows intact", () => {
    assert.deepEqual(displayedOrder(["n1", "a", "n2", "b"], ["b", "a"]), ["n1", "n2", "b", "a"]);
    assert.deepEqual(displayedOrder(["a", "b"], []), ["a", "b"], "nothing saved: the default order");
    assert.deepEqual(displayedOrder([], ["b", "a"]), ["b", "a"]);
  });
  test("saved keys no project has now (an offline host's) keep their place", () => {
    assert.deepEqual(displayedOrder(["n", "a"], ["off1", "a", "off2"]), ["n", "off1", "a", "off2"]);
  });
  test("no duplicates, whichever list repeats a key", () => {
    assert.deepEqual(displayedOrder(["a", "a", "n", "n"], ["a", "a", "b"]), ["n", "a", "b"]);
    const out = displayedOrder(["x", "y", "x"], ["y", "z", "z"]);
    assert.equal(new Set(out).size, out.length);
  });
  test("it is exactly what applyOrder shows for the same inputs", () => {
    const keys = ["n1", "a", "n2", "b"];
    const saved = ["b", "off", "a"];
    assert.deepEqual(applyOrder(keys, saved, (k) => k), displayedOrder(keys, saved).filter((k) => keys.includes(k)));
  });
});

describe("hide, reorder the rest, unhide: the hidden project keeps its place (uxtester's scenario)", () => {
  const key = (host: string, root: string) => projectOrderKey(host, root);
  const [b2, b1, b3] = [key("B", "/b-two"), key("B", "/b-one"), key("B", "/b-three")];
  const [a1, a2] = [key("A", "/a-one"), key("A", "/a-two")];
  // The sidebar's default order of the section: b-two, b-one, b-three.
  const defaultKeys = [a1, b2, b1, b3, a2];

  /** What the sidebar does: displayedOrder -> move or placeAt among the shown -> reorderSection. */
  function reorder(saved: string[], hidden: Set<string>, how: "buttons" | "drag") {
    const base = displayedOrder(defaultKeys, saved);
    const shownB = applyOrder(defaultKeys.filter((k) => orderKeyHost(k) === "B" && !hidden.has(k)), saved, (k) => k);
    assert.deepEqual(shownB, [b2, b3], "b-one is hidden, the other two show in default order");
    const next = how === "buttons"
      ? move(shownB, sectionSaved(base, "B"), b3, -1)
      : placeAt(shownB, sectionSaved(base, "B"), b3, 0);
    return reorderSection(base, next, "B", hidden);
  }
  const sectionB = (order: string[]) => applyOrder(defaultKeys.filter((k) => orderKeyHost(k) === "B"), order, (k) => k);

  const cases: [string, string[]][] = [
    ["nothing saved", []],
    ["only the other host's keys saved", [a1, a2]],
    ["everything saved", [a1, b2, b1, b3, a2]],
    ["everything saved, other host's keys elsewhere", [b2, a2, b1, a1, b3]],
  ];
  for (const [name, saved] of cases) {
    for (const how of ["buttons", "drag"] as const) {
      test(`${name} (${how}): after unhide the order is b-three, b-one, b-two`, () => {
        const next = reorder(saved, new Set([b1]), how);
        assert.deepEqual(sectionB(next), [b3, b1, b2]);
      });
    }
  }

  test("the repro before the fix: starting from the unsaved order alone loses the hidden slot", () => {
    const wrong = reorderSection([], [b3, b2], "B", new Set([b1]));
    assert.deepEqual(sectionB(wrong), [b1, b3, b2], "b-one comes back first, as a new project would");
  });

  test("a project hidden in the middle of three stays in the middle through several reorders", () => {
    let saved: string[] = [];
    const hidden = new Set([b1]);
    saved = reorder(saved, hidden, "buttons");
    const shownB = applyOrder([b2, b3], saved, (k) => k);
    const base = displayedOrder(defaultKeys, saved);
    saved = reorderSection(base, move(shownB, sectionSaved(base, "B"), shownB[1], -1), "B", hidden);
    assert.deepEqual(sectionB(saved), [b2, b1, b3], "swapped back; b-one never moved");
  });
});

describe("reordering one host leaves the others' keys in place, saved or not", () => {
  const key = (host: string, root: string) => projectOrderKey(host, root);
  const [a1, a2, b1, b2, c1] = [key("A", "/a1"), key("A", "/a2"), key("B", "/b1"), key("B", "/b2"), key("C", "/c1")];
  const sectionKeysA = (list: string[]) => list.filter((k) => orderKeyHost(k) === "A");

  test("A reordered: B's and C's keys are where displayedOrder put them, saved or not", () => {
    // C is an offline host: its project is not in the current list but is saved; B is unsaved.
    const keys = [a1, a2, b1, b2];
    const saved = [c1, a1, a2];
    const base = displayedOrder(keys, saved);
    assert.deepEqual(base, [b1, b2, c1, a1, a2]);
    const next = move([a1, a2], sectionSaved(base, "A"), a2, -1);
    const out = reorderSection(base, next, "A", new Set());
    assert.deepEqual(out, [b1, b2, c1, a2, a1]);
    assert.deepEqual(out.filter((k) => orderKeyHost(k) !== "A"), base.filter((k) => orderKeyHost(k) !== "A"));
    assert.deepEqual(sectionKeysA(out), [a2, a1]);
  });

  test("the same when the other host's keys are unsaved offline-host keys only", () => {
    const base = displayedOrder([a1, a2], [c1]);
    const out = reorderSection(base, [a2, a1], "A", new Set());
    assert.deepEqual(out.filter((k) => k === c1), [c1]);
    assert.equal(out.indexOf(c1), base.indexOf(c1));
    assert.deepEqual(sectionKeysA(out), [a2, a1]);
  });

  test("another host's hidden key keeps its slot too", () => {
    const hb = key("B", "/hidden");
    const base = displayedOrder([a1, hb, a2, b1], [a1, hb, a2, b1]);
    const out = reorderSection(base, [a2, a1], "A", new Set([hb]));
    assert.deepEqual(out, [a2, hb, a1, b1]);
  });
});

describe("OtherHostNotice (another host's chat, named as the sidebar names it)", () => {
  function notice(hostId: string, hosts: { serverId: string; label: string }[]) {
    const { react, mount } = createReact();
    const mod = loadClient<Any>("client/panes/pane.tsx", ["OtherHostNotice"], {
      react,
      modules: {
        "@getpaseo/plugin/client": {
          useHosts: () => hosts,
          useTranslation: () => ({ t: (key: string, params?: object) => `${key}:${JSON.stringify(params ?? {})}` }),
        },
        "@getpaseo/plugin/client/ui": { Icon: "Icon" },
      },
    });
    return textOf(mount(() => mod.OtherHostNotice({ hostId, p: { muted: "x" } }), undefined).tree());
  }
  const hosts = [{ serverId: "srv_a", label: "Laptop" }, { serverId: "srv_b", label: "" }];

  test("a known host shows its label", () => {
    assert.equal(notice("srv_a", hosts), 'otherHost:{"host":"Laptop"}');
  });
  // Never the raw server id (standards §1.4): without a label the notice says "another host".
  test("an unknown host is just another host, not its id", () => {
    assert.equal(notice("srv_z", hosts), "otherHostUnnamed:{}");
    assert.equal(notice("srv_z", []), "otherHostUnnamed:{}");
  });
  test("a host with an empty or blank label is just another host", () => {
    assert.equal(notice("srv_b", hosts), "otherHostUnnamed:{}");
    assert.equal(notice("srv_c", [{ serverId: "srv_c", label: "  " }]), "otherHostUnnamed:{}");
  });
});

test("on a host too old for chats with no project, starting the first General chat opens that host's chat folder", async () => {
  const { react, mount } = createReact({ runEffects: true });
  let projects: { id: string; hostId: string }[] = [];
  const calls: unknown[] = [];
  const { useStartChat } = loadClient<Any>("client/chat.tsx", [], {
    react,
    modules: {
      "@getpaseo/plugin/client": {
        useHosts: () => [{ serverId: "mini", label: "Mac mini" }, { serverId: "studio", label: "Mac Studio" }],
        useProjects: () => projects,
        useWorkspaces: () => [],
        useAgents: () => [],
        useTranslation: () => ({ t: (key: string) => key }),
        useRpc: () => () => assert.fail("the local daemon must not prepare a remote chat directory"),
        getPaseoClient: (hostId: string) => ({
          workspaces: {
            async create() { throw new Error("Update the host to use projectless workspaces."); },
            async open(path: string) {
              calls.push([hostId, path]);
              return { projectId: "general" };
            },
          },
        }),
      },
      "@getpaseo/plugin/client/ui": { useToast: () => ({ error: assert.fail }) },
      "../shared/chat/folder": { CHAT_DIR_NAME: ".paseo-chat" },
      "./own-host": { useOwnHost: () => "mini" },
    },
  });
  const view = { navigation: { openProject: (project: unknown) => calls.push(project) } };
  const hook = mount(() => useStartChat(view, "/mini/.paseo-chat"), {});
  await Promise.all([hook.tree().start("studio"), hook.tree().start("studio")]);
  assert.equal(hook.tree().startingHost, "studio");
  projects = [{ id: "general", hostId: "mini" }];
  hook.update({});
  assert.deepEqual(calls, [["studio", "~/.paseo-chat"]]);
  const remote = { id: "general", hostId: "studio" };
  projects = [...projects, remote];
  hook.update({});
  assert.equal(hook.tree().startingHost, null);
  assert.deepEqual(calls, [["studio", "~/.paseo-chat"], remote]);
});

test("a host card folds the whole host, counts its running sessions and has a menu for that host only", () => {
  const { react, mount } = createReact();
  const calls: string[] = [];
  const folds: [string[], boolean][] = [];
  const toggles: string[] = [];
  const only: boolean[] = [];
  const host = { serverId: "studio", label: "Mac Studio", status: "online" };
  const agents = [
    { ref: { key: "a1", hostId: "studio" }, status: "running", background: false },
    { ref: { key: "a2", hostId: "studio" }, status: "idle", background: false },
    { ref: { key: "a3", hostId: "mini" }, status: "running", background: false },
  ];
  const { HostCard } = loadClient<Any>("client/nested-sidebar.tsx", ["HostCard"], {
    react,
    modules: {
      "./sidebar-visibility": sidebarVisibility,
      "./popup-menu": popupStub(react as Any),
      "./team/count-ring": { CountRing: "CountRing" },
      "../shared/project-order": projectOrder,
      "./marks": stubModule({ isAgentTurnActive: (status: string) => status === "running", HostAttentionMarks: "HostAttentionMarks" }),
      "./collapsed-store": { setRowsCollapsed: (keys: string[], folded: boolean) => folds.push([keys, folded]), setRowCollapsed() {}, useCollapsed: () => [new Set(), () => {}], useExpanded: () => new Set() },
      "@getpaseo/plugin/client": {
        useHosts: () => [host],
        useAgents: (query: { where(a: unknown): boolean }) => agents.filter(query.where),
        useTranslation: () => ({ t: (key: string, params?: Record<string, unknown>) => params ? `${key} ${Object.values(params).join(",")}` : key }),
      },
    },
  });
  const ctx = (collapsed: string[] = []) => ({
    p: {}, reordering: false, compact: false, guard: (fn: () => void) => fn,
    collapsed: new Set(collapsed), toggle: (key: string) => toggles.push(key),
    agentRefs: new Map(agents.map((a) => [a.ref.key, a.ref])),
  });
  const props = {
    hostId: "studio", empty: true, projectKeys: [] as string[], attention: undefined, only: false,
    onOnly: (next: boolean) => only.push(next),
    launcher: { startingHost: null, start: async (id: string) => calls.push(id) },
    children: "rows", ctx: ctx(),
  };
  const view = mount(HostCard, props);
  const byLabel = (label: string) => findAll(view.tree(), (el) => el.props.accessibilityLabel === label);
  // An empty host offers a chat on that host only.
  byLabel("startChat · Mac Studio")[0].props.onPress();
  assert.deepEqual(calls, ["studio"]);
  // Running sessions of this host only, shown on the header.
  assert.equal(findAll(view.tree(), (el) => el.props.testID === "host-running")[0].props.count, 1);
  // The header folds the host under its own key; folded, its rows are not drawn.
  byLabel("Mac Studio")[0].props.onPress();
  assert.deepEqual(toggles, ["host:studio"]);
  view.update({ ...props, empty: false, projectKeys: ["p1", "p2"], ctx: ctx(["host:studio"]) });
  assert.equal(byLabel("hostFolded Mac Studio").length, 1);
  assert.equal(textOf(view.tree()).includes("rows"), false);
  assert.equal(byLabel("hostProjects 2").length, 1);
  // The menu: fold this host's projects, then show only this host.
  view.update({ ...props, empty: false, projectKeys: ["p1", "p2"], ctx: ctx() });
  assert.equal(textOf(view.tree()).includes("rows"), true);
  byLabel("hostMenu Mac Studio")[0].props.onPress();
  byLabel("hostFoldProjects")[0].props.onPress();
  assert.deepEqual(plain(folds), [[["p1", "p2"], true]]);
  byLabel("hostMenu Mac Studio")[0].props.onPress();
  byLabel("hostOnly")[0].props.onPress();
  assert.deepEqual(only, [true]);
  // Folded projects open again, together with the host itself.
  view.update({ ...props, empty: false, projectKeys: ["p1", "p2"], ctx: ctx(["p1", "p2"]) });
  byLabel("hostMenu Mac Studio")[0].props.onPress();
  byLabel("hostUnfoldProjects")[0].props.onPress();
  assert.deepEqual(plain(folds[1]), [["p1", "p2", "host:studio"], false]);
  // Offline: the card keeps its header and menu, but none of its rows, and no new chat.
  host.status = "offline";
  view.update({ ...props, empty: false, projectKeys: ["p1", "p2"], ctx: ctx() });
  assert.equal(textOf(view.tree()).includes("rows"), false);
  assert.equal(textOf(view.tree()).includes("hostDisconnectedBody"), true);
  byLabel("hostMenu Mac Studio")[0].props.onPress();
  assert.equal(byLabel("hostFoldProjects").length, 0);
  assert.equal(byLabel("hostOnly").length, 1);
  assert.equal(byLabel("startChat")[0].props.disabled, true);
  view.update({ ...props, ctx: ctx() });
  assert.equal(byLabel("startChat · Mac Studio").length, 0);
  // Folded, it hides the project count too.
  view.update({ ...props, empty: false, projectKeys: ["p1", "p2"], ctx: ctx(["host:studio"]) });
  assert.equal(byLabel("hostProjects 2").length, 0);
  // Reconnecting says so; back online, the rows return.
  host.status = "connecting";
  view.update({ ...props, empty: false, projectKeys: ["p1", "p2"], ctx: ctx() });
  assert.equal(textOf(view.tree()).includes("hostConnectingBody"), true);
  host.status = "online";
  view.update({ ...props, empty: false, projectKeys: ["p1", "p2"], ctx: ctx() });
  assert.equal(textOf(view.tree()).includes("rows"), true);
});

test("General saves the chat limit and applies it to each host after its own filter", async () => {
  const { react, mount } = createReact({ runEffects: true });
  const hosts = ["a", "b"].map((serverId) => ({ serverId, label: serverId, status: "online" }));
  const chats = ["a", "b", "a", "b", "a", "a", "b"].map((hostId, id) => ({ hostId, id, key: String(id) }));
  let values = chatSettings.schema.parse({});
  const { ChatSection } = loadClient("client/chat.tsx", [], {
    react,
    modules: {
      "./popup-menu": popupStub(react as Any),
      "./sidebar-visibility": sidebarVisibility,
      "./host-filter": { HostFilter: "HostFilter" },
      "@getpaseo/plugin/client": {
        useAgents: (query: { groupBy?: unknown }) => query.groupBy ? [] : chats,
        useHosts: () => hosts,
        useProjects: () => [],
        useRpc: () => undefined,
        useSettings: () => ({
          status: "ready",
          values,
          revision: "current",
          save: async (next: unknown, revision: string) => {
            assert.equal(revision, "current");
            values = chatSettings.schema.parse(next);
            return true;
          },
        }),
        useTranslation: () => ({ t: (key: string, params?: { n: number }) => params ? `${key} ${params.n}` : key }),
        useWorkspaces: () => [],
      },
      "@getpaseo/plugin/client/ui": { Icon: "Icon", useToast: () => ({}) },
      "../shared/chat/settings": { chatSettings, DEFAULT_CHAT_LIMIT, MAX_CHAT_LIMIT },
      "./collapsed-store": { useCollapsed: () => [new Set(), () => undefined] },
      "./look": { ROW: { minHeight: 36, paddingVertical: 8, gap: 2 } },
      // The folded header ranks states with these; the rest of ./marks stays stubbed.
      "./marks": stubModule({ URGENT: ["needs_input", "failed", "running", "attention"], mostUrgent: () => "done" }),
    },
  });
  const props = { view: { layout: { compact: false, platform: "web" } }, p: {}, chatDir: null, launcher: { startingHost: null } };
  const sidebar = mount(ChatSection, props);
  const shown = () => findAll(sidebar.tree(), (el) => typeName(el) === "ChatRow").map((el) => el.props.reference.id);
  const button = (label: string) => findAll(sidebar.tree(), (el) => el.props.accessibilityRole === "button" && textOf(el) === label)[0];
  const hostToggle = (hostId: string) => findAll(sidebar.tree(), (el) => el.props.accessibilityHint === hostId)[0];

  // Desktop too: each host its first three, and a "more" of its own.
  assert.deepEqual(shown(), [0, 2, 4, 1, 3, 6]);
  assert.equal(textOf(hostToggle("a")), "showMore 1");
  assert.equal(hostToggle("b"), undefined, "a host within the limit has no toggle");
  hostToggle("a").props.onPress();
  assert.deepEqual(shown(), [0, 2, 4, 5, 1, 3, 6]);
  button("showLess").props.onPress();
  assert.deepEqual(shown(), [0, 2, 4, 1, 3, 6]);

  hostToggle("a").props.onPress();
  const limitButton = findAll(sidebar.tree(), (el) => el.props.accessibilityLabel === "visibleChats")[0];
  const limitPopup = () => findAll(sidebar.tree(), (el) => el.type === "PopupMenu")[0];
  assert.equal(limitPopup().props.open, false);
  limitButton.props.onPress();
  assert.equal(limitPopup().props.open, true, "the gear opens a small popup under it");
  // Like the ⋯ menu: one row per limit, the saved one checked; picking one saves it and closes.
  const choice = (n: number) => findAll(limitPopup(), (el) => el.props.accessibilityRole === "radio" && el.props.accessibilityLabel === `chatCount ${n}`)[0];
  assert.deepEqual(findAll(limitPopup(), (el) => el.props.accessibilityRole === "radio").map((el) => el.props.accessibilityLabel),
    ["chatCount 1", "chatCount 3", "chatCount 5", "chatCount 10"]);
  assert.equal(choice(3).props.accessibilityState.checked, true);
  choice(1).props.onPress();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(values.visibleChats, 1);
  assert.equal(limitPopup().props.open, false, "a pick closes the popup");
  assert.deepEqual(shown(), [0, 1], "a new limit folds every host back to it");
  limitButton.props.onPress();
  assert.equal(choice(1).props.accessibilityState.checked, true);
  // A limit saved before this list existed still shows, checked, among the choices.
  values = { ...values, visibleChats: 2 };
  sidebar.update({ ...props, view: { layout: { compact: true, platform: "ios" } } });
  assert.deepEqual(findAll(limitPopup(), (el) => el.props.accessibilityRole === "radio").map((el) => [el.props.accessibilityLabel, el.props.accessibilityState.checked]),
    [["chatCount 1", false], ["chatCount 2", true], ["chatCount 3", false], ["chatCount 5", false], ["chatCount 10", false]]);
  limitPopup().props.onClose();
  assert.deepEqual(shown(), [0, 2, 1, 3]);
  assert.equal(sidebar.tree().props.style.paddingBottom, 8, "the General panel only adds its own padding");
  const [chatList] = findAll(sidebar.tree(), (el) => typeName(el) === "ScrollView");
  assert.equal(chatList.props.style.flexGrow, 0, "a short list does not grow into empty space");
  assert.equal(chatList.props.style.maxHeight, 36 * 4, "long chat lists stay scrollable within the compact cap");
  assert.equal(sidebar.tree().props.style.maxHeight, "35%", "General never outgrows the project tree");
  assert.equal(findAll(chatList, (el) => Boolean(el.props.accessibilityHint)).length, 2, "both host toggles scroll with their chats");
  button("showMore 2").props.onPress();
  assert.deepEqual(shown(), [0, 2, 4, 5, 1, 3]);
  button("showMore 1").props.onPress();
  assert.deepEqual(shown(), [0, 2, 4, 5, 1, 3, 6]);
  const firstHostToggle = findAll(sidebar.tree(), (el) => el.props.accessibilityHint === "a" && textOf(el) === "showLess")[0];
  firstHostToggle.props.onPress();
  assert.deepEqual(shown(), [0, 2, 1, 3, 6], "collapsing the first host leaves the other expanded");
  findAll(sidebar.tree(), (el) => typeName(el) === "HostFilter")[0].props.onSelect("a");
  assert.deepEqual(shown(), [0, 2]);
  assert.ok(button("showMore 2"));
  button("showMore 2").props.onPress();
  findAll(sidebar.tree(), (el) => el.props.accessibilityLabel === "title")[0].props.onPress();
  assert.deepEqual(shown(), [0, 2], "toggling General still resets its expanded list");
});

test("General archives just the conversation, even when it is the last session in its workspace", () => {
  const { react, mount } = createReact();
  const reference = { id: "agent", hostId: "host", key: "agent-key" };
  const workspace = { id: "workspace", hostId: "host", key: "workspace-key" };
  const targets: unknown[] = [];
  const { ChatRow } = loadClient("client/chat.tsx", ["ChatRow"], {
    react,
    modules: {
      "@getpaseo/plugin/client": {
        useAgent: (_ref: unknown, select: (a: unknown) => unknown) => select({ title: "chat", provider: "fixture", status: "idle", workspace }),
        useWorkspace: () => null,
        useTranslation: () => ({ t: (key: string) => key }),
      },
      "@getpaseo/plugin/client/ui": { Icon: "Icon" },
      "../shared/team/archive-rpc": { hasTeamOwnershipHint: () => false },
      "./archive": { useArchive: (target: unknown) => { targets.push(plain(target)); return {}; }, useOpenIfShowing: (_showing: boolean, open: unknown) => open, NO_EMPTIED: { refs: [], worktrees: 0 } },
      "./delete": { useDelete: () => ({}) },
      "./delete-logic": { canDeleteSession: () => true },
      "./look": { ROW: { minHeight: 28, paddingVertical: 4, gap: 0 }, TITLE_LINE: 20 },
    },
  });
  mount(ChatRow, { reference, family: () => ({ descendants: 0, activeBelow: false, emptiesWorkspace: true }),
    subagents: null, folded: false, view: { active: {}, layout: {}, navigation: { openProject() {} } }, p: {} });
  assert.deepEqual(targets, [{ kind: "agent", ref: reference, emptied: { refs: [], worktrees: 0 } }]);
});

test("the sidebar host selector scopes project trees, session groups and General with one selection", () => {
  const { react, mount } = createReact({ runEffects: true });
  const ref = (hostId: string, id: string) => ({ hostId, id, key: `${hostId}:${id}` });
  const a = { ...ref("a", "project"), rootPath: "/repo", displayName: "Repo" };
  const b = { ...a, ...ref("b", "project") };
  const workspace = (project: typeof a, id: string) => ({
    ref: ref(project.hostId, id), project, directory: "/repo", projectRootPath: project.rootPath,
  });
  const workspaces = [workspace(a, "local"), workspace(b, "local"), workspace(a, "worktree"), workspace(b, "worktree")];
  const hostA = { serverId: "a", label: "Studio", status: "online" };
  const hostB = { ...hostA, serverId: "b" };
  let hosts = [hostA, hostB];
  const query = <T,>(rows: T[], opts: { where?: (row: T) => boolean; groupBy?: (row: T) => string } = {}) => {
    const visible = opts.where ? rows.filter(opts.where) : rows;
    const keyOf = opts.groupBy;
    const toRef = (row: T) => (row as { ref?: unknown }).ref ?? row;
    if (!keyOf) return visible.map(toRef);
    const groups = new Map<string, unknown[]>();
    for (const row of visible) {
      const key = keyOf(row);
      groups.set(key, [...(groups.get(key) ?? []), toRef(row)]);
    }
    return [...groups].map(([key, items]) => ({ key, items }));
  };
  const writes: unknown[] = [];
  const save = (value: unknown) => writes.push(value);
  // Rows a host's own directory no longer lists, though the SDK snapshot still has them.
  const gone = new Set<string>();
  const directory = () => ({ hasAgent: () => true, hasWorkspace: (r: { key: string }) => !gone.has(r.key) });
  const mixed = { id: "mixed", name: "Mixed", members: ["b:worktree", "a:worktree"] };
  const other = { id: "other", name: "Remote", members: ["b:grouped"] };
  workspaces.push(workspace(b, "grouped"));
  const hidden = [{ hostId: "b", projectId: "hidden" }];
  const hiddenProject = { ...b, ...ref("b", "hidden"), rootPath: "/hidden" };
  const order = {
    saved: [projectOrderKey("b", "/repo"), projectOrderKey("a", "/repo")],
    nodes: {}, groups: [mixed, other], projectGroups: [], projectNames: {}, hidden,
    save, saveNodes: save, saveGroups: save,
  };
  const { NestedSidebar } = loadClient("client/nested-sidebar.tsx", [], {
    react,
    modules: {
      "react-native": { ...Object.fromEntries(["View", "ScrollView", "Text", "Pressable"].map((name) => [name, name])),
        PanResponder: { create: () => ({ panHandlers: {} }) },
      },
      "@getpaseo/plugin/client": stubModule({
        useHosts: () => hosts,
        useProjects: (opts: Parameters<typeof query<typeof a>>[1]) => query([a, b, hiddenProject], opts),
        useWorkspaces: (opts: Parameters<typeof query<(typeof workspaces)[number]>>[1]) => query(workspaces, opts),
        useAgents: () => [],
        useSettings: () => ({ status: "ready", values: {} }),
        useTranslation: () => ({ t: (key: string) => key }),
      }),
      "./collapsed-store": stubModule({
        useCollapsed: () => [new Set(), save],
        useExpanded: () => new Set(),
        setRowsCollapsed: save,
      }),
      "./own-host": { useOwnHost: () => "a" },
      "./archiving-store": { useArchiving: () => new Set(), isArchiving: () => false },
      "./sidebar-directory": { useSidebarDirectory: directory },
      "./team/host-routes": stubModule({ useTeamHosts: () => [] }),
      "./look": stubModule({ palette: () => ({}) }),
      "./worktrees": { useWorktrees: () => new Map() },
      "./subagent-feed": { useSubagentMap: () => ({ map: new Map() }) },
      "./team/directory-subagents": { useRemoteSubagents: () => () => new Map() },
      "./project-order": stubModule({ useProjectOrder: () => order }),
      "../shared/tree": sidebarTree,
      "../shared/project-order": projectOrder,
      "../shared/project-groups": projectGroups,
      "../shared/session-groups": sessionGroups,
      "../shared/team/view": teamView,
      "../shared/sidebar/settings-logic": sidebarSettingsLogic,
      "./team/sidebar-logic": teamSidebarLogic,
      "./sidebar-visibility": sidebarVisibility,
      "./collapse-logic": sidebarCollapse,
      "./subagent-rows-logic": sidebarSubagents,
    },
  });
  const active = { workspace: workspaces[1].ref };
  const props = { active, theme: { colors: {} }, layout: { compact: false }, navigation: { openProject: save } };
  const sidebar = mount(NestedSidebar, props);
  const elements = (name: string) => findAll(sidebar.tree(), (el) => typeName(el) === name);
  const toolbar = () => elements("View").find(({ props }) =>
    Array.isArray(props.children) && props.children.includes(elements("WorkspaceBarButton")[0]));
  const controls = () => plain(toolbar()?.props.children.filter(Boolean).map(typeName));
  assert.deepEqual(controls(), ["HostFilter", "WorkspaceBarButton", "ListOptions"]);
  assert.equal(findAll(elements("ScrollView")[0], el => typeName(el) === "ListOptions").length, 0);
  const select = (hostId: string | null) => elements("HostFilter")[0].props.onSelect(hostId);
  const projects = () => elements("ProjectBlock").map(({ props }) => [props.project.projectKey, ...props.project.roots.map((node: Any) => node.key)]);
  const groups = () => elements("GroupBlock").map(({ props }) => [props.group.id, ...props.nodes.map((entry: Any) => entry.node.key)]);

  assert.deepEqual(projects(), [["a:project", "a:local"], ["b:project", "b:local"]]);
  assert.deepEqual(groups(), [["mixed", "b:worktree", "a:worktree"], ["other", "b:grouped"]]);
  select("a");
  assert.deepEqual(projects(), [["a:project", "a:local"]]);
  assert.deepEqual(groups(), [["mixed", "a:worktree"]]);
  assert.equal("selectedHostId" in elements("ChatSection")[0].props, false, "General filters its chats on its own");
  assert.equal(elements("WorkspaceBarButton")[0].props.selectedHostId, "a");
  assert.equal(elements("TeamSidebarFeed")[0].props.hostId, "a");
  elements("ProjectBlock")[0].props.ctx.startReorder();
  assert.equal(elements("ListOptions").length, 0);
  assert.equal(elements("ReorderBar")[0].props.canReset, false);
  elements("ReorderBar")[0].props.onReset();
  elements("ReorderBar")[0].props.onDone();

  workspaces.push(workspace(a, "new-a"), workspace(b, "new-b"));
  sidebar.update(props);
  assert.deepEqual(projects(), [["a:project", "a:local", "a:new-a"]]);
  elements("WorkspaceBarButton")[0].props.onHostSelected("b");
  assert.deepEqual(projects(), [["b:project", "b:local", "b:new-b"]]);
  select(null);
  assert.deepEqual(projects(), [["a:project", "a:local", "a:new-a"], ["b:project", "b:local", "b:new-b"]]);
  assert.deepEqual(groups(), [["mixed", "b:worktree", "a:worktree"], ["other", "b:grouped"]]);

  // Host b's directory drops two of its workspaces (one shares its id with a workspace on a).
  gone.add("b:local").add("b:worktree");
  sidebar.update(props);
  assert.deepEqual(projects(), [["a:project", "a:local", "a:new-a"], ["b:project", "b:new-b"]]);
  assert.deepEqual(groups(), [["mixed", "a:worktree"], ["other", "b:grouped"]]);
  gone.clear();
  sidebar.update(props);
  assert.deepEqual(groups(), [["mixed", "b:worktree", "a:worktree"], ["other", "b:grouped"]]);

  select("b");
  hosts = [hostA, { ...hostB, status: "error" }];
  sidebar.update(props);
  assert.equal(elements("HostFilter")[0].props.selectedHostId, null, "the disconnected host is still listed");
  assert.equal(elements("WorkspaceBarButton")[0].props.selectedHostId, null);
  assert.equal(projects().length, 2);
  hosts = [hostA, hostB];
  sidebar.update(props);
  assert.equal(elements("HostFilter")[0].props.selectedHostId, null, "reconnecting does not reapply the old filter");

  select("b");
  hosts = [hostA];
  sidebar.update(props);
  assert.equal(elements("HostFilter").length, 0);
  assert.equal(elements("WorkspaceBarButton").length, 1);
  assert.deepEqual(controls(), ["WorkspaceBarButton", "ListOptions"]);
  hosts = [hostA, hostB];
  sidebar.update(props);
  assert.equal(elements("HostFilter")[0].props.selectedHostId, null);
  assert.equal(props.active, active);
  assert.deepEqual(writes, []);
});

test("another host's ready team records shape its rows, and its team opens through that host's installation", () => {
  const { react, mount } = createReact({ runEffects: true });
  const ref = (hostId: string, id: string) => ({ hostId, id, key: `${hostId}:${id}` });
  const project = (hostId: string) => ({ ...ref(hostId, "project"), rootPath: "/repo", displayName: "Repo" });
  const [pa, pb] = [project("a"), project("b")];
  const workspace = (pr: typeof pa, id: string) => ({ ref: ref(pr.hostId, id), project: pr, directory: "/repo", projectRootPath: "/repo" });
  // Same ids on both hosts: only b's team owns b's rows.
  const workspaces = [workspace(pa, "w-lead"), workspace(pa, "w-ended"), workspace(pb, "w-lead"), workspace(pb, "w-ended")];
  const agent = (ws: (typeof workspaces)[number], id: string) => ({ ref: ref(ws.ref.hostId, id), workspace: ws.ref, parentAgent: null, cwd: "/repo", background: false });
  const agents = [agent(workspaces[0], "lead"), agent(workspaces[2], "lead")];
  const ai = { providerId: "fixture", modelId: null, thinkingOptionId: null, modeId: null };
  const time = "2026-12-18T00:00:00.000Z";
  const draft = (id: string, workspaceId: string) => createTeamDraft({
    id, hostId: "b", projectId: "project", workspaceId, createdAt: time,
    composition: { name: id, goal: "Work", plannerAi: ai, leaderAi: ai, leaderInstructions: "",
      limits: { concurrentMembers: 5, totalMembers: 20, delegationDepth: 3 }, roles: [] },
  });
  const active = { ...draft("active", "w-lead"), status: "active" as const,
    leader: { id: "leader", agentId: "lead", workspaceId: "w-lead", ai, status: "idle" as const, createdAt: time } };
  const ended = { ...draft("ended", "w-ended"), status: "closed" as const, workspaceOwnership: "dedicated" as const, closedAt: time };
  const hostA = { serverId: "a", label: "A", status: "online" };
  const hostB = { serverId: "b", label: "B", status: "online" };
  let teamHosts = [{ hostId: "a", label: "A", status: "ready", records: [] }, { hostId: "b", label: "B", status: "ready", records: [active, ended] }];
  const opened: unknown[] = [];
  const query = <T,>(rows: T[], opts: { where?: (row: T) => boolean; groupBy?: (row: T) => string | string[] } = {}) => {
    const visible = opts.where ? rows.filter(opts.where) : rows;
    const toRef = (row: T) => (row as { ref?: unknown }).ref ?? row;
    if (!opts.groupBy) return visible.map(toRef);
    const groups = new Map<string, unknown[]>();
    for (const row of visible) {
      const keys: unknown = opts.groupBy(row);
      for (const key of Array.isArray(keys) ? keys : [keys]) groups.set(key, [...(groups.get(key) ?? []), toRef(row)]);
    }
    return [...groups].map(([key, items]) => ({ key, items }));
  };
  const order = { saved: [], nodes: {}, groups: [], projectGroups: [], projectNames: {}, hidden: [], save() {}, saveNodes() {}, saveGroups() {} };
  const { NestedSidebar } = loadClient("client/nested-sidebar.tsx", [], {
    react,
    modules: {
      "react-native": { ...Object.fromEntries(["View", "ScrollView", "Text", "Pressable"].map((name) => [name, name])),
        PanResponder: { create: () => ({ panHandlers: {} }) } },
      "@getpaseo/plugin/client": stubModule({
        useHosts: () => [hostA, hostB],
        useProjects: (opts: never) => query([pa, pb], opts),
        useWorkspaces: (opts: never) => query(workspaces, opts),
        useAgents: (opts: never) => query(agents, opts),
        useSettings: () => ({ status: "ready", values: {} }),
        useTranslation: () => ({ t: (key: string) => key }),
      }),
      "./collapsed-store": stubModule({ useCollapsed: () => [new Set(), () => {}], useExpanded: () => new Set() }),
      "./own-host": { useOwnHost: () => "a" },
      "./archiving-store": { useArchiving: () => new Set(), isArchiving: () => false },
      "./sidebar-directory": { useSidebarDirectory: () => ({ hasAgent: () => true, hasWorkspace: () => true }) },
      "./team/host-routes": stubModule({
        useTeamHosts: () => teamHosts,
        getTeamRoute: (hostId: string) => ({ open: (params: unknown) => opened.push([hostId, params]) }),
      }),
      "./look": stubModule({ palette: () => ({}) }),
      "./worktrees": { useWorktrees: () => new Map() },
      "./subagent-feed": { useSubagentMap: () => ({ map: new Map() }) },
      "./team/directory-subagents": { useRemoteSubagents: () => () => new Map() },
      "./project-order": stubModule({ useProjectOrder: () => order }),
      "../shared/tree": sidebarTree,
      "../shared/project-order": projectOrder,
      "../shared/project-groups": projectGroups,
      "../shared/session-groups": sessionGroups,
      "../shared/team/view": teamView,
      "../shared/sidebar/settings-logic": sidebarSettingsLogic,
      "./team/sidebar-logic": teamSidebarLogic,
      "./sidebar-visibility": sidebarVisibility,
      "./collapse-logic": sidebarCollapse,
      "./subagent-rows-logic": sidebarSubagents,
    },
  });
  const props = { active: {}, theme: { colors: {} }, layout: { compact: false }, navigation: {} };
  const sidebar = mount(NestedSidebar, props);
  const ctx = () => findAll(sidebar.tree(), (el) => typeName(el) === "ProjectBlock")[0].props.ctx;
  const node = (key: string) => ({ kind: "workspace", key, agentKey: null, ownsWorkspace: true, children: [] });
  assert.equal(ctx().hideTeamRow(node("b:w-ended")), true, "b's ended dedicated workspace is no stray row");
  assert.equal(ctx().hideTeamRow(node("a:w-ended")), false, "the same id on a is a plain workspace");
  assert.equal(ctx().teams.byAgent("b", "lead")?.team.id, "active");
  assert.equal(ctx().teams.byAgent("a", "lead"), undefined);
  ctx().openTeam(active)();
  assert.deepEqual(plain(opened), [["b", { hostId: "b", projectId: "project", workspaceId: "w-lead", teamId: "active" }]]);
  // Not ready (loading, reconnecting, not installed): nothing is borrowed from a stale snapshot.
  teamHosts = [teamHosts[0], { ...teamHosts[1], status: "loading", records: [] }];
  sidebar.update(props);
  assert.equal(ctx().openTeam(active), undefined);
  assert.equal(ctx().hideTeamRow(node("b:w-ended")), false);
  assert.equal(ctx().teams.byAgent("b", "lead"), undefined);
});

test("list options contains the current bulk fold action and keeps preferences available without parent rows", () => {
  const { react, mount } = createReact();
  const { ListOptions } = loadClient("client/nested-sidebar.tsx", ["ListOptions"], {
    react,
    modules: {
      "./popup-menu": popupStub(react as Any),
      "@getpaseo/plugin/client": stubModule({ useTranslation: () => ({ t: (key: string) => key }) }),
      "./dev-label": { devLabel: "Atrium Dev" },
    },
  });
  const calls: (string | boolean)[] = [];
  const props = {
    p: {}, removedProjects: [], hasRows: true, anyOpen: true, foldByDefault: false, canSetDefault: true,
    onFoldAll: () => calls.push("fold"), onSetDefault: (next: boolean) => calls.push(next),
  };
  const view = mount(ListOptions, props);
  // The ⋯ button opens a small anchored popup, not a centered dialog.
  const menu = () => findAll(view.tree(), el => el.type === "PopupMenu")[0];
  const popup = () => (menu().props.open ? menu() : undefined);
  const open = () => findAll(view.tree(), el => el.props.accessibilityLabel === "listOptions")[0].props.onPress();
  const item = (name: string) => findAll(menu(), el => el.props.accessibilityLabel === name)[0];
  for (const anyOpen of [true, false]) {
    view.update({ ...props, anyOpen });
    open();
    item(anyOpen ? "collapseAll" : "expandAll").props.onPress();
    assert.equal(popup(), undefined);
  }
  view.update({ ...props, hasRows: false });
  open();
  assert.equal(item("collapseAll"), undefined);
  assert.equal(item("expandAll"), undefined);
  assert.equal(findAll(menu(), el => typeName(el) === "HiddenProjects").length, 1);
  item("collapseParentsByDefault").props.onPress();
  assert.deepEqual(calls, ["fold", "fold", true]);
  // A setting flips in place; only actions close the menu.
  assert.notEqual(popup(), undefined);
  assert.equal(findAll(menu(), el => typeName(el) === "MenuSwitch")[0].props.on, false);
});

test("host selector radios distinguish identical labels and use server IDs", () => {
  const { react, mount } = createReact();
  const { HostFilter } = loadClient("client/host-filter.tsx", [], {
    react,
    modules: {
      "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string) => key }) },
      "@getpaseo/plugin/client/ui": { Icon: "Icon" },
      "./popup-menu": popupStub(react as Any),
    },
  });
  const selected: (string | null)[] = [];
  const props = {
    hosts: [{ serverId: "a", label: "Studio", status: "online" }, { serverId: "b", label: "Studio", status: "online" }],
    selectedHostId: null as string | null,
    attention: { all: { reply: 0, finished: 0, issues: [] }, byHost: new Map() },
    onSelect: (id: string | null) => selected.push(id),
    p: {},
  };
  const filter = mount(HostFilter, props);
  const elements = (role: string) => findAll(filter.tree(), (el) => el.props.accessibilityRole === role);
  assert.equal(elements("button")[0].props["aria-expanded"], false);
  elements("button")[0].props.onPress();
  assert.equal(elements("button")[0].props.accessibilityState.expanded, true);
  assert.equal(elements("button")[0].props["aria-expanded"], true);
  const radios = () => elements("radio");
  assert.deepEqual(radios().map(textOf), ["hostFilterAll", "Studio · a", "Studio · b"]);
  assert.deepEqual(radios().map(radio => radio.props["aria-checked"]), [true, false, false]);
  radios()[2].props.onPress();
  filter.update({ ...props, selectedHostId: "b" });
  assert.equal(radios()[2].props.accessibilityState.checked, true);
  assert.deepEqual(radios().map(radio => radio.props["aria-checked"]), [false, false, true]);
  assert.equal(elements("button")[0].props.accessibilityState.expanded, false);
  assert.equal(elements("button")[0].props["aria-expanded"], false);
  elements("button")[0].props.onPress();
  radios()[0].props.onPress();
  assert.deepEqual(selected, ["b", null]);

  for (const status of ["offline", "idle", "connecting", "error"]) {
    filter.update({ ...props, hosts: [props.hosts[0], { ...props.hosts[1], status }] });
    assert.equal(radios()[0].props.disabled, false);
    assert.equal(radios()[1].props.disabled, false);
    assert.equal(radios()[2].props.disabled, true, status);
    assert.equal(radios()[2].props.accessibilityState.disabled, true, status);
    assert.equal(radios()[2].props.onPress, undefined, status);
  }
});
