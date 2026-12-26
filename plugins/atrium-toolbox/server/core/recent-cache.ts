/**
 * A small cache for answers from slow CLIs. Entries expire `ttlMs` after they were set and only the
 * `max` most recently used stay. Both are applied when the cache is used, so it needs no timer:
 * expired entries can wait for the next use, but never more than `max` of them.
 *
 * Store the promise of a running request to share it. `clear()` (or `delete`) then also forgets
 * that request: whoever waits still gets its answer, but it cannot come back into the cache.
 */
export class RecentCache<V> {
  // Map order is use order: the first entry is the least recently used.
  private readonly entries = new Map<string, { at: number; value: V }>();
  private readonly ttlMs: number;
  private readonly max: number;

  constructor({ ttlMs, max }: { ttlMs: number; max: number }) {
    this.ttlMs = ttlMs;
    this.max = max;
  }

  get size(): number {
    return this.entries.size;
  }

  get(key: string): V | undefined {
    this.dropExpired();
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }

  set(key: string, value: V): void {
    this.dropExpired();
    this.entries.delete(key);
    this.entries.set(key, { at: Date.now(), value });
    for (const oldest of this.entries.keys()) {
      if (this.entries.size <= this.max) break;
      this.entries.delete(oldest);
    }
  }

  /** Deletes the entry only while it still holds `value`, so a late failure cannot drop a newer one. */
  deleteIf(key: string, value: V): void {
    if (this.entries.get(key)?.value === value) this.entries.delete(key);
  }

  deleteWhere(matches: (key: string) => boolean): void {
    for (const key of [...this.entries.keys()]) if (matches(key)) this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
  }

  private dropExpired(): void {
    const now = Date.now();
    for (const [key, entry] of this.entries) if (now - entry.at >= this.ttlMs) this.entries.delete(key);
  }
}
