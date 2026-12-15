import { test } from "node:test";
import assert from "node:assert/strict";
import {
  TRANSCRIPT_KEEP_MS, TRANSCRIPT_MAX_ROWS, TRANSCRIPT_MAX_SUBAGENTS, TRANSCRIPT_MAX_TEXT, TranscriptBuffer,
} from "../shared/subagents/transcript.ts";

const T0 = Date.parse("2026-12-15T10:00:00.000Z");
const say = (text: string, messageId?: string) => ({ type: "assistant_message", text, ...(messageId ? { messageId } : {}) });

test("streamed chunks of one reply join into one row; a new message starts another", () => {
  const buffer = new TranscriptBuffer();
  buffer.append("p", "s", { item: { type: "user_message", text: "go" }, seq: 1, epoch: "e" }, T0);
  buffer.append("p", "s", { item: say("Hel", "m1"), seq: 2, epoch: "e" }, T0);
  const { rows } = buffer.append("p", "s", { item: say("lo", "m1"), seq: 3, epoch: "e" }, T0);
  assert.equal(rows[0].text, "Hello");
  assert.equal(rows[0].id, "2", "the joined row keeps the first chunk's id, so the client updates it in place");
  buffer.append("p", "s", { item: say("Next", "m2"), seq: 4, epoch: "e" }, T0);
  const transcript = buffer.get("p", "s")!;
  assert.deepEqual(transcript.items.map((i) => i.text), ["go", "Hello", "Next"]);
  assert.equal(transcript.fromStart, true);
});

test("a tool call's status update replaces its row in place", () => {
  const buffer = new TranscriptBuffer();
  buffer.append("p", "s", { item: { type: "tool_call", callId: "c", name: "Bash", status: "running" }, seq: 5, epoch: "e" }, T0);
  buffer.append("p", "s", { item: say("meanwhile"), seq: 6, epoch: "e" }, T0);
  const { rows } = buffer.append("p", "s", { item: { type: "tool_call", callId: "c", name: "Bash", status: "completed" }, seq: 7, epoch: "e" }, T0);
  assert.equal(rows[0].status, "completed");
  assert.equal(rows[0].seq, 5);
  const transcript = buffer.get("p", "s")!;
  assert.deepEqual(transcript.items.map((i) => i.id), ["tool:c", "6"]);
  assert.equal(transcript.fromStart, false, "seq 5 first: the beginning was missed");
});

test("a new epoch starts the transcript over and says so", () => {
  const buffer = new TranscriptBuffer();
  buffer.append("p", "s", { item: say("old"), seq: 1, epoch: "e1" }, T0);
  const result = buffer.append("p", "s", { item: say("new"), seq: 1, epoch: "e2" }, T0);
  assert.equal(result.reset, true);
  assert.deepEqual(buffer.get("p", "s")!.items.map((i) => i.text), ["new"]);
});

test("rows, text and subagents are bounded", () => {
  const buffer = new TranscriptBuffer();
  for (let seq = 1; seq <= TRANSCRIPT_MAX_ROWS + 5; seq++) {
    buffer.append("p", "s", { item: { type: "user_message", text: `m${seq}` }, seq, epoch: "e" }, T0);
  }
  const transcript = buffer.get("p", "s")!;
  assert.equal(transcript.items.length, TRANSCRIPT_MAX_ROWS);
  assert.equal(transcript.items[0].text, "m6");
  assert.equal(transcript.fromStart, false);

  buffer.append("p", "long", { item: say("x".repeat(TRANSCRIPT_MAX_TEXT)), seq: 1, epoch: "e" }, T0);
  buffer.append("p", "long", { item: say("END"), seq: 2, epoch: "e" }, T0);
  const text = buffer.get("p", "long")!.items[0].text;
  assert.equal(text.length, TRANSCRIPT_MAX_TEXT);
  assert.ok(text.startsWith("…") && text.endsWith("END"));

  for (let i = 0; i < TRANSCRIPT_MAX_SUBAGENTS + 3; i++) buffer.append("q", `s${i}`, { item: say("hi"), seq: 1, epoch: "e" }, T0 + i);
  assert.equal(buffer.size, TRANSCRIPT_MAX_SUBAGENTS);
  assert.equal(buffer.get("p", "s"), undefined, "the least recently heard from goes first");
  assert.ok(buffer.get("q", `s${TRANSCRIPT_MAX_SUBAGENTS + 2}`));
});

test("expire keeps quiet transcripts that are still wanted; forgetParent drops a parent's", () => {
  const buffer = new TranscriptBuffer();
  buffer.append("p", "a", { item: say("a"), seq: 1, epoch: "e" }, T0);
  buffer.append("p", "b", { item: say("b"), seq: 1, epoch: "e" }, T0);
  buffer.append("r", "c", { item: say("c"), seq: 1, epoch: "e" }, T0);
  buffer.expire(T0 + TRANSCRIPT_KEEP_MS - 1, () => false);
  assert.equal(buffer.size, 3, "not quiet long enough yet");
  buffer.expire(T0 + TRANSCRIPT_KEEP_MS, (_parent, id) => id === "a" || id === "c");
  assert.ok(buffer.get("p", "a"));
  assert.equal(buffer.get("p", "b"), undefined);
  buffer.forgetParent("p");
  assert.equal(buffer.get("p", "a"), undefined);
  assert.ok(buffer.get("r", "c"));
});

test("bad events are ignored", () => {
  const buffer = new TranscriptBuffer();
  assert.deepEqual(buffer.append("", "s", { item: say("x"), seq: 1 }, T0), { reset: false, rows: [] });
  assert.deepEqual(buffer.append("p", "s", { item: say("x"), seq: Number.NaN }, T0), { reset: false, rows: [] });
  assert.equal(buffer.size, 0);
});
