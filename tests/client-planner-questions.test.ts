import assert from "node:assert/strict";
import { test } from "node:test";
import { createReact, findAll, loadClient, plain, textOf, typeName } from "./helpers/client-sandbox.ts";
import type { PlanningFeed } from "../client/team/planning-feed.ts";
import * as form from "../client/team/form.ts";
import * as status from "../client/team/status.ts";
import { createTeamDraft } from "../shared/team/lifecycle.ts";
import { DEFAULT_TEAM_LIMITS, type TeamRecord, type TeamSession } from "../shared/team/model.ts";
import * as planningRpc from "../shared/team/planning-rpc.ts";
import * as planning from "../shared/team/planning.ts";
import * as theme from "../client/theme.ts";
import type { Palette } from "../client/theme.ts";

const now = "2026-12-20T00:00:00.000Z";
const ai = { providerId: "p", modelId: "m", thinkingOptionId: null, modeId: null };
const round = { id: "round-1", askedAt: now, questions: [{ question: "Which one?", options: [{ label: "A" }, { label: "B" }] }, { question: "Why?" }] };
const resolution = { kind: "answered" as const, at: now, answers: [{ choices: [1], text: "" }, { choices: [], text: "" }], delivered: false };
function draft(planner: Partial<TeamSession> | null, more: Partial<TeamRecord> = {}): TeamRecord {
  const team = createTeamDraft({ id: "team-1", hostId: "host-1", projectId: "p-1", workspaceId: "w-1", createdAt: now,
    composition: { name: "Team", goal: "Goal", plannerAi: ai, leaderAi: ai, leaderInstructions: "", limits: { ...DEFAULT_TEAM_LIMITS }, roles: [] } });
  return { ...team, ...(planner ? { planner: { id: "planner", agentId: "agent", workspaceId: "w-1", ai, status: "idle", createdAt: now, ...planner } } : {}), ...more };
}
const palette = new Proxy({}, { get: (_target, key) => String(key) }) as Palette;

test("stored questions are the user's turn; an unread feed is never reported as a missing proposal", () => {
  const asks = draft({}, { planning: { rounds: [round] } });
  assert.equal(form.proposalState(asks), "proposalQuestions");
  assert.equal(form.proposalState({ ...asks, planner: { ...asks.planner!, status: "failed" } }), "proposalQuestions");
  // Answering in the conversation puts the planner back to work.
  assert.equal(form.proposalState({ ...asks, planner: { ...asks.planner!, status: "running" } }), "proposalAnalyzing");
  assert.equal(form.proposalState({ ...asks, planner: { ...asks.planner!, status: "blocked" } }), "proposalBlocked");
  assert.equal(form.proposalState({ ...asks, composition: { ...asks.composition, leaderInstructions: "Lead" } }), "proposalReady");
  const messageId = planning.roundMessageId(round);
  const unsent = draft({ status: "running", pendingMessage: { id: messageId, digest: "a".repeat(64), acknowledged: false } }, { planning: { rounds: [{ ...round, resolution }] } });
  assert.equal(form.proposalState(unsent), "proposalQuestions");
  assert.equal(form.proposalState({ ...unsent, planner: { ...unsent.planner!, pendingMessage: { ...unsent.planner!.pendingMessage!, acknowledged: true } } }), "proposalAnalyzing");
  assert.equal(form.proposalState({ ...draft({}), planningUnknown: true }), "proposalChecking");
  assert.equal(form.proposalState(draft({})), "proposalMissing");

  assert.equal(status.teamStatusLabel(asks), "statusAwaitingReply");
  assert.equal(status.teamCreationStatus(asks)?.label, "statusAwaitingReply");
  assert.equal(status.sidebarTeamCounts([asks], "host-1", [], []).waiting, 1);
  assert.equal(status.sidebarTeamCounts([draft({})], "host-1", [], []).waiting, 0);
});

type Handlers = { event(value: unknown): void; closed(error?: Error): void; released: boolean };
function feeds() {
  const { react, mount } = createReact({ runEffects: true });
  const timers: (() => void)[] = [];
  const stream = { status: "connecting" as string, error: undefined as unknown };
  let receive: (event: planningRpc.TeamPlanningEvent) => void = () => {};
  const inputs: unknown[] = [];
  const mod = loadClient<typeof import("../client/team/planning-feed.ts")>("client/team/planning-feed.ts", [], {
    react, globals: { setTimeout: (run: () => void) => { timers.push(run); return timers.length; }, clearTimeout: () => {} },
    modules: { "../../shared/team/planning-rpc": planningRpc, "@getpaseo/plugin/client": {
      useSubscription: (_contract: unknown, input: unknown, callback: typeof receive) => { inputs.push(plain(input)); receive = callback; return { ...stream }; },
    } },
  });
  return { mod, mount, timers, stream, inputs, receive: (event: planningRpc.TeamPlanningEvent) => receive(event) };
}
// As a real daemon (Paseo with Atrium 0.46.0 installed) answered it; there is no error code to read.
const unsupported = new Error("Request failed: Plugin atrium does not contribute subscription team.planning.snapshots requestType=plugin.rpc.subscribe.request code=handler_error");
const event = (teams: { id: string; planning: planning.TeamPlanning }[], hostId = "host-1") => ({ status: "ready" as const, hostId, teams });

test("the feed keeps not supported, not connected and not known yet apart", () => {
  const f = feeds();
  const view = f.mount<string>(f.mod.usePlanningFeed, "host-1");
  assert.equal(view.tree().status, "loading");
  f.receive(event([{ id: "team-1", planning: { rounds: [round] } }]));
  assert.equal(view.tree().status, "ready");
  f.stream.status = "error"; f.stream.error = new Error("socket closed");
  view.update("host-1");
  assert.equal(view.tree().status, "error");
  assert.equal(view.tree().teams.size, 1, "what was known stays");
  // It reconnects by itself, with a new generation.
  f.stream.status = "live"; f.stream.error = undefined;
  f.timers.at(-1)!();
  assert.deepEqual(f.inputs.at(-1), { hostId: "host-1", reconnect: 1 });
  // Until the new connection answers, the open questions are still the ones shown.
  assert.deepEqual([view.tree().status, view.tree().teams.size], ["loading", 1]);
  f.receive(event([]));
  assert.equal(view.tree().status, "ready");
  f.receive(event([], "host-2"));
  assert.equal(view.tree().status, "error", "another host's answer is not this host's");
  f.stream.status = "error"; f.stream.error = unsupported;
  view.update("host-1");
  assert.equal(view.tree().status, "unsupported");
});

test("only Paseo's own words for a missing subscription mean not supported", () => {
  const { mod } = feeds();
  assert.equal(mod.isPlanningUnsupported(unsupported), true);
  assert.equal(mod.isPlanningUnsupported(new Error("Unknown subscription: team.planning.snapshots")), true);
  for (const error of [new Error("Request failed: Plugin is not available: atrium"), new Error("Plugin atrium does not contribute subscription team.snapshots"), new Error("Transport closed"), undefined, null])
    assert.equal(mod.isPlanningUnsupported(error), false);
});

test("merging marks drafts whose questions could not be read and never drops a team", () => {
  const { mod } = feeds();
  const teams = [draft({}), { ...draft({}), id: "team-2", status: "active" as const }];
  const merge = (feed: PlanningFeed | null) => plain(mod.withPlanning(teams, feed)).map(team => [team.id, !!team.planning, !!team.planningUnknown]);
  const known = new Map([["team-1", { rounds: [round] }]]);
  assert.deepEqual(merge({ status: "ready", teams: known }), [["team-1", true, false], ["team-2", false, false]]);
  assert.deepEqual(merge({ status: "error", teams: known }), [["team-1", true, false], ["team-2", false, false]]);
  assert.deepEqual(merge({ status: "error", teams: new Map() }), [["team-1", false, true], ["team-2", false, false]]);
  assert.deepEqual(merge({ status: "unsupported", teams: known }), [["team-1", false, false], ["team-2", false, false]]);
  assert.deepEqual(merge(null), [["team-1", false, false], ["team-2", false, false]]);
});

test("the multi-host registry assigns a feed by the name its daemon gives, and older hosts have none", async () => {
  const { mod, timers } = feeds();
  const registry = mod.createPlanningRegistry();
  const client = () => {
    const handlers = {} as Handlers;
    const install = registry.install({ subscribe(_contract: unknown, _input: unknown, onEvent: Handlers["event"], options: { onClosed(value: { error?: Error }): void }) {
      handlers.event = onEvent; handlers.closed = error => options.onClosed({ error });
      return { ready: new Promise(() => {}), release: async () => { handlers.released = true; } };
    } } as never);
    return { handlers, install };
  };
  const a = client(), b = client();
  assert.equal(registry.feed("host-1")?.status, "loading");
  a.handlers.event(event([{ id: "team-1", planning: { rounds: [round] } }]));
  assert.equal(registry.feed("host-1")?.teams.size, 1);
  assert.equal(registry.feed("host-2")?.status, "loading", "the other installation has not said who it is");
  b.handlers.closed(unsupported);
  assert.equal(registry.feed("host-2"), null);
  a.handlers.closed(new Error("socket closed"));
  assert.deepEqual([registry.feed("host-1")?.status, registry.feed("host-1")?.teams.size], ["error", 1]);
  timers.at(-1)!();
  a.handlers.event(event([]));
  assert.equal(registry.feed("host-1")?.status, "ready");
  a.install();
  assert.equal(a.handlers.released, true);
  assert.equal(registry.feed("host-1"), null);
});

function questions() {
  const { react, mount } = createReact();
  const mod = loadClient<typeof import("../client/team/planner-questions.tsx")>("client/team/planner-questions.tsx", [], { react, modules: {
    "../../shared/team/planning": planning, "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string) => key }) },
    "@getpaseo/plugin/client/ui": { Icon: "Icon", SettingsSwitch: "SettingsSwitch" },
  } });
  return { mod, mount };
}

test("the question card offers options and free text, and locks a reply that was already stored", () => {
  const { mod, mount } = questions();
  const changes: unknown[] = [];
  const props = { p: palette, round, answers: mod.blankAnswers(round), onChange: (index: number, answer: unknown) => changes.push(plain([index, answer])), failed: false, disabled: false };
  const card = mount(mod.PlannerQuestionCard, props);
  const options = () => findAll(card.tree(), el => typeName(el) === "OptionRow");
  const fields = () => findAll(card.tree(), el => typeName(el) === "Field");
  assert.deepEqual(options().map(el => el.props.label), ["A", "B"]);
  assert.deepEqual(fields().map(el => el.props.label), ["questionOwnAnswer", "questionAnswer"]);
  options()[1].props.onPress();
  fields()[1].props.onChange("Because");
  assert.deepEqual(changes, [[0, { choices: [1], text: "" }], [1, { choices: [], text: "Because" }]]);
  const notes = () => findAll(card.tree(), el => typeName(el) === "Note").map(el => textOf(el.props.children));
  assert.ok(!notes().includes("questionsTurnFailed"));
  card.update({ ...props, failed: true });
  assert.ok(notes().includes("questionsTurnFailed"));
  card.update({ ...props, round: { ...round, resolution } as typeof round, answers: resolution.answers });
  assert.match(textOf(card.tree()), /answersUndelivered/);
  assert.ok([...options(), ...fields()].every(el => el.props.disabled));
  card.update({ ...props, round: { ...round, resolution: { ...resolution, kind: "skipped", answers: [] } } as typeof round, answers: [] });
  assert.equal(options().length + fields().length, 0);
});

test("a chosen option says so to assistive technology, on the web too", () => {
  const { react, mount } = createReact();
  const mod = loadClient<{ OptionRow: (props: unknown) => unknown }>("client/team/planner-questions.tsx", ["OptionRow"], { react });
  for (const [multiple, role] of [[true, "checkbox"], [false, "radio"]] as const) for (const selected of [true, false]) {
    const { props } = mount(mod.OptionRow, { p: palette, label: "A", selected, multiple, disabled: false, onPress() {} }).tree();
    assert.deepEqual([props.accessibilityRole, props["aria-checked"], props.accessibilityState.checked], [role, selected, selected]);
  }
});

test("one option by default, several when the planner allows it, and typed answers outlive the screen", () => {
  const { mod, mount } = questions();
  const blank = { choices: [], text: "x" };
  assert.deepEqual(plain(mod.toggleChoice({ ...blank, choices: [0] }, 1)), { choices: [1], text: "x" });
  assert.deepEqual(plain(mod.toggleChoice({ ...blank, choices: [1] }, 1)), { choices: [], text: "x" });
  assert.deepEqual(plain(mod.toggleChoice({ ...blank, choices: [1] }, 0, true)), { choices: [0, 1], text: "x" });
  const first = mount(mod.usePlannerAnswers, round);
  first.tree().change(1, { choices: [], text: "Because" });
  assert.equal(first.tree().answers[1].text, "Because");
  first.unmount();
  const second = mount(mod.usePlannerAnswers, round);
  assert.equal(second.tree().answers[1].text, "Because");
  second.tree().forget();
  assert.equal(mount(mod.usePlannerAnswers, round).tree().answers[1].text, "");
});

test("the footer sends, skips or resends the stored reply", () => {
  const { mod, mount } = questions();
  const replies: unknown[] = [];
  const props = { p: palette, round, answers: mod.blankAnswers(round), disabled: false, onReply: (reply: unknown) => replies.push(plain(reply)), onOpenConversation: () => {} };
  const footer = mount(mod.PlannerQuestionActions, props);
  const action = (label: string) => findAll(footer.tree(), el => typeName(el) === "Action" && el.props.label === label)[0]?.props;
  assert.equal(action("answersSend").disabled, true, "nothing answered yet");
  assert.equal(action("answersSkip").disabled, false);
  action("answersSkip").onPress();
  footer.update({ ...props, answers: resolution.answers });
  action("answersSend").onPress();
  footer.update({ ...props, round: { ...round, resolution } as typeof round });
  assert.equal(action("answersSend"), undefined);
  action("answersResend").onPress();
  assert.deepEqual(replies, [{ kind: "skip" }, { kind: "answer", answers: resolution.answers }, { kind: "resend" }]);
  assert.ok(action("refinementConversation"));
});

test("unchosen, chosen, pressed, focused and locked options each look different, and none moves the text", () => {
  const { react, mount } = createReact();
  const mod = loadClient<{ OptionRow: (props: unknown) => unknown }>("client/team/planner-questions.tsx", ["OptionRow"], { react });
  const look = (selected: boolean, { pressed = false, focused = false, disabled = false, multiple = false } = {}) => {
    const row = mount(mod.OptionRow, { p: palette, label: "A", selected, multiple, disabled, onPress() {} });
    if (focused) row.tree().props.onFocus();
    const [mark] = findAll(row.tree(), el => typeName(el) === "OptionMark");
    const [label] = findAll(row.tree(), el => el.type === "Text");
    return { style: plain(row.tree().props.style({ pressed })), mark: plain(mark.props), weight: label.props.style.fontWeight };
  };
  const states = [look(false), look(true), look(false, { pressed: true }), look(true, { pressed: true }), look(false, { focused: true }),
    look(true, { focused: true }), look(false, { disabled: true }), look(true, { disabled: true })];
  assert.equal(new Set(states.map(({ style, mark }) => JSON.stringify([style.borderColor, style.backgroundColor, style.opacity, mark.selected]))).size, states.length);
  assert.deepEqual([look(false).weight, look(true).weight], ["400", "600"]);
  for (const key of ["borderWidth", "paddingHorizontal", "paddingVertical"]) assert.equal(new Set(states.map(({ style }) => style[key])).size, 1, key);
  assert.ok(states.every(({ style }) => style.minHeight === 44));
});

test("one choice is marked round and several square, filled only when chosen", () => {
  const { react, mount } = createReact();
  const mod = loadClient<{ OptionMark: (props: unknown) => unknown }>("client/team/planner-questions.tsx", ["OptionMark"], { react });
  const mark = (multiple: boolean, selected: boolean) => {
    const [, box] = findAll(mount(mod.OptionMark, { p: palette, multiple, selected }).tree(), el => el.type === "View");
    return [box.props.style.borderRadius >= box.props.style.width / 2, box.props.style.backgroundColor, !!box.props.children];
  };
  assert.deepEqual([mark(false, false), mark(false, true), mark(true, false), mark(true, true)],
    [[true, "transparent", false], [true, "foreground", true], [false, "transparent", false], [false, "foreground", true]]);
});

test("each question is a numbered card, and the goal under them is named", () => {
  const { mod, mount } = questions();
  const card = mount(mod.PlannerQuestionCard, { p: palette, round, answers: mod.blankAnswers(round), onChange() {}, failed: false, disabled: false });
  const blocks = findAll(card.tree(), el => el.props.testID === "team-planner-question");
  assert.equal(blocks.length, round.questions.length);
  blocks.forEach((block, index) => {
    assert.equal(block.props.style.borderWidth, 1);
    // The number is drawn apart from the title, and read with it.
    const [title] = findAll(block, el => el.props.accessibilityRole === "header");
    assert.equal(title.props.accessibilityLabel, `${index + 1}. ${round.questions[index].question}`);
    assert.equal(textOf(title), round.questions[index].question);
    const [badge] = findAll(block, el => el.props["aria-hidden"] === true);
    assert.equal(textOf(badge), String(index + 1));
  });
  // The header's surface is not the one a chosen row takes, in either theme.
  for (const colors of [{ surface0: "#181B1A", surface1: "#1E2120", surface2: "#272A29" }, { surface0: "#ffffff", surface1: "#fafafa", surface2: "#f4f4f5" }]) {
    const real = theme.palette({ ...colors, border: "#000000", foreground: "#000000", foregroundMuted: "#000000" } as never);
    assert.notEqual(real.panel, real.selected);
  }
  assert.ok(findAll(blocks[0], el => el.props.style?.backgroundColor === "panel").length === 1);
  const goal = mount(mod.PlannerGoalContext, { p: palette, goal: "Ship it" });
  assert.equal(textOf(goal.tree()), "goalShip it");
});

test("only the question card outlines its inputs; a Field rests as it did elsewhere", () => {
  const { react, mount } = createReact();
  const controls = loadClient<typeof import("../client/team/controls.tsx")>("client/team/controls.tsx", [], { react });
  const border = (more: { outlined?: boolean; error?: string }, focused = false) => {
    const field = mount(controls.Field, { p: palette, label: "A", value: "x", onChange() {}, ...more });
    const input = () => findAll(field.tree(), el => "onChangeText" in el.props)[0];
    if (focused) input().props.onFocus();
    return input().props.style.borderColor;
  };
  assert.deepEqual([border({}), border({ outlined: true })], ["guide", "muted"]);
  for (const outlined of [false, true]) assert.deepEqual([border({ outlined }, true), border({ outlined, error: "no" }, true)], ["running", "danger"]);
  const { mod, mount: render } = questions();
  const card = render(mod.PlannerQuestionCard, { p: palette, round, answers: mod.blankAnswers(round), onChange() {}, failed: false, disabled: false });
  const fields = findAll(card.tree(), el => typeName(el) === "Field");
  assert.equal(fields.length, round.questions.length);
  assert.ok(fields.every(el => el.props.outlined === true));
});
