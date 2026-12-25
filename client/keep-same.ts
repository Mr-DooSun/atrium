/** Whether two values say the same, all the way down: plain values, arrays, objects, and Maps and Sets
 * in any order. Nothing is listed by name, so a field added later counts too. Anything else (a class,
 * a function) is the same only when it is the same object. */
export function sameContent(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((value, index) => sameContent(value, b[index]));
  if (isMap(a)) {
    if (!isMap(b) || a.size !== b.size) return false;
    for (const [key, value] of a) if (!b.has(key) || !sameContent(value, b.get(key))) return false;
    return true;
  }
  if (isSet(a)) {
    if (!isSet(b) || a.size !== b.size) return false;
    for (const value of a) if (!b.has(value)) return false;
    return true;
  }
  if (!plain(a) || !plain(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length
    && keys.every(key => Object.hasOwn(b, key) && sameContent((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]));
}

// By tag, not instanceof, so a Map from another realm (a test sandbox) is one too.
const tag = (value: object) => Object.prototype.toString.call(value);
const isMap = (value: object): value is Map<unknown, unknown> => tag(value) === "[object Map]";
const isSet = (value: object): value is Set<unknown> => tag(value) === "[object Set]";

function plain(value: object): boolean {
  const prototype = Object.getPrototypeOf(value);
  return prototype === null || Object.getPrototypeOf(prototype) === null;
}

/** `next`, or `previous` itself when both say the same. For a feed about to store what it received:
 * the daemons send whole snapshots again when nothing changed, and a new object would redraw every row.
 * A stored value must never be changed in place: it would equal itself, and the change would be lost. */
export function keepSame<T>(previous: T, next: T): T {
  return sameContent(previous, next) ? previous : next;
}
