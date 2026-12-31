import assert from "node:assert/strict";
import { test } from "node:test";
import { advanceSession, continueMessage, continueMessageId, decide, emptyLimits, externalLimit, isHeld, LimitFileSchema, recordFinished, recordStop, settingsOn, type LimitFile } from "../server/team/limit-plan.ts";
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
    { step: "switch", reason: null, resumeAt: null, target: { ...running, providerId: "claude-second" } });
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
  assert.deepEqual(plan(file, profiles), { step: "wait", reason: "all-profiles-limited", resumeAt: iso(1), target: null });
  assert.equal(plan(file, profiles, { now: hours(1) }).step, "wait", "not on the very minute");
  assert.equal(plan(file, profiles, { now: hours(1.1) }).target?.providerId, "claude-second");
  assert.equal(plan(file, profiles, { now: hours(3.1) }).step, "send", "its own profile keeps the whole context");
  // One without a known time does not hide the other's.
  file = stopped(stopped(start(), "claude", null), "claude-second", iso(2), "other");
  assert.deepEqual(plan(file, profiles), { step: "wait", reason: "all-profiles-limited", resumeAt: iso(2), target: null });
  assert.deepEqual(plan(stopped(stopped(start(), "claude", null), "claude-second", null, "other"), profiles), { step: "person", reason: "reset-unknown", resumeAt: null, target: null });
});

test("without another profile, or without switching, it waits on the same one", () => {
  const file = stopped(start(), "claude", iso(3));
  for (const profiles of [["claude"], ["claude", "asks"], ["claude", "missing"]])
    assert.deepEqual(plan(file, profiles), { step: "wait", reason: "no-allowed-profile", resumeAt: iso(3), target: null });
  const unsupported = { canSwitch: false };
  assert.deepEqual(plan(file, ["claude", "claude-second"], unsupported), { step: "wait", reason: "switch-unsupported", resumeAt: iso(3), target: null });
  assert.equal(plan(file, ["claude", "claude-second"], { ...unsupported, now: hours(3.1) }).step, "send");
  assert.deepEqual(plan(stopped(start(), "claude", null), ["claude", "claude-second"], unsupported), { step: "person", reason: "reset-unknown", resumeAt: null, target: null });
});

test("a profile that refused the switch is left out", () => {
  const file = stopped(start(), "claude", iso(3));
  const refused = (names: string[], from = file) => ({ ...from, sessions: [{ ...from.sessions[0]!, refused: names }] });
  assert.equal(plan(refused(["claude-second"]), ["claude", "claude-second", "codex-work"]).target?.providerId, "codex-work");
  assert.deepEqual(plan(refused(["claude-second"]), ["claude", "claude-second"]), { step: "wait", reason: "switch-failed", resumeAt: iso(3), target: null });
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
  for (const switched of [true, false]) { assert.match(continueMessage(switched), /team_briefing/); assert.match(continueMessage(switched), /team_tasks/); }
});
