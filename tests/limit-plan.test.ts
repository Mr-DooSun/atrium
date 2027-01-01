import assert from "node:assert/strict";
import { test } from "node:test";
import { advanceSession, continueMessage, continueMessageId, decide, emptyLimits, externalLimit, isHeld, LimitFileSchema, nextLook, recordFinished, recordStop, settingsOn, type LimitFile } from "../server/team/limit-plan.ts";
import type { CatalogProvider } from "../server/team/provider-catalog.ts";
import type { AiSelection } from "../shared/team/model.ts";

const provider = (id: string, models: string[], modes: string[], defaultModeId: string | null = modes[0] ?? null): CatalogProvider => ({
  id, label: id, defaultModeId, modes: modes.map(mode => ({ id: mode, label: mode })),
  models: models.map((model, index) => ({ id: model, label: model, family: "other", isDefault: index === 0, thinkingOptionIds: ["low", "medium", "high"], defaultThinkingOptionId: "medium" })),
});
const claude = ["claude-opus-5-6", "claude-haiku-5-5"];
const catalog = [
  provider("claude", claude, ["default", "acceptEdits", "bypassPermissions"]), provider("claude-second", claude, ["default", "acceptEdits", "bypassPermissions"]),
  provider("codex-work", ["gpt-5.4"], ["auto", "full-access"]), provider("plain", ["echo"], []), provider("asks", ["claude-opus-5-6"], ["default"]),
];
const running: AiSelection = { providerId: "claude", modelId: "claude-haiku-5-5", thinkingOptionId: "high", modeId: "bypassPermissions" };
const at = new Date("2026-12-30T12:00:00Z");
const hours = (count: number) => new Date(at.getTime() + count * 3_600_000);
const iso = (count: number) => hours(count).toISOString();
const stopped = (file: LimitFile, profile: string, resetsAt: string | null, sessionId = "lead", turnId = "turn-" + profile) => recordStop(file, { sessionId, turnId, profile, resetsAt, at });
const start = () => emptyLimits("host", "team");
const plan = (file: LimitFile, profiles: string[], options: { now?: Date; canSwitch?: boolean; running?: AiSelection } = {}) =>
  decide(file, file.sessions[0]!, { now: options.now ?? at, canSwitch: options.canSwitch ?? true, profiles: profiles.map(id => ({ id })), catalog, running: options.running ?? running });

test("the next allowed profile takes over with model, reasoning and mode all named", () => {
  assert.deepEqual(plan(stopped(start(), "claude", iso(3)), ["claude", "claude-second", "codex-work"]),
    { step: "switch", reason: null, resumeAt: null, target: { ...running, providerId: "claude-second" }, retryAt: null });
  // The order is the caller's, from the front, not from where the session stands.
  assert.equal(plan(stopped(start(), "codex-work", iso(3)), ["claude", "claude-second", "codex-work"]).target?.providerId, "claude");
});

test("settings of an allowed profile win, and a mode is never guessed", () => {
  assert.deepEqual(settingsOn(catalog, { id: "codex-work" }, running), { providerId: "codex-work", modelId: "gpt-5.4", thinkingOptionId: "high", modeId: "full-access" });
  assert.deepEqual(settingsOn(catalog, { id: "claude-second", model: "claude-opus-5-6", reasoning: "low", mode: "acceptEdits" }, running),
    { providerId: "claude-second", modelId: "claude-opus-5-6", thinkingOptionId: "low", modeId: "acceptEdits" });
  assert.deepEqual(settingsOn(catalog, { id: "plain" }, { ...running, modeId: null, thinkingOptionId: null }), { providerId: "plain", modelId: "echo", thinkingOptionId: "medium", modeId: null });
  assert.equal(settingsOn(catalog, { id: "claude-second" }, { ...running, modeId: null }), null, "an unknown mode is not widened to one that never asks");
  assert.equal(settingsOn(catalog, { id: "claude-second", mode: "acceptEdits" }, { ...running, modeId: null })?.modeId, "acceptEdits");
  // A model the profile does not have gives way to its default one, unless the caller named one.
  assert.equal(settingsOn(catalog, { id: "claude-second" }, { ...running, modelId: "claude-gone-1" })?.modelId, "claude-opus-5-6");
  assert.equal(settingsOn(catalog, { id: "claude-second", model: "claude-haiku-5-5" }, { ...running, modelId: "claude-gone-1" })?.modelId, "claude-haiku-5-5");
  assert.equal(settingsOn(catalog, { id: "asks" }, running), null, "no mode that runs unattended");
  assert.equal(settingsOn(catalog, { id: "codex-work" }, { ...running, modeId: "acceptEdits" }), null, "another provider's mode");
  assert.equal(settingsOn(catalog, { id: "claude-second", mode: "gone" }, running), null);
  assert.equal(settingsOn(catalog, { id: "claude-second", model: "gone" }, running), null);
  assert.equal(settingsOn(catalog, { id: "missing" }, running), null);
});

test("with every profile limited it waits for the first to renew", () => {
  let file = stopped(stopped(start(), "claude-second", iso(1), "other"), "claude", iso(3));
  file = { ...file, sessions: [...file.sessions].reverse() };
  const profiles = ["claude", "claude-second"];
  assert.deepEqual(plan(file, profiles), { step: "wait", reason: "all-profiles-limited", resumeAt: iso(1), target: null, retryAt: null });
  assert.equal(plan(file, profiles, { now: hours(1) }).step, "wait", "not on the very minute");
  assert.equal(plan(file, profiles, { now: hours(1.1) }).target?.providerId, "claude-second");
  assert.equal(plan(file, profiles, { now: hours(3.1) }).step, "send", "its own profile keeps the whole context");
  // One without a known time does not hide the other's.
  file = stopped(stopped(start(), "claude", null), "claude-second", iso(2), "other");
  assert.deepEqual(plan(file, profiles), { step: "wait", reason: "all-profiles-limited", resumeAt: iso(2), target: null, retryAt: iso(1) });
  assert.deepEqual(plan(stopped(stopped(start(), "claude", null), "claude-second", null, "other"), profiles), { step: "person", reason: "reset-unknown", resumeAt: null, target: null, retryAt: iso(1) });
});

test("without another profile, or without switching, it waits on the same one", () => {
  const file = stopped(start(), "claude", iso(3));
  for (const profiles of [["claude"], ["claude", "asks"], ["claude", "missing"]])
    assert.deepEqual(plan(file, profiles), { step: "wait", reason: "no-allowed-profile", resumeAt: iso(3), target: null, retryAt: null });
  const unsupported = { canSwitch: false };
  assert.deepEqual(plan(file, ["claude", "claude-second"], unsupported), { step: "wait", reason: "switch-unsupported", resumeAt: iso(3), target: null, retryAt: null });
  assert.equal(plan(file, ["claude", "claude-second"], { ...unsupported, now: hours(3.1) }).step, "send");
  assert.deepEqual(plan(stopped(start(), "claude", null), ["claude", "claude-second"], unsupported), { step: "person", reason: "reset-unknown", resumeAt: null, target: null, retryAt: iso(1) });
});

test("without a known time it is tried after 1, 2 and 4 hours and then every 5, until a turn finishes there", () => {
  const alone = { canSwitch: false };
  let file = stopped(start(), "claude", null), last = 0;
  for (const [index, pause] of [1, 2, 4, 5, 5, 5].entries()) {
    assert.deepEqual(plan(file, ["claude"], { ...alone, now: hours(last + pause - 0.01) }), { step: "person", reason: "reset-unknown", resumeAt: null, target: null, retryAt: iso(last + pause) });
    last += pause;
    assert.deepEqual(plan(file, ["claude"], { ...alone, now: hours(last) }), { step: "send", reason: null, resumeAt: null, target: null, retryAt: null });
    file = recordStop(file, { sessionId: "lead", turnId: "try-" + index, profile: "claude", resetsAt: null, at: hours(last) });
  }
  file = recordStop(recordFinished(file, "lead", "claude"), { sessionId: "lead", turnId: "later", profile: "claude", resetsAt: null, at: hours(last) });
  assert.equal(plan(file, ["claude"], { ...alone, now: hours(last) }).retryAt, iso(last + 1), "from the start again");
});

test("stops that are the same try count once, and the pause runs from the last of them", () => {
  const stop = (file: LimitFile, sessionId: string, hour: number, resetsAt: string | null = null) => recordStop(file, { sessionId, turnId: `${sessionId}-${hour}`, profile: "claude", resetsAt, at: hours(hour) });
  const next = (file: LimitFile, hour: number) => decide(file, file.sessions[0]!, { now: hours(hour), canSwitch: false, profiles: [{ id: "claude" }], catalog, running }).retryAt;
  // Two sessions stop together, are tried together and stop again.
  let file = stop(stop(start(), "lead", 0), "member", 0.1);
  assert.equal(next(file, 0.1), iso(1.1));
  file = stop(stop(file, "lead", 1.1), "member", 1.2);
  assert.equal(next(file, 1.2), iso(3.2));
  // Somebody who wrote to the session too early makes it wait, but not longer each time.
  for (const hour of [1.5, 1.7, 2]) file = stop(file, "lead", hour);
  assert.equal(next(file, 2), iso(4));
  // A known time in between does not make the tries start over; only a finished turn does.
  file = stop(file, "lead", 4, iso(6));
  assert.equal(next(file, 4), null);
  assert.equal(next(stop(file, "lead", 6.1), 6.1), iso(6.1 + 5));
});

test("hearing no time does not undo a known one that is still ahead", () => {
  const stop = (file: LimitFile, sessionId: string, hour: number, resetsAt: string | null) => recordStop(file, { sessionId, turnId: `${sessionId}-${hour}`, profile: "claude", resetsAt, at: hours(hour) });
  const file = stop(stop(start(), "lead", 0, iso(6)), "member", 0.5, null);
  assert.deepEqual([file.profiles.claude!.resetsAt, file.sessions[1]!.resetsAt], [iso(6), iso(6)]);
  const decided = (hour: number) => decide(file, file.sessions[1]!, { now: hours(hour), canSwitch: false, profiles: [{ id: "claude" }], catalog, running });
  assert.deepEqual([decided(3).step, decided(3).resumeAt, decided(3).retryAt, decided(6.1).step], ["wait", iso(6), null, "send"]);
  assert.equal(stop(file, "member", 6.1, null).profiles.claude!.resetsAt, null, "once it is over it says nothing any more");
});

test("a known time goes first, and a try goes where nothing is known for sure", () => {
  const profiles = ["claude", "claude-second"];
  // Moved on from "claude" without a time; much later the other one is limited too.
  const moved = (resetsAt: string | null, hour: number) => recordStop(stopped(start(), "claude", null), { sessionId: "lead", turnId: "second", profile: "claude-second", resetsAt, at: hours(hour) });
  const there = { ...running, providerId: "claude-second" };
  assert.deepEqual(plan(moved(iso(80), 72), profiles, { now: hours(72), running: there }), { step: "switch", reason: null, resumeAt: null, target: running, retryAt: null });
  assert.deepEqual(plan(moved(iso(0.8), 0.5), profiles, { now: hours(0.5), running: there }), { step: "wait", reason: "all-profiles-limited", resumeAt: iso(0.8), target: null, retryAt: iso(1) });
  assert.equal(plan(moved(iso(0.8), 0.5), profiles, { now: hours(0.9), running: there }).step, "send", "the known one renewed first");
  assert.equal(plan(moved(iso(3), 0.5), profiles, { now: hours(1), running: there }).target?.providerId, "claude", "the other is tried before the known time");
  // Both only to try: its own first, then the other.
  assert.equal(plan(moved(null, 0), profiles, { now: hours(1), running: there }).step, "send");
  assert.equal(plan(recordStop(moved(null, 0), { sessionId: "lead", turnId: "third", profile: "claude-second", resetsAt: null, at: hours(1) }), profiles, { now: hours(1), running: there }).target?.providerId, "claude");
  // A third one with room for sure goes before any try.
  assert.equal(plan(moved(null, 0), [...profiles, "codex-work"], { now: hours(1), running: there }).target?.providerId, "codex-work");
  // What another session was told about the same profile since then counts for this one too.
  const told = recordStop(stopped(start(), "claude", null), { sessionId: "other", turnId: "x", profile: "claude", resetsAt: iso(4), at: hours(0.5) });
  assert.deepEqual(plan(told, ["claude"]), { step: "wait", reason: "no-allowed-profile", resumeAt: iso(4), target: null, retryAt: null });
  // The next look is at whichever comes first, and a reset is given its minute.
  const look = (times: { resumeAt: string | null; retryAt?: string | null }) => nextLook({ ...told.sessions[0]!, step: times.resumeAt ? "wait" : "person", ...times });
  assert.deepEqual([look({ resumeAt: iso(4), retryAt: iso(1) }), look({ resumeAt: iso(1), retryAt: iso(4) }), look({ resumeAt: null, retryAt: iso(1) }), look({ resumeAt: null })],
    [hours(1).getTime(), hours(1).getTime() + 60_000, hours(1).getTime(), null]);
  const old = recordStop(stopped(start(), "claude", null), { sessionId: "other", turnId: "x", profile: "claude", resetsAt: iso(-0.1), at: hours(0) });
  assert.equal(plan(old, ["claude"]).retryAt, iso(1), "a time that was over when it stopped is not believed");
});

test("files of 0.56.0 are read, and what is new in them stays out of its way", () => {
  const file = stopped(start(), "claude", null);
  const { tries: _, ...known } = file.profiles.claude!;
  const before = LimitFileSchema.parse({ ...file, sessions: [{ ...file.sessions[0]!, step: "person", reason: "reset-unknown" }], profiles: { claude: known } });
  assert.equal(plan(before, ["claude"], { now: hours(0.5) }).retryAt, iso(1));
  assert.equal(plan(before, ["claude"], { now: hours(1) }).step, "send");
  assert.equal(recordStop(before, { sessionId: "lead", turnId: "two", profile: "claude", resetsAt: null, at: hours(1) }).profiles.claude!.tries, 2);
});

test("a profile that refused the switch is left out", () => {
  const file = stopped(start(), "claude", iso(3));
  const refused = (names: string[], from = file) => ({ ...from, sessions: [{ ...from.sessions[0]!, refused: names }] });
  assert.equal(plan(refused(["claude-second"]), ["claude", "claude-second", "codex-work"]).target?.providerId, "codex-work");
  assert.deepEqual(plan(refused(["claude-second"]), ["claude", "claude-second"]), { step: "wait", reason: "switch-failed", resumeAt: iso(3), target: null, retryAt: null });
  assert.equal(plan(refused(["claude-second"], stopped(start(), "claude", null)), ["claude", "claude-second"]).reason, "switch-failed");
});

test("one turn is one stop, a finished turn clears its profile, and a stale time is not believed twice", () => {
  const first = stopped(start(), "claude", iso(3));
  assert.equal(stopped(first, "claude", iso(9)), first);
  const again = recordStop(first, { sessionId: "lead", turnId: "turn-2", profile: "claude", resetsAt: iso(3), at: hours(3.2) });
  assert.deepEqual([again.sessions.length, again.sessions[0]!.resetsAt], [1, null]);
  const other = recordStop(first, { sessionId: "lead", turnId: "turn-2", profile: "claude-second", resetsAt: iso(3), at: hours(3.05) });
  assert.equal(other.sessions[0]!.resetsAt, iso(3), "another profile's time is new");
  assert.deepEqual(recordFinished(first, "lead", "claude"), start());
  assert.ok(LimitFileSchema.safeParse(first).success);
});

test("sessions that stop together just past the reset all go on, each of them once", () => {
  const past = iso(-0.05), ids = ["a", "b", "c"];
  let file = ids.reduce((file, id) => stopped(file, "claude", past, id), start());
  assert.deepEqual(file.sessions.map(session => session.resetsAt), [past, past, past]);
  for (const session of file.sessions) assert.equal(decide(file, session, { now: hours(0.1), canSwitch: false, profiles: [{ id: "claude" }], catalog, running }).step, "send");
  file = ids.reduce((file, id) => stopped(file, "claude", past, id, "again-" + id), file);
  assert.deepEqual(file.sessions.map(session => session.resetsAt), [null, null, null], "the same story again is not believed");
  // Nor is it after a stop on another profile in between.
  file = stopped(stopped(start(), "claude", past), "claude-second", past);
  assert.equal(file.sessions[0]!.resetsAt, past);
  file = stopped(file, "claude", past, "lead", "back");
  assert.deepEqual([file.sessions[0]!.resetsAt, file.sessions[0]!.stoppedOn], [null, ["claude", "claude-second"]]);
  assert.equal(stopped(recordFinished(file, "lead", "claude"), "claude", past, "lead", "later").sessions[0]!.resetsAt, past, "a finished turn starts anew");
});

test("only the session that waits or moves is held", () => {
  const base = stopped(stopped(start(), "claude", iso(3), "lead"), "claude", iso(3), "member");
  const at = (step: LimitFile["sessions"][number]["step"]) => ({ ...base, sessions: base.sessions.map(session => session.sessionId === "member" ? { ...session, step } : session).filter(session => session.sessionId === "member") });
  for (const step of ["found", "switch", "wait", "send"] as const) assert.deepEqual([isHeld(at(step), "member"), isHeld(at(step), "lead")], [true, false], step);
  for (const step of ["person", "sent"] as const) assert.equal(isHeld(at(step), "member"), false, step);
});

test("a change that lost against another one is refused", () => {
  const file = stopped(start(), "claude", iso(3)), session = file.sessions[0]!;
  assert.equal(advanceSession(file, session, { ...session, step: "wait" })?.sessions[0]!.step, "wait");
  assert.equal(advanceSession(start(), session, session), null, "cleared");
  assert.equal(advanceSession(recordStop(file, { sessionId: "lead", turnId: "newer", profile: "claude", resetsAt: null, at }), session, session), null);
  assert.equal(advanceSession({ ...file, sessions: [{ ...session, step: "send" }] }, session, session), null);
});

test("other programs see the most urgent state and the earliest time", () => {
  assert.equal(externalLimit(start()), null);
  const base = stopped(stopped(stopped(start(), "claude", iso(3), "a"), "claude", iso(3), "b"), "claude", iso(3), "c");
  const [a, b, c] = base.sessions as [LimitFile["sessions"][number], LimitFile["sessions"][number], LimitFile["sessions"][number]];
  const wait = { ...b, step: "wait" as const, reason: "all-profiles-limited" as const, resumeAt: iso(2) };
  assert.deepEqual(externalLimit({ ...base, sessions: [a, wait] }), { state: "waiting", resetsAt: iso(2), sessions: [
    { sessionId: "a", profile: "claude", reason: null, resetsAt: null }, { sessionId: "b", profile: "claude", reason: "all-profiles-limited", resetsAt: iso(2) }] });
  assert.equal(externalLimit({ ...base, sessions: [a, wait, { ...c, step: "person", reason: "reset-unknown" }] })?.state, "needs-person");
  assert.equal(externalLimit({ ...base, sessions: [{ ...a, step: "sent" }] }), null);
  assert.equal(externalLimit({ ...base, sessions: [{ ...a, step: "send" }] })?.state, "waiting");
  assert.equal(externalLimit({ ...base, sessions: [{ ...a, step: "send", target: running }] })?.state, "switching");
});

test("the message to go on has one ID per stopped turn and repeats no instruction", () => {
  const id = continueMessageId({ sessionId: "lead", turnId: "one" });
  assert.match(id, /^limit-continue-[0-9a-f]{40}$/);
  assert.equal(id, continueMessageId({ sessionId: "lead", turnId: "one" }));
  assert.notEqual(id, continueMessageId({ sessionId: "lead", turnId: "two" }));
  assert.notEqual(id, continueMessageId({ sessionId: "member", turnId: "one" }));
  for (const [session, why] of [[{ target: running, resetsAt: null }, /another profile/], [{ target: null, resetsAt: iso(1) }, /has renewed/], [{ target: null, resetsAt: null }, /may have by now/]] as const) {
    const text = continueMessage(session);
    for (const part of [why, /team_briefing/, /team_tasks/]) assert.match(text, part);
    assert.equal(/has renewed/.test(text), session.resetsAt !== null && !session.target, "only said when it is known");
  }
});
