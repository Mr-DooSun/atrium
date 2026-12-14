import assert from "node:assert/strict";
import { test } from "node:test";
import {
  backgroundCommand, backgroundElapsed, canStopBackgroundItem, shownBackgroundCount, summarizeBackgroundCommand,
  summarizeBackgroundWork, takeBackgroundRows, type BackgroundSession, type PaseoBackgroundItem,
} from "../client/team/background-work-logic";

const older = "2026-12-11T00:00:00Z";
const newer = "2026-12-11T01:00:00Z";
const item = (id: string, kind = "shell", startedAt = older): PaseoBackgroundItem => ({ id, kind, startedAt, description: null });
const session = (id: string, items: PaseoBackgroundItem[]): BackgroundSession & { items: PaseoBackgroundItem[] } => ({
  key: id, title: "QA", items,
  scope: { sessionId: id, agentId: id, workspaceId: "workspace", hostId: "host", projectId: "project", teamId: "team" },
});

test("same-role sessions stay separate and sort by the oldest matching job, with predictable ties", () => {
  const duplicate = item("shared", "shell", newer);
  const sessions = [
    session("c", [item("missing", "monitor", "")]),
    session("b", [item("z"), duplicate, item("unknown", "shell", "invalid"), item("a"), duplicate]),
    session("a", [item("shared", "monitor", older), item("a-shell", "shell", newer)]),
    session("d", [item("ignored", "new-kind")]),
  ];
  const all = summarizeBackgroundWork(sessions, "all");
  assert.deepEqual(all.summary, { shell: 5, monitor: 2, total: 7 });
  assert.deepEqual(all.groups.map(group => [group.key, group.rows.map(row => row.item.id)]), [
    ["a", ["shared", "a-shell"]],
    ["b", ["a", "z", "shared", "unknown"]],
    ["c", ["missing"]],
  ]);
  const shells = summarizeBackgroundWork(sessions, "shell");
  assert.deepEqual(shells.summary, all.summary);
  assert.deepEqual(shells.groups.map(group => group.key), ["b", "a"]);
  assert.deepEqual(summarizeBackgroundWork(sessions, "monitor").groups.map(group => group.key), ["a", "c"]);
  assert.deepEqual(summarizeBackgroundWork([session("a", ["task 10", "task 2", "task 1"].map(id => item(id)))], "all").groups[0]!.rows.map(row => row.item.id), ["task 1", "task 2", "task 10"]);
});

test("the disclosure summary keeps both counts when work exists and disappears when empty", () => {
  assert.equal(summarizeBackgroundWork([], "all").summary, null);
  assert.equal(summarizeBackgroundWork([session("a", [item("ignored", "new-kind")])], "all").summary, null);
  assert.deepEqual(summarizeBackgroundWork([session("a", [item("a")])], "all").summary, { shell: 1, monitor: 0, total: 1 });
  assert.deepEqual(summarizeBackgroundWork([session("a", [item("a", "monitor")])], "all").summary, { shell: 0, monitor: 1, total: 1 });
});

test("the first 10 visible rows and the next page keep session grouping intact", () => {
  const results = summarizeBackgroundWork([
    session("a", Array.from({ length: 8 }, (_, i) => item(`a-${i}`))),
    session("b", Array.from({ length: 7 }, (_, i) => item(`b-${i}`))),
    session("c", Array.from({ length: 7 }, (_, i) => item(`c-${i}`))),
  ], "all");
  assert.deepEqual(takeBackgroundRows(results.groups, 10).map(group => group.rows.length), [8, 2]);
  assert.deepEqual(takeBackgroundRows(results.groups, 20).map(group => group.rows.length), [8, 7, 5]);
  assert.deepEqual(takeBackgroundRows(results.groups, 30).map(group => group.rows.length), [8, 7, 7]);
  assert.deepEqual(takeBackgroundRows(results.groups, 0), []);
  assert.equal(results.summary?.shell, 22);
});

test("command fallback keeps the exact input while the preview collapses whitespace and clips by code point", () => {
  const task = { ...item("a"), command: "  npm\t run\n  dev", description: "legacy description" };
  assert.equal(backgroundCommand(task, "Running"), task.command);
  assert.equal(backgroundCommand({ ...task, command: " " }, "Running"), "legacy description");
  assert.equal(backgroundCommand({ ...task, command: undefined, description: null }, "Running"), "Running");
  assert.equal(summarizeBackgroundCommand(task.command), "npm run dev");
  assert.equal(summarizeBackgroundCommand("x".repeat(72)), "x".repeat(72));
  assert.equal(summarizeBackgroundCommand("🙂".repeat(73)), "🙂".repeat(72) + "…");
  assert.equal(canStopBackgroundItem({ ...task, canStop: true }), false);
  assert.equal(canStopBackgroundItem({ ...task, canStop: true, stopToken: "token" }), true);
});

test("elapsed time uses the largest whole unit, handles in-flight timestamps, and leaves missing times unknown", () => {
  const start = Date.parse(older);
  const task = item("a");
  const cases = [
    [-1, "seconds", 0], [59_999, "seconds", 59], [60_000, "minutes", 1], [3_600_000, "hours", 1], [172_801_000, "days", 2],
  ] as const;
  for (const [offset, unit, count] of cases) assert.deepEqual(backgroundElapsed(task, start + offset), { unit, count });
  assert.equal(backgroundElapsed({ ...task, startedAt: "" }, start), null);
  assert.equal(backgroundElapsed({ ...task, startedAt: "invalid" }, start), null);
});

test("only shells and monitors count as shown background work, each id once", () => {
  assert.equal(shownBackgroundCount([]), 0);
  assert.equal(shownBackgroundCount([item("h", "heartbeat")]), 0);
  assert.equal(shownBackgroundCount([item("a"), item("a"), item("m", "monitor"), item("h", "heartbeat")]), 2);
});
