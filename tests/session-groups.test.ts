import "./helpers/isolated-home.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  MAX_GROUPS,
  addToGroup,
  cleanGroups,
  createGroup,
  deleteGroup,
  groupOf,
  moveGroup,
  newGroupId,
  orderMembers,
  removeFromGroups,
  renameGroup,
  setSessionGroups,
  splitGroups,
  type SessionGroup,
} from "../shared/session-groups.ts";
import { getProjectOrder } from "../shared/project-order.ts";
import type { TreeNode } from "../shared/tree.ts";

const agent = (key: string, children: TreeNode[] = []): TreeNode => ({ kind: "agent", key, ownsWorkspace: true, children });
const ws = (key: string, agentKey: string | null, children: TreeNode[] = []): TreeNode => ({ kind: "workspace", key, agentKey, children });
const g = (id: string, members: string[], name = id): SessionGroup => ({ id, name, members });

test("a session is in one group at a time: adding moves it", () => {
  const groups = [g("a", ["x", "y"]), g("b", ["z"])];
  const next = addToGroup(groups, "b", "x");
  assert.deepEqual(next, [g("a", ["y"]), g("b", ["z", "x"])]);
  assert.equal(groupOf(next, "x"), "b");
  assert.equal(groupOf(next, "nope"), null);
});

test("adding to a group that is gone changes nothing", () => {
  const groups = [g("a", ["x"])];
  assert.deepEqual(addToGroup(groups, "gone", "x"), groups);
});

test("creating a group takes the session out of its old one; blank names make nothing", () => {
  const groups = [g("a", ["x"])];
  assert.deepEqual(createGroup(groups, "b", "  Review  ", "x"), [g("a", []), g("b", ["x"], "Review")]);
  assert.deepEqual(createGroup(groups, "b", "   ", "x"), groups);
  assert.deepEqual(createGroup(groups, "a", "Dup", "x"), groups, "an id in use is refused");
});

test("no more than MAX_GROUPS groups", () => {
  const full = Array.from({ length: MAX_GROUPS }, (_, i) => g(`g${i}`, []));
  assert.equal(createGroup(full, "extra", "Extra").length, MAX_GROUPS);
});

test("rename, remove, delete and move", () => {
  const groups = [g("a", ["x"]), g("b", ["y"])];
  assert.equal(renameGroup(groups, "a", " New ")[0].name, "New");
  assert.equal(renameGroup(groups, "a", "  ")[0].name, "a");
  assert.deepEqual(removeFromGroups(groups, "y"), [g("a", ["x"]), g("b", [])]);
  assert.deepEqual(deleteGroup(groups, "a"), [g("b", ["y"])]);
  assert.deepEqual(moveGroup(groups, "b", -1).map((x) => x.id), ["b", "a"]);
  assert.deepEqual(moveGroup(groups, "a", -1).map((x) => x.id), ["a", "b"]);
});

test("ordering members keeps the ones not shown now at the end", () => {
  const groups = [g("a", ["x", "gone", "y", "z"])];
  assert.deepEqual(orderMembers(groups, "a", ["z", "x", "y"])[0].members, ["z", "x", "y", "gone"]);
});

test("moving a group while filtered keeps other groups in their saved slots", () => {
  const groups = [g("a", ["a:one"]), g("foreign", ["b:one"]), g("mixed", ["a:two", "b:two"]), g("empty", [])];
  const visible = new Set(["a", "mixed"]);
  assert.deepEqual(moveGroup(groups, "mixed", -1, visible), [groups[2], groups[1], groups[0], groups[3]]);
  assert.deepEqual(moveGroup(groups, "a", 1, visible), [groups[2], groups[1], groups[0], groups[3]]);
  assert.deepEqual(moveGroup(groups, "mixed", 1, visible), groups);
  assert.deepEqual(moveGroup(groups, "foreign", 1, visible), groups);
});

test("cleanGroups drops bad entries, repeated ids and a key in a second group", () => {
  const cleaned = cleanGroups([
    g("a", ["x", "x", "y"]),
    { id: "", name: "no id", members: [] },
    g("a", ["z"]),
    "junk",
    g("b", ["y", "w"]),
  ]);
  assert.deepEqual(cleaned, [g("a", ["x", "y"]), g("b", ["w"])]);
  assert.deepEqual(cleanGroups(undefined), []);
});

test("splitGroups takes grouped sessions out of the trees, with the rows under them", () => {
  const blocks = [
    { projectKey: "p1", roots: [agent("a1", [agent("a1.1")]), ws("w2", "a2")] },
    { projectKey: "p2", roots: [agent("b1")] },
  ];
  const { blocks: out, groups } = splitGroups(blocks, [g("G", ["b1", "a1", "gone"])]);
  assert.deepEqual(out[0].roots.map((n) => n.key), ["w2"]);
  assert.equal(out[0].grouped, 1);
  assert.deepEqual(out[1].roots, []);
  assert.equal(out[1].grouped, 1);
  const list = groups.get("G")!;
  assert.deepEqual(list.map((n) => [n.node.key, n.projectKey]), [["b1", "p2"], ["a1", "p1"]]);
  assert.deepEqual(list[1].node.children.map((n) => n.key), ["a1.1"], "the nested row goes along");
});

test("a nested session can be grouped on its own, apart from its parent", () => {
  const blocks = [{ projectKey: "p", roots: [agent("a", [agent("child"), agent("other")])] }];
  const { blocks: out, groups } = splitGroups(blocks, [g("G", ["child"])]);
  assert.deepEqual(out[0].roots[0].children.map((n) => n.key), ["other"]);
  assert.deepEqual(groups.get("G")!.map((n) => n.node.key), ["child"]);
});

test("a parent and its child in different groups each show in their own", () => {
  const blocks = [{ projectKey: "p", roots: [agent("a", [agent("child")])] }];
  const { groups } = splitGroups(blocks, [g("G1", ["a"]), g("G2", ["child"])]);
  assert.deepEqual(groups.get("G1")![0].node.children, []);
  assert.deepEqual(groups.get("G2")!.map((n) => n.node.key), ["child"]);
});

test("without groups the trees keep their identity", () => {
  const roots = [agent("a")];
  const { blocks: out } = splitGroups([{ projectKey: "p", roots }], [g("G", ["elsewhere"])]);
  assert.equal(out[0].roots, roots);
  assert.equal(out[0].grouped, 0);
});

test("group ids are short and differ", () => {
  assert.match(newGroupId(), /^g[0-9a-z]+$/);
  assert.notEqual(newGroupId(1, 0.1), newGroupId(1, 0.2));
});

test("the daemon keeps groups with the sidebar order and cleans what it is sent", async () => {
  type Handler = (input: unknown) => Promise<unknown>;
  const handlers = new Map<string, Handler>();
  const server = { handle(contract: { name: string }, h: Handler) { handlers.set(contract.name, h); } } as unknown as PluginServerContext;
  const { registerProjectOrder } = await import("../server/project-order.ts");
  registerProjectOrder(server);
  const before = (await handlers.get(getProjectOrder.name)!({})) as { groups: SessionGroup[] };
  assert.deepEqual(before.groups, []);
  await handlers.get(setSessionGroups.name)!({ groups: [g("a", ["x", "x"], "A"), g("b", ["x", "y"], "B")] });
  const after = (await handlers.get(getProjectOrder.name)!({})) as { groups: SessionGroup[] };
  assert.deepEqual(after.groups, [g("a", ["x"], "A"), g("b", ["y"], "B")]);
});
