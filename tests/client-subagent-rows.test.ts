import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  applySubagentEvent,
  descendantAgents,
  doneLine,
  hasRunningSubagents,
  hasSubagentRows,
  moreRunning,
  nodeAgentKey,
  subagentChatRowId,
  subagentRowText,
  subagentsRunningUnder,
  summaryForAgent,
  type SubagentMap,
} from "../client/subagent-rows-logic.ts";
import { focusIndex, groupTools } from "../client/panes/timeline.ts";
import * as Bus from "../client/panes/drop-bus.ts";
import type { SubagentSummary } from "../shared/subagents/rpc.ts";
import type { ChatItem } from "../shared/chat/rpc.ts";
import type { TreeNode } from "../shared/tree.ts";

const summary = (parentId: string, over: Partial<SubagentSummary> = {}): SubagentSummary => ({
  parentId,
  running: [],
  runningTotal: 0,
  failed: [],
  done: null,
  ...over,
});
const running = (id: string, label = id, type?: string) => ({ id, label, type, status: "running" as const });
const failed = (id: string, label = id) => ({ id, label, status: "failed" as const });

const agent = (key: string, children: TreeNode[] = []): TreeNode => ({ kind: "agent", key, ownsWorkspace: true, children });
const workspace = (key: string, agentKey: string | null, children: TreeNode[] = []): TreeNode => ({ kind: "workspace", key, agentKey, children });

test("a snapshot replaces the map; an update sets or drops one parent", () => {
  let map: SubagentMap = new Map([["old", summary("old")]]);
  map = applySubagentEvent(map, { type: "snapshot", summaries: [summary("a"), summary("b", { runningTotal: 1, running: [running("t1")] })] });
  assert.deepEqual([...map.keys()], ["a", "b"]);

  const before = map;
  map = applySubagentEvent(map, { type: "update", parentId: "c", summary: summary("c", { done: { completed: 2, failed: 0, lastAt: "x" } }) });
  assert.notEqual(map, before, "a new map, so React sees the change");
  assert.equal(before.has("c"), false, "the previous map is left as it was");
  assert.equal(map.get("c")?.done?.completed, 2);

  map = applySubagentEvent(map, { type: "update", parentId: "a", summary: null });
  assert.deepEqual([...map.keys()], ["b", "c"]);

  const same = applySubagentEvent(map, { type: "update", parentId: "nobody", summary: null });
  assert.equal(same, map, "dropping an unknown parent changes nothing");

  assert.equal(applySubagentEvent(map, { type: "snapshot", summaries: [] }).size, 0);
});

test("a row's summary is looked up by agent id, on the plugin's own host only", () => {
  const map: SubagentMap = new Map([["agent-1", summary("agent-1", { runningTotal: 1, running: [running("t")] })]]);
  assert.equal(summaryForAgent(map, { id: "agent-1", hostId: "h1" }, "h1")?.parentId, "agent-1");
  assert.equal(summaryForAgent(map, { id: "agent-1", hostId: "h2" }, "h1"), null, "same id on another host");
  assert.equal(summaryForAgent(map, { id: "agent-1", hostId: "h1" }, null), null, "own host unknown yet");
  assert.equal(summaryForAgent(map, undefined, "h1"), null);
  assert.equal(summaryForAgent(map, { id: "agent-2", hostId: "h1" }, "h1"), null);
});

test("running, more-running and done-line counts", () => {
  const six = Array.from({ length: 6 }, (_, i) => running(`t${i}`));
  const busy = summary("p", { running: six, runningTotal: 9 });
  assert.equal(hasRunningSubagents(busy), true);
  assert.equal(moreRunning(busy), 3);
  assert.equal(moreRunning(summary("p", { running: six, runningTotal: 6 })), 0);
  assert.equal(moreRunning(summary("p", { running: six, runningTotal: 2 })), 0, "never negative");

  assert.equal(hasRunningSubagents(null), false);
  assert.equal(hasRunningSubagents(summary("p", { failed: [failed("f")] })), false);
  // runningTotal alone counts (every running one past the drawn rows).
  assert.equal(hasRunningSubagents(summary("p", { runningTotal: 1 })), true);

  assert.equal(doneLine(summary("p")), null);
  assert.equal(doneLine(summary("p", { done: { completed: 0, failed: 0, lastAt: "x" } })), null);
  assert.deepEqual(doneLine(summary("p", { done: { completed: 3, failed: 1, lastAt: "x" } })), { completed: 3, failed: 1 });
});

test("whether a summary draws anything", () => {
  assert.equal(hasSubagentRows(null), false);
  assert.equal(hasSubagentRows(summary("p")), false);
  assert.equal(hasSubagentRows(summary("p", { done: { completed: 0, failed: 0, lastAt: "x" } })), false);
  assert.equal(hasSubagentRows(summary("p", { running: [running("t")], runningTotal: 1 })), true);
  assert.equal(hasSubagentRows(summary("p", { failed: [failed("f")] })), true);
  assert.equal(hasSubagentRows(summary("p", { runningTotal: 2 })), true, "only a more-running line");
  assert.equal(hasSubagentRows(summary("p", { done: { completed: 1, failed: 0, lastAt: "x" } })), true);
});

test("row text: type · label, without saying the type twice", () => {
  assert.equal(subagentRowText({ label: "find the parser", type: "general-purpose" }), "general-purpose · find the parser");
  assert.equal(subagentRowText({ label: "Count f1", type: "Count f1" }), "Count f1");
  assert.equal(subagentRowText({ label: "Explore · tree.ts users", type: "Explore" }), "Explore · tree.ts users");
  assert.equal(subagentRowText({ label: "just a label" }), "just a label");
  assert.equal(subagentRowText({ label: "  ", type: "Explore" }), "Explore");
  assert.equal(subagentRowText({ label: "x", type: "  " }), "x");
  assert.equal(subagentChatRowId("toolu_01"), "tool:toolu_01");
});

test("the agent a row stands for, and the agents under it", () => {
  assert.equal(nodeAgentKey(agent("a")), "a");
  assert.equal(nodeAgentKey(workspace("w", "a")), "a");
  assert.equal(nodeAgentKey(workspace("w", null)), null);
  const tree = workspace("w", "root", [agent("c1", [workspace("w2", "c2", [agent("c3")])]), workspace("w3", null, [agent("c4")])]);
  assert.deepEqual([...descendantAgents(tree)].sort(), ["c1", "c2", "c3", "c4"]);
  assert.deepEqual([...descendantAgents(agent("lone"))], []);
});

test("a folded row shows running when it hides running subagents, its own or below", () => {
  const tree = agent("lead", [workspace("w", "child", [agent("grandchild")])]);
  const runningIn = (...keys: string[]) => (key: string) => keys.includes(key);

  // Open rows hide nothing: their subagent rows and child rows speak for themselves.
  assert.equal(subagentsRunningUnder(tree, false, runningIn("lead", "grandchild")), false);

  assert.equal(subagentsRunningUnder(tree, true, runningIn("lead")), true, "its own rows fold away with it");
  assert.equal(subagentsRunningUnder(tree, true, runningIn("child")), true);
  assert.equal(subagentsRunningUnder(tree, true, runningIn("grandchild")), true, "an ancestor folds a deeper agent");
  assert.equal(subagentsRunningUnder(tree, true, runningIn()), false);
  assert.equal(subagentsRunningUnder(tree, true, runningIn("elsewhere")), false);

  // A workspace row standing for one agent folds that agent's subagents.
  assert.equal(subagentsRunningUnder(workspace("w", "solo"), true, runningIn("solo")), true);
  assert.equal(subagentsRunningUnder(workspace("w", null), true, runningIn("solo")), false);
});

// ── Pane focus ────────────────────────────────────────────────────────

const tool = (id: string, status = "completed"): ChatItem => ({ id, seq: 0, kind: "tool", text: "Agent", toolName: "Agent", status });
const msg = (id: string): ChatItem => ({ id, seq: 0, kind: "assistant", text: "hi" });

test("focusIndex finds a row, or the tool group it was folded into", () => {
  const entries = groupTools([msg("m1"), tool("tool:a"), msg("m2"), tool("tool:b"), tool("tool:c"), msg("m3")]).reverse();
  assert.equal(focusIndex(entries, "tool:a"), entries.findIndex((e) => e.id === "tool:a"));
  const group = entries.findIndex((e) => e.id === "group:tool:b");
  assert.ok(group >= 0);
  assert.equal(focusIndex(entries, "tool:c"), group, "a call inside a group lands on the group");
  assert.equal(focusIndex(entries, "tool:b"), group);
  assert.equal(focusIndex(entries, "tool:older"), -1, "not loaded: not found");
  assert.equal(focusIndex([], "tool:a"), -1);
});

afterEach(() => Bus.resetDropBus());

test("openInPanes with a focus leaves a request for that agent's pane", () => {
  const ref = { kind: "agent" as const, key: "h:a", hostId: "h", id: "a" };
  let heard = 0;
  Bus.subscribePaneFocus(() => heard++);
  Bus.openInPanes({ kind: "atrium.session", agent: ref, focus: "tool:toolu_1" });
  const focus = Bus.getPaneFocus("h:a");
  assert.equal(focus?.rowId, "tool:toolu_1");
  assert.equal(Bus.getPaneFocus("h:other"), null, "other panes see nothing");
  assert.equal(heard, 1);

  // Clicking the same row again is a new request (scrolls again); clearing the old one keeps it.
  const again = Bus.requestPaneFocus("h:a", "tool:toolu_1");
  assert.notEqual(again.seq, focus!.seq);
  Bus.clearPaneFocus(focus!.seq);
  assert.equal(Bus.getPaneFocus("h:a")?.seq, again.seq);
  Bus.clearPaneFocus(again.seq);
  assert.equal(Bus.getPaneFocus("h:a"), null);
});

test("payloads without a focus still open as before and ask for nothing", () => {
  const ref = { kind: "agent" as const, key: "h:a", hostId: "h", id: "a" };
  const got: unknown[] = [];
  Bus.onOpenInPanes((p) => got.push(p));
  Bus.openInPanes({ kind: "atrium.session", agent: ref, title: "Lead" });
  assert.equal(got.length, 1);
  assert.equal(Bus.getPaneFocus("h:a"), null);
});

test("a focus request goes stale when no pane takes it in time", () => {
  const f = Bus.requestPaneFocus("h:a", "tool:x", 1_000);
  assert.equal(Bus.isPaneFocusStale(f, 1_000 + Bus.PANE_FOCUS_TTL_MS), false);
  assert.equal(Bus.isPaneFocusStale(f, 1_001 + Bus.PANE_FOCUS_TTL_MS), true);
});
