import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  applySubagentEvent,
  countSubagentsUnder,
  descendantAgents,
  hasRunningSubagents,
  hasSubagentRows,
  moreRunning,
  nodeAgentKey,
  subagentChatRowId,
  subagentGuideColumns,
  SUBAGENT_TEXT_MAX,
  subagentRowShown,
  subagentRowText,
  subagentsRunningUnder,
  soloActivityByParent,
  soloShown,
  soloActivityGroups,
  subagentLookup,
  summaryForAgent,
  type SubagentMap,
} from "../client/subagent-rows-logic.ts";
import { entryHolds, focusIndex, groupTools, type DisplayEntry } from "../client/panes/timeline.ts";
import { alignOffset, createFocusScroll, FOCUS_ALIGN_MS, FOCUS_RETRY_MS } from "../client/panes/focus-scroll.ts";
import { createReact, findAll, loadClient, stubModule, typeName, popupStub } from "./helpers/client-sandbox.ts";
import { chatSettings, DEFAULT_CHAT_LIMIT, MAX_CHAT_LIMIT } from "../shared/chat/settings.ts";
import * as Bus from "../client/panes/drop-bus.ts";
import type { SubagentSummary } from "../shared/subagents/rpc.ts";
import type { ChatItem } from "../shared/chat/rpc.ts";
import type { TreeNode } from "../shared/tree.ts";
import { sidebarText } from "../client/sidebar-strings.ts";

const summary = (parentId: string, over: Partial<SubagentSummary> = {}): SubagentSummary => ({
  parentId,
  running: [],
  runningTotal: 0,
  failed: [],
  done: null,
  ...over,
});

test("a subagent row is tagged as a one-off subagent and opens the parent's regular chat, never panes", () => {
  const parent = { kind: "agent", id: "parent", key: "host:parent", hostId: "host" };
  const panes: unknown[] = [];
  let chatOpens = 0;
  const { SubagentRows } = loadClient("client/subagent-rows.tsx", [], {
    modules: {
      "@getpaseo/plugin/client": {
        useAgent: () => "Parent",
        useTranslation: () => ({
          t: (key: keyof typeof sidebarText.resources.en, args: Record<string, string> = {}) =>
            sidebarText.resources.en[key].replace(/\{\{(\w+)\}\}/g, (_match, name: string) => args[name]),
        }),
      },
      "./subagent-rows-logic": { moreRunning, soloShown, subagentRowShown, subagentRowText },
      "./panes/drop-bus": { openInPanes: (payload: unknown) => panes.push(payload) },
    },
  });
  const props = {
    parent, onOpenParent: () => chatOpens++,
    summary: summary(parent.id, { running: [{ id: "call-1", label: "general-purpose · Review", type: "general-purpose", status: "running" }], runningTotal: 3 }),
    placement: { indent: 0, guides: [], laneColor: null }, p: {},
  };
  const [line, more] = findAll(SubagentRows(props), (el) => typeName(el) === "SubagentLine").map((el) => el.props);
  assert.equal(line.tag, "Subagent");
  assert.equal(line.text, "Review", "the generic type gives way to the tag");
  assert.equal(line.label, "Subagent, one-off, takes no messages: general-purpose · Review. Open Parent");
  line.onPress();
  more.onPress();
  assert.equal(chatOpens, 2);
  assert.equal(panes.length, 0);
});

test("a row drops only a generic type in front of its text", () => {
  assert.equal(subagentRowShown({ label: "general-purpose · find the parser", type: "general-purpose" }), "find the parser");
  assert.equal(subagentRowShown({ label: "Explore · find the parser", type: "Explore" }), "Explore · find the parser");
  assert.equal(subagentRowShown({ label: "general-purpose", type: "general-purpose" }), "general-purpose", "never empty");
  assert.equal(subagentRowShown({ label: "Count f1", type: "Count f1" }), "Count f1");
  assert.equal(subagentRowShown({ label: "just a label" }), "just a label");
});

test("openInPanes with a subagent opens it in that parent pane's dock", async () => {
  const Dock = await import("../client/panes/subagent-dock-store.ts");
  Dock.resetSubagentDocks();
  Bus.openInPanes({ kind: "atrium.session", agent: { kind: "agent", id: "p", key: "h:p", hostId: "h" } as never, subagent: { id: "call-9", label: "Explore" } });
  assert.equal(Dock.getSubagentDock("h:p")?.id, "call-9");
  Bus.openInPanes({ kind: "atrium.session", agent: { kind: "agent", id: "p", key: "h:p", hostId: "h" } as never });
  assert.equal(Dock.getSubagentDock("h:p")?.id, "call-9", "a plain open leaves the dock as it is");
  Dock.resetSubagentDocks();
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

test("running and more-running counts", () => {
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
});

test("whether a summary draws anything", () => {
  assert.equal(hasSubagentRows(null), false);
  assert.equal(hasSubagentRows(summary("p")), false);
  assert.equal(hasSubagentRows(summary("p", { done: { completed: 0, failed: 0, lastAt: "x" } })), false);
  assert.equal(hasSubagentRows(summary("p", { running: [running("t")], runningTotal: 1 })), true);
  assert.equal(hasSubagentRows(summary("p", { failed: [failed("f")] })), false);
  assert.equal(hasSubagentRows(summary("p", { runningTotal: 2 })), true, "only a more-running line");
  assert.equal(hasSubagentRows(summary("p", { done: { completed: 1, failed: 0, lastAt: "x" } })), false);
});

test("row text: the server's label as is, never prefixed again, never over 120 (R2-S4)", () => {
  // The server joins "type · description" itself; the client adds nothing.
  assert.equal(subagentRowText({ label: "Explore · tree.ts users", type: "Explore" }), "Explore · tree.ts users");
  assert.equal(subagentRowText({ label: "Count f1", type: "Count f1" }), "Count f1");
  assert.equal(subagentRowText({ label: "just a label" }), "just a label");
  // A 120-char title clipped by the server: the label no longer starts with "type · ", and the type
  // must still not be put in front of it.
  const title = "T".repeat(120);
  const clipped = `${title.slice(0, 119)}…`;
  assert.equal(subagentRowText({ label: clipped, type: title }), clipped);
  assert.ok(subagentRowText({ label: clipped, type: title }).length <= SUBAGENT_TEXT_MAX);
  // Defensive: an over-long label is clipped here too.
  const long = subagentRowText({ label: "x".repeat(300), type: "Explore" });
  assert.equal(long.length, SUBAGENT_TEXT_MAX);
  assert.ok(long.endsWith("…"));
  // The type only stands in for an empty label.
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

test("folded parent counts only running subagents, including nested and overflow ones", () => {
  const tree = workspace("w", "root", [agent("child"), workspace("empty", null)]);
  const summaries = new Map([
    ["root", summary("root", { runningTotal: 3, running: [running("a"), running("b"), running("c")] })],
    ["child", summary("child", { runningTotal: 8, running: [running("d")], failed: [failed("e")], done: { completed: 2, failed: 1, lastAt: "x" } })],
    ["unrelated", summary("unrelated", { runningTotal: 99 })],
  ]);
  const get = (key: string) => summaries.get(key) ?? null;
  assert.equal(countSubagentsUnder(workspace("w", "root"), get), 3);
  assert.equal(countSubagentsUnder(agent("root"), get), 3);
  assert.equal(countSubagentsUnder(tree, get), 11);
  summaries.set("root", summary("root", { done: { completed: 3, failed: 0, lastAt: "x" } }));
  assert.equal(countSubagentsUnder(workspace("w", "root"), get), 0);
  assert.equal(countSubagentsUnder(tree, get), 8);
  assert.equal(countSubagentsUnder(workspace("empty", null), get), 0);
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

test("tree lines through subagent lines: continuing ancestors, then the parent's own when children follow", () => {
  assert.deepEqual(subagentGuideColumns([true, false, true], false), [0, 2]);
  assert.deepEqual(subagentGuideColumns([true, false, true], true), [0, 2, 3]);
  assert.deepEqual(subagentGuideColumns([], true), [0]);
  assert.deepEqual(subagentGuideColumns([], false), []);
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

test("payloads without a focus still open as before and ask for no row", () => {
  const ref = { kind: "agent" as const, key: "h:a", hostId: "h", id: "a" };
  const got: unknown[] = [];
  Bus.onOpenInPanes((p) => got.push(p));
  Bus.openInPanes({ kind: "atrium.session", agent: ref, title: "Lead" });
  assert.equal(got.length, 1);
  assert.equal(Bus.getPaneFocus("h:a")?.rowId ?? null, null);
});

test("a plain open of the same parent supersedes a row asked for before (S8)", () => {
  const ref = { kind: "agent" as const, key: "h:a", hostId: "h", id: "a" };
  Bus.openInPanes({ kind: "atrium.session", agent: ref, focus: "tool:running" });
  const first = Bus.getPaneFocus("h:a")!;
  Bus.openInPanes({ kind: "atrium.session", agent: ref });
  const latest = Bus.getPaneFocus("h:a")!;
  assert.equal(latest.rowId, null, "the pane will open without scrolling");
  assert.ok(latest.seq > first.seq);
  Bus.clearPaneFocus(first.seq);
  assert.equal(Bus.getPaneFocus("h:a")?.seq, latest.seq, "clearing the old request leaves the new one");
});

test("a focus request goes stale when no pane takes it in time", () => {
  const f = Bus.requestPaneFocus("h:a", "tool:x", 1_000);
  assert.equal(Bus.isPaneFocusStale(f, 1_000 + Bus.PANE_FOCUS_TTL_MS), false);
  assert.equal(Bus.isPaneFocusStale(f, 1_001 + Bus.PANE_FOCUS_TTL_MS), true);
});

test("entryHolds: a plain row by id, a group by any of its calls", () => {
  const [group] = groupTools([tool("tool:a"), tool("tool:b")]);
  assert.equal(entryHolds(group, "tool:a"), true);
  assert.equal(entryHolds(group, "tool:b"), true);
  assert.equal(entryHolds(group, group.id), false, "the group's own key is not a chat row");
  assert.equal(entryHolds(msg("m"), "m"), true);
  assert.equal(entryHolds(msg("m"), "tool:a"), false);
});

/** A fake list and clock for the focus scroll. */
function harness(initial: DisplayEntry[]) {
  let entries = initial;
  const calls: string[] = [];
  const timers = new Map<number, () => void>();
  let next = 0;
  const scroll = createFocusScroll(
    () => entries,
    () => ({
      scrollToIndex: ({ index }) => calls.push(`index ${index}`),
      scrollToOffset: ({ offset }) => calls.push(`offset ${offset}`),
    }),
    {
      set: (fn, ms) => {
        assert.equal(ms, FOCUS_RETRY_MS);
        timers.set(++next, fn);
        return next;
      },
      clear: (handle) => timers.delete(handle as number),
    },
  );
  const fire = () => {
    const pending = [...timers.values()];
    timers.clear();
    for (const fn of pending) fn();
  };
  return { scroll, calls, timers, fire, setEntries: (e: DisplayEntry[]) => (entries = e) };
}

test("focus scroll: scrolls to the entry, or reports a row that isn't loaded", () => {
  const h = harness([msg("m2"), tool("tool:a"), msg("m1")]);
  assert.equal(h.scroll.start(1, "tool:a"), 1);
  assert.equal(h.scroll.start(2, "tool:missing"), -1);
  assert.deepEqual(h.calls, ["index 1"]);
});

test("focus scroll: one retry, aimed again at fire time where the row is now (M7)", () => {
  const h = harness([msg("m2"), tool("tool:a"), msg("m1")]);
  h.scroll.start(1, "tool:a");
  h.scroll.failed({ index: 1, averageItemLength: 40 });
  h.scroll.failed({ index: 1, averageItemLength: 40 });
  assert.equal(h.timers.size, 1, "a second failure before the retry adds nothing");
  // New rows arrived at the bottom meanwhile: the row moved from index 1 to 3.
  h.setEntries([msg("m4"), msg("m3"), msg("m2"), tool("tool:a"), msg("m1")]);
  h.fire();
  assert.deepEqual(h.calls, ["index 1", "offset 40", "index 3"]);
  h.scroll.failed({ index: 3, averageItemLength: 40 });
  assert.equal(h.timers.size, 0, "the retry failing too ends it: no loop");
});

test("focus scroll: a newer request or a plain open cancels the pending retry (M7)", () => {
  const h = harness([tool("tool:b"), msg("m"), tool("tool:a")]);
  h.scroll.start(1, "tool:a");
  h.scroll.failed({ index: 2, averageItemLength: 30 });
  h.scroll.start(2, "tool:b");
  assert.equal(h.timers.size, 0, "A's retry is gone");
  h.fire();
  assert.deepEqual(h.calls, ["index 2", "offset 60", "index 0"]);

  h.scroll.failed({ index: 0, averageItemLength: 30 });
  h.scroll.cancel();
  assert.equal(h.timers.size, 0);
});

test("focus scroll: a retry whose row disappeared does nothing", () => {
  const h = harness([msg("m"), tool("tool:a")]);
  h.scroll.start(1, "tool:a");
  h.scroll.failed({ index: 1, averageItemLength: 20 });
  h.setEntries([msg("fresh snapshot")]);
  h.fire();
  assert.deepEqual(h.calls, ["index 1", "offset 20"]);
});

test("focus scroll: a call inside a group is jumped to, then aligned once it has laid out (R2-M4)", () => {
  const entries = groupTools([msg("m1"), tool("tool:a"), tool("tool:b"), tool("tool:c"), msg("m2")]).reverse();
  const calls: string[] = [];
  const timers = new Map<number, { fn: () => void; ms: number }>();
  let next = 0;
  const scroll = createFocusScroll(
    () => entries,
    () => ({
      scrollToIndex: ({ index, animated }) => calls.push(`index ${index}${animated ? "" : " jump"}`),
      scrollToOffset: ({ offset }) => calls.push(`offset ${offset}`),
    }),
    { set: (fn, ms) => (timers.set(++next, { fn, ms }), next), clear: (h) => timers.delete(h as number) },
  );
  const fire = () => {
    const due = [...timers.values()];
    timers.clear();
    for (const { fn } of due) fn();
  };
  const group = entries.findIndex((e) => e.kind === "toolGroup");
  scroll.start(7, "tool:a");
  assert.deepEqual(calls, [`index ${group} jump`], "no animation, so the call is measured where it lands");

  let aligned = 0;
  scroll.innerReady(6, () => aligned++);
  assert.equal(timers.size, 0, "another request's call is ignored");
  scroll.innerReady(7, () => aligned++);
  scroll.innerReady(7, () => aligned++);
  assert.equal(timers.size, 1, "laid out again before settling: one alignment, rescheduled");
  assert.equal([...timers.values()][0].ms, FOCUS_ALIGN_MS);
  fire();
  assert.equal(aligned, 1);

  // A newer request cancels a pending alignment.
  scroll.innerReady(7, () => aligned++);
  scroll.start(8, "tool:c");
  fire();
  assert.equal(aligned, 1);

  // After a retry scroll the call is aligned again, since the retry moved the list.
  scroll.innerReady(8, () => aligned++);
  scroll.failed({ index: group, averageItemLength: 50 });
  fire();
  assert.equal(aligned, 2, "the alignment already pending ran");
  fire();
  assert.equal(aligned, 3, "the retry scroll scheduled one more, since it moved the list");

  // A plain row (not in a group) still scrolls with animation.
  calls.length = 0;
  scroll.start(9, "m1");
  assert.deepEqual(calls, [`index ${entries.findIndex((e) => e.id === "m1")}`]);
});

test("alignOffset: the scroll that centres the call, in the inverted chat list", () => {
  const frame = { y: 100, height: 400 }; // middle at 300
  // The call sits 150px above the middle: an inverted list scrolls toward older rows (larger offset).
  assert.equal(alignOffset({ y: 140, height: 20 }, frame, 1000), 1150);
  // Below the middle: back toward newer rows, never past 0.
  assert.equal(alignOffset({ y: 440, height: 20 }, frame, 1000), 850);
  assert.equal(alignOffset({ y: 440, height: 20 }, frame, 50), 0);
  // Already centred (within a few px): nothing to do.
  assert.equal(alignOffset({ y: 288, height: 20 }, frame, 1000), null);
  // A list that isn't inverted moves the other way.
  assert.equal(alignOffset({ y: 140, height: 20 }, frame, 1000, false), 850);
});

// ── General section, folded (R2-S5) ──

function loadGeneral(options: { indicators: string[]; collapsed: boolean; running: boolean; work?: boolean }) {
  const { react, mount } = createReact();
  const URGENT = ["needs_input", "failed", "running", "attention"];
  const chats = [{ hostId: "h", id: "c1", key: "h:c1" }];
  const workspaces = options.indicators.map((indicator, i) => ({
    key: `w${i}`, projectRootPath: "/chat", background: false, archivingAt: null, indicator,
  }));
  const { ChatSection } = loadClient("client/chat.tsx", [], {
    react,
    modules: {
      "./popup-menu": popupStub(react as never),
      "@getpaseo/plugin/client": {
        useAgents: (query: { groupBy?: unknown }) => (query.groupBy ? [] : chats),
        useHosts: () => [{ serverId: "h", label: "h" }],
        useProjects: () => [],
        useRpc: () => undefined,
        useSettings: () => ({ status: "ready", values: chatSettings.schema.parse({}), revision: "r", save: async () => true }),
        useTranslation: () => ({ t: (key: string) => key }),
        useWorkspaces: (query: { where?: (w: unknown) => boolean }) => workspaces.filter((w) => query.where?.(w) ?? true),
      },
      "@getpaseo/plugin/client/ui": { Icon: "Icon", Modal: Object.assign(() => null, { Content: "ModalContent" }), useToast: () => ({}) },
      "../shared/chat/settings": { chatSettings, DEFAULT_CHAT_LIMIT, MAX_CHAT_LIMIT },
      "../shared/chat/folder": { isChatFolder: () => true, CHAT_DIR_NAME: ".paseo-chat" },
      "./sidebar-directory": { useSidebarDirectory: () => ({ hasAgent: () => true, hasWorkspace: () => true }) },
      "./collapsed-store": { useCollapsed: () => [new Set(options.collapsed ? ["atrium:general"] : []), () => undefined] },
      "./look": { ROW: { minHeight: 36, paddingVertical: 8 } },
      "./marks": stubModule({
        URGENT,
        mostUrgent: (...buckets: unknown[]) => URGENT.find((level) => buckets.includes(level)) ?? "done",
      }),
      "./subagent-rows-logic": stubModule({
        hasRunningSubagents: (s: { runningTotal: number } | null) => !!s && s.runningTotal > 0,
        hasSubagentRows: () => false,
      }),
    },
  });
  const summary = options.running ? { parentId: "c1", running: [], runningTotal: 1, failed: [], done: null } : null;
  const solo = options.work ? new Map([["h:c1", [{ kind: "soloBackground", count: 2 }]]]) : undefined;
  const props = { view: { layout: { compact: false } }, p: {}, chatDir: "/chat", launcher: { startingHost: null }, subagents: () => summary, solo };
  const header = mount(ChatSection, props).tree();
  return findAll(header, (el) => typeName(el) === "StatusMark").map((el) => el.props.bucket);
}

test("a folded General header shows its chats' most urgent state, subagents included", () => {
  assert.deepEqual(loadGeneral({ indicators: ["done", "running"], collapsed: true, running: false }), ["running"]);
  assert.deepEqual(loadGeneral({ indicators: ["running", "failed"], collapsed: true, running: false }), ["failed"]);
  assert.deepEqual(loadGeneral({ indicators: ["done"], collapsed: true, running: true }), ["running"], "an idle chat whose subagents run");
  assert.deepEqual(loadGeneral({ indicators: ["done"], collapsed: true, running: false }), [], "nothing urgent: no mark");
  assert.deepEqual(loadGeneral({ indicators: ["done"], collapsed: true, running: false, work: true }), ["running"]);
  assert.deepEqual(loadGeneral({ indicators: ["failed"], collapsed: true, running: false, work: true }), ["failed"]);
  // Open, the header has no mark of its own (each chat row shows its state).
  assert.deepEqual(
    loadGeneral({ indicators: ["running"], collapsed: false, running: true }).length,
    0,
  );
});

test("focus scroll: an alignment's async measures check the request when they come back (R3-M4)", () => {
  const entries = groupTools([msg("m"), tool("tool:a"), tool("tool:b")]).reverse();
  const timers = new Map<number, () => void>();
  let next = 0;
  const scroll = createFocusScroll(
    () => entries,
    () => ({ scrollToIndex: () => undefined, scrollToOffset: () => undefined }),
    { set: (fn) => (timers.set(++next, fn), next), clear: (h) => timers.delete(h as number) },
  );
  const fire = () => {
    const due = [...timers.values()];
    timers.clear();
    for (const fn of due) fn();
  };
  const guards: (() => boolean)[] = [];
  scroll.start(1, "tool:a");
  scroll.innerReady(1, (current) => guards.push(current));
  fire();
  assert.equal(guards.length, 1);
  assert.equal(guards[0](), true, "still the request in flight");
  scroll.start(2, "tool:b"); // a newer click while A's measures are out
  assert.equal(guards[0](), false, "A's measures land after B started: no scroll");

  scroll.innerReady(2, (current) => guards.push(current));
  fire();
  assert.equal(guards[1](), true);
  scroll.cancel(); // a plain open
  assert.equal(guards[1](), false);
});

/** The sandbox runtime plus effects that run when their deps change, after refs are attached. */
function effectRuntime() {
  const base = createReact();
  const deps = new Map<number, readonly unknown[] | undefined>();
  let pending: (() => void)[] = [];
  let slot = 0;
  const react = {
    ...base.react,
    useEffect(fn: () => void, list?: readonly unknown[]) {
      base.react.useEffect();
      const key = slot++;
      const prev = deps.get(key);
      if (!deps.has(key) || !list || !prev || list.some((value, i) => !Object.is(value, prev[i]))) pending.push(fn);
      deps.set(key, list);
    },
  };
  const flush = () => {
    const due = pending;
    pending = [];
    for (const fn of due) fn();
  };
  return { react, mount: base.mount, startRender: () => (slot = 0), flush };
}

test("a call already on screen is measured again for a new request, with no layout event (R3-M3)", () => {
  const runtime = effectRuntime();
  const { ToolLine } = loadClient("client/panes/chat-rows.tsx", ["ToolLine"], {
    react: runtime.react,
    modules: {
      "react-native": new Proxy({ Platform: { select: (o: { default: unknown }) => o.default } } as Record<string, unknown>, {
        get: (target, key) => (key in target ? target[key as string] : typeof key === "string" ? key : undefined),
      }),
      "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string) => key }) },
      "@getpaseo/plugin/client/ui": { Icon: "Icon", Markdown: "Markdown" },
    },
  });
  const told: string[] = [];
  const view = { name: "row" };
  const props = (focusSeq: number | undefined) => ({
    item: tool("tool:a"),
    p: {},
    inGroup: true,
    lit: focusSeq !== undefined,
    focusSeq,
    onLaidOut: focusSeq === undefined ? undefined : (row: unknown) => told.push(`${focusSeq}:${(row as typeof view).name}`),
  });
  const render = (component: (p: unknown) => unknown) => (p: unknown) => {
    runtime.startRender();
    return component(p);
  };
  const line = runtime.mount(render(ToolLine as (p: unknown) => unknown), props(undefined));
  // React attaches the ref before effects run.
  const attach = () => (line.tree().props.ref.current = view);
  attach();
  runtime.flush();
  assert.deepEqual(told, [], "not the requested call: nothing to measure");

  line.update(props(1));
  attach();
  runtime.flush();
  assert.deepEqual(told, ["1:row"], "became the requested call while already mounted");

  line.update(props(1));
  attach();
  runtime.flush();
  assert.deepEqual(told, ["1:row"], "a re-render for the same request doesn't measure again");

  line.update(props(2));
  attach();
  runtime.flush();
  assert.deepEqual(told, ["1:row", "2:row"], "the same call asked for again: measured again");

  // Layout events still report (geometry that changes after, e.g. the group opening).
  line.tree().props.onLayout();
  assert.deepEqual(told, ["1:row", "2:row", "2:row"]);
});

test("a folded General header follows General's own host filter, like its count (R3-S1)", () => {
  const { react, mount } = createReact({ runEffects: true });
  const URGENT = ["needs_input", "failed", "running", "attention"];
  const chats = [{ hostId: "a", id: "ca", key: "a:ca" }, { hostId: "b", id: "cb", key: "b:cb" }];
  const workspaces = [
    { key: "wa", ref: { hostId: "a" }, projectRootPath: "/chat", background: false, archivingAt: null, indicator: "failed" },
    { key: "wb", ref: { hostId: "b" }, projectRootPath: "/chat", background: false, archivingAt: null, indicator: "done" },
  ];
  let collapsed = new Set<string>();
  const { ChatSection } = loadClient("client/chat.tsx", [], {
    react,
    modules: {
      "./popup-menu": popupStub(react as never),
      "@getpaseo/plugin/client": {
        useAgents: (query: { groupBy?: unknown }) => (query.groupBy ? [] : chats),
        useHosts: () => [{ serverId: "a", label: "a", status: "online" }, { serverId: "b", label: "b", status: "online" }],
        useProjects: () => [],
        useRpc: () => undefined,
        useSettings: () => ({ status: "ready", values: chatSettings.schema.parse({}), revision: "r", save: async () => true }),
        useTranslation: () => ({ t: (key: string) => key }),
        useWorkspaces: (query: { where?: (w: unknown) => boolean }) => workspaces.filter((w) => query.where?.(w) ?? true),
      },
      "./host-filter": { HostFilter: "HostFilter" },
      "@getpaseo/plugin/client/ui": { Icon: "Icon", Modal: Object.assign(() => null, { Content: "ModalContent" }), useToast: () => ({}) },
      "../shared/chat/settings": { chatSettings, DEFAULT_CHAT_LIMIT, MAX_CHAT_LIMIT },
      "../shared/chat/folder": { isChatFolder: () => true, CHAT_DIR_NAME: ".paseo-chat" },
      "./sidebar-directory": { useSidebarDirectory: () => ({ hasAgent: () => true, hasWorkspace: () => true }) },
      "./collapsed-store": { useCollapsed: () => [collapsed, () => undefined] },
      "./look": { ROW: { minHeight: 36, paddingVertical: 8 } },
      "./marks": stubModule({ URGENT, mostUrgent: (...b: unknown[]) => URGENT.find((l) => b.includes(l)) ?? "done" }),
      "./subagent-rows-logic": stubModule({
        hasRunningSubagents: (s: { runningTotal: number } | null) => !!s && s.runningTotal > 0,
        hasSubagentRows: () => false,
      }),
    },
  });
  // Host a: a failed chat. Host b: idle, but its chat's subagents run.
  const subagents = (chat: { hostId: string }) =>
    chat.hostId === "b" ? { parentId: "cb", running: [], runningTotal: 1, failed: [], done: null } : null;
  const props = { view: { layout: { compact: false } }, p: {}, chatDir: "/chat", launcher: { startingHost: null }, subagents };
  const section = mount(ChatSection, props);
  const marks = () => findAll(section.tree(), (el) => typeName(el) === "StatusMark").map((el) => el.props.bucket);
  // The filter sits in the open panel; a folded panel keeps the host it last chose.
  const select = (hostId: string | null) => {
    const folded = collapsed;
    collapsed = new Set();
    section.update(props);
    findAll(section.tree(), (el) => typeName(el) === "HostFilter")[0].props.onSelect(hostId);
    collapsed = folded;
    section.update(props);
  };

  const chatKeys = () => findAll(section.tree(), (el) => typeName(el) === "ChatRow").map((el) => el.props.reference.key);
  assert.deepEqual(chatKeys(), ["a:ca", "b:cb"]);
  select("b");
  assert.deepEqual(chatKeys(), ["b:cb"]);
  collapsed = new Set(["atrium:general"]);
  section.update(props);
  assert.equal(findAll(section.tree(), (el) => typeName(el) === "HostFilter").length, 0, "folded, General shows no filter");
  assert.deepEqual(marks(), ["running"], "only host b: its running subagents, not host a's failure");

  // Host a only: its failure, and host b's subagents no longer count.
  select("a");
  assert.deepEqual(marks(), ["failed"]);

  // All hosts: the most urgent of both.
  select(null);
  assert.deepEqual(marks(), ["failed"]);
  workspaces[0].indicator = "done";
  section.update(props);
  assert.deepEqual(marks(), ["running"]);
});

test("room under a team map card: running lines plus the overflow line, none when nothing runs", async () => {
  const { subagentLinesHeight, SUBAGENT_LINE_PITCH, SUBAGENT_LINES_TOP } = await import("../client/subagent-rows-logic.ts");
  const row = (id: string) => ({ id, label: id, status: "running" as const });
  const base = { parentId: "p", failed: [], done: null };
  assert.equal(subagentLinesHeight(null), 0);
  assert.equal(subagentLinesHeight({ ...base, running: [], runningTotal: 0 }), 0);
  assert.equal(subagentLinesHeight({ ...base, running: [row("a")], runningTotal: 1 }), SUBAGENT_LINES_TOP + SUBAGENT_LINE_PITCH);
  assert.equal(subagentLinesHeight({ ...base, running: [row("a"), row("b")], runningTotal: 9 }), SUBAGENT_LINES_TOP + 3 * SUBAGENT_LINE_PITCH);
});

test("subagent lookup reads each host's own stream and never mixes the same id across hosts", () => {
  const own = new Map([["p", summary("p", { running: [running("own")] })]]);
  const remote = new Map([["p", summary("p", { running: [running("remote")], runningTotal: 1 })], ["q", summary("q", { running: [running("q")] })]]);
  const lookup = subagentLookup(own, "mini", (hostId) => (hostId === "studio" ? remote : new Map()));
  assert.equal(lookup({ id: "p", hostId: "mini" })?.running[0]?.id, "own");
  assert.equal(lookup({ id: "p", hostId: "studio" })?.running[0]?.id, "remote", "same id on another host reads that host");
  assert.equal(lookup({ id: "q", hostId: "studio" })?.parentId, "q");
  assert.equal(lookup({ id: "q", hostId: "mini" }), null, "a remote summary never answers for the own host");
  assert.equal(lookup({ id: "p", hostId: "laptop" }), null, "a host without Atrium has none");
  assert.equal(lookup(undefined), null);
  // While the own host is unknown, the own map answers for nobody.
  assert.equal(subagentLookup(own, null, () => new Map())({ id: "p", hostId: "mini" }), null);
});

const soloRef = (hostId: string, id: string) => ({ kind: "agent" as const, id, hostId, key: hostId + ":" + id });

test("solo activity separates direct children, provider calls and work owned by each session", () => {
  const parent = soloRef("local", "p");
  const child = soloRef("local", "c");
  const groups = soloActivityGroups({ background: false, parentAgent: parent, backgroundWork: { count: 3 } }, true)
    .map(key => ({ key, items: [child] }));
  const ownWork = soloActivityGroups({ background: false, backgroundWork: { count: 2 } }, false);
  groups.push(...ownWork.map(key => ({ key, items: [parent] })));
  const summaries = new Map([[parent.id, summary(parent.id, { running: [running("call")], runningTotal: 9 })]]);
  const activity = soloActivityByParent([parent, child], groups, subagentLookup(summaries, "local", () => new Map()));
  assert.deepEqual(activity.get(parent.key), [
    { kind: "soloChildren", count: 1 },
    { kind: "soloSubagents", count: 9 },
    { kind: "soloBackground", count: 2 },
  ]);
  assert.deepEqual(activity.get(child.key), [{ kind: "soloBackground", count: 3 }]);
  const withoutTeam = soloActivityByParent([parent, child], groups, subagentLookup(summaries, "local", () => new Map()), ref => ref.key === parent.key);
  assert.deepEqual([...withoutTeam.keys()], [child.key]);
});

test("solo activity keeps remote Paseo data separate from local provider calls with the same id", () => {
  const local = soloRef("local", "p");
  const remote = soloRef("remote", "p");
  const groups = soloActivityGroups({ background: false, parentAgent: remote }, true)
    .map(key => ({ key, items: [soloRef("remote", "child")] }));
  const summaries = new Map([[local.id, summary(local.id, { running: [running("call")] })]]);
  const activity = soloActivityByParent([local, remote], groups, subagentLookup(summaries, "local", () => new Map()));
  assert.deepEqual(activity.get(remote.key), [{ kind: "soloChildren", count: 1 }]);
  assert.deepEqual(activity.get(local.key), [{ kind: "soloSubagents", count: 1 }]);
  assert.deepEqual([...soloActivityByParent([local, remote], groups, subagentLookup(summaries, null, () => new Map())).keys()], [remote.key]);
  assert.equal(soloActivityByParent([], groups, subagentLookup(summaries, "local", () => new Map())).size, 0);
});

test("idle solo parent tracks count changes on the same ref and loses its last node at zero", () => {
  const parent = soloRef("local", "p");
  const read = (count?: number) => {
    const groups = soloActivityGroups({ background: false, parentAgent: null, backgroundWork: { count } }, false)
      .map(key => ({ key, items: [parent] }));
    return soloActivityByParent([parent], groups, () => null).get(parent.key);
  };
  assert.deepEqual(read(1), [{ kind: "soloBackground", count: 1 }]);
  assert.deepEqual(read(12), [{ kind: "soloBackground", count: 12 }]);
  for (const count of [0, undefined, -1, NaN]) assert.equal(read(count), undefined);
  assert.deepEqual(soloActivityGroups({ background: false, parentAgent: parent }, false), []);
  assert.deepEqual(soloActivityGroups({ background: true, parentAgent: parent, backgroundWork: { count: 1 } }, true), []);
});

test("a background-only activity line opens its parent without a provider call or team", () => {
  let opened = 0;
  const { SubagentRows } = loadClient("client/subagent-rows.tsx", [], {
    modules: {
      "@getpaseo/plugin/client": {
        useAgent: () => "Parent",
        useTranslation: () => ({
          t: (key: keyof typeof sidebarText.resources.en, args: Record<string, string>) =>
            sidebarText.resources.en[key].replace(/\{\{(\w+)\}\}/g, (_, name: string) => args[name]),
        }),
      },
      "./subagent-rows-logic": { moreRunning, soloShown, subagentRowShown, subagentRowText },
    },
  });
  const props = { parent: soloRef("local", "p"), summary: null, onOpenParent: () => ++opened };
  const lines = (solo: unknown[]) => findAll(SubagentRows({ ...props, solo }), el => typeName(el) === "SubagentLine");
  const [row] = lines([{ kind: "soloBackground", count: 12 }]);
  assert.equal(row.props.label, "Background tasks 12 · Open Parent");
  row.props.onPress();
  assert.equal(opened, 1);
  assert.equal(lines([]).length, 0);
});

test("the directory reads existing summaries only for their source host and drops lost or disabled feeds", () => {
  const { react, mount } = createReact({ runEffects: true });
  const feed = loadClient("client/subagent-feed.tsx", [], {
    react, modules: { "./subagent-rows-logic": { applySubagentEvent },
      "@getpaseo/plugin/client": { useSubscription: () => assert.fail("directory must not open a stream") } },
  });
  const h = mount((host: string | null) => feed.useSubagentMap(host).feed, "host" as string | null);
  const event = { type: "snapshot", summaries: [summary("one", { runningTotal: 1 })] };
  h.tree().props.onEvent(event);
  assert.equal(feed.useExistingSubagents("host").size, 1);
  assert.equal(feed.useExistingSubagents("other").size, 0);
  h.update("other");
  assert.equal(feed.useExistingSubagents("other").size, 0);
  assert.equal(feed.useExistingSubagents("host").size, 0);
  h.tree().props.onEvent(event);
  h.tree().props.onLost();
  assert.equal(feed.useExistingSubagents("other").size, 0);
  h.tree().props.onEvent(event);
  h.update(null);
  assert.equal(h.tree(), null);
  assert.equal(feed.useExistingSubagents("other").size, 0);
});

test("a replacement snapshot keeps subagent rows from disappearing during a brief disconnect", () => {
  const { react, mount } = createReact({ runEffects: true });
  const timers = new Map<number, () => void>();
  let id = 0;
  let dropped = 0;
  let received = 0;
  const { SubagentFeed } = loadClient("client/subagent-feed.tsx", [], {
    react,
    globals: {
      setTimeout: (callback: () => void) => { timers.set(++id, callback); return id; },
      clearTimeout: (timer: number) => timers.delete(timer),
    },
  });
  const h = mount(SubagentFeed, { onEvent: () => received++, onLost: () => dropped++ });
  h.tree().props.onLost();
  assert.equal(dropped, 0);
  assert.equal(h.tree().props.delay, 1_000);
  h.tree().props.retry();
  assert.equal(h.tree().props.delay, 2_000);
  h.tree().props.onEvent({ type: "snapshot", summaries: [] });
  assert.equal(received, 1);
  assert.equal(timers.size, 0, "the restored stream cancels the grace timer");
  h.tree().props.onLost();
  for (const run of timers.values()) run();
  assert.equal(dropped, 1, "an extended disconnect clears the stale rows");
});

test("soloShown: the mini map leaves out what the rows right below it already show", () => {
  const all = [
    { kind: "soloChildren" as const, count: 1 },
    { kind: "soloSubagents" as const, count: 2 },
    { kind: "soloBackground" as const, count: 3 },
  ];
  // Project tree: child sessions are rows below, subagents have their own rows.
  assert.deepEqual(soloShown(all, true), [{ kind: "soloBackground", count: 3 }]);
  // General chats list root chats only: the child count is the only sign of them.
  assert.deepEqual(soloShown(all, false), [{ kind: "soloChildren", count: 1 }, { kind: "soloBackground", count: 3 }]);
  assert.deepEqual(soloShown(undefined, true), []);
});
