// Functions written in one component share one set of that render's variables, so a callback React
// keeps holds its whole render: the sidebar's rows, and every team record of that moment. When two
// kept callbacks were made in different renders each keeps the other's render, and that one an older
// one still. On 2026-12-26 hundreds of old renders of the sidebar, each with megabytes of team
// records, filled the app's 4 GB. The sidebar's kept functions are made outside the component.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import * as projectGroups from "../shared/project-groups.ts";
import * as projectOrder from "../shared/project-order.ts";
import * as sessionGroups from "../shared/session-groups.ts";
import * as sidebarSettingsLogic from "../shared/sidebar/settings-logic.ts";
import { createTeamDraft } from "../shared/team/lifecycle.ts";
import * as teamView from "../shared/team/view.ts";
import * as sidebarTree from "../shared/tree.ts";
import * as sidebarCollapse from "../client/collapse-logic.ts";
import * as sidebarSubagents from "../client/subagent-rows-logic.ts";
import * as sidebarVisibility from "../client/sidebar-visibility.ts";
import * as teamSidebarLogic from "../client/team/sidebar-logic.ts";
import { createReact, findAll, loadClient, stubModule, typeName } from "./helpers/client-sandbox.ts";
import { pluginRoot } from "./helpers/plugin-root.ts";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc") as () => void;

/** The test React, with useMemo and useCallback that keep their value while the inputs are the same. */
function rememberingReact() {
  const { react, mount } = createReact({ runEffects: true });
  const useMemo = <T,>(make: () => T, deps?: readonly unknown[]): T => {
    const slot = react.useRef<{ deps?: readonly unknown[]; value: T } | null>(null);
    const kept = slot.current;
    if (!kept || !deps || !kept.deps || deps.length !== kept.deps.length || deps.some((dep, i) => !Object.is(dep, kept.deps![i]))) slot.current = { deps, value: make() };
    return slot.current!.value;
  };
  return { react: { ...react, useMemo, useCallback: <T,>(fn: T, deps?: readonly unknown[]) => useMemo(() => fn, deps) }, mount };
}

test("the sidebar lets go of old renders and their team records, whichever of its data changes in turn", async () => {
  const { react, mount } = rememberingReact();
  const ref = (hostId: string, id: string) => ({ hostId, id, key: `${hostId}:${id}` });
  const project = { ...ref("b", "project"), rootPath: "/repo", displayName: "Repo" };
  const workspace = (id: string) => ({ ref: ref("b", id), hostId: "b", id, project, directory: "/repo", projectRootPath: "/repo" });
  const agent = (id: string) => ({ ref: ref("b", id), hostId: "b", workspace: ref("b", "w-" + id), parentAgent: null, cwd: "/repo", background: false, status: "idle" });
  const ai = { providerId: "fixture", modelId: null, thinkingOptionId: null, modeId: null };
  const time = "2026-12-26T00:00:00.000Z";
  const draft = createTeamDraft({ id: "team", hostId: "b", projectId: "project", workspaceId: "w-lead", createdAt: time,
    composition: { name: "Team", goal: "Work", plannerAi: ai, leaderAi: ai, leaderInstructions: "", limits: { concurrentMembers: 5, totalMembers: 20, delegationDepth: 3 }, roles: [] } });
  const team = { ...draft, status: "active" as const, leader: { id: "leader", agentId: "lead", workspaceId: "w-lead", ai, status: "idle" as const, createdAt: time } };

  // What the hooks answer. As in the app, an answer is the same object until its own data changes.
  let hosts = ["a", "b"].map(serverId => ({ serverId, label: serverId, status: "online" }));
  let teamHosts: Any[] = [];
  let directory = { hasAgent: () => true, hasWorkspace: () => true };
  let subagents = () => new Map();
  let worktrees = new Map();
  let folded = new Set<string>();
  let order = { saved: [], nodes: {}, groups: [], projectGroups: [], projectNames: {}, hidden: [], save() {}, saveNodes() {}, saveGroups() {}, saveProjectGroups() {} };
  const data = { workspaces: [workspace("w-lead"), workspace("w-one")], agents: [agent("lead"), agent("one")], projects: [project] };
  let call = 0;
  const answers: { rows: unknown; where: unknown; value: unknown }[] = [];
  const query = (rows: Any[], opts: Any = {}) => {
    const kept = answers[call++];
    if (kept && kept.rows === rows) return kept.value;
    const visible = opts.where ? rows.filter(opts.where) : rows, toRef = (row: Any) => row.ref ?? row;
    const groups = new Map<string, unknown[]>();
    if (opts.groupBy) for (const row of visible) for (const key of [opts.groupBy(row)].flat()) groups.set(key, [...(groups.get(key) ?? []), toRef(row)]);
    const value = opts.groupBy ? [...groups].map(([key, items]) => ({ key, items })) : visible.map(toRef);
    answers[call - 1] = { rows, where: null, value };
    return value;
  };
  const settings = { status: "ready", values: {} }, attention = new Map(), archiving = new Set(), toggle = () => {}, expanded = new Set();
  const { NestedSidebar } = loadClient("client/nested-sidebar.tsx", [], {
    react,
    modules: {
      "react-native": { ...Object.fromEntries(["View", "ScrollView", "Text", "Pressable"].map(name => [name, name])), PanResponder: { create: () => ({ panHandlers: {} }) } },
      "@getpaseo/plugin/client": stubModule({
        useHosts: () => hosts, useProjects: (opts: Any) => query(data.projects, opts), useWorkspaces: (opts: Any) => query(data.workspaces, opts), useAgents: (opts: Any) => query(data.agents, opts),
        useSettings: () => settings, useTranslation: () => ({ t: (key: string) => key }),
      }),
      "./collapsed-store": stubModule({ useCollapsed: () => [folded, toggle], useExpanded: () => expanded }),
      "./host-attention-feed": stubModule({ useHostAttentionStates: () => attention, useWorktreeHistory: () => attention }),
      "./own-host": { useOwnHost: () => "a" },
      "./archiving-store": { useArchiving: () => archiving, isArchiving: () => false },
      "./sidebar-directory": { useSidebarDirectory: () => directory },
      "./team/host-routes": stubModule({ useTeamHosts: () => teamHosts }),
      "./look": stubModule({ palette: () => ({}) }),
      "./worktrees": { useWorktrees: () => worktrees },
      "./subagent-feed": { useSubagentMap: () => ({ map: attention }) },
      "./team/directory-subagents": { useRemoteSubagents: () => subagents },
      "./project-order": stubModule({ useProjectOrder: () => order }),
      "../shared/tree": sidebarTree, "../shared/project-order": projectOrder, "../shared/project-groups": projectGroups, "../shared/session-groups": sessionGroups,
      "../shared/team/view": teamView, "../shared/sidebar/settings-logic": sidebarSettingsLogic, "./team/sidebar-logic": teamSidebarLogic,
      "./sidebar-visibility": sidebarVisibility, "./collapse-logic": sidebarCollapse, "./subagent-rows-logic": sidebarSubagents,
    },
  });
  const props = { active: {}, theme: { colors: {} }, layout: { compact: false }, navigation: {} };
  const records: WeakRef<object>[] = [];
  const setTeam = () => {
    const record = { ...team };
    records.push(new WeakRef(record));
    teamHosts = [{ hostId: "a", status: "ready", records: [] }, { hostId: "b", status: "ready", records: [record] }];
  };
  setTeam();
  const sidebar = mount(NestedSidebar, props);
  const changes: (() => void)[] = [
    () => { subagents = () => new Map(); },
    () => { data.workspaces = [...data.workspaces]; },
    () => { data.agents = [...data.agents]; },
    () => { data.projects = [...data.projects]; },
    () => { hosts = [...hosts]; },
    () => { directory = { ...directory }; },
    () => { worktrees = new Map(); },
    () => { folded = new Set(folded); },
    () => { order = { ...order, nodes: {}, projectGroups: [] }; },
    () => {},
  ];
  for (let step = 0; step < 60; step++) {
    changes[(step * 7 + Math.floor(step / 10)) % changes.length]!();
    if (step % 2) setTeam();
    call = 0;
    sidebar.update(props);
  }
  assert.equal(findAll(sidebar.tree(), el => typeName(el) === "ProjectBlock")[0]!.props.ctx.teams.byAgent("b", "lead")?.team.id, "team", "the records really are in use");
  // A WeakRef holds its object until the current job ends, and one gc() can leave a free one behind.
  for (let i = 0; i < 5; i++) { await delay(10); gc(); }
  const alive = records.flatMap((record, i) => record.deref() ? [i] : []);
  // The first render stays: the callbacks that never change (drag, setters) were made in it.
  assert.deepEqual(alive.filter(i => i !== 0 && i !== records.length - 1), [], `renders kept of ${records.length}`);
});

/** Plain functions that call what they are given at once and keep none of it in their answer. */
const READS_NOW = new Set(["sectionByHost", "sidebarProjectRows", "soloActivityByParent"]);
/** Functions a component writes itself and React keeps, whose inputs can change: name and line. An
 * effect's clean-up is one too ("(clean-up)"): it holds the render its effect last ran in. */
function keptFunctions(source: string): Map<string, string[]> {
  const file = ts.createSourceFile("x.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const isFunction = (n: ts.Node): n is ts.ArrowFunction | ts.FunctionExpression => ts.isArrowFunction(n) || ts.isFunctionExpression(n);
  /** A function among what this expression gives: itself, a branch, or inside an object or list. */
  const gives = (n: ts.Expression | undefined, local: ReadonlySet<string>): boolean => !!n && (isFunction(n) || (ts.isIdentifier(n) && local.has(n.text))
    || (ts.isParenthesizedExpression(n) && gives(n.expression, local)) || (ts.isAsExpression(n) && gives(n.expression, local))
    || (ts.isConditionalExpression(n) && (gives(n.whenTrue, local) || gives(n.whenFalse, local)))
    || (ts.isBinaryExpression(n) && (gives(n.left, local) || gives(n.right, local)))
    // What a call gives may hold a function it was given; a list's own methods only hand back answers.
    || (ts.isCallExpression(n) && (ts.isPropertyAccessExpression(n.expression) && !/^[A-Z]/.test(n.expression.expression.getText())
      ? n.arguments.some(arg => isFunction(arg) && made(arg)) || gives(n.expression.expression, local)
      : !READS_NOW.has(n.expression.getText()) && n.arguments.some(arg => gives(arg, local))))
    || (ts.isNewExpression(n) && (n.arguments ?? []).some(arg => gives(arg, local)))
    || (ts.isSpreadElement(n) && gives(n.expression, local))
    || (ts.isArrayLiteralExpression(n) && n.elements.some(e => gives(e, local)))
    || (ts.isObjectLiteralExpression(n) && n.properties.some(prop => ts.isMethodDeclaration(prop) || (ts.isPropertyAssignment(prop) && gives(prop.initializer, local)) || (ts.isShorthandPropertyAssignment(prop) && local.has(prop.name.text)))));
  function made(fn: ts.ArrowFunction | ts.FunctionExpression): boolean {
    if (!ts.isBlock(fn.body)) return gives(fn.body, new Set());
    const local = new Set<string>();
    let found = false;
    const visit = (n: ts.Node): void => {
      if (ts.isFunctionDeclaration(n) && n.name) { local.add(n.name.text); return; }
      if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && isFunction(n.initializer)) local.add(n.name.text);
      if (ts.isReturnStatement(n) && gives(n.expression, local)) found = true;
      if (!isFunction(n)) ts.forEachChild(n, visit);
    };
    visit(fn.body);
    return found;
  }
  const found = new Map<string, string[]>();
  for (const component of file.statements) {
    if (!ts.isFunctionDeclaration(component) || !component.name) continue;
    /** Never replaced after the first render, so they keep that one render and no chain can grow. */
    const constant = new Set<string>();
    const visit = (n: ts.Node): void => {
      // `const [x] = useState(…)` with no setter, and a ref, are the same object for good.
      if (ts.isVariableDeclaration(n) && n.initializer && ts.isCallExpression(n.initializer)) {
        const hook = n.initializer.expression.getText();
        if (hook === "useState" && ts.isArrayBindingPattern(n.name) && n.name.elements.length === 1) constant.add(n.name.elements[0]!.getText());
        if (hook === "useRef" && ts.isIdentifier(n.name)) constant.add(n.name.text);
      }
      if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && ["useCallback", "useMemo", "useEffect", "useLayoutEffect"].includes(n.expression.text)) {
        const [fn, deps] = n.arguments;
        const name = n.expression.text.endsWith("Effect") ? "(clean-up)" : ts.isVariableDeclaration(n.parent) && ts.isIdentifier(n.parent.name) ? n.parent.name.text : null;
        if (fn && isFunction(fn) && (n.expression.text === "useCallback" || made(fn))) {
          if (deps && ts.isArrayLiteralExpression(deps) && deps.elements.every(dep => ts.isIdentifier(dep) && constant.has(dep.text))) { if (name) constant.add(name); }
          else found.set(component.name!.text, [...(found.get(component.name!.text) ?? []), `${name ?? "(unnamed)"}:${file.getLineAndCharacterOfPosition(n.getStart()).line + 1}`]);
        }
      }
      ts.forEachChild(n, visit);
    };
    if (component.body) visit(component.body);
  }
  return found;
}

test("the sidebar's kept functions are made outside its components, so none keeps a render", () => {
  const found = keptFunctions(readFileSync(join(pluginRoot, "client/nested-sidebar.tsx"), "utf8"));
  assert.deepEqual(found.get("NestedSidebar") ?? [], [], "make it with a module-level function: useMemo(() => makeX(inputs), [inputs])");
  // One alone keeps at most the render it was made in. Two can keep each other's. (A clean-up is no
  // variable, so no other function holds it.)
  for (const [component, all] of found) {
    const names = all.filter(name => !name.startsWith("(clean-up)"));
    assert.ok(names.length < 2, `${component}: ${names.join(", ")}`);
  }
});

test("the check above sees each way to write a kept function", () => {
  const check = (body: string) => [...keptFunctions(`function C({ a, b }) { ${body} }`).values()].flat().map(entry => entry.split(":")[0]);
  assert.deepEqual(check("const f = useCallback(() => a, [a]);"), ["f"]);
  assert.deepEqual(check("const f = useCallback(() => a);"), ["f"]);
  assert.deepEqual(check("const f = useMemo(() => { const g = () => a; return x => g(x); }, [a]);"), ["f"]);
  assert.deepEqual(check("const f = useMemo(() => { const g = () => a; return g; }, [a]);"), ["f"]);
  assert.deepEqual(check("const f = useMemo(() => a ? make(a) : () => null, [a]);"), ["f"]);
  assert.deepEqual(check("const f = useMemo(() => ({ open: () => a }), [a]);"), ["f"]);
  assert.deepEqual(check("useThing({ where: useCallback(w => a.has(w), [a]) });"), ["(unnamed)"]);
  assert.deepEqual(check("const f = useCallback(() => 1, []); const g = useCallback(() => f(), [f]);"), [], "never replaced");
  assert.deepEqual(check("const [s] = useState(createStore); const r = useRef(null); const f = useCallback(() => s.set(r), [s, r]);"), [], "a store or ref made once");
  assert.deepEqual(check("const [s, setS] = useState(0); const f = useCallback(() => s, [s]);"), ["f"]);
  assert.deepEqual(check("const f = useMemo(() => lookup(a, x => b.has(x)), [a, b]);"), ["f"], "the answer may hold it");
  assert.deepEqual(check("const f = useMemo(() => new Map([[a, () => b]]), [a, b]);"), ["f"]);
  assert.deepEqual(check("const f = useMemo(() => a.map(x => () => x), [a]);"), ["f"]);
  assert.deepEqual(check("const f = useMemo(() => { if (a) return () => a; return null; }, [a]);"), ["f"]);
  assert.deepEqual(check("useEffect(() => { a.add(b); return () => a.delete(b); }, [a, b]); useLayoutEffect(() => { a.add(b); }, [a, b]);"), ["(clean-up)"]);
  assert.deepEqual(check("const f = useMemo(() => makeF(a), [a]); const n = useMemo(() => a.filter(x => x).map(x => x + 1), [a]);"), []);
});
