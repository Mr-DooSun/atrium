import { test } from "node:test";
import assert from "node:assert/strict";
import { EMPTY_DOCK, applyDockEvent, dockPhase } from "../client/panes/subagent-dock-logic.ts";
import { closeSubagentDock, getSubagentDock, openSubagentDock, resetSubagentDocks } from "../client/panes/subagent-dock-store.ts";

const row = (id: string, seq: number, text: string) => ({ id, seq, kind: "assistant" as const, text });

test("dock rows: snapshot, then appends merged by id", () => {
  let state = applyDockEvent(EMPTY_DOCK, { type: "snapshot", items: [row("1", 1, "a")], fromStart: true, status: "running" });
  assert.equal(state.loaded, true);
  state = applyDockEvent(state, { type: "append", items: [row("1", 9, "ab"), row("2", 2, "c")] });
  assert.deepEqual(state.items.map((i) => [i.id, i.seq, i.text]), [["1", 1, "ab"], ["2", 2, "c"]]);
  state = applyDockEvent(state, { type: "status", status: "completed" });
  assert.equal(state.status, "completed");
  state = applyDockEvent(state, { type: "snapshot", items: [], fromStart: false, status: "running" });
  assert.deepEqual(state.items, [], "a new snapshot replaces everything");
});

test("the dock closes by itself only after a normal finish, and not when kept open", () => {
  assert.equal(dockPhase("running", false), "live");
  assert.equal(dockPhase("completed", false), "closing");
  assert.equal(dockPhase("canceled", false), "closing");
  assert.equal(dockPhase("completed", true), "stay");
  assert.equal(dockPhase("failed", false), "stay", "a failure stays to be read");
  assert.equal(dockPhase("unknown", false), "stay", "the server may still be catching up");
  assert.equal(dockPhase("running", true), "live");
});

test("one dock per parent pane; a late close of an older open does nothing", () => {
  resetSubagentDocks();
  const first = openSubagentDock("pane", "toolu_a", "Explore · a");
  const second = openSubagentDock("pane", "toolu_b", "Explore · b");
  closeSubagentDock("pane", first.seq);
  assert.equal(getSubagentDock("pane")?.id, "toolu_b");
  closeSubagentDock("pane", second.seq);
  assert.equal(getSubagentDock("pane"), null);
});
