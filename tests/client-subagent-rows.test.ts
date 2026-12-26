import { test } from "node:test";
import * as sidebarVisibility from "../client/sidebar-visibility.ts";
import assert from "node:assert/strict";
import {
  applySubagentEvent,
  countSubagentsUnder,
  descendantAgents,
  hasRunningSubagents,
  hasSubagentRows,
  moreRunning,
  nodeAgentKey,
  subagentGuideColumns,
  SUBAGENT_TEXT_MAX,
  subagentRowShown,
  subagentRowText,
  subagentsRunningUnder,
  soloActivityByParent,
  soloShown,
  soloRunning,
  soloActivityGroups,
  subagentLookup,
  summaryForAgent,
  type SubagentMap,
} from "../client/subagent-rows-logic.ts";
import { createReact, findAll, loadClient, stubModule, typeName, popupStub } from "./helpers/client-sandbox.ts";
import { chatSettings, DEFAULT_CHAT_LIMIT, MAX_CHAT_LIMIT } from "../shared/chat/settings.ts";
import type { SubagentSummary } from "../shared/subagents/rpc.ts";
import type { TreeNode } from "../shared/tree.ts";
import { sidebarText } from "../client/sidebar-strings.ts";

const summary = (parentId: string, over: Partial<SubagentSummary> = {}): SubagentSummary => ({
  parentId,
  running: [],
  runningTotal: 0,
  failed: [],
  done: null,
  ...over,
});

test("a subagent row is tagged as a one-off subagent and opens the parent's regular chat, never panes", () => {
  const parent = { kind: "agent", id: "parent", key: "host:parent", hostId: "host" };
  const panes: unknown[] = [];
  let chatOpens = 0;
  const { SubagentRows } = loadClient("client/subagent-rows.tsx", [], {
    modules: {
      "@getpaseo/plugin/client": {
        useAgent: () => "Parent",
        useTranslation: () => ({
          t: (key: keyof typeof sidebarText.resources.en, args: Record<string, string> = {}) =>
            sidebarText.resources.en[key].replace(/\{\{(\w+)\}\}/g, (_match, name: string) => args[name]),
        }),
      },
      "./subagent-rows-logic": { moreRunning, soloShown, subagentRowShown, subagentRowText },
      "./panes/drop-bus": { openInPanes: (payload: unknown) => panes.push(payload) },
    },
  });
  const props = {
    parent, onOpenParent: () => chatOpens++,
    summary: summary(parent.id, { running: [{ id: "call-1", label: "general-purpose · Review", type: "general-purpose", status: "running" }], runningTotal: 3 }),
    placement: { indent: 0, guides: [], laneColor: null }, p: {},
  };
  const [line, more] = findAll(SubagentRows(props), (el) => typeName(el) === "SubagentLine").map((el) => el.props);
  assert.equal(line.tag, "Subagent");
  assert.equal(line.text, "Review", "the generic type gives way to the tag");
  assert.equal(line.label, "Subagent, one-off, takes no messages: general-purpose · Review. Open Parent");
  line.onPress();
  more.onPress();
  assert.equal(chatOpens, 2);
  assert.equal(panes.length, 0);
});

test("a row drops only a generic type in front of its text", () => {
  assert.equal(subagentRowShown({ label: "general-purpose · find the parser", type: "general-purpose" }), "find the parser");
  assert.equal(subagentRowShown({ label: "Explore · find the parser", type: "Explore" }), "Explore · find the parser");
  assert.equal(subagentRowShown({ label: "general-purpose", type: "general-purpose" }), "general-purpose", "never empty");
  assert.equal(subagentRowShown({ label: "Count f1", type: "Count f1" }), "Count f1");
  assert.equal(subagentRowShown({ label: "just a label" }), "just a label");
});

const running = (id: string, label = id, type?: string) => ({ id, label, type, status: "running" as const });
const failed = (id: string, label = id) => ({ id, label, status: "failed" as const });

const agent = (key: string, children: TreeNode[] = []): TreeNode => ({ kind: "agent", key, ownsWorkspace: true, children });
const workspace = (key: string, agentKey: string | null, children: TreeNode[] = []): TreeNode => ({ kind: "workspace", key, agentKey, children });

test("a snapshot replaces the map; an update sets or drops one parent", () => {
  let map: SubagentMap = new Map([["old", summary("old")]]);
  map = applySubagentEvent(map, { type: "snapshot", summaries: [summary("a"), summary("b", { runningTotal: 1, running: [running("t1")] })] });
  assert.deepEqual([...map.keys()], ["a", "b"]);

  const before = map;
  map = applySubagentEvent(map, { type: "update", parentId: "c", summary: summary("c", { done: { completed: 2, failed: 0, lastAt: "x" } }) });
  assert.notEqual(map, before, "a new map, so React sees the change");
  assert.equal(before.has("c"), false, "the previous map is left as it was");
  assert.equal(map.get("c")?.done?.completed, 2);

  map = applySubagentEvent(map, { type: "update", parentId: "a", summary: null });
  assert.deepEqual([...map.keys()], ["b", "c"]);

  const same = applySubagentEvent(map, { type: "update", parentId: "nobody", summary: null });
  assert.equal(same, map, "dropping an unknown parent changes nothing");

  assert.equal(applySubagentEvent(map, { type: "snapshot", summaries: [] }).size, 0);
});

test("a row's summary is looked up by agent id, on the plugin's own host only", () => {
  const map: SubagentMap = new Map([["agent-1", summary("agent-1", { runningTotal: 1, running: [running("t")] })]]);
  assert.equal(summaryForAgent(map, { id: "agent-1", hostId: "h1" }, "h1")?.parentId, "agent-1");
  assert.equal(summaryForAgent(map, { id: "agent-1", hostId: "h2" }, "h1"), null, "same id on another host");
  assert.equal(summaryForAgent(map, { id: "agent-1", hostId: "h1" }, null), null, "own host unknown yet");
  assert.equal(summaryForAgent(map, undefined, "h1"), null);
  assert.equal(summaryForAgent(map, { id: "agent-2", hostId: "h1" }, "h1"), null);
});

test("running and more-running counts", () => {
  const six = Array.from({ length: 6 }, (_, i) => running(`t${i}`));
  const busy = summary("p", { running: six, runningTotal: 9 });
  assert.equal(hasRunningSubagents(busy), true);
  assert.equal(moreRunning(busy), 3);
  assert.equal(moreRunning(summary("p", { running: six, runningTotal: 6 })), 0);
  assert.equal(moreRunning(summary("p", { running: six, runningTotal: 2 })), 0, "never negative");

  assert.equal(hasRunningSubagents(null), false);
  assert.equal(hasRunningSubagents(summary("p", { failed: [failed("f")] })), false);
  // runningTotal alone counts (every running one past the drawn rows).
  assert.equal(hasRunningSubagents(summary("p", { runningTotal: 1 })), true);
});

test("whether a summary draws anything", () => {
  assert.equal(hasSubagentRows(null), false);
  assert.equal(hasSubagentRows(summary("p")), false);
  assert.equal(hasSubagentRows(summary("p", { done: { completed: 0, failed: 0, lastAt: "x" } })), false);
  assert.equal(hasSubagentRows(summary("p", { running: [running("t")], runningTotal: 1 })), true);
  assert.equal(hasSubagentRows(summary("p", { failed: [failed("f")] })), false);
  assert.equal(hasSubagentRows(summary("p", { runningTotal: 2 })), true, "only a more-running line");
  assert.equal(hasSubagentRows(summary("p", { done: { completed: 1, failed: 0, lastAt: "x" } })), false);
});

test("row text: the server's label as is, never prefixed again, never over 120 (R2-S4)", () => {
  // The server joins "type · description" itself; the client adds nothing.
  assert.equal(subagentRowText({ label: "Explore · tree.ts users", type: "Explore" }), "Explore · tree.ts users");
  assert.equal(subagentRowText({ label: "Count f1", type: "Count f1" }), "Count f1");
  assert.equal(subagentRowText({ label: "just a label" }), "just a label");
  // A 120-char title clipped by the server: the label no longer starts with "type · ", and the type
  // must still not be put in front of it.
  const title = "T".repeat(120);
  const clipped = `${title.slice(0, 119)}…`;
  assert.equal(subagentRowText({ label: clipped, type: title }), clipped);
  assert.ok(subagentRowText({ label: clipped, type: title }).length <= SUBAGENT_TEXT_MAX);
  // Defensive: an over-long label is clipped here too.
  const long = subagentRowText({ label: "x".repeat(300), type: "Explore" });
  assert.equal(long.length, SUBAGENT_TEXT_MAX);
  assert.ok(long.endsWith("…"));
  // The type only stands in for an empty label.
  assert.equal(subagentRowText({ label: "  ", type: "Explore" }), "Explore");
  assert.equal(subagentRowText({ label: "x", type: "  " }), "x");
});

test("the agent a row stands for, and the agents under it", () => {
  assert.equal(nodeAgentKey(agent("a")), "a");
  assert.equal(nodeAgentKey(workspace("w", "a")), "a");
  assert.equal(nodeAgentKey(workspace("w", null)), null);
  const tree = workspace("w", "root", [agent("c1", [workspace("w2", "c2", [agent("c3")])]), workspace("w3", null, [agent("c4")])]);
  assert.deepEqual([...descendantAgents(tree)].sort(), ["c1", "c2", "c3", "c4"]);
  assert.deepEqual([...descendantAgents(agent("lone"))], []);
});

test("folded parent counts only running subagents, including nested and overflow ones", () => {
  const tree = workspace("w", "root", [agent("child"), workspace("empty", null)]);
  const summaries = new Map([
    ["root", summary("root", { runningTotal: 3, running: [running("a"), running("b"), running("c")] })],
    ["child", summary("child", { runningTotal: 8, running: [running("d")], failed: [failed("e")], done: { completed: 2, failed: 1, lastAt: "x" } })],
    ["unrelated", summary("unrelated", { runningTotal: 99 })],
  ]);
  const get = (key: string) => summaries.get(key) ?? null;
  assert.equal(countSubagentsUnder(workspace("w", "root"), get), 3);
  assert.equal(countSubagentsUnder(agent("root"), get), 3);
  assert.equal(countSubagentsUnder(tree, get), 11);
  summaries.set("root", summary("root", { done: { completed: 3, failed: 0, lastAt: "x" } }));
  assert.equal(countSubagentsUnder(workspace("w", "root"), get), 0);
  assert.equal(countSubagentsUnder(tree, get), 8);
  assert.equal(countSubagentsUnder(workspace("empty", null), get), 0);
});

test("a folded row shows running when it hides running subagents, its own or below", () => {
  const tree = agent("lead", [workspace("w", "child", [agent("grandchild")])]);
  const runningIn = (...keys: string[]) => (key: string) => keys.includes(key);

  // Open rows hide nothing: their subagent rows and child rows speak for themselves.
  assert.equal(subagentsRunningUnder(tree, false, runningIn("lead", "grandchild")), false);

  assert.equal(subagentsRunningUnder(tree, true, runningIn("lead")), true, "its own rows fold away with it");
  assert.equal(subagentsRunningUnder(tree, true, runningIn("child")), true);
  assert.equal(subagentsRunningUnder(tree, true, runningIn("grandchild")), true, "an ancestor folds a deeper agent");
  assert.equal(subagentsRunningUnder(tree, true, runningIn()), false);
  assert.equal(subagentsRunningUnder(tree, true, runningIn("elsewhere")), false);

  // A workspace row standing for one agent folds that agent's subagents.
  assert.equal(subagentsRunningUnder(workspace("w", "solo"), true, runningIn("solo")), true);
  assert.equal(subagentsRunningUnder(workspace("w", null), true, runningIn("solo")), false);
});

test("tree lines through subagent lines: continuing ancestors, then the parent's own when children follow", () => {
  assert.deepEqual(subagentGuideColumns([true, false, true], false), [0, 2]);
  assert.deepEqual(subagentGuideColumns([true, false, true], true), [0, 2, 3]);
  assert.deepEqual(subagentGuideColumns([], true), [0]);
  assert.deepEqual(subagentGuideColumns([], false), []);
});

// ── General section, folded (R2-S5) ──

function loadGeneral(options: { indicators: string[]; collapsed: boolean; running: boolean; work?: boolean }) {
  const { react, mount } = createReact();
  const URGENT = ["needs_input", "failed", "running", "waiting", "attention"];
  const chats = [{ hostId: "h", id: "c1", key: "h:c1" }];
  const workspaces = options.indicators.map((indicator, i) => ({
    key: `w${i}`, projectRootPath: "/chat", background: false, archivingAt: null, indicator,
  }));
  const { ChatSection } = loadClient("client/chat.tsx", [], {
    react,
    modules: {
      "./popup-menu": popupStub(react as never),
      "@getpaseo/plugin/client": {
        useAgents: (query: { groupBy?: unknown }) => (query.groupBy ? [] : chats),
        useHosts: () => [{ serverId: "h", label: "h" }],
        useProjects: () => [],
        useRpc: () => undefined,
        useSettings: () => ({ status: "ready", values: chatSettings.schema.parse({}), revision: "r", save: async () => true }),
        useTranslation: () => ({ t: (key: string) => key }),
        useWorkspaces: (query: { where?: (w: unknown) => boolean }) => workspaces.filter((w) => query.where?.(w) ?? true),
      },
      "@getpaseo/plugin/client/ui": { Icon: "Icon", Modal: Object.assign(() => null, { Content: "ModalContent" }), useToast: () => ({}) },
      "../shared/chat/settings": { chatSettings, DEFAULT_CHAT_LIMIT, MAX_CHAT_LIMIT },
      "../shared/chat/folder": { isChatFolder: () => true, isGeneralWorkspace: () => true, CHAT_DIR_NAME: ".paseo-chat" },
      "./sidebar-directory": { useSidebarDirectory: () => ({ hasAgent: () => true, hasWorkspace: () => true }) },
      "./collapsed-store": { useCollapsed: () => [new Set(options.collapsed ? ["atrium:general"] : []), () => undefined] },
      "./look": { ROW: { minHeight: 36, paddingVertical: 8 } },
      "./marks": stubModule({
        URGENT,
        mostUrgent: (...buckets: unknown[]) => URGENT.find((level) => buckets.includes(level)) ?? "done",
        workspaceBucket: (indicator: string) => indicator,
      }),
      "./subagent-rows-logic": stubModule({
        hasRunningSubagents: (s: { runningTotal: number } | null) => !!s && s.runningTotal > 0,
        hasSubagentRows: () => false,
        soloRunning,
      }),
    },
  });
  const summary = options.running ? { parentId: "c1", running: [], runningTotal: 1, failed: [], done: null } : null;
  const solo = options.work ? new Map([["h:c1", [{ kind: "soloBackground", count: 2 }]]]) : undefined;
  const props = { view: { layout: { compact: false } }, p: {}, chatDir: "/chat", launcher: {}, subagents: () => summary, solo };
  const header = mount(ChatSection, props).tree();
  return findAll(header, (el) => typeName(el) === "StatusMark").map((el) => el.props.bucket);
}

test("a folded General header shows its chats' most urgent state, subagents included", () => {
  assert.deepEqual(loadGeneral({ indicators: ["done", "running"], collapsed: true, running: false }), ["running"]);
  assert.deepEqual(loadGeneral({ indicators: ["running", "failed"], collapsed: true, running: false }), ["failed"]);
  assert.deepEqual(loadGeneral({ indicators: ["done"], collapsed: true, running: true }), ["running"], "an idle chat whose subagents run");
  assert.deepEqual(loadGeneral({ indicators: ["done"], collapsed: true, running: false }), [], "nothing urgent: no mark");
  assert.deepEqual(loadGeneral({ indicators: ["waiting"], collapsed: true, running: false, work: true }), ["waiting"], "background work alone is not running");
  assert.deepEqual(loadGeneral({ indicators: ["failed"], collapsed: true, running: false, work: true }), ["failed"]);
  // Open, the header has no mark of its own (each chat row shows its state).
  assert.deepEqual(
    loadGeneral({ indicators: ["running"], collapsed: false, running: true }).length,
    0,
  );
});

test("a folded General header follows General's own host filter, like its count (R3-S1)", () => {
  const { react, mount } = createReact({ runEffects: true });
  const URGENT = ["needs_input", "failed", "running", "waiting", "attention"];
  const chats = [{ hostId: "a", id: "ca", key: "a:ca" }, { hostId: "b", id: "cb", key: "b:cb" }];
  const workspaces = [
    { key: "wa", ref: { hostId: "a" }, projectRootPath: "/chat", background: false, archivingAt: null, indicator: "failed" },
    { key: "wb", ref: { hostId: "b" }, projectRootPath: "/chat", background: false, archivingAt: null, indicator: "done" },
  ];
  let collapsed = new Set<string>();
  const { ChatSection } = loadClient("client/chat.tsx", [], {
    react,
    modules: {
      "./popup-menu": popupStub(react as never),
      "./sidebar-visibility": sidebarVisibility,
      "@getpaseo/plugin/client": {
        useAgents: (query: { groupBy?: unknown }) => (query.groupBy ? [] : chats),
        useHosts: () => [{ serverId: "a", label: "a", status: "online" }, { serverId: "b", label: "b", status: "online" }],
        useProjects: () => [],
        useRpc: () => undefined,
        useSettings: () => ({ status: "ready", values: chatSettings.schema.parse({}), revision: "r", save: async () => true }),
        useTranslation: () => ({ t: (key: string) => key }),
        useWorkspaces: (query: { where?: (w: unknown) => boolean }) => workspaces.filter((w) => query.where?.(w) ?? true),
      },
      "@getpaseo/plugin/client/ui": { Icon: "Icon", Modal: Object.assign(() => null, { Content: "ModalContent" }), useToast: () => ({}) },
      "../shared/chat/settings": { chatSettings, DEFAULT_CHAT_LIMIT, MAX_CHAT_LIMIT },
      "../shared/chat/folder": { isChatFolder: () => true, isGeneralWorkspace: () => true, CHAT_DIR_NAME: ".paseo-chat" },
      "./sidebar-directory": { useSidebarDirectory: () => ({ hasAgent: () => true, hasWorkspace: () => true }) },
      "./collapsed-store": { useCollapsed: () => [collapsed, () => undefined] },
      "./look": { ROW: { minHeight: 36, paddingVertical: 8 } },
      "./marks": stubModule({ URGENT, mostUrgent: (...b: unknown[]) => URGENT.find((l) => b.includes(l)) ?? "done", workspaceBucket: (i: string) => i }),
      "./subagent-rows-logic": stubModule({
        hasRunningSubagents: (s: { runningTotal: number } | null) => !!s && s.runningTotal > 0,
        hasSubagentRows: () => false,
        soloRunning,
      }),
    },
  });
  // Host a: a failed chat. Host b: idle, but its chat's subagents run.
  const subagents = (chat: { hostId: string }) =>
    chat.hostId === "b" ? { parentId: "cb", running: [], runningTotal: 1, failed: [], done: null } : null;
  const props = { view: { layout: { compact: false } }, p: {}, chatDir: "/chat", launcher: {}, subagents };
  const section = mount(ChatSection, props);
  const marks = () => findAll(section.tree(), (el) => typeName(el) === "StatusMark").map((el) => el.props.bucket);
  // The filter is in the gear menu, open or folded.
  const select = (hostId: string | null) =>
    findAll(section.tree(), (el) => el.props.accessibilityRole === "radio" && el.props.accessibilityLabel === (hostId ?? "hostFilterAll"))[0].props.onPress();

  const chatKeys = () => findAll(section.tree(), (el) => typeName(el) === "ChatRow").map((el) => el.props.reference.key);
  assert.deepEqual(chatKeys(), ["a:ca", "b:cb"]);
  select("b");
  assert.deepEqual(chatKeys(), ["b:cb"]);
  collapsed = new Set(["atrium:general"]);
  section.update(props);
  assert.deepEqual(marks(), ["running"], "only host b: its running subagents, not host a's failure");

  // Host a only: its failure, and host b's subagents no longer count.
  select("a");
  assert.deepEqual(marks(), ["failed"]);

  // All hosts: the most urgent of both.
  select(null);
  assert.deepEqual(marks(), ["failed"]);
  workspaces[0].indicator = "done";
  section.update(props);
  assert.deepEqual(marks(), ["running"]);
});

test("room under a team map card: running lines plus the overflow line, none when nothing runs", async () => {
  const { subagentLinesHeight, SUBAGENT_LINE_PITCH, SUBAGENT_LINES_TOP } = await import("../client/subagent-rows-logic.ts");
  const row = (id: string) => ({ id, label: id, status: "running" as const });
  const base = { parentId: "p", failed: [], done: null };
  assert.equal(subagentLinesHeight(null), 0);
  assert.equal(subagentLinesHeight({ ...base, running: [], runningTotal: 0 }), 0);
  assert.equal(subagentLinesHeight({ ...base, running: [row("a")], runningTotal: 1 }), SUBAGENT_LINES_TOP + SUBAGENT_LINE_PITCH);
  assert.equal(subagentLinesHeight({ ...base, running: [row("a"), row("b")], runningTotal: 9 }), SUBAGENT_LINES_TOP + 3 * SUBAGENT_LINE_PITCH);
});

test("subagent lookup reads each host's own stream and never mixes the same id across hosts", () => {
  const own = new Map([["p", summary("p", { running: [running("own")] })]]);
  const remote = new Map([["p", summary("p", { running: [running("remote")], runningTotal: 1 })], ["q", summary("q", { running: [running("q")] })]]);
  const lookup = subagentLookup(own, "mini", (hostId) => (hostId === "studio" ? remote : new Map()));
  assert.equal(lookup({ id: "p", hostId: "mini" })?.running[0]?.id, "own");
  assert.equal(lookup({ id: "p", hostId: "studio" })?.running[0]?.id, "remote", "same id on another host reads that host");
  assert.equal(lookup({ id: "q", hostId: "studio" })?.parentId, "q");
  assert.equal(lookup({ id: "q", hostId: "mini" }), null, "a remote summary never answers for the own host");
  assert.equal(lookup({ id: "p", hostId: "laptop" }), null, "a host without Atrium has none");
  assert.equal(lookup(undefined), null);
  // While the own host is unknown, the own map answers for nobody.
  assert.equal(subagentLookup(own, null, () => new Map())({ id: "p", hostId: "mini" }), null);
});

const soloRef = (hostId: string, id: string) => ({ kind: "agent" as const, id, hostId, key: hostId + ":" + id });

test("solo activity separates direct children, provider calls and work owned by each session", () => {
  const parent = soloRef("local", "p");
  const child = soloRef("local", "c");
  const groups = soloActivityGroups({ background: false, parentAgent: parent, backgroundWork: { count: 3 } }, true)
    .map(key => ({ key, items: [child] }));
  const ownWork = soloActivityGroups({ background: false, backgroundWork: { count: 2 } }, false);
  groups.push(...ownWork.map(key => ({ key, items: [parent] })));
  const summaries = new Map([[parent.id, summary(parent.id, { running: [running("call")], runningTotal: 9 })]]);
  const activity = soloActivityByParent([parent, child], groups, subagentLookup(summaries, "local", () => new Map()));
  assert.deepEqual(activity.get(parent.key), [
    { kind: "soloChildren", count: 1 },
    { kind: "soloSubagents", count: 9 },
    { kind: "soloBackground", count: 2 },
  ]);
  assert.deepEqual(activity.get(child.key), [{ kind: "soloBackground", count: 3 }]);
  const withoutTeam = soloActivityByParent([parent, child], groups, subagentLookup(summaries, "local", () => new Map()), ref => ref.key === parent.key);
  assert.deepEqual(withoutTeam.get(parent.key), [{ kind: "soloBackground", count: 2 }], "a team session keeps only its background line");
  assert.deepEqual([...withoutTeam.keys()], [parent.key, child.key]);
});

test("solo activity keeps remote Paseo data separate from local provider calls with the same id", () => {
  const local = soloRef("local", "p");
  const remote = soloRef("remote", "p");
  const groups = soloActivityGroups({ background: false, parentAgent: remote }, true)
    .map(key => ({ key, items: [soloRef("remote", "child")] }));
  const summaries = new Map([[local.id, summary(local.id, { running: [running("call")] })]]);
  const activity = soloActivityByParent([local, remote], groups, subagentLookup(summaries, "local", () => new Map()));
  assert.deepEqual(activity.get(remote.key), [{ kind: "soloChildren", count: 1 }]);
  assert.deepEqual(activity.get(local.key), [{ kind: "soloSubagents", count: 1 }]);
  assert.deepEqual([...soloActivityByParent([local, remote], groups, subagentLookup(summaries, null, () => new Map())).keys()], [remote.key]);
  assert.equal(soloActivityByParent([], groups, subagentLookup(summaries, "local", () => new Map())).size, 0);
});

test("idle solo parent tracks count changes on the same ref and loses its last node at zero", () => {
  const parent = soloRef("local", "p");
  const read = (count?: number) => {
    const groups = soloActivityGroups({ background: false, parentAgent: null, backgroundWork: { count } }, false)
      .map(key => ({ key, items: [parent] }));
    return soloActivityByParent([parent], groups, () => null).get(parent.key);
  };
  assert.deepEqual(read(1), [{ kind: "soloBackground", count: 1 }]);
  assert.deepEqual(read(12), [{ kind: "soloBackground", count: 12 }]);
  for (const count of [0, undefined, -1, NaN]) assert.equal(read(count), undefined);
  assert.deepEqual(soloActivityGroups({ background: false, parentAgent: parent }, false), []);
  assert.deepEqual(soloActivityGroups({ background: true, parentAgent: parent, backgroundWork: { count: 1 } }, true), []);
});

test("a background line opens the list of that work, not the chat", () => {
  let opened = 0;
  const { react, mount } = createReact();
  const { SubagentRows } = loadClient("client/subagent-rows.tsx", [], {
    react,
    modules: {
      "@getpaseo/plugin/client": {
        useAgent: () => "Parent",
        useTranslation: () => ({
          t: (key: keyof typeof sidebarText.resources.en, args: Record<string, string>) =>
            sidebarText.resources.en[key].replace(/\{\{(\w+)\}\}/g, (_, name: string) => args[name]),
        }),
      },
      "./subagent-rows-logic": { moreRunning, soloShown, subagentRowShown, subagentRowText },
    },
  });
  const props = { parent: soloRef("local", "p"), summary: null, onOpenParent: () => ++opened };
  const rows = mount(SubagentRows, { ...props, solo: [{ kind: "soloChildren", count: 1 }, { kind: "soloBackground", count: 12 }] });
  const lines = () => findAll(rows.tree(), el => typeName(el) === "SubagentLine");
  const modals = () => findAll(rows.tree(), el => typeName(el) === "BackgroundTasksModal");
  const [children, background] = lines();
  assert.equal(children.props.label, "Child sessions 1 · Open Parent");
  assert.equal(background.props.label, "Background tasks 12 · Show and stop");
  assert.equal(modals().length, 0, "nothing is read until it is opened");
  background.props.onPress();
  assert.equal(opened, 0);
  assert.equal(modals()[0].props.agent.id, "p");
  children.props.onPress();
  assert.equal(opened, 1);
  rows.update({ ...props, solo: [] });
  assert.equal(lines().length, 0);
});

test("the directory reads existing summaries only for their source host and drops lost or disabled feeds", () => {
  const { react, mount } = createReact({ runEffects: true });
  const feed = loadClient("client/subagent-feed.tsx", [], {
    react, modules: { "./subagent-rows-logic": { applySubagentEvent },
      "@getpaseo/plugin/client": { useSubscription: () => assert.fail("directory must not open a stream") } },
  });
  const h = mount((host: string | null) => feed.useSubagentMap(host).feed, "host" as string | null);
  const event = { type: "snapshot", summaries: [summary("one", { runningTotal: 1 })] };
  h.tree().props.onEvent(event);
  assert.equal(feed.useExistingSubagents("host").size, 1);
  assert.equal(feed.useExistingSubagents("other").size, 0);
  h.update("other");
  assert.equal(feed.useExistingSubagents("other").size, 0);
  assert.equal(feed.useExistingSubagents("host").size, 0);
  h.tree().props.onEvent(event);
  h.tree().props.onLost();
  assert.equal(feed.useExistingSubagents("other").size, 0);
  h.tree().props.onEvent(event);
  h.update(null);
  assert.equal(h.tree(), null);
  assert.equal(feed.useExistingSubagents("other").size, 0);
});

test("a replacement snapshot keeps subagent rows from disappearing during a brief disconnect", () => {
  const { react, mount } = createReact({ runEffects: true });
  const timers = new Map<number, () => void>();
  let id = 0;
  let dropped = 0;
  let received = 0;
  const { SubagentFeed } = loadClient("client/subagent-feed.tsx", [], {
    react,
    globals: {
      setTimeout: (callback: () => void) => { timers.set(++id, callback); return id; },
      clearTimeout: (timer: number) => timers.delete(timer),
    },
  });
  const h = mount(SubagentFeed, { onEvent: () => received++, onLost: () => dropped++ });
  h.tree().props.onLost();
  assert.equal(dropped, 0);
  assert.equal(h.tree().props.delay, 1_000);
  h.tree().props.retry();
  assert.equal(h.tree().props.delay, 2_000);
  h.tree().props.onEvent({ type: "snapshot", summaries: [] });
  assert.equal(received, 1);
  assert.equal(timers.size, 0, "the restored stream cancels the grace timer");
  h.tree().props.onLost();
  for (const run of timers.values()) run();
  assert.equal(dropped, 1, "an extended disconnect clears the stale rows");
});

test("soloShown: the mini map leaves out what the rows right below it already show", () => {
  const all = [
    { kind: "soloChildren" as const, count: 1 },
    { kind: "soloSubagents" as const, count: 2 },
    { kind: "soloBackground" as const, count: 3 },
  ];
  // Project tree: child sessions are rows below, subagents have their own rows.
  assert.deepEqual(soloShown(all, true), [{ kind: "soloBackground", count: 3 }]);
  // General chats list root chats only: the child count is the only sign of them.
  assert.deepEqual(soloShown(all, false), [{ kind: "soloChildren", count: 1 }, { kind: "soloBackground", count: 3 }]);
  assert.deepEqual(soloShown(undefined, true), []);
});
