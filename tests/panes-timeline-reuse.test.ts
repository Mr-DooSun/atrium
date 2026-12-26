// Rows that did not change keep their object from one update to the next, so a pane's memoised rows
// skip them; anything that did change must never be left showing its old self.
import { test } from "node:test";
import assert from "node:assert/strict";
import { applyOlder, applyTimelineEvent, displayItems, groupTools, reuseEntries, type DisplayEntry, type TimelineEvent, type Timelines } from "../client/panes/timeline.ts";
import type { ChatItem } from "../shared/chat/rpc.ts";
import { createReact, findAll, loadClient } from "./helpers/client-sandbox.ts";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const say = (seq: number, text: string, messageId: string): ChatItem => ({ id: `live:${seq}`, seq, kind: "assistant", text, messageId });
const tool = (seq: number, status = "completed", summary = "ls"): ChatItem => ({ id: `tool:${seq}`, seq, kind: "tool", text: "Bash", toolName: "Bash", status, tool: { type: "shell", summary } });
const snapshot = (items: ChatItem[], epoch = "e", agentId = "a"): TimelineEvent => ({ type: "snapshot", agentId, epoch, items, hasMore: true });
const append = (...items: ChatItem[]): TimelineEvent => ({ type: "append", agentId: "a", epoch: "e", items });
const plain = (state: Timelines, agentId = "a") => groupTools(displayItems(state.get(agentId)!.items)).reverse();

/** A pane's rows over a series of updates; every step is checked against a fresh conversion. */
function pane() {
  let state: Timelines = new Map();
  let rows: readonly DisplayEntry[] = [];
  const show = (next: Timelines, agentId = "a") => {
    state = next;
    const before = new Set(rows);
    const fresh = plain(state, agentId);
    rows = reuseEntries(rows, fresh);
    assert.deepEqual(rows, fresh);
    return rows.filter((row) => !before.has(row)).map((row) => row.id);
  };
  return { show, event: (event: TimelineEvent) => show(applyTimelineEvent(state, event), event.agentId), state: () => state, rows: () => rows };
}
const history = () => [say(1, "First ", "m1"), say(2, "reply", "m1"), tool(3), tool(4), say(5, "Second ", "m2"), say(6, "reply", "m2"), tool(7), tool(8), say(9, "Third", "m3")];

test("a streamed chunk replaces only the row it joins", () => {
  const p = pane();
  p.event(snapshot(history()));
  assert.deepEqual(p.event(append(say(10, " more", "m3"))), ["live:9"]);
  assert.deepEqual(p.event(append(say(11, "New", "m4"))), ["live:11"]);
  assert.deepEqual(p.event(append(tool(12, "running"))), ["tool:12"]);
  assert.deepEqual(p.event(append(tool(13, "running"))), ["group:tool:12"], "a second call turns the line into a group");
});

test("a tool that finishes updates its group, and only that one", () => {
  const p = pane();
  p.event(snapshot([...history(), tool(10, "running"), tool(11, "running")]));
  assert.deepEqual(p.event(append({ ...tool(11), seq: 12 })), ["group:tool:10"]);
  assert.deepEqual(p.event(append({ ...tool(3, "failed"), seq: 13 })), ["group:tool:3"], "an earlier group too");
  assert.deepEqual(p.event(append({ ...tool(3, "failed", "ls -la"), seq: 14 })), ["group:tool:3"], "same state, other command");
});

test("a row whose text or any other field changes under the same id is new", () => {
  const p = pane();
  p.event(snapshot(history()));
  assert.deepEqual(p.event(append(say(2, "edited", "m1"))), ["live:1"]);
  const base: ChatItem = { id: "x", seq: 1, kind: "status", text: "t" };
  const [old] = reuseEntries([], [base]);
  const changes: Partial<ChatItem>[] = [{ text: "u" }, { senderName: "s" }, { status: "running" }, { code: "compacted" }, { error: true }, { projected: true }, { todos: [{ text: "a", done: true }] }, { addedLater: 1 } as Partial<ChatItem>];
  for (const change of changes) {
    const next = { ...base, ...change };
    assert.equal(reuseEntries([old], [next])[0], next, JSON.stringify(change));
    assert.equal(reuseEntries([next], [base])[0], base, `removed ${JSON.stringify(change)}`);
  }
});

test("older rows loaded in front leave the shown ones alone, except a run they extend", () => {
  const p = pane();
  p.event(snapshot(history()));
  const older = [{ ...say(-2, "Older", "m0"), projected: true }];
  assert.deepEqual(p.show(applyOlder(p.state(), "a", "e", { items: older, hasMore: false })), ["live:-2"]);
  const q = pane();
  q.event(snapshot([tool(3), tool(4), say(5, "x", "m")]));
  assert.deepEqual(q.show(applyOlder(q.state(), "a", "e", { items: [tool(2)], hasMore: false })), ["group:tool:2"]);
});

test("a reconnect that resends everything, and another agent's rows, show what they hold", () => {
  const p = pane();
  p.event(snapshot(history()));
  // The same content parsed again: a reply is recognised, the resent calls count as new.
  assert.deepEqual(p.event(snapshot(structuredClone(history()))), ["group:tool:7", "group:tool:3"]);
  assert.deepEqual(p.event(snapshot([say(1, "Rewritten", "m1")], "e2")), ["live:1"]);
  assert.deepEqual(p.event(snapshot([say(1, "Other agent", "m1"), tool(2)], "e", "b")), ["tool:2", "live:1"]);
});

test("an update that changes no row keeps the list itself", () => {
  const p = pane();
  p.event(snapshot(history()));
  const rows = p.rows();
  p.event({ type: "error", agentId: "a", message: "offline" });
  assert.equal(p.rows(), rows);
});

test("in a pane, a chunk gives the list one new row", () => {
  const { react, mount } = createReact({ runEffects: true });
  const FlatList = () => null;
  const { LiveBody } = loadClient<Any>("client/panes/pane.tsx", ["LiveBody"], { react, modules: {
    "@getpaseo/plugin/client": { useHosts: () => [], useTranslation: () => ({ t: (key: string) => key }) },
    "@getpaseo/plugin/client/ui": { FlatList },
    "./timeline": { applyOlder, applyTimelineEvent, displayItems, groupTools, reuseEntries, errorBanner: () => null, armAutoRetry: () => false, autoRetryDue: () => false },
  } });
  const list = () => findAll(view.tree(), (el) => el.type === FlatList)[0].props;
  const p = {};
  let state = applyTimelineEvent(new Map(), snapshot(history()));
  const props = () => ({ agent: { id: "a", hostId: "h", key: "h/a" }, remoteHost: null, p, gone: null, live: { status: "live" }, state, update() {}, onRetry() {}, onUnavailable() {}, onHostRefused() {}, fetchOlder: async () => ({ items: [], hasMore: false }) });
  const view = mount(LiveBody, props());
  const before = list();
  state = applyTimelineEvent(state, append(say(10, " more", "m3")));
  view.update(props());
  const after = list();
  assert.equal(after.data.length, before.data.length);
  assert.deepEqual(after.data.map((row: DisplayEntry, i: number) => row === before.data[i]), [false, true, true, true, true]);
  assert.equal(after.data[0].text, "Third more");
});
