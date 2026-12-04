import { test } from "node:test";
import assert from "node:assert/strict";
import {
  SUBAGENT_DONE_LINE_MS,
  SUBAGENT_DONE_MAX,
  SUBAGENT_FAILED_ROW_MS,
  SUBAGENT_RUNNING_VISIBLE,
  SubagentSummary,
} from "../shared/subagents/rpc.ts";
import {
  SUBAGENT_LABEL_MAX,
  SubagentStore,
  sameSummary,
  subagentLabel,
  timelineSubagent,
  type ProviderSubagent,
} from "../shared/subagents/summary.ts";

const T0 = Date.parse("2026-12-05T10:00:00.000Z");
const MIN = 60_000;
const at = (ms: number) => new Date(ms).toISOString();

function provider(id: string, overrides: Partial<ProviderSubagent> = {}): ProviderSubagent {
  return {
    id,
    toolCallId: id,
    parentAgentId: "parent",
    provider: "claude",
    title: "general-purpose",
    description: `task ${id}`,
    status: "running",
    createdAt: at(T0),
    updatedAt: at(T0),
    parentSubagentId: null,
    ...overrides,
  };
}

function subAgentItem(callId: string, status: string, detail: Record<string, unknown> = {}) {
  return {
    type: "tool_call",
    callId,
    name: "Agent",
    status,
    error: null,
    detail: { type: "sub_agent", subAgentType: "general-purpose", description: `task ${callId}`, log: "", actions: [], ...detail },
  };
}

// Sample C from docs/research/subagent-timeline-probe.md: the failed duplicate after a cancel.
function cancelDuplicate(callId: string) {
  return {
    type: "tool_call",
    callId,
    name: "tool",
    status: "failed",
    detail: { type: "unknown", input: null, output: null },
    error: { type: "tool_result", content: "The user doesn't want to proceed with this tool use…" },
  };
}

function summary(store: SubagentStore, now: number, parentId = "parent") {
  const result = store.summarize(parentId, now);
  if (result) SubagentSummary.parse(result);
  return result;
}

test("labels: Claude joins title and description, Codex keeps the title only", () => {
  assert.equal(subagentLabel("claude", "Explore", "find tree.ts callers"), "Explore · find tree.ts callers");
  assert.equal(subagentLabel("claude", undefined, "only a description"), "only a description");
  assert.equal(subagentLabel("claude", "Explore", undefined), "Explore");
  assert.equal(subagentLabel("claude", undefined, undefined), undefined);
  assert.equal(subagentLabel("codex", "Sleep one", "sleep_one"), "Sleep one");
  assert.equal(subagentLabel("codex", undefined, "sleep_one"), undefined);
  assert.equal(subagentLabel("codex", "Sub-agent", undefined), undefined);
  const long = subagentLabel("claude", "general-purpose", "x".repeat(300))!;
  assert.equal(long.length, SUBAGENT_LABEL_MAX);
  assert.ok(long.endsWith("…"));
});

test("a provider running subagent is a running row; completing folds it into the done line", () => {
  const store = new SubagentStore();
  assert.equal(store.upsertProvider(provider("toolu_a"), T0), "parent");
  assert.deepEqual(summary(store, T0), {
    parentId: "parent",
    running: [{ id: "toolu_a", label: "general-purpose · task toolu_a", type: "general-purpose", status: "running", at: at(T0) }],
    runningTotal: 1,
    failed: [],
    done: null,
  });
  store.upsertProvider(provider("toolu_a", { status: "completed", updatedAt: at(T0 + 20_000) }), T0 + 20_000);
  assert.deepEqual(summary(store, T0 + 20_000), {
    parentId: "parent",
    running: [],
    runningTotal: 0,
    failed: [],
    done: { completed: 1, failed: 0, lastAt: at(T0 + 20_000) },
  });
});

test("merge by callId: a later provider status wins over the seeded timeline status", () => {
  const store = new SubagentStore();
  // Background Claude subagent: the timeline says completed right away...
  store.seedTimeline("parent", "claude", [{ item: subAgentItem("toolu_b", "completed"), timestamp: at(T0) }], T0);
  assert.equal(summary(store, T0)?.done?.completed, 1);
  // ...but the provider knows it still runs.
  store.upsertProvider(provider("toolu_b", { updatedAt: at(T0 + 5000) }), T0 + 5000);
  const now = T0 + 5000;
  assert.equal(summary(store, now)?.runningTotal, 1);
  assert.equal(summary(store, now)?.done, null);
  // A later seed doesn't take it back.
  store.seedTimeline("parent", "claude", [{ item: subAgentItem("toolu_b", "completed"), timestamp: at(T0) }], now);
  assert.equal(summary(store, now)?.runningTotal, 1);
});

test("Codex is keyed by toolCallId, so its timeline item and provider descriptor merge", () => {
  const store = new SubagentStore();
  store.seedTimeline("parent", "codex", [
    { item: subAgentItem("call_1", "running", { subAgentType: "Sleep one", description: "sleep_one" }), timestamp: at(T0) },
  ], T0);
  store.upsertProvider(provider("01a241a7-uuid", {
    toolCallId: "call_1", provider: "codex", title: "Sleep one", description: "sleep_one", status: "running",
  }), T0);
  const result = summary(store, T0)!;
  assert.equal(result.runningTotal, 1);
  assert.deepEqual(result.running[0], { id: "call_1", label: "Sleep one", type: "Sleep one", status: "running", at: at(T0) });
  // A removal names the descriptor id; a running one ends as completed.
  assert.equal(store.removeProvider("parent", "01a241a7-uuid", T0 + 1000), "parent");
  assert.deepEqual(summary(store, T0 + 1000)?.done, { completed: 1, failed: 0, lastAt: at(T0 + 1000) });
});

test("Codex wait/close calls with no task are not shown", () => {
  const store = new SubagentStore();
  store.seedTimeline("parent", "codex", [
    { item: subAgentItem("call_w", "completed", { subAgentType: "Sub-agent", description: undefined }), timestamp: at(T0) },
  ], T0);
  assert.equal(summary(store, T0), null);
});

test("cancel: the failed duplicate does not turn a canceled call into a failure", () => {
  const store = new SubagentStore();
  store.seedTimeline("parent", "claude", [
    { item: subAgentItem("toolu_c", "canceled"), timestamp: at(T0) },
    { item: cancelDuplicate("toolu_c"), timestamp: at(T0 + 100) },
  ], T0);
  assert.deepEqual(summary(store, T0 + 1000)?.done, { completed: 1, failed: 0, lastAt: at(T0) });
  assert.deepEqual(summary(store, T0 + 1000)?.failed, []);
  assert.equal(timelineSubagent(cancelDuplicate("toolu_c")), undefined);
});

test("the transient unknown first emission counts only when its input names the task", () => {
  const transient = {
    type: "tool_call", callId: "toolu_t", name: "Agent", status: "running", error: null,
    detail: { type: "unknown", input: { description: "Sleep 10 then say A", subagent_type: "general-purpose" }, output: null },
  };
  assert.deepEqual(timelineSubagent(transient), {
    callId: "toolu_t", status: "running", title: "general-purpose", description: "Sleep 10 then say A",
  });
  assert.equal(timelineSubagent({ ...transient, detail: { type: "unknown", input: { command: "ls" } } }), undefined);
  assert.equal(timelineSubagent({ ...transient, detail: { type: "shell", command: "ls" } }), undefined);
  assert.equal(timelineSubagent({ type: "assistant_message", text: "hi" }), undefined);
  assert.equal(timelineSubagent(null), undefined);
});

test("seeded timeline items run only when the timeline says running; others finish at the entry time", () => {
  const store = new SubagentStore();
  store.seedTimeline("parent", "claude", [
    { item: subAgentItem("toolu_r", "running"), timestamp: at(T0) },
    { item: subAgentItem("toolu_d", "completed"), timestamp: at(T0 + 1000) },
    { item: subAgentItem("toolu_f", "failed"), timestamp: at(T0 + 2000) },
  ], T0 + 5000);
  const result = summary(store, T0 + 5000)!;
  assert.deepEqual(result.running.map((row) => row.id), ["toolu_r"]);
  assert.deepEqual(result.failed, [{ id: "toolu_f", label: "general-purpose · task toolu_f", type: "general-purpose", status: "failed", at: at(T0 + 2000) }]);
  assert.deepEqual(result.done, { completed: 1, failed: 0, lastAt: at(T0 + 2000) });
});

test("a stale provider running is finished by the next seed; a fresh provider event clears staleness", () => {
  const store = new SubagentStore();
  store.upsertProvider(provider("toolu_s"), T0);
  store.upsertProvider(provider("toolu_k"), T0);
  assert.deepEqual(store.markStale(), ["parent"]);
  // toolu_k reports in after the stream came back; toolu_s finished while it was down.
  store.upsertProvider(provider("toolu_k", { updatedAt: at(T0 + 1000) }), T0 + 1000);
  store.seedTimeline("parent", "claude", [
    { item: subAgentItem("toolu_s", "completed"), timestamp: at(T0 + 500) },
    { item: subAgentItem("toolu_k", "completed"), timestamp: at(T0 + 500) },
  ], T0 + 2000);
  const result = summary(store, T0 + 2000)!;
  assert.deepEqual(result.running.map((row) => row.id), ["toolu_k"]);
  assert.equal(result.done?.completed, 1);
});

test("nested subagents are skipped, and an entry that turns out nested is dropped", () => {
  const store = new SubagentStore();
  assert.equal(store.upsertProvider(provider("toolu_n", { parentSubagentId: "toolu_outer" }), T0), undefined);
  assert.equal(summary(store, T0), null);
  store.upsertProvider(provider("toolu_m"), T0);
  assert.equal(store.upsertProvider(provider("toolu_m", { parentSubagentId: "toolu_outer" }), T0), "parent");
  assert.equal(summary(store, T0), null);
});

test("running rows: at most the visible cap, oldest first, the rest counted in runningTotal", () => {
  const store = new SubagentStore();
  for (let i = 0; i < SUBAGENT_RUNNING_VISIBLE + 3; i++) {
    store.upsertProvider(provider(`toolu_${String(i).padStart(2, "0")}`, { createdAt: at(T0 + i * 1000) }), T0);
  }
  const result = summary(store, T0 + 60_000)!;
  assert.equal(result.running.length, SUBAGENT_RUNNING_VISIBLE);
  assert.equal(result.runningTotal, SUBAGENT_RUNNING_VISIBLE + 3);
  assert.deepEqual(result.running.map((row) => row.id), ["toolu_00", "toolu_01", "toolu_02", "toolu_03", "toolu_04", "toolu_05"]);
});

test("failed row stays 10 minutes, then folds into done.failed; the done line ends 30 minutes after the last finish", () => {
  const store = new SubagentStore();
  store.upsertProvider(provider("toolu_x", { status: "failed", updatedAt: at(T0) }), T0);
  const justBefore = summary(store, T0 + SUBAGENT_FAILED_ROW_MS - 1)!;
  assert.equal(justBefore.failed.length, 1);
  assert.equal(justBefore.done, null);
  const folded = summary(store, T0 + SUBAGENT_FAILED_ROW_MS)!;
  assert.deepEqual(folded.failed, []);
  assert.deepEqual(folded.done, { completed: 0, failed: 1, lastAt: at(T0) });
  assert.ok(summary(store, T0 + SUBAGENT_DONE_LINE_MS - 1));
  assert.equal(summary(store, T0 + SUBAGENT_DONE_LINE_MS), null);
});

test("a new finish restarts the 30 minute done line", () => {
  const store = new SubagentStore();
  store.upsertProvider(provider("toolu_1", { status: "completed", updatedAt: at(T0) }), T0);
  store.upsertProvider(provider("toolu_2", { status: "canceled", updatedAt: at(T0 + 20 * MIN) }), T0 + 20 * MIN);
  assert.deepEqual(summary(store, T0 + 45 * MIN)?.done, { completed: 2, failed: 0, lastAt: at(T0 + 20 * MIN) });
  assert.equal(summary(store, T0 + 50 * MIN), null);
});

test("expire drops dead state and forgets empty parents; running entries survive", () => {
  const store = new SubagentStore();
  store.upsertProvider(provider("toolu_1", { status: "completed", updatedAt: at(T0) }), T0);
  store.upsertProvider(provider("toolu_2", { parentAgentId: "other" }), T0);
  assert.deepEqual(store.expire(T0 + SUBAGENT_DONE_LINE_MS - 1), []);
  assert.deepEqual(store.parentIds().sort(), ["other", "parent"]);
  assert.deepEqual(store.expire(T0 + SUBAGENT_DONE_LINE_MS), ["parent"]);
  assert.deepEqual(store.parentIds(), ["other"]);
  assert.equal(summary(store, T0 + SUBAGENT_DONE_LINE_MS, "other")?.runningTotal, 1);
  assert.equal(store.forgetParent("other"), true);
  assert.deepEqual(store.parentIds(), []);
});

test("done counts stop at the cap, and expire trims finished entries to it", () => {
  const store = new SubagentStore();
  const count = SUBAGENT_DONE_MAX + 10;
  for (let i = 0; i < count; i++) {
    store.upsertProvider(provider(`toolu_c${i}`, { status: "completed", updatedAt: at(T0 + i) }), T0 + i);
    store.upsertProvider(provider(`toolu_f${i}`, { status: "failed", updatedAt: at(T0 + i) }), T0 + i);
  }
  const now = T0 + SUBAGENT_FAILED_ROW_MS + count;
  assert.deepEqual(summary(store, now)?.done, { completed: SUBAGENT_DONE_MAX, failed: SUBAGENT_DONE_MAX, lastAt: at(T0 + count - 1) });
  assert.deepEqual(store.expire(now), ["parent"]);
  assert.deepEqual(summary(store, now)?.done, { completed: SUBAGENT_DONE_MAX, failed: SUBAGENT_DONE_MAX, lastAt: at(T0 + count - 1) });
});

test("failed rows beyond 20 fold into the done line early, newest rows kept", () => {
  const store = new SubagentStore();
  for (let i = 0; i < 25; i++) {
    store.upsertProvider(provider(`toolu_${String(i).padStart(2, "0")}`, { status: "failed", updatedAt: at(T0 + i * 1000) }), T0);
  }
  const result = summary(store, T0 + 30_000)!;
  assert.equal(result.failed.length, 20);
  assert.equal(result.failed[0]!.id, "toolu_05");
  assert.equal(result.failed.at(-1)!.id, "toolu_24");
  assert.deepEqual(result.done, { completed: 0, failed: 5, lastAt: at(T0 + 24_000) });
});

test("items with no usable label are left out entirely", () => {
  const store = new SubagentStore();
  store.upsertProvider(provider("toolu_q", { title: null, description: "  " }), T0);
  assert.equal(summary(store, T0), null);
  // A later descriptor with the task text shows it.
  store.upsertProvider(provider("toolu_q", { title: "Explore", description: null }), T0);
  assert.equal(summary(store, T0)?.running[0]?.label, "Explore");
});

test("sameSummary compares by value", () => {
  const store = new SubagentStore();
  store.upsertProvider(provider("toolu_a"), T0);
  assert.ok(sameSummary(store.summarize("parent", T0), store.summarize("parent", T0)));
  assert.ok(sameSummary(null, undefined));
  assert.ok(!sameSummary(store.summarize("parent", T0), null));
});
