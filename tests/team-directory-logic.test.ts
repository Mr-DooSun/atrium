// Team list rows: status words only when they matter, and a meta line without zero counts
// (docs/design/ui-ux-standards.md §2.2, §5.1).
import assert from "node:assert/strict";
import { test } from "node:test";
import { directoryMeta, directoryStatusNeedsWords, directoryStatusWord, relativeTime } from "../client/team/directory-logic.ts";
import { teamText } from "../client/team/strings.ts";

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

test("without Intl.RelativeTimeFormat (Hermes) the row shows a short date instead of throwing", () => {
  const now = Date.parse("2026-12-11T12:00:00.000Z");
  const at = "2026-12-11T11:57:00.000Z";
  // Hermes -Xintl: DateTimeFormat exists, RelativeTimeFormat does not.
  const hermes = { DateTimeFormat: Intl.DateTimeFormat };
  assert.equal(relativeTime(at, now, "en", hermes), new Intl.DateTimeFormat("en", { month: "short", day: "numeric" }).format(new Date(at)));
  assert.equal(relativeTime(at, now, "ko", hermes), "12월 11일");
  // No Intl at all: the ISO date, still no throw.
  assert.equal(relativeTime(at, now, "en", {}), "2026-12-11");
  // undefined means "use the global Intl", which has the API under Node.
  assert.equal(relativeTime(at, now, "en", undefined), "3 min. ago");
  // A broken implementation falls back too.
  const broken = { RelativeTimeFormat: function () { throw new RangeError("bad locale"); } as unknown as typeof Intl.RelativeTimeFormat };
  assert.equal(relativeTime(at, now, "xx", broken), "2026-12-11");
});

test("list rows use short status words for planner states; the sentence stays for the team screen", () => {
  assert.equal(directoryStatusWord("proposalAnalyzing"), "statusGenerating");
  assert.equal(directoryStatusWord("proposalStarting"), "statusGenerating");
  assert.equal(directoryStatusWord("proposalBlocked"), "statusAwaitingReply");
  assert.equal(directoryStatusWord("proposalReady"), "statusAwaitingApproval");
  assert.equal(directoryStatusWord("proposalFailed"), "sessionFailed");
  assert.equal(directoryStatusWord("proposalMissing"), null);
  assert.equal(directoryStatusWord(null), null);
});

test("every status a list row can show is short in every language (QA-2-04, standards §9)", () => {
  const shown = ["statusGenerating", "statusAwaitingReply", "statusAwaitingApproval", "sessionFailed", "proposalMissing", "statusDraft",
    "sessionRunning", "waitingRole", "sessionIdle", "sessionBlocked", "statusPaused", "statusCompletionPending", "statusClosing", "statusClosed", "statusCancelled"];
  const long: string[] = [];
  for (const [lang, table] of Object.entries(teamText.resources as Record<string, Record<string, string>>)) {
    for (const key of shown) if (Array.from(table[key] ?? "").length > 25) long.push(`${lang}.${key} = ${table[key]}`);
  }
  assert.deepEqual(long, []);
});
