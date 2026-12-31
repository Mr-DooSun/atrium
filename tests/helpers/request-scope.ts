// Paseo 0.23's connection for one request: everything reached through it stops working once `end` was called.
type Api = Record<string | symbol, unknown>;
const plain = (value: unknown): value is Api => typeof value === "object" && value !== null && [Object.prototype, null].includes(Object.getPrototypeOf(value) as never);
/** Handles and other hosts' APIs hold functions; what Paseo answers is data and stays readable. */
const isApi = (value: unknown): value is Api => plain(value) && Object.values(value).some(part => typeof part === "function" || isApi(part));

export function requestScope<T extends object>(api: T): { api: T; end(): void } {
  let open = true;
  const wrap = (value: unknown): unknown => {
    if (value instanceof Promise) return value.then(wrap);
    if (!isApi(value)) return value;
    return Object.fromEntries(Object.entries(value).map(([key, part]) => [key, typeof part !== "function" ? wrap(part) : (...input: unknown[]) => {
      if (!open) throw new Error("Caller-scoped context.paseo cannot be used after its handler returned");
      return wrap(part(...input));
    }]));
  };
  return { api: wrap(api) as T, end() { open = false; } };
}
