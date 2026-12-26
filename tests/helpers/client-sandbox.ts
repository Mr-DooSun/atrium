// Loads a client module (which imports react-native, the Paseo client SDK, ...) into a vm sandbox with
// those imports stubbed, and renders its components with a tiny synchronous hook runtime. Lets tests
// reach logic that lives inside components, including non-exported ones, without a React renderer.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { pluginRoot } from "./plugin-root.ts";
import * as tokens from "../../client/tokens.ts";
import * as keepSame from "../../client/keep-same.ts";
import * as unsupportedSubscription from "../../client/team/unsupported-subscription.ts";
import * as sessionGroups from "../../shared/session-groups.ts";
import * as teamRpc from "../../shared/team/rpc.ts";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface El { type: unknown; props: Record<string, Any> }

/** Any named import resolves to a no-op function carrying its name; strings stand in for RN components. */
export function stubModule(overrides: Record<string, unknown> = {}) {
  return new Proxy(overrides, {
    get(target, key) {
      if (key in target) return target[key as string];
      if (key === "__esModule") return true;
      if (typeof key === "symbol") return undefined;
      return { [key]: () => null }[key];
    },
  });
}

export const reactNativeStub = new Proxy({} as Record<string, unknown>, {
  get: (_t, key) => (key === "__esModule" ? true : typeof key === "string" ? key : undefined),
});

export const jsxRuntime = {
  jsx: (type: unknown, props: Record<string, unknown>) => ({ type, props }),
  jsxs: (type: unknown, props: Record<string, unknown>) => ({ type, props }),
  Fragment: "Fragment",
};

export interface Mounted<P> {
  /** The element tree of the latest render. */
  tree(): Any;
  /** Renders again with new props. */
  update(props: P): Any;
  renders(): number;
  unmount(): void;
}

/** A synchronous hook runtime: state setters re-render at once; effects run only when explicitly opted in. */
export function createReact({ runEffects = false } = {}) {
  let slots: unknown[] = [];
  let index = 0;
  let rerender: (() => void) | null = null;
  const effects = new Map<number, { deps?: readonly unknown[]; cleanup?: () => void }>();
  const pendingEffects = new Map<number, () => void>();
  let flushing = false;
  const flushEffects = () => {
    if (!runEffects || flushing) return;
    flushing = true;
    try {
      while (pendingEffects.size) {
        const next = [...pendingEffects.values()];
        pendingEffects.clear();
        for (const effect of next) effect();
      }
    } finally { flushing = false; }
  };
  const react = {
    useState<T>(initial: T | (() => T)): [T, (next: T | ((prev: T) => T)) => void] {
      const i = index++;
      if (!(i in slots)) slots[i] = typeof initial === "function" ? (initial as () => T)() : initial;
      const set = (next: T | ((prev: T) => T)) => {
        const value = typeof next === "function" ? (next as (prev: T) => T)(slots[i] as T) : next;
        if (Object.is(value, slots[i])) return;
        slots[i] = value;
        rerender?.();
      };
      return [slots[i] as T, set];
    },
    useRef<T>(initial: T) {
      const i = index++;
      if (!(i in slots)) slots[i] = { current: initial };
      return slots[i] as { current: T };
    },
    useMemo<T>(factory: () => T) { index++; return factory(); },
    useCallback<T>(fn: T) { index++; return fn; },
    useEffect(effect?: () => void | (() => void), deps?: readonly unknown[]) {
      const i = index++;
      if (!runEffects || !effect) return;
      const previous = effects.get(i);
      if (deps && previous?.deps && deps.length === previous.deps.length && deps.every((dep, pos) => Object.is(dep, previous.deps![pos]))) return;
      effects.set(i, { deps, cleanup: previous?.cleanup });
      pendingEffects.set(i, () => {
        previous?.cleanup?.();
        const cleanup = effect();
        effects.set(i, { deps, cleanup: typeof cleanup === "function" ? cleanup : undefined });
      });
    },
    // Layout effects run with the others here: nothing is painted in between.
    useLayoutEffect(effect?: () => void | (() => void), deps?: readonly unknown[]) { react.useEffect(effect, deps); },
    useSyncExternalStore<T>(_subscribe: unknown, getSnapshot: () => T) { index++; return getSnapshot(); },
    // No provider tree here: a context reads its default, which a test may set on the context object.
    createContext: <T>(value?: T) => ({ Provider: "Provider", _currentValue: value }),
    useContext: <T>(context: { _currentValue?: T } | null | undefined) => context?._currentValue as T,
    memo: <T>(component: T) => component,
  };
  function mount<P>(component: (props: P) => Any, props: P): Mounted<P> {
    let current = props;
    let tree: Any;
    let renders = 0;
    const render = () => {
      index = 0;
      renders++;
      tree = component(current);
      flushEffects();
    };
    slots = [];
    effects.clear(); pendingEffects.clear();
    rerender = render;
    render();
    return {
      tree: () => tree,
      update: (next) => { current = next; render(); return tree; },
      renders: () => renders,
      unmount() {
        rerender = null;
        for (const effect of effects.values()) effect.cleanup?.();
        effects.clear();
        pendingEffects.clear();
      },
    };
  }
  return { react, mount };
}

/** Objects built inside the sandbox have the sandbox's prototypes; compare them through JSON. */
export const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value ?? null));

/** Every element in a tree, parents first. */
export function walk(node: Any, visit: (el: El) => void): void {
  if (node === null || node === undefined || typeof node !== "object") return;
  if (Array.isArray(node)) { for (const child of node) walk(child, visit); return; }
  if ("type" in node && "props" in node) {
    visit(node as El);
    walk((node as El).props.children, visit);
  }
}
export function findAll(tree: Any, test: (el: El) => boolean): El[] {
  const found: El[] = [];
  walk(tree, (el) => { if (test(el)) found.push(el); });
  return found;
}
export const typeName = (el: El): string => typeof el.type === "string" ? el.type : (el.type as { name?: string })?.name ?? "";
/** All text of a tree, children of Text elements joined. */
export function textOf(tree: Any): string {
  const parts: string[] = [];
  const visit = (node: Any) => {
    if (typeof node === "string" || typeof node === "number") parts.push(String(node));
    else if (Array.isArray(node)) node.forEach(visit);
    else if (node && typeof node === "object" && "props" in node) visit(node.props.children);
  };
  visit(tree);
  return parts.join("");
}

export interface LoadOptions {
  /** Module id → replacement exports (matched as written in the import). */
  modules?: Record<string, unknown>;
  /** Extra globals of the sandbox (localStorage, console, ...). */
  globals?: Record<string, unknown>;
  /** Replacement for `react`; defaults to a throwaway runtime. */
  react?: unknown;
  /** Plugin root `file` is relative to; defaults to the plugin under test (plugin-root.ts). */
  root?: string;
}

/** Transpiles `file` (relative to `options.root`, by default the plugin under test) and returns its exports plus the named internals in `expose`. */
export function loadClient<T = Record<string, Any>>(file: string, expose: string[] = [], options: LoadOptions = {}): T {
  const source = readFileSync(join(options.root ?? pluginRoot, file), "utf8")
    + (expose.length ? `\n;Object.assign(exports, { ${expose.join(", ")} });\n` : "");
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports: Record<string, unknown> = {};
  const require = (id: string) => {
    if (options.modules && id in options.modules) return options.modules[id];
    if (id === "react") return options.react ?? createReact().react;
    if (id === "react/jsx-runtime") return jsxRuntime;
    if (id === "react-native") return reactNativeStub;
    // Outside a stacked screen these are plain state (tests/screen-stack.test.ts tests the module).
    if (/(^|\/)screen-stack$/.test(id)) return screenStackStub(options.react ?? createReact().react);
    // Plain size constants: stubbing them would turn every TYPE.x into a function.
    if (/(^|\/)tokens$/.test(id)) return tokens;
    // A pure comparison every feed relies on; a stub would store nothing.
    if (/(^|\/)keep-same$/.test(id)) return keepSame;
    if (/(^|\/)unsupported-subscription$/.test(id)) return unsupportedSubscription;
    // The list's own subscription, over the test's `useSubscription`.
    if (/(^|\/)team-feed$/.test(id)) return loadClient("client/team/team-feed.ts", [], { ...options, modules: { "../../shared/team/rpc": teamRpc, ...options.modules } });
    // State a feed keeps while it says the same; a stub would never store anything.
    if (/(^|\/)kept-state$/.test(id)) return loadClient("client/kept-state.ts", [], { react: options.react, root: options.root });
    // Text kept outside the screen; a stub would hold nothing. A bundle of its own per load.
    if (/(^|\/)unsent$/.test(id)) return loadClient("client/team/unsent.ts", [], { globals: options.globals, root: options.root, modules: { "../../shared/session-groups": sessionGroups } });
    // The sidebar's own state: which teams are its host's, and what a drag shows.
    if (id === "./team/own-teams" || id === "./sidebar-drag") return loadClient(id.replace(".", "client") + ".ts", [], { react: options.react });
    return stubModule();
  };
  runInNewContext(js, { exports, require, console, Intl, URL, setTimeout, clearTimeout, Object, Error, ...options.globals });
  return exports as T;
}

function screenStackStub(react: Any) {
  return {
    __esModule: true,
    stackedScreen: <T>(component: T) => component,
    useScreenState: <T>(_name: string, initial: T | (() => T)) => react.useState(initial),
    useHoldScreen() {},
    useScreenScroll: () => ({ onScroll() {}, onScrollBeginDrag() {}, onContentSizeChange() {} }),
  };
}

/** Stands in for client/popup-menu: the popup's open state is real; PopupMenu is a plain element
 * whose children stay in the tree, so a test reads its items and its `open` prop. */
export function popupStub(react: { useState: <T>(initial: T) => [T, (next: T) => void] }) {
  return {
    PopupMenu: "PopupMenu",
    mixHex: (a: string) => a,
    usePopup: () => {
      const [open, setOpen] = react.useState(false);
      return { ref: { current: null }, open, anchor: null, show: () => setOpen(true), close: () => setOpen(false) };
    },
  };
}
