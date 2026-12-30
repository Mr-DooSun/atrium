import assert from "node:assert/strict";
import { test } from "node:test";
import { readLimitStop, readResetTime, resetFromUsage } from "../server/team/limit-detect.ts";

const now = new Date("2026-12-30T12:00:00Z");
const stop = (message: string, code?: string) => readLimitStop({ message, ...(code ? { code } : {}) }, now);

test("the notices of Claude and Codex are limits, with the time they renew", () => {
  assert.deepEqual(stop("You've hit your limit · resets 1:36am (Asia/Seoul)", "rate_limit"), { resetsAt: "2026-12-30T16:36:00.000Z" });
  assert.deepEqual(stop("You've reached your Opus weekly limit · resets Jan 2, 3pm (Asia/Seoul)", "rate_limit"), { resetsAt: "2027-01-02T06:00:00.000Z" });
  assert.deepEqual(stop("Claude AI usage limit reached|1798650000"), { resetsAt: new Date(1798650000_000).toISOString() });
  // An offer of credits comes with a real limit. A time without a zone is this computer's.
  const codex = stop("You’ve hit your usage limit. Visit the settings page to purchase more credits or try again at Dec 31st, 2026 1:36 AM.", "usageLimitExceeded");
  assert.equal(codex?.resetsAt, new Date(2026, 11, 31, 1, 36).toISOString());
  assert.deepEqual(stop("You're out of extra usage · resets 10pm (UTC)"), { resetsAt: "2026-12-30T22:00:00.000Z" });
  for (const message of ["You've hit your limit", "You've hit your session limit · resets 10pm (UTC)", "You've reached your Opus limit.", "You've reached your Fable limit for this week.", "You've hit your Sonnet 5.6 limit",
    "You’ve hit your usage limit for gpt-example. Switch to another model now", "You've hit your org's monthly usage limit", "You've hit your 5-hour limit", "Usage limit reached", "5-hour limit reached ∙ resets 3pm", "Opus weekly limit reached · resets 3pm",
    "API Error: Claude usage limit has been reached."]) assert.ok(stop(message), message);
  assert.deepEqual(stop("", "usageLimitExceeded"), { resetsAt: null });
});

test("stops that do not renew by themselves, or in seconds, are not limits", () => {
  for (const [message, code] of [
    ["Server is temporarily limiting requests (not your usage limit)", "rate_limit"],
    ["Too many requests", "rate_limit"],
    ["Rate limit reached for example-model on tokens per min (TPM): Limit 30000. Please try again in 2s.", "rate_limit_exceeded"],
    ["Your credit balance is too low to access the API", "billing_error"],
    ["Your workspace is out of credits"], ["You've hit your monthly spend limit"], ["You've reached your spending limit · resets 3pm"],
    ["You exceeded your current quota, please check your plan and billing details", "insufficient_quota"],
    ["Usage limit reached", "insufficient_quota"],
    ["prompt is too long: 210000 tokens"], ["Your input exceeds the context window", "context_length_exceeded"],
    ["Overloaded"], ["API Error: 500"], ["Not logged in"], [""],
    // Many things have a limit. Only the words of a usage limit count, and doubt means no.
    ["You've reached your context limit"], ["You've hit your conversation length limit"], ["You've reached your message size limit"], ["You've hit your file upload limit."],
    ["You've hit your daily file upload limit · resets 3pm"], ["You've hit your rate limit. Please try again in 20s.", "rate_limit"], ["You've reached your weekly message limit"], ["You've hit your daily limit"],
    ["You've hit your limit of 20 files"], ["You've hit your limit for file uploads"], ["You've reached your limit on attachments"], ["You've hit your session limit of 5 sessions"], ["You've hit your concurrent session limit"],
    ["Daily limit exceeded"], ["Daily limit exceeded for uploads"], ["Concurrent session limit reached"], ["Session limit reached"], ["Memory usage limit reached"], ["Disk usage limit exceeded"], ["Weekly export limit reached"],
    ["Context limit reached"], ["Rate limit reached. Please try again in 20s."], ["This request would exceed your account's rate limit. Please try again later.", "rate_limit"], ["You've reached your workspace credit limit"],
    ["You've hit your limit " + "x".repeat(2_100)],
  ] as [string, string?][]) assert.equal(stop(message, code), null, message.slice(0, 60));
});

test("a reset time is read in the forms providers use", () => {
  const at = (text: string, from = now) => readResetTime(text, from)?.toISOString() ?? null;
  assert.equal(at("try again in 2 hours"), "2026-12-30T14:00:00.000Z");
  assert.equal(at("resets in 1h 30m"), "2026-12-30T13:30:00.000Z");
  assert.equal(at("Try again in 2 days, 3 hours and 5 minutes."), "2027-01-01T15:05:00.000Z");
  assert.equal(at("resets at 2026-12-31T01:00:00Z"), "2026-12-31T01:00:00.000Z");
  assert.equal(at("resets 15:30 (UTC)"), "2026-12-30T15:30:00.000Z");
  assert.equal(at("resets Dec 31 at 3:15pm (America/New_York)"), "2026-12-31T20:15:00.000Z");
  assert.equal(at("resets 12am (UTC)"), "2026-12-31T00:00:00.000Z");
  assert.equal(at("resets 11:55am (UTC)"), "2026-12-30T11:55:00.000Z", "just renewed, not tomorrow");
  assert.equal(at("resets 11am (UTC)"), "2026-12-31T11:00:00.000Z");
  // Just after midnight and New Year, late yesterday is minutes ago.
  assert.equal(at("resets 11:58pm (UTC)", new Date("2026-12-31T00:03:00Z")), "2026-12-30T23:58:00.000Z");
  assert.equal(at("resets 11:58pm (Asia/Seoul)", new Date("2026-12-30T15:03:00Z")), "2026-12-30T14:58:00.000Z");
  assert.equal(at("resets 11:30pm (UTC)", new Date("2026-12-31T00:03:00Z")), "2026-12-31T23:30:00.000Z");
  assert.equal(at("resets Dec 31 at 11:58pm (UTC)", new Date("2027-01-01T00:03:00Z")), "2026-12-31T23:58:00.000Z");
  assert.equal(at("resets Dec 31 at 11:58pm (Asia/Seoul)", new Date("2026-12-31T15:03:00Z")), "2026-12-31T14:58:00.000Z");
  assert.equal(at("resets Jan 1 at 12:10am (Asia/Seoul)", new Date("2026-12-31T14:30:00Z")), "2026-12-31T15:10:00.000Z");
  assert.equal(at("resets Jan 2, 3pm (UTC)"), "2027-01-02T15:00:00.000Z");
  // The clocks change in between: 08:00 in New York is 12:00 UTC from 14 March 2027 on.
  assert.equal(at("resets 8am (America/New_York)", new Date("2027-03-13T14:00:00Z")), "2027-03-14T12:00:00.000Z");
  assert.equal(at("5-hour limit resets 3pm (UTC). Weekly limit resets 3pm (UTC)."), "2026-12-30T15:00:00.000Z");
});

test("a time that is not certain is no time", () => {
  for (const text of ["try again later", "resets Monday 3pm", "resets 3pm on Monday", "resets 3pm (Nowhere/Land)", "resets 25:00", "resets 13pm", "resets 3",
    "resets Feb 31, 3pm (UTC)", "resets Dec 1, 2026 3pm (UTC)", "resets Dec 31, 2028 3pm (UTC)", "resets 3pm (UTC) or try again at 5pm (UTC)", "", "resets soon"])
    assert.equal(readResetTime(text, now), null, text);
});

test("usage reports fill in a missing time only for certainly this profile", () => {
  const window = (id: string, remainingPct: number, resetsAt: string) => ({ id, remainingPct, resetsAt });
  const report = (sourceId: string, label: string, windows: unknown[]) => ({ sourceId, account: { label }, report: { status: "available", windows } });
  const full = [window("five_hour", 0, "2026-12-30T15:00:00Z"), window("weekly", 0, "2027-01-02T00:00:00Z"), window("weekly_model_x", 0, "2027-01-05T00:00:00Z")];
  const profile = { id: "claude-second", label: "Second" };
  assert.equal(resetFromUsage([report("claude-profiles", "Second", full), report("claude-profiles", "Other", [])], profile, now), "2027-01-02T00:00:00.000Z");
  assert.equal(resetFromUsage([report("codex", "anyone", [window("weekly", 0, "2027-01-02T00:00:00Z")])], { id: "codex", label: "Codex" }, now), "2027-01-02T00:00:00.000Z");
  assert.equal(resetFromUsage([report("claude-profiles", "Second", [window("weekly", 5, "2027-01-02T00:00:00Z")])], profile, now), null);
  assert.equal(resetFromUsage([report("claude-profiles", "Second", full), report("claude-profiles", "Second", full)], profile, now), null, "ambiguous");
  for (const odd of [null, {}, [null], [{ sourceId: "claude-second" }]]) assert.equal(resetFromUsage(odd, profile, now), null);
});
