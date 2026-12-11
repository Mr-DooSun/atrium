// Team list rows: status words only when they matter, and a meta line without zero counts
// (docs/design/ui-ux-standards.md §2.2, §5.1).
import assert from "node:assert/strict";
import { test } from "node:test";
import { directoryMeta, directoryStatusNeedsWords, relativeTime } from "../client/team/directory-logic.ts";

test("quiet states keep to their mark; attention states and cancelled teams get words", () => {
  assert.equal(directoryStatusNeedsWords("idle", false, false), false);
  assert.equal(directoryStatusNeedsWords("working", false, false), false);
  assert.equal(directoryStatusNeedsWords(null, false, false), false);
  for (const activity of ["reply", "approval", "error", "generating", "paused", "closing"] as const) {
    assert.equal(directoryStatusNeedsWords(activity, false, false), true, activity);
  }
  assert.equal(directoryStatusNeedsWords(null, true, false), false);
  assert.equal(directoryStatusNeedsWords(null, true, true), true);
});

test("the meta line leaves out a zero running count", () => {
  assert.deepEqual(directoryMeta("repo", "3 min. ago", 0, "0 running"), ["repo", "3 min. ago"]);
  assert.deepEqual(directoryMeta("repo", "3 min. ago", 2, "2 running"), ["repo", "3 min. ago", "2 running"]);
  assert.deepEqual(directoryMeta("repo", "", 0, ""), ["repo"]);
});

test("relative time picks the largest sensible unit in the reader's language", () => {
  const now = Date.parse("2026-12-11T12:00:00.000Z");
  assert.equal(relativeTime("2026-12-11T11:57:00.000Z", now, "en"), "3 min. ago");
  assert.equal(relativeTime("2026-12-10T12:00:00.000Z", now, "en"), "yesterday");
  assert.equal(relativeTime("2026-12-11T11:57:00.000Z", now, "ko"), "3분 전");
  assert.equal(relativeTime("not a date", now, "en"), "");
});
