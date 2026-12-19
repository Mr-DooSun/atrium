import assert from "node:assert/strict";
import { test } from "node:test";
import { mergeSettings, nodeGroupHost, offlineEdits, orderKeyHost, recordOfflineEdit, settingsOwner, splitOrder, splitProjectGroups, staleCopies, takeOfflineEdits, unreachableHost, type SavedSettings } from "../client/project-order-hosts.ts";
import { projectOrderKey, rootsGroup } from "../shared/project-order.ts";

const a1 = projectOrderKey("A", "/a1");
const a2 = projectOrderKey("A", "/a2");
const b1 = projectOrderKey("B", "/b1");
const b2 = projectOrderKey("B", "/b2");
const file = (saved: Partial<SavedSettings>): SavedSettings => ({ order: [], nodes: {}, ...saved });

test("keys name their host; legacy root-only keys and session groups do not", () => {
  assert.equal(orderKeyHost(a1), "A");
  assert.equal(orderKeyHost("/legacy/root"), null);
  assert.equal(nodeGroupHost(rootsGroup(b1)), "B");
  assert.equal(nodeGroupHost("agent-key"), null);
});

test("whichever installation draws, a host's settings come from that host's own file", () => {
  // A drew the sidebar before and kept everything; B's own file has B's newer choices.
  const files = new Map([
    ["A", file({ order: [a2, a1, b1, b2], projectNames: { [a1]: "Alpha", [b1]: "Old B" }, nodes: { [rootsGroup(b1)]: ["x"], session: ["s"] } })],
    ["B", file({ order: [b2, b1], projectNames: { [b1]: "Beta" }, hiddenProjects: [{ hostId: "B", projectId: "p" }] })],
  ]);
  const fromA = mergeSettings("A", files);
  const fromB = mergeSettings("B", files);
  for (const merged of [fromA, fromB]) {
    assert.deepEqual(merged.projectNames, { [a1]: "Alpha", [b1]: "Beta" });
    assert.deepEqual(merged.order.filter(key => orderKeyHost(key) === "B"), [b2, b1]);
    assert.deepEqual(merged.order.filter(key => orderKeyHost(key) === "A"), [a2, a1]);
    assert.deepEqual(merged.hiddenProjects, [{ hostId: "B", projectId: "p" }]);
    // B's own file has no row order for b1 yet: the copy kept by A still shows.
    assert.deepEqual(merged.nodes[rootsGroup(b1)], ["x"]);
  }
  // Session-row orders and session groups stay with the drawing daemon.
  assert.deepEqual(fromA.nodes.session, ["s"]);
  assert.equal(fromB.nodes.session, undefined);
});

test("a host without a reachable file keeps its entries with the drawing daemon", () => {
  const files = new Map([["A", file({ order: [b1, a1] })]]);
  assert.equal(settingsOwner("B", "A", files), "A");
  assert.deepEqual(splitOrder("A", files, [a1, b1]), new Map([["A", [a1, b1]]]));
});

test("a saved order goes to each owner, and moves old copies off other files", () => {
  const files = new Map([["A", file({ order: [a1, b1, b2] })], ["B", file({ order: [] })]]);
  assert.deepEqual(splitOrder("A", files, [a1, b2, b1]), new Map([["A", [a1]], ["B", [b2, b1]]]));
  // Unchanged files are not written.
  assert.deepEqual(splitOrder("A", new Map([["A", file({ order: [a1] })], ["B", file({ order: [b1] })]]), [a1, b1]), new Map());
});

test("project groups follow their host; stale copies are found for clearing", () => {
  const group = (id: string, hostId: string) => ({ id, name: id, hostId, members: [] });
  const files = new Map([["A", file({ projectGroups: [group("g1", "A"), group("g2", "B")] })], ["B", file({})]]);
  assert.deepEqual(splitProjectGroups("A", files, [group("g1", "A"), group("g2", "B")]), new Map([["A", [group("g1", "A")]], ["B", [group("g2", "B")]]]));
  assert.deepEqual(mergeSettings("A", files).projectGroups, [group("g1", "A"), group("g2", "B")]);
  assert.deepEqual(staleCopies("B", files, saved => !!saved.projectGroups?.some(g => g.hostId === "B")), ["A"]);
});

test("an edit saved while its host was away is taken once, when that host's file can be read", () => {
  const away = new Map([["A", file({})]]);
  assert.equal(unreachableHost("B", "A", away), true);
  assert.equal(unreachableHost("A", "A", away), false);
  assert.equal(unreachableHost(null, "A", away), false);
  recordOfflineEdit("A-test", { kind: "name", host: "B", key: b1 });
  recordOfflineEdit("A-test", { kind: "name", host: "B", key: b1 });
  recordOfflineEdit("A-test", { kind: "order", host: "C", key: "C" });
  assert.equal(offlineEdits("A-test").length, 2, "the same edit is kept once");
  const recorder = new Map([["A-test", file({})]]);
  assert.deepEqual(takeOfflineEdits(recorder), [], "nothing while B is still away");
  // Taken by whichever installation draws once both files can be read, with where they were kept.
  const back = new Map([...recorder, ["B", file({ projectNames: { [b1]: "Older" } })]]);
  assert.deepEqual(takeOfflineEdits(back), [{ source: "A-test", edit: { kind: "name", host: "B", key: b1 } }]);
  assert.deepEqual(takeOfflineEdits(back), [], "taken only once");
  assert.deepEqual(offlineEdits("A-test"), [{ kind: "order", host: "C", key: "C" }]);
});
