import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import * as planningRpc from "../shared/team/planning-rpc.ts";
import { createReact, loadClient } from "./helpers/client-sandbox.ts";

const settle = () => new Promise<void>(resolve => setImmediate(resolve));

/** The sandbox's React, counting what reaches a state setter: React queues every such call, even one
 * that changes nothing. `hold` keeps the calls back until `draw`, as when a screen is not drawing. */
function countingReact() {
  const { react, mount } = createReact({ runEffects: true });
  const held: (() => void)[] = [];
  const seen = { calls: 0, hold: false };
  const useState = react.useState;
  react.useState = (<T,>(initial: T | (() => T)) => {
    const [value, set] = useState(initial);
    return [value, (next: T | ((previous: T) => T)) => {
      seen.calls++;
      if (seen.hold) held.push(() => set(next)); else set(next);
    }];
  }) as typeof useState;
  // As in React, the same callback while its dependencies are the same: effects depend on it.
  react.useCallback = (<T,>(run: T, deps: readonly unknown[] = []) => {
    const last = react.useRef({ run, deps });
    if (deps.some((dep, i) => !Object.is(dep, last.current.deps[i]))) last.current = { run, deps };
    return last.current.run;
  }) as typeof react.useCallback;
  return { react, mount, seen, draw: () => { seen.hold = false; for (const run of held.splice(0)) run(); } };
}

test("an unchanged value never reaches React, and changes before the next draw build on each other", () => {
  const { react, mount, seen, draw } = countingReact();
  const { useKeptState } = loadClient<typeof import("../client/kept-state.ts")>("client/kept-state.ts", [], { react });
  const view = mount(() => useKeptState<readonly string[]>(() => []), undefined);
  const [first, change] = view.tree() as ReturnType<typeof useKeptState<readonly string[]>>;
  for (let i = 0; i < 100; i++) change(latest => latest);
  assert.deepEqual([seen.calls, view.renders()], [0, 1]);
  assert.equal(view.tree()[0], first);

  seen.hold = true;
  change(latest => [...latest, "a"]);
  change(latest => [...latest, "b"]);
  change(latest => latest);
  assert.equal(seen.calls, 2);
  assert.deepEqual([...view.tree()[0]], [], "not drawn yet");
  draw();
  assert.deepEqual([...view.tree()[0]], ["a", "b"]);
  change(latest => latest.filter(item => item !== "a"));
  assert.deepEqual([...view.tree()[0]], ["b"], "the latest value and the drawn one are the same again");
});

test("a screen that is not drawing keeps only the latest value, not every one it was sent", async () => {
  const { react, mount, seen, draw } = countingReact();
  const { useKeptState } = loadClient<typeof import("../client/kept-state.ts")>("client/kept-state.ts", [], { react });
  const view = mount(() => useKeptState<object>(() => ({})), undefined);
  const [, change] = view.tree() as ReturnType<typeof useKeptState<object>>;
  seen.hold = true;
  const sent = Array.from({ length: 20 }, (_, i) => { const event = { i }; change(() => event); return new WeakRef(event); });
  await settle();
  setFlagsFromString("--expose-gc");
  runInNewContext("gc")();
  assert.deepEqual(sent.flatMap(ref => ref.deref() ?? []), [{ i: 19 }]);
  draw();
  assert.deepEqual({ ...view.tree()[0] }, { i: 19 });
});

type Callbacks = { snapshot(value: unknown): void; update(value: unknown): void; error(): void };
function permissions() {
  const { react, mount, seen, draw } = countingReact();
  const online = { hosts: ["one", "two"] };
  const opened: { host: string; signal: AbortSignal; callbacks?: Callbacks }[] = [];
  const mod = loadClient<typeof import("../client/pending-permissions.ts")>("client/pending-permissions.ts", [], {
    react, globals: { AbortController },
    modules: { "@getpaseo/plugin/client": {
      useHosts: () => online.hosts.map(serverId => ({ serverId, status: "online" })),
      getPaseoClient: (host: string) => ({ agents: { list: async ({ signal }: { signal: AbortSignal }) => {
        const entry: (typeof opened)[number] = { host, signal };
        opened.push(entry);
        return { subscription: { subscribe: (callbacks: Callbacks) => { entry.callbacks = callbacks; }, release: async () => {} } };
      } } }),
    } },
  });
  const view = mount(() => mod.usePermissionRequests(), undefined);
  const shown = () => [...view.tree() as Map<string, Map<string, { id: string }[]>>].map(([host, agents]) => [host, [...agents].map(([id, open]) => [id, open.map(r => r.id)])]);
  const update = (id: string, ...requests: string[]) => ({ type: "agent_update", payload: { kind: "upsert", agent: { id, pendingPermissions: requests.map(r => ({ id: r })) } } });
  return { view, seen, draw, online, opened, shown, update, at: (host: string) => opened.filter(entry => entry.host === host).at(-1)!.callbacks! };
}

test("session updates that change no permission request never reach React", async () => {
  const f = permissions();
  await settle();
  assert.equal(f.seen.calls, 0, "nothing was known, so there was nothing to clear");
  f.at("one").snapshot({ entries: [] });
  for (let i = 0; i < 100; i++) f.at("one").update(f.update(`agent-${i % 5}`));
  f.at("two").error();
  assert.deepEqual([f.seen.calls, f.view.renders()], [0, 1]);
  f.at("one").update(f.update("a", "r1"));
  assert.equal(f.seen.calls, 1);
  for (let i = 0; i < 100; i++) { f.at("one").update(f.update("a", "r1")); f.at("two").update(f.update("a")); }
  assert.equal(f.seen.calls, 1);
  assert.deepEqual(f.shown(), [["one", [["a", ["r1"]]]]]);
});

test("permission requests from several hosts before one draw are all kept, and none outlives its host", async () => {
  const f = permissions();
  await settle();
  f.seen.hold = true;
  f.at("one").update(f.update("a", "r1"));
  f.at("two").update(f.update("a", "r2"));
  f.at("one").update(f.update("b", "r3"));
  f.at("one").update(f.update("a"));
  f.draw();
  assert.deepEqual(f.shown(), [["one", [["b", ["r3"]]]], ["two", [["a", ["r2"]]]]]);

  const old = f.at("one");
  f.online.hosts = ["two"];
  f.view.update(undefined);
  await settle();
  assert.deepEqual(f.shown(), [], "every host is read again");
  const calls = f.seen.calls;
  old.update(f.update("late", "r9"));
  old.snapshot({ entries: [{ agent: { id: "late", pendingPermissions: [{ id: "r9" }] } }] });
  old.error();
  assert.equal(f.seen.calls, calls, "a late answer of the earlier connection is ignored");
  f.at("two").snapshot({ entries: [{ agent: { id: "a", pendingPermissions: [{ id: "r2" }] } }] });
  assert.deepEqual(f.shown(), [["two", [["a", ["r2"]]]]]);
});

test("planner questions sent again unchanged never reach React; a reconnect and another host still do", () => {
  const { react, mount, seen } = countingReact();
  const timers: (() => void)[] = [];
  const stream = { status: "live" };
  let receive: (event: unknown) => void = () => {};
  const mod = loadClient<typeof import("../client/team/planning-feed.ts")>("client/team/planning-feed.ts", [], {
    react, globals: { setTimeout: (run: () => void) => timers.push(run), clearTimeout: () => {} },
    modules: { "../../shared/team/planning-rpc": planningRpc, "@getpaseo/plugin/client": {
      useSubscription: (_contract: unknown, _input: unknown, callback: typeof receive) => { receive = callback; return { ...stream }; },
    } },
  });
  const event = (hostId: string, question: string) => ({ status: "ready", hostId, teams: [{ id: "team-1", planning: { rounds: [{ id: "r", askedAt: "now", questions: [{ question }] }] } }] });
  const view = mount<string>(mod.usePlanningFeed, "host-1");
  const shown = () => { const feed = view.tree(); return [feed.status, feed.teams.get("team-1")?.rounds[0].questions[0].question]; };
  receive(event("host-1", "A?"));
  assert.deepEqual([shown(), seen.calls], [["ready", "A?"], 1]);
  const teams = view.tree().teams;
  for (let i = 0; i < 100; i++) receive(event("host-1", "A?"));
  assert.equal(seen.calls, 1);
  assert.equal(view.tree().teams, teams);
  receive(event("host-1", "B?"));
  assert.deepEqual(shown(), ["ready", "B?"]);

  receive({ status: "error" });
  assert.deepEqual(shown(), ["error", "B?"], "what was known stays");
  timers.at(-1)!();
  assert.deepEqual(shown(), ["loading", "B?"]);
  receive(event("host-1", "B?"));
  assert.deepEqual(shown(), ["ready", "B?"], "the same answer after a reconnect still ends the wait");

  view.update("host-2");
  assert.deepEqual(shown(), ["loading", undefined]);
  receive(event("host-1", "B?"));
  assert.deepEqual(shown(), ["error", undefined], "the earlier host's answer is not this host's");
  receive(event("host-2", "B?"));
  assert.deepEqual(shown(), ["ready", "B?"]);
});

test("no state updater compares with keepSame: an update that changes nothing would stay in React's queue", () => {
  const found: string[] = [];
  const calls = (node: ts.Node, test: (name: string) => boolean, visit: (call: ts.CallExpression) => void): void => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && test(node.expression.text)) visit(node);
    node.forEachChild(child => calls(child, test, visit));
  };
  const files = readdirSync("client", { recursive: true, encoding: "utf8" }).filter(file => /\.tsx?$/.test(file));
  assert.ok(files.includes("nested-sidebar.tsx"));
  for (const file of files) {
    const text = readFileSync(join("client", file), "utf8");
    if (!text.includes("keepSame(")) continue;
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    calls(source, name => /^set[A-Z]/.test(name), call => {
      for (const argument of call.arguments) if (ts.isArrowFunction(argument)) calls(argument.body, name => name === "keepSame", () => found.push(file));
    });
  }
  assert.deepEqual(found, []);
});
