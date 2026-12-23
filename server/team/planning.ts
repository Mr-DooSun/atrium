import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { TeamCollection, TeamRecord } from "../../shared/team/model";
import type { TeamPlanningEvent } from "../../shared/team/planning-rpc";

/**
 * The value without the `planning` field of any team record inside it. Clients parse records with a
 * strict schema, so one from before planner questions would refuse the whole answer (for a list,
 * every team of the host) over this field. Returns the same object when nothing had to go.
 */
export function withoutPlanning<T>(value: T): T {
  if (Array.isArray(value)) {
    const next = value.map(withoutPlanning);
    return next.some((entry, index) => entry !== value[index]) ? next as T : value;
  }
  if (!value || typeof value !== "object") return value;
  const isRecord = "composition" in value && "revision" in value;
  let changed = false;
  const next: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (isRecord && key === "planning") { changed = true; continue; }
    next[key] = withoutPlanning(entry);
    if (next[key] !== entry) changed = true;
  }
  return changed ? next as T : value;
}

/** The server every team handler registers on: each result and each pushed event leaves without
 * `planning`, so a new RPC that returns a record cannot forget it. */
export function withPlanningStripped(server: PluginServerContext): PluginServerContext {
  const handle = ((contract: { name: string }, handler: (input: unknown, context: Record<string, unknown>) => unknown) =>
    (server.handle as unknown as (contract: unknown, handler: unknown) => void)(contract, (input: unknown, context: Record<string, unknown>) => {
      const push = context?.push;
      const result = handler(input, typeof push === "function" ? { ...context, push: (event: unknown) => push(withoutPlanning(event)) } : context);
      // Subscription handlers return synchronously and must keep doing so.
      return result instanceof Promise ? result.then(withoutPlanning) : result;
    })) as unknown as PluginServerContext["handle"];
  return new Proxy(server, { get: (target, key) => {
    if (key === "handle") return handle;
    const value = Reflect.get(target, key, target) as unknown;
    return typeof value === "function" ? value.bind(target) : value;
  } });
}

/** What the planning subscription carries: only drafts that have something to say. */
export function planningEvent(collection: TeamCollection): TeamPlanningEvent {
  return { status: "ready", hostId: collection.hostId,
    teams: collection.teams.flatMap((team: TeamRecord) => team.planning ? [{ id: team.id, planning: team.planning }] : []) };
}
