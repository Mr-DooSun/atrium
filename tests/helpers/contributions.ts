// The app's contribution id rule and a fake client that records every add* call, shared by each
// plugin's client-contributions test. Paseo's app rejects a contribution whose id (or slash command
// name) is not /^[a-z][a-z0-9-]*$/ (packages/app/src/plugins/evaluate.ts requireId), and a throw there
// fails the whole client entry. The rule lives in the app, so this is our own copy of it.

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
export const APP_ID_RULE = /^[a-z][a-z0-9-]*$/;
/** Stand-in for a defineTranslations table: message(key) is the key. */
export const message = { message: (key: string) => key };

export interface Contribution { method: string; field: "id" | "name"; value: unknown }

/** A client that records every add* contribution and refuses, like the app, an id breaking the rule. */
export function fakeClient(options: { refuse?: (method: string) => boolean } = {}) {
  const contributions: Contribution[] = [];
  const removed: string[] = [];
  const client = new Proxy({} as Record<string, unknown>, {
    get(_target, method: string) {
      if (!method.startsWith("add")) return () => undefined;
      return (spec: Any) => {
        if (options.refuse?.(method)) throw new Error(`refused ${method}`);
        const field = method === "addSlashCommand" ? "name" : "id";
        const value = spec?.[field];
        if (typeof value !== "string" || !APP_ID_RULE.test(value)) throw new Error(`Invalid plugin contribution ${field}: ${JSON.stringify(value)}`);
        contributions.push({ method, field, value });
        return () => { removed.push(`${method}:${value}`); };
      };
    },
  });
  return { client, contributions, removed };
}


export interface ServerRegistration { method: string; value: string }

/**
 * A plugin server that records each registration: `handle` by RPC name, `registerUsageSource` by
 * source id, anything else by its `id` or `name`. `refuse` makes a method throw, like the daemon's
 * "Duplicate usage source" when another plugin registered the same id first.
 */
export function fakeServer(options: { refuse?: (method: string) => boolean } = {}) {
  const registrations: ServerRegistration[] = [];
  const server = new Proxy({} as Record<string, unknown>, {
    get(_target, method: string) {
      if (method === "then") return undefined;
      return (spec: Any) => {
        if (options.refuse?.(method)) throw new Error(`refused ${method}`);
        const value = method === "handle" ? spec?.name : spec?.id ?? spec?.name;
        registrations.push({ method, value: String(value) });
        return () => undefined;
      };
    },
  });
  const of = (method: string) => registrations.filter((r) => r.method === method).map((r) => r.value).sort();
  return { server, registrations, of };
}
