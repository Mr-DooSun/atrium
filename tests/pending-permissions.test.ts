import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { loadClient } from "./helpers/client-sandbox.ts";

test("permission subscription tracks snapshots and updates per host and stops after cleanup", async () => {
  type Callbacks = { snapshot: (value: any) => void; update: (value: any) => void; error: () => void };
  const callbacks = new Map<string, Callbacks>();
  const signals = new Map<string, AbortSignal>();
  // The requests stay in one ref; React only hears that they changed.
  let kept: { current: ReadonlyMap<string, ReadonlyMap<string, readonly { id: string }[]>> } = { current: new Map() };
  let cleanup: (() => void) | undefined;
  const react = {
    useState: (initial: unknown) => [typeof initial === "function" ? initial() : initial, () => {}],
    useEffect: (effect: () => () => void) => { cleanup = effect(); },
    useMemo: (make: () => unknown) => make(),
    useRef: (current: any) => (kept = { current }),
    useCallback: (run: unknown) => run,
  };
  const plugin = {
    useHosts: () => [{ serverId: "one", status: "online" }, { serverId: "two", status: "online" }, { serverId: "offline", status: "offline" }],
    getPaseoClient: (id: string) => ({ agents: { list: async ({ signal }: { signal: AbortSignal }) => {
      signals.set(id, signal);
      return { subscription: { subscribe: (handlers: Callbacks) => callbacks.set(id, handlers), release: async () => {} } };
    } } }),
  };
  const js = ts.transpileModule(readFileSync(join(process.cwd(), "client/pending-permissions.ts"), "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  const moduleExports: { usePermissionRequests?: () => void; usePendingPermissions?: () => void } = {};
  runInNewContext(js, { exports: moduleExports, require: (name: string) => name === "react" ? react : name === "./kept-state" ? loadClient("client/kept-state.ts", [], { react }) : plugin, AbortController, Map, Set, JSON });
  moduleExports.usePermissionRequests!();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual([...callbacks.keys()].sort(), ["one", "two"]);
  const one = callbacks.get("one")!;
  const two = callbacks.get("two")!;
  const agent = (id: string, waiting: boolean, requestId = "r1") => ({ id, pendingPermissions: waiting ? [{ id: requestId, kind: "question" }] : [] });
  const keys = (host: string) => [...kept.current.get(host)!.keys()].sort();
  one.snapshot({ entries: [{ agent: agent("a", true) }, { agent: agent("b", false) }] });
  two.snapshot({ entries: [{ agent: agent("a", true) }] });
  assert.deepEqual(keys("one"), ["a"]);
  assert.deepEqual(kept.current.get("one")!.get("a"), [{ id: "r1", kind: "question" }]);
  one.update({ type: "agent_update", payload: { kind: "upsert", agent: agent("b", true) } });
  assert.deepEqual(keys("one"), ["a", "b"]);
  // An upsert with the same requests keeps the state as it was (no re-render).
  const before = kept.current;
  one.update({ type: "agent_update", payload: { kind: "upsert", agent: agent("b", true) } });
  assert.equal(kept.current, before);
  // A new request replaces the list.
  one.update({ type: "agent_update", payload: { kind: "upsert", agent: agent("b", true, "r2") } });
  assert.equal(kept.current.get("one")!.get("b")![0].id, "r2");
  one.update({ type: "agent_update", payload: { kind: "upsert", agent: agent("a", false) } });
  assert.deepEqual(keys("one"), ["b"]);
  assert.deepEqual(keys("two"), ["a"]);
  one.update({ type: "agent_update", payload: { kind: "remove", agentId: "b" } });
  assert.equal(kept.current.has("one"), false);
  two.error();
  assert.equal(kept.current.size, 0);
  cleanup!();
  assert.equal(signals.get("one")!.aborted, true);
  assert.equal(signals.get("two")!.aborted, true);
  one.snapshot({ entries: [{ agent: agent("late", true) }] });
  assert.equal(kept.current.size, 0);
});

test("a subscription returned after unmount is released", async () => {
  let cleanup: (() => void) | undefined;
  let finish!: (value: unknown) => void;
  let released = 0;
  let subscribed = false;
  const react = {
    useState: () => [new Map(), () => {}],
    useEffect: (effect: () => () => void) => { cleanup = effect(); },
    useMemo: (make: () => unknown) => make(),
    useRef: (current: unknown) => ({ current }),
    useCallback: (run: unknown) => run,
  };
  const plugin = {
    useHosts: () => [{ serverId: "one", status: "online" }],
    getPaseoClient: () => ({ agents: { list: () => new Promise((resolve) => { finish = resolve; }) } }),
  };
  const js = ts.transpileModule(readFileSync(join(process.cwd(), "client/pending-permissions.ts"), "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  const moduleExports: { usePermissionRequests?: () => void; usePendingPermissions?: () => void } = {};
  runInNewContext(js, { exports: moduleExports, require: (name: string) => name === "react" ? react : name === "./kept-state" ? loadClient("client/kept-state.ts", [], { react }) : plugin, AbortController, Map, Set, JSON });
  moduleExports.usePendingPermissions!();
  cleanup!();
  finish({ subscription: { release: async () => { released++; }, subscribe: () => { subscribed = true; } } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(released, 1);
  assert.equal(subscribed, false);
});

test("waiting agents are derived per host, and request lists compare by id", () => {
  const js = ts.transpileModule(readFileSync(join(process.cwd(), "client/pending-permissions.ts"), "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  const m: {
    waitingAgents?: (r: Map<string, Map<string, { id: string }[]>>) => Map<string, Set<string>>;
    sameRequests?: (a: { id: string }[], b: { id: string }[]) => boolean;
  } = {};
  runInNewContext(js, { exports: m, require: () => ({}), Map, Set, JSON });
  const out = m.waitingAgents!(new Map([["h", new Map([["a", [{ id: "1" }]], ["b", [{ id: "2" }]]])]]));
  assert.deepEqual([...out.get("h")!].sort(), ["a", "b"]);
  assert.equal(m.sameRequests!([{ id: "1" }], [{ id: "1" }]), true);
  assert.equal(m.sameRequests!([{ id: "1" }], [{ id: "2" }]), false);
  assert.equal(m.sameRequests!([], [{ id: "1" }]), false);
});
