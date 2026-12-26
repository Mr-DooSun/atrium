import type { PluginServerContext } from "@getpaseo/plugin/server";

/**
 * The value as clients get it, without two fields of any team record inside it. Both stay in the
 * stored file. Returns the same object when nothing had to go.
 *
 * - `planning` of the record: clients parse records with a strict schema, so one from before planner
 *   questions would refuse the whole answer (for a list, every team of the host) over this field.
 * - `launchPrompt` of its sessions: only a launch retry on this server reads it, and it is close to
 *   half of a record. The schema has it as optional, so any client accepts a session without it.
 */
export function recordsForClient<T>(value: T): T {
  return project(value, false) as T;
}

function project(value: unknown, inRecord: boolean): unknown {
  if (!value || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    const next = value.map(entry => project(entry, inRecord));
    return next.some((entry, index) => entry !== value[index]) ? next : value;
  }
  const isRecord = "composition" in value && "revision" in value;
  let changed = false;
  const next: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if ((isRecord && key === "planning") || (inRecord && key === "launchPrompt")) { changed = true; continue; }
    next[key] = project(entry, inRecord || isRecord);
    if (next[key] !== entry) changed = true;
  }
  return changed ? next : value;
}

/** The server every team handler registers on: each result and each pushed event passes
 * `recordsForClient`, so a new RPC that returns a record cannot forget it. */
export function withClientRecords(server: PluginServerContext): PluginServerContext {
  const handle = ((contract: { name: string }, handler: (input: unknown, context: Record<string, unknown>) => unknown) =>
    (server.handle as unknown as (contract: unknown, handler: unknown) => void)(contract, (input: unknown, context: Record<string, unknown>) => {
      const push = context?.push;
      const result = handler(input, typeof push === "function" ? { ...context, push: (event: unknown) => push(recordsForClient(event)) } : context);
      // Subscription handlers return synchronously and must keep doing so.
      return result instanceof Promise ? result.then(recordsForClient) : result;
    })) as unknown as PluginServerContext["handle"];
  return new Proxy(server, { get: (target, key) => {
    if (key === "handle") return handle;
    const value = Reflect.get(target, key, target) as unknown;
    return typeof value === "function" ? value.bind(target) : value;
  } });
}
