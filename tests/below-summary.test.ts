import { test } from "node:test";
import assert from "node:assert/strict";
import { belowLabel, belowParts, belowSummary, branchText } from "../client/below-summary.ts";

const main = { label: "main", worktreePath: null, count: 1 };
const feat = { label: "feat/x", worktreePath: "/w/x", count: 2 };
const words = (key: string, { n }: { n: number }) => `${key}(${n})`;

test("a folded row with one running child says it once", () => {
  const summary = belowSummary({ open: false, sessions: 1, running: 1, subagents: 0, branches: null })!;
  assert.deepEqual(belowParts(summary), [{ key: "runningBelow", n: 1, running: true }]);
  assert.equal(belowLabel(summary, words), "runningBelow(1)");
});

test("folded: count, how many run, subagents and branches in one line", () => {
  const summary = belowSummary({ open: false, sessions: 3, running: 1, subagents: 2, branches: [feat, main] })!;
  assert.deepEqual(belowParts(summary).map((p) => p.key), ["belowCount", "belowRunning", "soloSubagents"]);
  assert.equal(belowLabel(summary, words), "belowCount(3) · belowRunning(1) · soloSubagents(2) · feat/x 2 · main 1");
});

test("folded with only subagents hidden: no session count, no branches", () => {
  const summary = belowSummary({ open: false, sessions: 0, running: 0, subagents: 1, branches: [feat] })!;
  assert.equal(belowLabel(summary, words), "soloSubagents(1)");
});

test("nothing hidden, nothing to say", () => {
  assert.equal(belowSummary({ open: false, sessions: 0, running: 0, subagents: 0, branches: [feat] }), null);
});

test("open: the rows are drawn below, so only branches spread over several checkouts are shown", () => {
  assert.equal(belowSummary({ open: true, sessions: 2, running: 2, subagents: 1, branches: [feat] }), null);
  const summary = belowSummary({ open: true, sessions: 3, running: 1, subagents: 0, branches: [feat, main] })!;
  assert.equal(belowLabel(summary, words), "belowCount(3) · feat/x 2 · main 1");
});

test("running never exceeds the sessions; one branch is named without its count", () => {
  const summary = belowSummary({ open: false, sessions: 1, running: 4, subagents: 0, branches: [feat] })!;
  assert.equal(summary.running, 1);
  assert.deepEqual(branchText(summary.branches), ["feat/x"]);
});
