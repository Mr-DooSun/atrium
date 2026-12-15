// Who waits for the user's answer, and the list's summary (client/team/directory-logic.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { autoWaitingCount, directoryTotals, teamWaitingCount } from "../client/team/directory-logic.ts";

const s = (status: string) => ({ status });

test("a blocked planner, lead or member waits; queued work and ended teams do not", () => {
  assert.equal(teamWaitingCount({ status: "active", planner: s("blocked"), leader: s("blocked"), members: [s("blocked"), s("queued"), s("running")] }), 3);
  assert.equal(teamWaitingCount({ status: "active", planner: null, leader: null, members: [s("queued")] }), 0);
  assert.equal(teamWaitingCount({ status: "closed", planner: null, leader: s("blocked"), members: [] }), 0);
  assert.equal(autoWaitingCount({ leader: s("blocked"), members: [s("blocked"), s("idle")] }), 2);
});

test("the summary adds up running and waiting sessions and the teams that reported done", () => {
  assert.deepEqual(directoryTotals([{ running: 2, waiting: 1, done: false }, { running: 0, waiting: 0, done: true }]), { running: 2, waiting: 1, done: 1 });
  assert.deepEqual(directoryTotals([]), { running: 0, waiting: 0, done: 0 });
});
