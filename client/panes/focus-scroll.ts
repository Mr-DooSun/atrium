// Bringing one chat row into view in a pane's list, without React. A request scrolls to the entry
// holding the row; if the list can't (the entry is loaded but not laid out yet), it jumps near it
// and tries once more a moment later. That retry belongs to its request: a newer request or a
// plain open cancels it, and it looks the row up again when it fires, since rows may have arrived
// in between and moved it.
import { focusIndex, type DisplayEntry } from "./timeline";

export interface ScrollList {
  scrollToIndex(params: { index: number; viewPosition: number; animated: boolean }): void;
  scrollToOffset(params: { offset: number; animated: boolean }): void;
}

/** How long after jumping near the row the list is asked again. */
export const FOCUS_RETRY_MS = 60;

export interface FocusScroll {
  /** Scrolls to the entry holding `rowId`; returns its index, or -1 when it isn't loaded. */
  start(seq: number, rowId: string): number;
  /** The list couldn't scroll to that index yet (FlatList's onScrollToIndexFailed). */
  failed(info: { index: number; averageItemLength: number }): void;
  /** Drops any pending retry (a newer request, a plain open, unmount). */
  cancel(): void;
}

export function createFocusScroll(
  entries: () => readonly DisplayEntry[],
  list: () => ScrollList | null,
  timers: { set(fn: () => void, ms: number): unknown; clear(handle: unknown): void } = {
    set: (fn, ms) => setTimeout(fn, ms),
    clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  },
): FocusScroll {
  let pending: { seq: number; rowId: string; timer: unknown; retried: boolean } | null = null;
  const cancel = () => {
    if (pending?.timer !== undefined) timers.clear(pending.timer);
    pending = null;
  };
  const scrollTo = (index: number) => list()?.scrollToIndex({ index, viewPosition: 0.5, animated: true });
  return {
    start(seq, rowId) {
      cancel();
      const index = focusIndex(entries(), rowId);
      if (index < 0) return -1;
      pending = { seq, rowId, timer: undefined, retried: false };
      scrollTo(index);
      return index;
    },
    failed(info) {
      const request = pending;
      // Only for the request in flight, and only once: the second try failing too ends it.
      if (!request || request.retried) return;
      request.retried = true;
      list()?.scrollToOffset({ offset: info.averageItemLength * info.index, animated: false });
      request.timer = timers.set(() => {
        if (pending !== request) return;
        request.timer = undefined;
        const index = focusIndex(entries(), request.rowId);
        if (index >= 0) scrollTo(index);
      }, FOCUS_RETRY_MS);
    },
    cancel,
  };
}
