import { test } from "node:test";
import assert from "node:assert/strict";
import { buildTree, workspacesEmptiedBy, type TreeInput, type TreeNode } from "../shared/tree.ts";

function input(spec: {
  workspaces: Array<[key: string, project: string, parentAgent?: string]>;
  agents: Array<[key: string, workspace: string, parent?: string]>;
}): TreeInput {
  return {
    workspaces: spec.workspaces.map(([key]) => key),
    agents: spec.agents.map(([key]) => key),
    workspaceProject: new Map(spec.workspaces.map(([key, project]) => [key, project])),
    workspaceParentAgent: new Map(spec.workspaces.map(([key, , parent]) => [key, parent ?? null])),
    agentWorkspace: new Map(spec.agents.map(([key, workspace]) => [key, workspace])),
    agentParent: new Map(spec.agents.map(([key, , parent]) => [key, parent ?? null])),
  };
}

// Compact shape: "w:key" / "a:key" with children.
function shape(nodes: readonly TreeNode[]): unknown[] {
  return nodes.map((node) => {
    const label = `${node.kind === "workspace" ? "w" : "a"}:${node.key}`;
    return node.children.length ? { [label]: shape(node.children) } : label;
  });
}

test("current archon data: all four workers are direct children of the orchestrator", () => {
  const tree = buildTree(
    input({
      workspaces: [
        ["paseo-q", "archon"],
        ["gemini", "archon"],
        ["spawn", "archon"],
        ["study", "archon"],
      ],
      agents: [
        ["me", "paseo-q"],
        ["orch", "spawn"],
        ["claude1", "gemini", "orch"],
        ["codex1", "gemini", "orch"],
        ["claude2", "spawn", "orch"],
        ["codex2", "spawn", "orch"],
        ["s", "study"],
      ],
    }),
  );
  // The worktree is not a level: codex1/claude1 sit beside codex2/claude2.
  assert.deepEqual(shape(tree[0].roots), [
    "w:paseo-q",
    { "w:spawn": ["a:claude1", "a:codex1", "a:claude2", "a:codex2"] },
    "w:study",
  ]);
  const spawn = tree[0].roots[1];
  assert.equal(spawn.kind === "workspace" && spawn.agentKey, "orch");
  // The worktree's diff is drawn once: on its first agent only.
  const owns = Object.fromEntries(
    spawn.children.map((n) => [n.key, n.kind === "agent" && n.ownsWorkspace]),
  );
  assert.deepEqual(owns, { claude1: true, codex1: false, claude2: false, codex2: false });
});

test("siblings sharing a worktree are drawn together", () => {
  const tree = buildTree(
    input({
      workspaces: [
        ["main", "p"],
        ["wt", "p"],
      ],
      agents: [
        ["orch", "main"],
        ["x1", "wt", "orch"],
        ["m1", "main", "orch"],
        ["x2", "wt", "orch"],
        ["m2", "main", "orch"],
      ],
    }),
  );
  assert.deepEqual(shape(tree[0].roots), [{ "w:main": ["a:x1", "a:x2", "a:m1", "a:m2"] }]);
});

test("depth follows parentage only, at any depth and across workspaces", () => {
  const tree = buildTree(
    input({
      workspaces: [
        ["w0", "p"],
        ["w1", "p"],
        ["w2", "p"],
      ],
      agents: [
        ["a0", "w0"],
        ["a1", "w1", "a0"],
        ["a2", "w1", "a1"],
        ["a3", "w2", "a2"],
        ["a4", "w0", "a3"],
      ],
    }),
  );
  assert.deepEqual(shape(tree[0].roots), [
    { "w:w0": [{ "a:a1": [{ "a:a2": [{ "a:a3": ["a:a4"] }] }] }] },
  ]);
});

test("independent roots in one workspace are siblings; unknown parent counts as root", () => {
  const tree = buildTree(
    input({
      workspaces: [["w", "p"]],
      agents: [
        ["x", "w"],
        ["y", "w", "gone"],
      ],
    }),
  );
  assert.deepEqual(shape(tree[0].roots), ["w:w", "a:y"]);
  assert.equal(tree[0].roots[0].kind === "workspace" && tree[0].roots[0].sharedWorkspace, true);
});

test("empty workspace created by an agent sits under that agent", () => {
  const tree = buildTree(
    input({
      workspaces: [
        ["w0", "p"],
        ["fresh", "p", "a0"],
        ["loose", "p"],
      ],
      agents: [["a0", "w0"]],
    }),
  );
  assert.deepEqual(shape(tree[0].roots), [{ "w:w0": ["w:fresh"] }, "w:loose"]);
});

test("parent cycles do not hide agents", () => {
  const tree = buildTree(
    input({
      workspaces: [["w", "p"]],
      agents: [
        ["a", "w", "b"],
        ["b", "w", "a"],
      ],
    }),
  );
  const text = JSON.stringify(shape(tree[0].roots));
  assert.ok(text.includes("a:a") || text.includes('"w:w"'), text);
  assert.ok(text.includes("b"), text);
});

test("a child started from another project's session is a root of its own project", () => {
  const tree = buildTree(
    input({
      workspaces: [
        ["archonWs", "archon"],
        ["pluginWs", "plugin"],
      ],
      agents: [
        ["orch", "archonWs"],
        ["handoff", "pluginWs", "orch"],
        ["worker", "pluginWs", "handoff"],
      ],
    }),
  );
  const byProject = Object.fromEntries(tree.map((p) => [p.projectKey, shape(p.roots)]));
  assert.deepEqual(byProject, {
    archon: ["w:archonWs"],
    plugin: [{ "w:pluginWs": ["a:worker"] }],
  });
});

test("archiving a row also takes the workspaces its subtree leaves empty", () => {
  const spec = input({
    workspaces: [
      ["root", "p"],
      ["wt1", "p"],
      ["wt2", "p"],
      ["fresh", "p", "child"],
    ],
    agents: [
      ["lead", "root"],
      ["child", "wt1", "lead"],
      ["grand", "wt2", "child"],
      ["stay", "wt2"],
    ],
  });
  const tree = buildTree(spec);
  const rootRow = tree[0].roots.find((n) => n.key === "root")!;
  // The workspace row's own workspace is archived by the row itself; wt2 still holds "stay".
  assert.deepEqual(workspacesEmptiedBy(rootRow, spec.agentWorkspace).sort(), ["fresh", "wt1"]);

  const childRow = rootRow.children.find((n) => n.key === "child")!;
  assert.deepEqual(workspacesEmptiedBy(childRow, spec.agentWorkspace).sort(), ["fresh", "wt1"]);
});

test("an agent row empties its own workspace only when it is the last one there", () => {
  const spec = input({
    workspaces: [["w", "p"], ["side", "p"]],
    agents: [
      ["y", "w"],
      ["x", "w"],
      ["sub", "side", "x"],
    ],
  });
  const row = buildTree(spec)[0].roots.find((n) => n.key === "x")!;
  // "y" keeps w alive; "side" only held x's sub-agent.
  assert.deepEqual(workspacesEmptiedBy(row, spec.agentWorkspace), ["side"]);
});

test("team planner and leader do not wrap existing chats or claim their descendants", () => {
  const spec = input({
    workspaces: [["w", "project"]],
    agents: [["existing", "w"], ["existing-child", "w", "existing"], ["planner", "w"], ["leader", "w"], ["member", "w", "leader"]],
  });
  const roots = buildTree(spec)[0].roots;
  assert.deepEqual(shape(roots), [{ "w:w": ["a:existing-child"] }, "a:planner", { "a:leader": ["a:member"] }]);
  assert.deepEqual(workspacesEmptiedBy(roots[0], spec.agentWorkspace), []);
  assert.deepEqual(workspacesEmptiedBy(roots[1], spec.agentWorkspace), []);
  assert.deepEqual(workspacesEmptiedBy(roots[2], spec.agentWorkspace), []);
});
