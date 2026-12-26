// Copied into a disposable copy of the plugin by scripts/perf; never part of the product.
// It is the first import of index.server.ts there, so Node's functions are wrapped before the
// plugin uses them. Counts calls made by plugin code, times handlers, and lists live timers.
import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import childProcess from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import inspector from "node:inspector";
import v8 from "node:v8";
import vm from "node:vm";
import { syncBuiltinESMExports } from "node:module";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const g = globalThis as Any;
let counts: Record<string, number> = {};
let bytes: Record<string, number> = {};
const bump = (key: string, size = 0) => { counts[key] = (counts[key] ?? 0) + 1; if (size) bytes[key] = (bytes[key] ?? 0) + size; };
let rpc: Record<string, { n: number; ms: number[]; bytes: number }> = {};

// The plugin bundle runs through eval, so only its own frames name evaluateBundle.
const PLUGIN_FRAME = /evaluateBundle|<anonymous>:\d+:\d+\)/;
function site(): string | null {
  const limit = Error.stackTraceLimit;
  Error.stackTraceLimit = 12;
  const stack = new Error().stack ?? "";
  Error.stackTraceLimit = limit;
  const frame = stack.split("\n").slice(3).find(line => PLUGIN_FRAME.test(line));
  if (!frame) return null;
  const name = /at (?:async )?(?:Object\.)?([\w.<>$ ]+?) \(/.exec(frame)?.[1] ?? "top";
  return name + ":" + (/<anonymous>:(\d+)/.exec(frame)?.[1] ?? "?");
}

// --- timers -------------------------------------------------------------------------------
const timers = new Map<Any, string>();
function wrapTimer(kind: "setTimeout" | "setInterval", clear: "clearTimeout" | "clearInterval") {
  const set = g[kind], unset = g[clear];
  g[kind] = Object.assign(function (fn: Any, ms: number, ...args: Any[]) {
    const from = site();
    let handle: Any;
    handle = set(kind === "setTimeout" && from ? (...a: Any[]) => { timers.delete(handle); fn(...a); } : fn, ms, ...args);
    if (from) { bump(kind); timers.set(handle, kind + " " + ms + "ms " + from); }
    return handle;
  }, set);
  g[clear] = (handle: Any) => { timers.delete(handle); return unset(handle); };
}
wrapTimer("setTimeout", "clearTimeout");
wrapTimer("setInterval", "clearInterval");

// --- child processes ------------------------------------------------------------------------
const children = new Set<Any>();
for (const name of ["spawn", "execFile", "exec", "fork"] as const) {
  const original = (childProcess as Any)[name];
  (childProcess as Any)[name] = Object.assign(function (this: Any, command: string, ...rest: Any[]) {
    const args = Array.isArray(rest[0]) ? rest[0] as string[] : [];
    const words = args.filter(a => !a.startsWith("-") && !a.includes("/")).slice(0, 2).join(" ");
    bump("spawn"); bump("spawn " + String(command).split("/").pop() + " " + words);
    const child = original.call(this, command, ...rest);
    children.add(child);
    child.once?.("close", () => children.delete(child));
    child.once?.("error", () => children.delete(child));
    return child;
  }, original);
}
// --- files ------------------------------------------------------------------------------------
const fileKey = (value: Any) => typeof value === "string" ? value.split("/").slice(-2).join("/").replace(/[0-9a-f]{16,}|[0-9a-f-]{36}/g, "*") : "handle";
for (const target of [fsp, fs.promises] as Any[]) {
  if (target.__perf) continue;
  target.__perf = true;
  for (const name of ["readFile", "writeFile", "open", "rename", "unlink", "mkdir", "readdir", "stat", "lstat", "realpath", "access", "rm"]) {
    const original = target[name];
    target[name] = function (path: Any, ...rest: Any[]) {
      if (site()) { bump("fs." + name); if (name === "readFile" || name === "open" || name === "writeFile") bump("fs." + name + " " + fileKey(path)); }
      return original.call(this, path, ...rest);
    };
  }
}
for (const name of ["readFileSync", "writeFileSync", "statSync", "existsSync", "realpathSync", "readdirSync"]) {
  const original = (fs as Any)[name];
  (fs as Any)[name] = Object.assign(function (this: Any, ...args: Any[]) { if (site()) bump("fs." + name); return original.apply(this, args); }, original);
}
syncBuiltinESMExports();

// --- traffic with the daemon --------------------------------------------------------------------
const send = process.send!.bind(process);
const typeOf = (data: Any): string => {
  if (typeof data !== "string") return "binary";
  const types = [...data.slice(0, 400).matchAll(/"type":"([^"]+)"/g)].map(m => m[1]);
  return types[0] === "session" ? types[1] ?? "session" : types[0] ?? "?";
};
process.send = function (message: Any, ...rest: Any[]) {
  if (message?.type === "paseo_frame") bump("daemon.request " + typeOf(message.data), message.data.length);
  else if (message?.type === "subscription.event") { const size = JSON.stringify(message.event).length; bump("push", size); }
  return (send as Any)(message, ...rest);
} as Any;
process.on("message", (message: Any) => { if (message?.type === "paseo_frame") bump("daemon.receive " + typeOf(message.data), message.data.length); });

// --- handlers -----------------------------------------------------------------------------------
const subscriptions = new Map<object, { name: string; signal: AbortSignal }>();
v8.setFlagsFromString("--expose-gc");
const gc = vm.runInNewContext("gc") as () => void;

const probe = defineRpc({
  name: "perf.probe",
  input: z.object({ op: z.enum(["snapshot", "reset", "heap-snapshot"]), path: z.string().optional() }),
  output: z.any(),
});

async function read() {
  for (let i = 0; i < 4; i++) { gc(); await new Promise(resolve => setImmediate(resolve)); }
  const memory = process.memoryUsage();
  const active: Record<string, number> = {};
  for (const label of timers.values()) active[label] = (active[label] ?? 0) + 1;
  const subs: Record<string, number> = {};
  for (const [key, { name, signal }] of subscriptions) {
    if (signal.aborted) subscriptions.delete(key);
    else subs[name] = (subs[name] ?? 0) + 1;
  }
  return {
    pid: process.pid, heapUsed: memory.heapUsed, external: memory.external, rss: memory.rss,
    timers: timers.size, timerSites: active, children: children.size,
    subscriptions: Object.values(subs).reduce((a, b) => a + b, 0), subscriptionNames: subs,
    resources: process.getActiveResourcesInfo().length,
    counts: { ...counts }, bytes: { ...bytes }, rpc: structuredClone(rpc),
  };
}

export function withPerfProbe(contribute: (server: Any) => () => void) {
  return (server: Any) => {
    const handle = (contract: Any, handler: Any) => server.handle(contract, "event" in contract
      ? (input: Any, context: Any) => {
        subscriptions.set({}, { name: contract.name, signal: context.signal });
        const push = (event: Any) => { bump("push " + contract.name, JSON.stringify(event).length); return context.push(event); };
        return handler(input, { ...context, push });
      }
      : async (input: Any, context: Any) => {
        const start = performance.now();
        const output = await handler(input, context);
        const entry = rpc[contract.name] ??= { n: 0, ms: [], bytes: 0 };
        entry.n++; entry.ms.push(performance.now() - start); entry.bytes = JSON.stringify(output)?.length ?? 0;
        return output;
      });
    const addHook = (name: string, handler: Any) => server.addHook(name, (...args: Any[]) => { bump("hook " + name); return handler(...args); });
    const stop = contribute(new Proxy(server, { get: (target, key) => key === "handle" ? handle : key === "addHook" ? addHook : target[key] }));
    server.handle(probe, async ({ op, path }: Any) => {
      if (op === "reset") { counts = {}; bytes = {}; rpc = {}; return { ok: true }; }
      if (op === "heap-snapshot") {
        const session = new inspector.Session();
        session.connect();
        const file = fs.openSync(path, "w");
        session.on("HeapProfiler.addHeapSnapshotChunk", (m: Any) => fs.writeSync(file, m.params.chunk));
        await new Promise<void>((done, fail) => session.post("HeapProfiler.takeHeapSnapshot", {}, (error: Any) => error ? fail(error) : done()));
        fs.closeSync(file); session.disconnect();
        return { ok: true };
      }
      return read();
    });
    return stop;
  };
}
