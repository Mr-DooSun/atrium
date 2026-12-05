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
  SUBAGENT_PROVIDER_QUIET_MS,
  SUBAGENT_RUNNING_TTL_MS,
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

test("a stale provider running the provider went quiet on is finished by the next seed; a fresh provider event clears staleness", () => {
  const store = new SubagentStore();
  store.upsertProvider(provider("toolu_s"), T0);
  store.upsertProvider(provider("toolu_k"), T0);
  assert.deepEqual(store.markStale(), ["parent"]);
  // toolu_k reports in after the stream came back; toolu_s finished while it was down.
  store.upsertProvider(provider("toolu_k", { updatedAt: at(T0 + 1000) }), T0 + 1000);
  store.seedTimeline("parent", "claude", [
    { item: subAgentItem("toolu_s", "completed"), timestamp: at(T0 + 500) },
    { item: subAgentItem("toolu_k", "completed"), timestamp: at(T0 + 500) },
  ], T0 + SUBAGENT_PROVIDER_QUIET_MS + 2000);
  const result = summary(store, T0 + SUBAGENT_PROVIDER_QUIET_MS + 2000)!;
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

test("S7: one cap of 50 across completed and failed, newest finishes counted; expire trims to it", () => {
  const store = new SubagentStore();
  const count = SUBAGENT_DONE_MAX + 10;
  for (let i = 0; i < count; i++) {
    store.upsertProvider(provider(`toolu_c${i}`, { status: "completed", updatedAt: at(T0 + 2 * i) }), T0);
    store.upsertProvider(provider(`toolu_f${i}`, { status: "failed", updatedAt: at(T0 + 2 * i + 1) }), T0);
  }
  const now = T0 + SUBAGENT_FAILED_ROW_MS + 2 * count;
  const expected = { completed: SUBAGENT_DONE_MAX / 2, failed: SUBAGENT_DONE_MAX / 2, lastAt: at(T0 + 2 * count - 1) };
  assert.deepEqual(summary(store, now)?.done, expected);
  assert.deepEqual(store.expire(now), ["parent"]);
  assert.deepEqual(summary(store, now)?.done, expected);
  assert.deepEqual(store.expire(now), [], "nothing left to trim");
});

test("S7: visible failed rows sit outside the done cap and survive trimming", () => {
  const store = new SubagentStore();
  for (let i = 0; i < SUBAGENT_DONE_MAX + 5; i++) {
    store.upsertProvider(provider(`toolu_c${i}`, { status: "completed", updatedAt: at(T0 + i) }), T0);
  }
  store.upsertProvider(provider("toolu_bad", { status: "failed", updatedAt: at(T0) }), T0);
  const now = T0 + 1000;
  store.expire(now);
  const result = summary(store, now)!;
  assert.deepEqual(result.failed.map((row) => row.id), ["toolu_bad"]);
  assert.deepEqual(result.done, { completed: SUBAGENT_DONE_MAX, failed: 0, lastAt: at(T0 + SUBAGENT_DONE_MAX + 4) });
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

test("M1: a stale running subagent missing from the reseeded tail is finished now", () => {
  const store = new SubagentStore();
  store.upsertProvider(provider("toolu_gone"), T0);
  store.markStale();
  // The stream was down while it finished, and 50 newer entries pushed it out of the tail.
  const tail = Array.from({ length: 50 }, (_, i) => ({ item: { type: "assistant_message", text: `m${i}` }, timestamp: at(T0 + i) }));
  const now = T0 + 3600_000;
  assert.equal(store.seedTimeline("parent", "claude", tail, now), true);
  assert.equal(summary(store, now)?.runningTotal, 0);
  assert.deepEqual(summary(store, now)?.done, { completed: 1, failed: 0, lastAt: at(now) });
  // And it ends with the done line.
  store.expire(now + SUBAGENT_DONE_LINE_MS);
  assert.deepEqual(store.parentIds(), []);
});

test("M1: a confirmed (non-stale) running subagent missing from the tail keeps running", () => {
  const store = new SubagentStore();
  store.upsertProvider(provider("toolu_live"), T0);
  store.markStale();
  store.upsertProvider(provider("toolu_live", { updatedAt: at(T0 + 1000) }), T0 + 1000);
  store.seedTimeline("parent", "claude", [], T0 + 2000);
  assert.equal(summary(store, T0 + 2000)?.runningTotal, 1);
});

test("M1: a running subagent with no news for the TTL is finished by expire; a later provider event revives it", () => {
  const store = new SubagentStore();
  store.upsertProvider(provider("toolu_quiet"), T0);
  assert.deepEqual(store.expire(T0 + SUBAGENT_RUNNING_TTL_MS - 1), []);
  assert.equal(summary(store, T0 + SUBAGENT_RUNNING_TTL_MS - 1)?.runningTotal, 1);
  const late = T0 + SUBAGENT_RUNNING_TTL_MS;
  assert.deepEqual(store.expire(late), ["parent"]);
  assert.equal(summary(store, late)?.runningTotal, 0);
  assert.equal(summary(store, late)?.done?.completed, 1);
  store.upsertProvider(provider("toolu_quiet", { updatedAt: at(late + 1000) }), late + 1000);
  assert.equal(summary(store, late + 1000)?.runningTotal, 1);
  assert.equal(summary(store, late + 1000)?.done, null);
});

test("M3: an unknown tool call is a subagent only with subagent_type, or as Agent/Task with a description", () => {
  const bash = {
    type: "tool_call", callId: "toolu_sh", name: "Bash", status: "running",
    detail: { type: "unknown", input: { command: "npm test", description: "Run tests" }, output: null },
  };
  assert.equal(timelineSubagent(bash), undefined);
  assert.deepEqual(timelineSubagent({ ...bash, name: "Task" }), { callId: "toolu_sh", status: "running", title: undefined, description: "Run tests" });
  assert.deepEqual(timelineSubagent({ ...bash, name: "Agent" })?.description, "Run tests");
  assert.equal(timelineSubagent({ ...bash, name: "Agent", detail: { type: "unknown", input: { command: "ls" } } }), undefined);
  const store = new SubagentStore();
  store.seedTimeline("parent", "claude", [{ item: bash, timestamp: at(T0) }], T0);
  assert.equal(summary(store, T0), null);
});

test("M4: a provider finish replaces the seeded finish time even when the status is the same", () => {
  const store = new SubagentStore();
  // Seeded as completed at launch, 29 minutes ago (background Claude call).
  store.seedTimeline("parent", "claude", [{ item: subAgentItem("toolu_bg", "completed"), timestamp: at(T0) }], T0 + 29 * MIN);
  const done = T0 + 29 * MIN;
  store.upsertProvider(provider("toolu_bg", { status: "completed", updatedAt: at(done) }), done);
  assert.deepEqual(summary(store, done + 5 * MIN)?.done, { completed: 1, failed: 0, lastAt: at(done) });
  assert.ok(summary(store, done + SUBAGENT_DONE_LINE_MS - 1), "the line lives 30 min after the real finish");
  // A repeated provider finish keeps its first time.
  store.upsertProvider(provider("toolu_bg", { status: "completed", updatedAt: at(done + MIN) }), done + MIN);
  assert.equal(summary(store, done + 2 * MIN)?.done?.lastAt, at(done));
  // Same for failures: the row stays 10 minutes from the provider's failure.
  store.seedTimeline("parent", "claude", [{ item: subAgentItem("toolu_bf", "failed"), timestamp: at(T0) }], done);
  store.upsertProvider(provider("toolu_bf", { status: "failed", updatedAt: at(done) }), done);
  assert.equal(summary(store, done + SUBAGENT_FAILED_ROW_MS - 1)?.failed.length, 1);
});

test("S1: seeding does not bring back finishes older than the done window", () => {
  const store = new SubagentStore();
  const now = T0 + 24 * 3600_000;
  store.seedTimeline("parent", "claude", [
    { item: subAgentItem("toolu_yesterday", "completed"), timestamp: at(T0) },
    { item: subAgentItem("toolu_now", "completed"), timestamp: at(now - 1000) },
  ], now);
  assert.deepEqual(summary(store, now)?.done, { completed: 1, failed: 0, lastAt: at(now - 1000) });
});

test("S2: label-less descriptors are never stored, so they can't evict visible finishes", () => {
  const store = new SubagentStore();
  store.upsertProvider(provider("toolu_real", { status: "completed", updatedAt: at(T0) }), T0);
  for (let i = 0; i < SUBAGENT_DONE_MAX; i++) {
    assert.equal(store.upsertProvider(provider(`toolu_blank${i}`, { status: "completed", title: null, description: null, updatedAt: at(T0 + 1 + i) }), T0), undefined);
  }
  store.expire(T0 + 1000);
  assert.deepEqual(summary(store, T0 + 1000)?.done, { completed: 1, failed: 0, lastAt: at(T0) });
});

test("S5: a descriptor that gains its toolCallId moves its entry instead of adding a second", () => {
  const store = new SubagentStore();
  store.upsertProvider(provider("01uuid", { toolCallId: null, provider: "codex", title: "Sleep one" }), T0);
  assert.deepEqual(summary(store, T0)?.running.map((row) => row.id), ["01uuid"]);
  store.upsertProvider(provider("01uuid", { toolCallId: "call_9", provider: "codex", title: "Sleep one" }), T0 + 1000);
  assert.deepEqual(summary(store, T0 + 1000)?.running.map((row) => row.id), ["call_9"]);
  store.upsertProvider(provider("01uuid", { toolCallId: "call_9", provider: "codex", title: "Sleep one", status: "completed", updatedAt: at(T0 + 2000) }), T0 + 2000);
  const result = summary(store, T0 + 2000)!;
  assert.equal(result.runningTotal, 0);
  assert.equal(result.done?.completed, 1);
});

test("N1: the type is clipped like the label", () => {
  const store = new SubagentStore();
  store.upsertProvider(provider("toolu_long", { title: "t".repeat(300) }), T0);
  const type = summary(store, T0)!.running[0]!.type!;
  assert.equal(type.length, SUBAGENT_LABEL_MAX);
});

test("R2-M1: a timeline read issued before a later read can't undo it", () => {
  const store = new SubagentStore();
  store.upsertProvider(provider("toolu_a"), T0);
  store.markStale();
  const older = store.tick();
  const newer = store.tick();
  // The newer read lands first and finishes it; the older one, landing after, says running.
  const later = T0 + SUBAGENT_PROVIDER_QUIET_MS + 2000;
  store.seedTimeline("parent", "claude", [{ item: subAgentItem("toolu_a", "completed"), timestamp: at(T0 + 1000) }], later, newer);
  store.seedTimeline("parent", "claude", [{ item: subAgentItem("toolu_a", "running"), timestamp: at(T0) }], later, older);
  assert.equal(summary(store, later)?.runningTotal, 0);
  assert.equal(summary(store, later)?.done?.completed, 1);
});

test("R2-M1: a timeline read issued before provider news can't undo the news", () => {
  const store = new SubagentStore();
  // Seeded running (foreground call), then a read is issued, then the provider finishes it.
  store.seedTimeline("parent", "claude", [{ item: subAgentItem("toolu_f", "running"), timestamp: at(T0) }], T0);
  const read = store.tick();
  store.upsertProvider(provider("toolu_f", { status: "completed", updatedAt: at(T0 + 1000) }), T0 + 1000);
  // The provider entry is authoritative anyway; also check a stale-and-missing finish respects order.
  store.upsertProvider(provider("toolu_g"), T0 + 1000);
  store.markStale();
  const early = store.tick();
  store.upsertProvider(provider("toolu_g", { updatedAt: at(T0 + 1500) }), T0 + 1500);
  store.seedTimeline("parent", "claude", [{ item: subAgentItem("toolu_f", "running"), timestamp: at(T0) }], T0 + 2000, read);
  store.seedTimeline("parent", "claude", [], T0 + 2000, early);
  const result = summary(store, T0 + 2000)!;
  assert.deepEqual(result.running.map((row) => row.id), ["toolu_g"]);
  assert.equal(result.done?.completed, 1);
});

test("R2-S1: a descriptor that drops its toolCallId again stays on the same entry", () => {
  const store = new SubagentStore();
  store.upsertProvider(provider("uuid-1", { toolCallId: "call_1", provider: "codex", title: "Sleep one" }), T0);
  store.upsertProvider(provider("uuid-1", { toolCallId: null, provider: "codex", title: "Sleep one" }), T0 + 1000);
  assert.deepEqual(summary(store, T0 + 1000)?.running.map((row) => row.id), ["call_1"]);
  store.upsertProvider(provider("uuid-1", { toolCallId: null, provider: "codex", title: "Sleep one", status: "completed", updatedAt: at(T0 + 2000) }), T0 + 2000);
  const result = summary(store, T0 + 2000)!;
  assert.equal(result.runningTotal, 0);
  assert.equal(result.done?.completed, 1);
  assert.equal(store.removeProvider("parent", "uuid-1", T0 + 3000), undefined, "already finished");
});

test("R2-S2: a later seed fills in a missing description", () => {
  const store = new SubagentStore();
  const transient = {
    type: "tool_call", callId: "toolu_e", name: "Agent", status: "running",
    detail: { type: "unknown", input: { subagent_type: "Explore" }, output: null },
  };
  store.seedTimeline("parent", "claude", [{ item: transient, timestamp: at(T0) }], T0);
  assert.equal(summary(store, T0)?.running[0]?.label, "Explore");
  store.seedTimeline("parent", "claude", [{ item: subAgentItem("toolu_e", "running", { subAgentType: "Explore", description: "find parser" }), timestamp: at(T0) }], T0);
  assert.equal(summary(store, T0)?.running[0]?.label, "Explore · find parser");
});

test("R3-M1: a read issued before the latest reconnect can't clear that reconnect's doubt", () => {
  const store = new SubagentStore();
  // A foreground call the timeline says is running.
  store.seedTimeline("parent", "claude", [{ item: subAgentItem("toolu_fg", "running"), timestamp: at(T0) }], T0);
  store.markStale();
  const slow = store.tick();
  store.markStale(); // another reconnect while the slow read is out
  store.seedTimeline("parent", "claude", [{ item: subAgentItem("toolu_fg", "running"), timestamp: at(T0) }], T0 + 1000, slow);
  assert.deepEqual(store.staleParentIds(), ["parent"], "still worth reading again");
  store.seedTimeline("parent", "claude", [{ item: subAgentItem("toolu_fg", "completed"), timestamp: at(T0 + 1500) }], T0 + 2000);
  assert.equal(summary(store, T0 + 2000)?.runningTotal, 0);
  assert.deepEqual(store.staleParentIds(), []);
  // A read issued after the reconnect does confirm a still-running call.
  store.seedTimeline("parent", "claude", [{ item: subAgentItem("toolu_fg2", "running"), timestamp: at(T0) }], T0);
  store.markStale();
  store.seedTimeline("parent", "claude", [{ item: subAgentItem("toolu_fg2", "running"), timestamp: at(T0) }], T0);
  assert.deepEqual(store.staleParentIds(), []);
});

test("R3-M2: the same callId twice in one tail merges in order", () => {
  const store = new SubagentStore();
  store.seedTimeline("parent", "claude", [
    { item: subAgentItem("toolu_twice", "running"), timestamp: at(T0) },
    { item: subAgentItem("toolu_twice", "completed"), timestamp: at(T0 + 1000) },
  ], T0 + 2000);
  const result = summary(store, T0 + 2000)!;
  assert.equal(result.runningTotal, 0);
  assert.deepEqual(result.done, { completed: 1, failed: 0, lastAt: at(T0 + 1000) });
  // And on an existing timeline entry, within a later read.
  store.seedTimeline("parent", "claude", [{ item: subAgentItem("toolu_again", "running"), timestamp: at(T0) }], T0);
  store.seedTimeline("parent", "claude", [
    { item: subAgentItem("toolu_again", "running"), timestamp: at(T0) },
    { item: subAgentItem("toolu_again", "failed"), timestamp: at(T0 + 1500) },
  ], T0 + 2000);
  assert.deepEqual(summary(store, T0 + 2000)?.failed.map((row) => row.id), ["toolu_again"]);
});

test("QA rule 2: a timeline finish can't end a subagent the provider reported running until the provider went quiet", () => {
  const store = new SubagentStore();
  // Three background subagents the provider reports running; the timeline already says completed.
  for (const id of ["toolu_1", "toolu_2", "toolu_3"]) store.upsertProvider(provider(id), T0);
  store.markStale(); // the stream came back (an app reload)
  const tail = ["toolu_1", "toolu_2"].map((id) => ({ item: subAgentItem(id, "completed"), timestamp: at(T0) }));
  // toolu_3 is not in the tail at all.
  const soon = T0 + SUBAGENT_PROVIDER_QUIET_MS - 1;
  store.seedTimeline("parent", "claude", tail, soon);
  assert.equal(summary(store, soon)?.runningTotal, 3);
  assert.deepEqual(store.quietStaleParentIds(soon), []);
  // Ten quiet minutes later the same read settles them.
  const quiet = T0 + SUBAGENT_PROVIDER_QUIET_MS;
  assert.deepEqual(store.quietStaleParentIds(quiet), ["parent"]);
  store.seedTimeline("parent", "claude", tail, quiet);
  assert.equal(summary(store, quiet)?.runningTotal, 0);
  assert.equal(summary(store, quiet)?.done?.completed, 3);
});

test("QA rule 2: provider news during the quiet window keeps it running; a timeline running confirms it", () => {
  const store = new SubagentStore();
  store.upsertProvider(provider("toolu_tok"), T0);
  store.upsertProvider(provider("toolu_fg"), T0);
  store.markStale();
  store.upsertProvider(provider("toolu_tok", { updatedAt: at(T0 + 5 * MIN) }), T0 + 5 * MIN); // token update
  store.seedTimeline("parent", "claude", [
    { item: subAgentItem("toolu_tok", "completed"), timestamp: at(T0) },
    { item: subAgentItem("toolu_fg", "running"), timestamp: at(T0) },
  ], T0 + 6 * MIN);
  assert.deepEqual(store.staleParentIds(), [], "both confirmed: one by the provider, one by the timeline");
  const late = T0 + 13 * MIN;
  store.seedTimeline("parent", "claude", [{ item: subAgentItem("toolu_tok", "completed"), timestamp: at(T0) }], late);
  assert.equal(summary(store, late)?.runningTotal, 2, "not stale, so the timeline can't finish them");
});

test("R5: running then completed for the same call in one read completes a quiet stale entry", () => {
  const store = new SubagentStore();
  store.upsertProvider(provider("toolu_rc"), T0);
  store.markStale();
  const quiet = T0 + SUBAGENT_PROVIDER_QUIET_MS;
  store.seedTimeline("parent", "claude", [
    { item: subAgentItem("toolu_rc", "running"), timestamp: at(T0) },
    { item: subAgentItem("toolu_rc", "completed"), timestamp: at(T0 + 1000) },
  ], quiet);
  const result = summary(store, quiet)!;
  assert.equal(result.runningTotal, 0);
  assert.equal(result.done?.completed, 1);
  assert.deepEqual(store.staleParentIds(), []);
});

test("R5: a read that ends on running confirms the entry, and a not-yet-quiet one stays eligible for the quiet reseed", () => {
  const store = new SubagentStore();
  store.upsertProvider(provider("toolu_ok"), T0);
  store.upsertProvider(provider("toolu_wait"), T0);
  store.markStale();
  store.seedTimeline("parent", "claude", [
    { item: subAgentItem("toolu_ok", "completed"), timestamp: at(T0) },
    { item: subAgentItem("toolu_ok", "running"), timestamp: at(T0 + 500) },
    { item: subAgentItem("toolu_wait", "running"), timestamp: at(T0) },
    { item: subAgentItem("toolu_wait", "completed"), timestamp: at(T0 + 500) },
  ], T0 + MIN);
  // toolu_ok is confirmed; toolu_wait's last word is a finish the quiet rule holds back for now.
  assert.equal(summary(store, T0 + MIN)?.runningTotal, 2);
  assert.deepEqual(store.staleParentIds(), ["parent"]);
  assert.deepEqual(store.quietStaleParentIds(T0 + SUBAGENT_PROVIDER_QUIET_MS), ["parent"]);
});
