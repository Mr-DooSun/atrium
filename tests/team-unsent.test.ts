// "Create team" text that was not sent, and a requested proposal, outlive the screen.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createTeamDraft } from "../shared/team/lifecycle.ts";
import { DEFAULT_TEAM_LIMITS, MAX_TEAM_ORIGIN_CONTEXT, type AiSelection, type TeamRecord } from "../shared/team/model.ts";
import * as rpc from "../shared/team/rpc.ts";
import * as operations from "../shared/team/operations-rpc.ts";
import * as planning from "../shared/team/planning.ts";
import * as planningRpc from "../shared/team/planning-rpc.ts";
import * as aiSelection from "../client/team/ai-selection.ts";
import * as form from "../client/team/form.ts";
import * as status from "../client/team/status.ts";
import * as managementLogic from "../client/team/management-logic.ts";
import * as unsentModule from "../client/team/unsent.ts";
import { createReact, findAll, loadClient, plain, typeName } from "./helpers/client-sandbox.ts";

const { createUnsentTeams, unsentKey, MAX_UNSENT, UNSENT_MAX_AGE_MS } = unsentModule;
type Store = ReturnType<typeof createUnsentTeams>;
const ai: AiSelection = { providerId: "claude-profile", modelId: null, thinkingOptionId: null, modeId: null };
const other: AiSelection = { ...ai, providerId: "codex-profile" };
const gone: AiSelection = { ...ai, providerId: "gone-profile" };
const providers = aiSelection.teamProviders(["claude-profile", "codex-profile"].map(provider => ({ provider, enabled: true, status: "ready", models: [{ provider, id: "m", label: "M", isDefault: true }] })) as never);
const flush = async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => setTimeout(resolve, 0)); };
const content = (goal: string, more: Partial<unsentModule.UnsentContent> = {}): unsentModule.UnsentContent =>
  ({ goal, name: "", plannerAi: null, askFirst: null, images: [], origin: null, ...more });

function memoryStorage() {
  const data = new Map<string, string>();
  return { data, getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value); } };
}
type Storage = Pick<ReturnType<typeof memoryStorage>, "getItem" | "setItem">;
/** Runs with `globalThis.localStorage` as the browser would have it (none: a phone). */
function withStorage<T>(localStorage: Storage | undefined, run: () => T): T {
  const before = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { value: localStorage, configurable: true, writable: true });
  try { return run(); } finally {
    if (before) Object.defineProperty(globalThis, "localStorage", before); else delete (globalThis as { localStorage?: unknown }).localStorage;
  }
}
/** One app window: its own memory over the device's storage. */
const appWindow = (localStorage: Storage): typeof unsentModule =>
  loadClient("client/team/unsent.ts", [], { globals: { localStorage }, modules: { "../../shared/session-groups": { newGroupId: form.newTeamId } } });

/** The real client/screen-stack.tsx on the given React, its content's place set as its provider would. */
const screenStack = (react: unknown, place: unknown = null) => {
  const mod = loadClient<any>("client/screen-stack.tsx", [], { react, modules: { "react-native": { Platform: { OS: "web" }, View: "View" } } });
  mod.PlaceContext._currentValue = place;
  return mod;
};
/** A stacked screen on `stack`: whether its content is up, and the place that content lives in. */
function stackedFrame(stack: unknown) {
  const { react, mount } = createReact({ runEffects: true });
  const mod = screenStack({ ...react, useSyncExternalStore<T>(subscribe: (listener: () => void) => () => void, read: () => T): T {
    const [, draw] = react.useState(0);
    react.useEffect(() => subscribe(() => draw(n => n + 1)), []);
    return read();
  } });
  const view = mount(mod.stackedScreen(() => null, stack), {});
  const provider = () => findAll(view.tree(), el => el.type === mod.PlaceContext.Provider)[0];
  return { live: () => !!provider(), place: provider()!.props.value, close: () => view.unmount() };
}

type Call = { name: string; input: any; answer(value: unknown): void; fail(): void }; // Transport payload inspected below.
type Params = { hostId?: string; projectId?: string; workspaceId?: string | null; originAgentId?: string; request?: string; teamId?: string };

/** The app around the screen: opens screens over one store, records and transport. */
function createApp(localStorage = memoryStorage()) {
  let unsent = appWindow(localStorage);
  let records: TeamRecord[] = [];
  let recordsStatus = "ready";
  let presses = 0;
  const calls: Call[] = [];
  const invoke = (contract: { name: string }) => (input: unknown) => new Promise((resolve, reject) => {
    if (contract.name === "team.origin.preview") { resolve({ status: "ready", context: "Conversation" }); return; }
    calls.push({ name: contract.name, input: plain(input), answer: resolve, fail: () => reject(Error("disconnected")) });
  });
  const load = (expose: string, place?: unknown) => {
    const runtime = createReact({ runEffects: true });
    const mod = loadClient<Record<string, any>>("client/team/screen.tsx", [expose], {
      react: runtime.react, globals: {},
      modules: {
        "@getpaseo/plugin/client": {
          useTranslation: () => ({ t: (key: string) => key }), useProject: () => ({ displayName: "Fixture", rootPath: "/fixture" }),
          useRpc: invoke, useWorkspaces: () => [], useWorkspace: () => null,
          useSettings: () => ({ status: "ready", values: { last: { hostId: "host-1", plannerAi: ai } }, saving: false, save: async () => true }),
        },
        "../../shared/team/rpc": rpc, "../../shared/team/operations-rpc": operations, "../../shared/team/planning-rpc": planningRpc, "../../shared/team/planning": planning,
        "../../shared/team/model": { DEFAULT_TEAM_LIMITS, MAX_TEAM_ORIGIN_CONTEXT }, "../theme": { palette: () => ({}) },
        "./ai-selection": aiSelection, "./ai-select": { TeamAiSelect: "TeamAiSelect", useTeamProviderCatalog: () => ({ state: "ready", providers }) },
        "./form": form, "./status": status, "./management-logic": managementLogic, "./unsent": unsent,
        ...(place ? { "../screen-stack": screenStack(runtime.react, place) } : {}),
        "./use-team-records": { useTeamRecords: () => ({ records, status: recordsStatus, stream: "live", planning: "ready",
          applyRecord: (team: TeamRecord) => { records = [...records.filter(item => item.id !== team.id), team]; } }) },
      },
    });
    return { mod, mount: runtime.mount };
  };
  return {
    calls, localStorage, store: (): Store => unsent.unsentTeams,
    setRecords(next: TeamRecord[], next_status = "ready") { records = next; recordsStatus = next_status; },
    records: () => records,
    /** Only what is on the device is left. */
    reload() { unsent = appWindow(localStorage); },
    open(params: Params = {}, place?: unknown) {
      const scope = { hostId: "host-1", projectId: "project-1", workspaceId: null, teamId: null, request: `press-${++presses}`, ...params };
      const project = load("TeamProjectScreen", place);
      const outer = project.mount(project.mod.TeamProjectScreen, { scope, props: { params: {} }, p: {}, projectRef: {} });
      const editorProps = () => findAll(outer.tree(), el => typeName(el) === "TeamEditor")[0]?.props;
      const editor = load("TeamEditor", place);
      const inner = editor.mount(editor.mod.TeamEditor as (props: any) => any, editorProps());
      const el = (name: string, match: (props: Record<string, any>) => boolean = () => true) => findAll(inner.tree(), item => typeName(item) === name && match(item.props))[0]?.props;
      const action = (label: string) => el("Action", props => props.label === label);
      return {
        el, action, editorProps, renders: () => inner.renders(),
        goal: (): string => el("Field", props => props.label === "goal")!.value,
        type(value: string) { el("Field", props => props.label === "goal")!.onChange(value); },
        name(value: string) { if (!el("Field", props => props.label === "teamName")) el("Pressable", props => props.testID === "team-creation-advanced")!.onPress(); el("Field", props => props.label === "teamName")!.onChange(value); },
        notes: () => findAll(inner.tree(), item => typeName(item) === "Note").map(item => item.props.children),
        update: (more: object) => inner.update({ ...editorProps(), ...more }),
        startOver() { action("unsentStartOver")!.onPress(); inner.unmount(); return editorProps(); },
        close() { inner.unmount(); outer.unmount(); },
      };
    },
  };
}
const madeFrom = (call: Call): TeamRecord => createTeamDraft({ id: call.input.id, hostId: call.input.hostId, projectId: call.input.projectId, workspaceId: null,
  composition: call.input.composition, createdAt: "2026-12-26T00:00:00.000Z" });
const withPlanner = (team: TeamRecord): TeamRecord => ({ ...team, revision: team.revision + 1, workspaceId: "w",
  planner: { id: "p", agentId: "a", workspaceId: "w", ai, status: "running", createdAt: team.createdAt } });

test("text typed into create team is back when it is opened again in the same place, after a reload too", () => {
  const app = createApp();
  const first = app.open();
  assert.ok(!first.notes().includes("unsentRestored"));
  first.type("Build a search page");
  first.name("Searchers");
  first.el("TeamAiSelect")!.onChange(other);
  first.el("PlannerQuestionsSwitch")!.onChange(false);
  first.close();
  for (const again of [() => {}, app.reload]) {
    again();
    const next = app.open();
    assert.equal(next.goal(), "Build a search page");
    assert.deepEqual(plain(next.el("TeamAiSelect")!.value), other);
    assert.equal(next.el("PlannerQuestionsSwitch")!.value, false);
    assert.ok(next.notes().includes("unsentRestored"));
    next.el("Pressable", props => props.testID === "team-creation-advanced")!.onPress();
    assert.equal(next.el("Field", props => props.label === "teamName")!.value, "Searchers");
    next.close();
  }
});

test("unsent text stays with its host, project, tab and source session", () => {
  const app = createApp();
  const first = app.open();
  first.type("Only here");
  first.close();
  for (const params of [{ hostId: "host-2" }, { projectId: "project-2" }, { workspaceId: "workspace-1" }, { originAgentId: "agent-1" }]) {
    const elsewhere = app.open(params);
    assert.equal(elsewhere.goal(), "", JSON.stringify(params));
    elsewhere.close();
  }
  assert.equal(app.open().goal(), "Only here");
});

test("images and source conversation choices last between screens but never reach the device", async () => {
  const app = createApp();
  const first = app.open({ originAgentId: "agent-1" });
  await flush();
  first.type("With a picture");
  const image = { name: "a.png", mimeType: "image/png" as const, data: "aGVsbG8=" };
  first.el("GoalImagePicker")!.onUpdate((state: form.GoalImagesState) => form.addGoalImages(state, [image]));
  first.el("Pressable", props => props.testID === "team-origin-disclosure")!.onPress();
  first.el("SettingsSwitch")!.onValueChange(true);
  first.close();
  const second = app.open({ originAgentId: "agent-1" });
  await flush();
  assert.equal(second.el("GoalImagePicker")!.state.images[0].data, image.data);
  second.el("Pressable", props => props.testID === "team-origin-disclosure")!.onPress();
  assert.equal(second.el("SettingsSwitch")!.value, true);
  second.close();
  const written = [...app.localStorage.data.values()].join();
  assert.ok(written.includes("With a picture") && !written.includes(image.data) && !written.includes("Conversation"));
  app.reload();
  const third = app.open({ originAgentId: "agent-1" });
  assert.equal(third.goal(), "With a picture");
  assert.ok(third.notes().includes("unsentImagesLost"));
});

test("a draft that was made leaves an empty form; clearing does too", async () => {
  const app = createApp();
  const first = app.open();
  first.type("Send me");
  first.action("saveDraft")!.onPress();
  app.calls[0].answer({ status: "saved", team: madeFrom(app.calls[0]) });
  await flush();
  first.close();
  assert.equal(app.open().goal(), "");
  app.reload();
  assert.equal(app.open().goal(), "");

  const second = app.open();
  second.type("Clear me");
  second.close();
  const third = app.open();
  const before = third.editorProps().draftId;
  const after = third.startOver();
  assert.equal(after.unsent, null);
  assert.notEqual(after.draftId, before);
  assert.equal(app.open().goal(), "");
});

test("nothing is kept or announced when the user changed nothing, or took it all back", () => {
  const app = createApp();
  app.open().close();
  const first = app.open();
  first.type("x");
  first.type("");
  first.close();
  assert.equal(app.store().forDevice().length, 0);
  assert.ok(!app.open().notes().includes("unsentRestored"));
});

for (const [name, kept, takeBack] of [
  ["text", content("Take me back"), (screen: ReturnType<ReturnType<typeof createApp>["open"]>) => screen.type("")],
  ["planner AI", content("", { plannerAi: other }), (screen: ReturnType<ReturnType<typeof createApp>["open"]>) => screen.el("TeamAiSelect")!.onChange(ai)],
] as const) {
  test(`${name} taken back by hand stays away when its covered screen is shown again`, () => {
    const app = createApp();
    app.store().keep(null, unsentKey({ hostId: "host-1", projectId: "project-1", workspaceId: null }), kept);
    const stack = screenStack(createReact().react).createScreenStack();
    const frame = stackedFrame(stack);
    const before = app.open({}, frame.place);
    assert.ok(before.notes().includes("unsentRestored"));
    const held = stackedFrame(stack);
    assert.equal(frame.live(), true, "unsent work keeps a covered screen up");
    held.close();
    takeBack(before);
    const cover = stackedFrame(stack);
    assert.equal(frame.live(), false, "nothing is left to hold it");
    before.close();
    cover.close();
    assert.equal(frame.live(), true);
    const after = app.open({}, frame.place);
    assert.equal(after.goal(), "");
    assert.deepEqual(plain(after.el("TeamAiSelect")!.value), ai);
    assert.ok(!after.notes().includes("unsentRestored"));
  });
}

for (const way of ["sent", "cleared"] as const) {
  test(`an older screen with the same text does not bring it back once it was ${way}; a real edit there is kept`, async () => {
    const app = createApp();
    const a = app.open();
    a.type("Shared text");
    const b = app.open();
    assert.equal(b.goal(), "Shared text");
    if (way === "sent") {
      b.action("saveDraft")!.onPress();
      app.calls[0].answer({ status: "saved", team: madeFrom(app.calls[0]) });
      await flush();
    } else b.startOver();
    a.update({ disabled: true });
    a.update({ disabled: false });
    assert.equal(app.store().find(unsentKey({ hostId: "host-1", projectId: "project-1", workspaceId: null })), null);
    a.type("Shared text, edited later");
    a.close();
    assert.equal(app.open().goal(), "Shared text, edited later");
  });
}

test("a proposal goes on when its screen is gone before the draft is made, once, and touches no newer text", async () => {
  const app = createApp();
  const first = app.open();
  first.type("Propose me");
  const { onPress } = first.action("startPlanner")!;
  onPress(); onPress();
  first.close();
  const drawn = first.renders();
  // Opened again while the create is on its way: not the text that is being sent.
  const second = app.open();
  assert.equal(second.goal(), "");
  second.type("The next team");
  const made = madeFrom(app.calls[0]);
  app.calls[0].answer({ status: "saved", team: made });
  await flush();
  assert.deepEqual(app.calls.map(call => call.name), ["team.create", "team.planner.start"]);
  assert.deepEqual(app.calls[1].input, { hostId: "host-1", id: made.id, expectedRevision: made.revision });
  app.calls[1].answer({ status: "saved", team: withPlanner(made) });
  await flush();
  assert.equal(app.calls.length, 2);
  assert.equal(first.renders(), drawn, "the closed screen is left alone");
  second.close();
  assert.equal(app.open().goal(), "The next team");
});

test("a draft whose planner already runs, or that is another one, is not started", async () => {
  for (const change of [withPlanner, (team: TeamRecord) => ({ ...team, status: "active" }), (team: TeamRecord) => ({ ...team, hostId: "host-2" }), (team: TeamRecord) => ({ ...team, id: "someone-else" }),
    (team: TeamRecord) => ({ ...team, composition: { ...team.composition, goal: "Changed" } })]) {
    const app = createApp();
    const first = app.open();
    first.type("Propose me");
    first.action("startPlanner")!.onPress();
    first.close();
    app.calls[0].answer({ status: "conflict", team: change(madeFrom(app.calls[0])) });
    await flush();
    assert.deepEqual(app.calls.map(call => call.name), ["team.create"]);
  }
});

test("a create that failed after leaving gives the text back with the error, and its retry keeps the reserved ID", async () => {
  const app = createApp();
  const first = app.open();
  first.type("Keep me");
  first.action("startPlanner")!.onPress();
  first.close();
  app.calls[0].fail();
  await flush();
  const second = app.open();
  assert.equal(second.goal(), "Keep me");
  assert.ok(second.notes().includes("operationFailed"));
  second.action("startPlanner")!.onPress();
  assert.equal(app.calls[1].input.id, app.calls[0].input.id);
});

test("a planner start that failed after leaving leaves the draft, which says so and can be started", async () => {
  const app = createApp();
  const first = app.open();
  first.type("Keep the draft");
  first.action("startPlanner")!.onPress();
  first.close();
  const made = madeFrom(app.calls[0]);
  app.calls[0].answer({ status: "saved", team: made });
  await flush();
  app.calls[1].fail();
  await flush();
  assert.equal(app.open().goal(), "", "the draft exists: its text is not offered as a new team");
  app.setRecords([made]);
  const again = app.open({ teamId: made.id, request: undefined });
  assert.ok(again.notes().includes("operationFailed"));
  again.action("startPlanner")!.onPress();
  assert.equal(app.calls[2].name, "team.planner.start");
});

test("after a lost answer the team list decides: a made draft is not offered again, later text is, under a new ID", async () => {
  const app = createApp();
  const first = app.open();
  first.type("Maybe made");
  first.action("saveDraft")!.onPress();
  first.close();
  app.reload();
  // The list is still loading: no form yet.
  app.setRecords([], "loading");
  assert.throws(() => app.open());
  app.setRecords([]);
  const missing = app.open();
  assert.equal(missing.goal(), "Maybe made");
  assert.equal(missing.editorProps().draftId, app.calls[0].input.id);
  missing.close();
  app.setRecords([madeFrom(app.calls[0])]);
  const edited = app.open();
  assert.equal(edited.goal(), "");
  edited.close();

  const second = app.open();
  second.type("Sent");
  second.action("saveDraft")!.onPress();
  app.calls[1].fail();
  await flush();
  second.type("Sent, then changed");
  second.close();
  app.setRecords([madeFrom(app.calls[1])]);
  const third = app.open();
  assert.equal(third.goal(), "Sent, then changed");
  assert.notEqual(third.editorProps().draftId, app.calls[1].input.id);
});

test("a kept planner AI that is gone is shown as unavailable and blocks the request", () => {
  const app = createApp();
  app.store().keep(null, unsentKey({ hostId: "host-1", projectId: "project-1", workspaceId: null }), content("Old AI", { plannerAi: gone }));
  const screen = app.open();
  assert.deepEqual(plain(screen.el("TeamAiSelect")!.value), gone);
  assert.ok(screen.notes().includes("plannerRequired"));
  assert.equal(screen.action("startPlanner")!.disabled, true);
});

test("typing draws the editor once per change", () => {
  const app = createApp();
  const screen = app.open();
  const before = screen.renders();
  screen.type("a"); screen.type("ab"); screen.type("ab ");
  assert.equal(screen.renders() - before, 3);
});

test("windows share the storage without overwriting each other; damaged or full storage does no harm", () => {
  const storage = memoryStorage();
  const one = appWindow(storage).unsentTeams, two = appWindow(storage).unsentTeams;
  const mine = one.keep(null, "k1", content("one"));
  two.keep(null, "k2", content("two"));
  one.keep(mine, "k1", content("one more"));
  assert.equal(appWindow(storage).unsentTeams.find("k2")?.goal, "two");
  assert.equal(two.find("k1")?.goal, "one more");
  two.remove(mine);
  assert.equal(one.find("k1"), null);

  const [key] = [...storage.data.keys()];
  for (const bad of ["{", "null", '{"a":1}', '[1,null,{"id":"x"}]']) {
    storage.data.set(key, bad);
    assert.equal(appWindow(storage).unsentTeams.find("k1"), null, bad);
  }
  const full = appWindow({ getItem: () => null, setItem() { throw Error("quota"); } }).unsentTeams;
  full.keep(null, "k", content("in memory"));
  assert.equal(full.find("k")?.goal, "in memory");
  const blocked = appWindow({ getItem() { throw Error("blocked"); }, setItem() { throw Error("blocked"); } }).unsentTeams;
  blocked.keep(null, "k", content("in memory"));
  assert.equal(blocked.find("k")?.goal, "in memory");
});

test("old and surplus entries are dropped", () => withStorage(undefined, () => {
  let now = 1000;
  const store = createUnsentTeams(() => now);
  for (let i = 0; i <= MAX_UNSENT; i++) store.keep(null, `k${i}`, content(`goal ${i}`));
  assert.equal(store.find("k0"), null);
  assert.equal(store.forDevice().length, MAX_UNSENT);
  const saved = store.forDevice();
  now += UNSENT_MAX_AGE_MS + 1000;
  const later = createUnsentTeams(() => now);
  later.readDevice(saved);
  assert.equal(later.forDevice().length, 0);
}));

test("on a phone, a copy read late neither replaces newer text nor is lost, and removed text stays away", () => withStorage(undefined, () => {
  let now = 1000;
  const before = createUnsentTeams(() => now);
  const old = before.keep(null, "k", content("older"));
  const copy = before.forDevice();
  now = 2000;
  const store = createUnsentTeams(() => now);
  assert.equal(store.ready(), false);
  const fresh = store.keep(null, "k", content("typed first"));
  store.readDevice(copy);
  assert.equal(store.ready(), true);
  assert.equal(store.find("k")?.goal, "typed first");
  store.remove(fresh);
  assert.equal(store.find("k")?.id, old);
  store.remove(old);
  store.readDevice(copy);
  assert.equal(store.find("k"), null);
}));

test("the phone's saver reads first, saves after a pause and on leaving, and never loses a save that could not run", async () => {
  const store = withStorage(undefined, () => createUnsentTeams());
  let settings: Record<string, unknown> = { status: "loading" };
  const saves: { goals: string[]; revision: string; done(ok: boolean): void }[] = [];
  const timers = new Map<number, () => void>();
  let ids = 0, ready = 0;
  const ready_ = (revision: string, saving = false) => ({ status: "ready", saving, revision, values: { entries: [] },
    save: (values: { entries: { goal: string }[] }, at: string) => new Promise(resolve => { saves.push({ goals: values.entries.map(item => item.goal), revision: at, done: resolve }); }) });
  const open = () => {
    const runtime = createReact({ runEffects: true });
    const mod = loadClient<{ UnsentTeamsOnDevice(props: unknown): unknown }>("client/team/unsent-device.tsx", [], {
      react: runtime.react, globals: { setTimeout: (run: () => void) => { timers.set(++ids, run); return ids; }, clearTimeout: (id: number) => timers.delete(id) },
      modules: { "@getpaseo/plugin/client": { useSettings: () => settings }, "./settings": {}, "./unsent": { unsentTeams: store } },
    });
    const view = runtime.mount(mod.UnsentTeamsOnDevice, { onReady: () => ready++ });
    return { draw: () => view.update({ onReady: () => ready++ }), close: () => view.unmount() };
  };
  const pause = () => { const due = [...timers.values()]; timers.clear(); for (const run of due) run(); };
  const first = open();
  assert.equal(ready, 0);
  settings = ready_("r0");
  first.draw();
  assert.ok(ready > 0);
  assert.equal(saves.length, 0, "reading alone writes nothing");

  const id = store.keep(null, "k", content("a"));
  store.keep(id, "k", content("ab"));
  assert.equal(saves.length, 0);
  pause();
  assert.deepEqual(saves.map(save => save.goals), [["ab"]], "one save for a burst of typing");
  // Typed and left while that save runs: a second one would be refused, so it waits in memory.
  settings = ready_("r0", true);
  first.draw();
  store.keep(id, "k", content("abc"));
  first.close();
  assert.equal(saves.length, 1);
  saves[0].done(true);
  await flush();
  settings = ready_("r1");
  const second = open();
  assert.deepEqual([saves[1].goals, saves[1].revision], [["abc"], "r1"]);
  // A refused save is not repeated until something changes.
  saves[1].done(false);
  await flush();
  second.draw();
  assert.equal(saves.length, 2);
  store.keep(id, "k", content("abcd"));
  second.close();
  assert.deepEqual(saves[2].goals, ["abcd"], "saved on leaving, without waiting for the pause");
});
