// Paseo makes a session's "backgroundWork" object anew with every update of that session, so a row
// that picks the object itself is drawn again by updates that change nothing it shows. While an AI
// works those come many times a second. The rows pick what they show of it instead. This runs on the
// SDK's own useAgent, because when it asks a row again is what the second half depends on.
import assert from "node:assert/strict";
import { test } from "node:test";
import * as rowsLogic from "../client/subagent-rows-logic.ts";
import { createReact, findAll, loadClient, stubModule, typeName } from "./helpers/client-sandbox.ts";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

/** The test React with memoised useMemo and a subscribed useSyncExternalStore, as the SDK's hooks need. */
function sdkReact() {
  const { react, mount } = createReact({ runEffects: true });
  const useMemo = <T,>(make: () => T, deps?: readonly unknown[]): T => {
    const slot = react.useRef<{ deps?: readonly unknown[]; value: T } | null>(null);
    const kept = slot.current;
    if (!kept || !deps || !kept.deps || deps.length !== kept.deps.length || deps.some((dep, i) => !Object.is(dep, kept.deps![i]))) slot.current = { deps, value: make() };
    return slot.current!.value;
  };
  const useSyncExternalStore = <T,>(subscribe: (listener: () => void) => () => void, read: () => T): T => {
    const [, redraw] = react.useState(0);
    const value = read(), latest = react.useRef({ read, value });
    latest.current = { read, value };
    react.useEffect(() => subscribe(() => { if (!Object.is(latest.current.read(), latest.current.value)) redraw(count => count + 1); }), [subscribe]);
    return value;
  };
  return { react: { ...react, useMemo, useCallback: <T,>(fn: T, deps?: readonly unknown[]) => useMemo(() => fn, deps), useSyncExternalStore, useDebugValue() {} }, mount };
}

const ref = { kind: "agent", hostId: "h", id: "a", key: "h:a" };
const workspace = { kind: "workspace", hostId: "h", id: "w", key: "h:w" };
const session = { ref, id: "a", hostId: "h", workspace, parentAgent: null, title: "Session", provider: "fixture", status: "idle", background: false, requiresAttention: false, attentionReason: null, labels: {}, metadata: {} };

/** One row over the SDK's hooks. `update` is an update of the session; `render` a draw from above. */
function row(name: "Pane" | "ChatRow" | "AgentRow", props: Any, setup: Any = {}) {
  const { react, mount } = sdkReact();
  const sdk = "node_modules/@getpaseo/plugin/dist/client/";
  const { PluginClientStateContext, ...hooks } = loadClient(sdk + "client-state.js", ["PluginClientStateContext"], { react, modules: {
    "use-sync-external-store/shim/with-selector": loadClient("node_modules/use-sync-external-store/cjs/use-sync-external-store-shim/with-selector.production.js", [], { react, modules: { "use-sync-external-store/shim": react } }),
    "./query.js": loadClient(sdk + "query.js"), "./shallow.js": loadClient(sdk + "shallow.js"),
  } }) as Any;
  let agent: Any = { ...session, backgroundWork: { count: 0 } };
  const listeners = new Set<() => void>(), none: Any[] = [];
  let snapshot: Any = { agents: [agent], workspaces: none, projects: none };
  PluginClientStateContext._currentValue = { subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); }, getSnapshot: () => snapshot,
    getAgent: (wanted: Any) => wanted?.key === ref.key ? agent : null, getWorkspace: () => null, getProject: () => null, getTerminal: () => null };
  const client = stubModule({ ...hooks, useTranslation: () => ({ t: (key: string) => key }), useHosts: () => none });
  const reactNative = { ...Object.fromEntries(["View", "Text", "Pressable"].map(tag => [tag, tag])), Platform: { OS: "web" }, PanResponder: { create: () => ({ panHandlers: {} }) } };
  const logic = { ...rowsLogic }, look = stubModule({ ROW: { minHeight: 28, paddingVertical: 4, gap: 0 }, TITLE_LINE: 20, palette: () => ({}), slotX: () => 0, connectorX: () => 0, worktreeBadge: () => null });
  const marks = loadClient("client/marks.tsx", [], { react, modules: { "react-native": reactNative, "@getpaseo/plugin/client": client, "./look": look, "./subagent-rows-logic": logic } });
  const [file, at] = name === "Pane" ? ["client/panes/pane.tsx", "../"] : [name === "ChatRow" ? "client/chat.tsx" : "client/nested-sidebar.tsx", "./"];
  const loaded = loadClient(file, [name], { react, modules: { "react-native": reactNative, "@getpaseo/plugin/client": client, [at + "marks"]: marks, [at + "look"]: look, [at + "subagent-rows-logic"]: logic,
    "@getpaseo/plugin/client/ui": stubModule({ Icon: "Icon" }), "../shared/team/archive-rpc": stubModule({ hasTeamOwnershipHint: () => false }),
    [at + "archive"]: stubModule({ useArchive: () => ({}), NO_EMPTIED: { refs: [], worktrees: 0 } }), [at + "delete"]: stubModule({ useDelete: () => ({}) }), [at + "delete-logic"]: stubModule({ canDeleteSession: (scope: Any) => !scope.running }),
    ...setup } }) as Any;
  const mounted = mount(loaded[name], props) as Any;
  // A sidebar row's content is a function of whether the pointer is over it.
  const tree = () => findAll([mounted.tree(), ...findAll(mounted.tree(), el => typeof el.props.children === "function").map(el => (el.props.children as Any)(false))], () => true);
  return {
    renders: () => mounted.renders() as number,
    update(change: Any) {
      agent = { ...agent, backgroundWork: { ...agent.backgroundWork }, ...change };
      snapshot = { ...snapshot, agents: [agent] };
      for (const listener of [...listeners]) listener();
    },
    render: (next: Any) => mounted.update({ ...props, ...next }),
    /** The state shown, and the number of background tasks where the row has a mark for them. */
    shown() {
      const mark = tree().find(el => ["SessionMarks", "StatusMark"].includes(typeName(el)))!;
      return mark.props.background === undefined ? mark.props.bucket : `${mark.props.bucket} ${mark.props.background}`;
    },
    menu: () => tree().find(el => typeName(el) === "SessionMenu")!.props,
  };
}

const view = { active: {}, layout: {}, navigation: { openProject() {}, openAgent() {} } };
const pane = () => row("Pane", { agent: ref, width: 400, gap: 8, p: {}, link: { size: 1, index: 0, parent: null }, otherHost: null, onClose() {}, onOpen() {} },
  { "./pane-state": stubModule({ paneGone: () => null, paneTitle: ({ title }: Any) => title }) });
const chatRow = () => row("ChatRow", { reference: ref, activeBelow: () => false, subagents: null, folded: false, onToggle() {}, view, p: {} });
/** What a row reads of the sidebar; anything not named answers nothing. */
const sidebar = (values: Any) => new Proxy(values, { get: (target, key) => key in target ? target[key] : Object.assign(() => undefined, { get: () => undefined, has: () => false }) });
const context = (pending: boolean) => sidebar({ p: {}, view, agentRefs: new Map([[ref.key, ref]]), subagents: () => null, teams: { byAgent: () => undefined }, hasPendingPermission: () => pending, guard: (fn: Any) => fn });
const agentRow = () => {
  const node = { kind: "agent", key: ref.key, agentKey: ref.key, children: [] };
  return row("AgentRow", { node, foldNode: node, mergedLeader: false, inRoleGroup: false, depth: 0, open: true, away: null, lane: null, ctx: context(false), fixed: false },
    { "./below-summary": stubModule({ belowSummary: () => null }), "./team/sidebar-logic": stubModule({ showTeamCheckout: () => false }),
      // What runs below the row: nothing, wherever the sidebar reads it from.
      "./session-facts": stubModule({ useFactsStore: () => ({ read: () => null }), useSessionFacts: (ask: Any) => ask(null), anyActive: () => false, runningAmong: () => 0, urgentAmong: () => "done", workspacesAmong: () => ({ refs: [], worktrees: 0 }) }) });
};

for (const [name, make] of Object.entries({ "a pane": pane, "a chat row": chatRow, "a sidebar row": agentRow })) {
  test(`${name} is not drawn again by updates that change nothing it shows`, () => {
    const it = make();
    const before = it.renders();
    for (let i = 0; i < 5; i++) it.update({ updatedAt: String(i) });
    it.update({ backgroundWork: { count: 0 } });
    assert.equal(it.renders(), before);
    it.update({ backgroundWork: { count: 2 } });
    const counted = it.renders();
    assert.ok(counted > before, "a new count is drawn");
    it.update({ backgroundWork: { count: 2 } });
    assert.equal(it.renders(), counted, "the same count in a new object is not");
  });
}

test("each part of a session's state shows as soon as it alone changes", () => {
  const it = { pane: pane(), chat: chatRow(), row: agentRow() };
  const shown = () => Object.values(it).map(row => row.shown());
  const update = (change: Any) => { for (const row of Object.values(it)) row.update(change); };
  assert.deepEqual(shown(), ["done", "done 0", "done 0"]);
  update({ backgroundWork: { count: 1 } });
  assert.deepEqual(shown(), ["waiting", "waiting 1", "waiting 1"]);
  update({ backgroundWork: { count: 3 } });
  assert.deepEqual(shown(), ["waiting", "waiting 3", "waiting 3"], "the count alone");
  update({ status: "running" });
  assert.deepEqual(shown(), ["running", "running 3", "running 3"], "the turn alone");
  assert.equal(it.row.menu().onDelete, undefined, "nor can it be deleted during a turn");
  update({ status: "idle" });
  assert.deepEqual(shown(), ["waiting", "waiting 3", "waiting 3"]);
  update({ requiresAttention: true, attentionReason: "permission" });
  assert.deepEqual(shown(), ["needs_input", "needs_input 3", "needs_input 3"], "a permission request alone");
});

test("a permission request from outside the session's data shows without an update of the session", () => {
  const inPane = pane(), inSidebar = agentRow();
  inPane.render({ waitingPermission: true });
  inSidebar.render({ ctx: context(true) });
  assert.deepEqual([inPane.shown(), inSidebar.shown()], ["needs_input", "needs_input 0"]);
  inPane.render({ waitingPermission: false });
  inSidebar.render({ ctx: context(false) });
  assert.deepEqual([inPane.shown(), inSidebar.shown()], ["done", "done 0"], "and goes when it is answered");
});
