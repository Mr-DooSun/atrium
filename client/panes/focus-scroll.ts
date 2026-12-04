// Bringing one chat row into view in a pane's list, without React. A request scrolls to the entry
// holding the row; if the list can't (the entry is loaded but not laid out yet), it jumps near it
// and tries once more a moment later. A row folded into a tool group needs one more step: the group
// opens, and once the requested call inside it has laid out, the list is nudged so that call (not
// just the group's edge) sits in view. Every step belongs to its request: a newer request or a plain
// open cancels what is pending, and a delayed step looks the row up again when it fires, since rows
// may have arrived in between and moved it.
import { focusIndex, type DisplayEntry } from "./timeline";

export interface ScrollList {
  scrollToIndex(params: { index: number; viewPosition: number; animated: boolean }): void;
  scrollToOffset(params: { offset: number; animated: boolean }): void;
}

/** How long after jumping near the row the list is asked again. */
export const FOCUS_RETRY_MS = 60;
/** How long the list gets to settle (the group re-laid out, a scroll done) before the call is aligned. */
export const FOCUS_ALIGN_MS = 80;
/** Closer than this to the middle counts as in place: no nudge. */
const ALIGN_SLACK = 4;

export interface FocusScroll {
  /** Scrolls to the entry holding `rowId`; returns its index, or -1 when it isn't loaded. */
  start(seq: number, rowId: string): number;
  /** The list couldn't scroll to that index yet (FlatList's onScrollToIndexFailed). */
  failed(info: { index: number; averageItemLength: number }): void;
  /**
   * The requested call inside an opened group is on screen: `align` brings it to the middle. Runs
   * once things settle, and again after a retry scroll; ignored for any but the current request.
   * Measuring is asynchronous, so `align` gets `current()`: check it again when the measures come
   * back, and scroll only while it is still true (no newer request, plain open or cancel since).
   */
  innerReady(seq: number, align: (current: () => boolean) => void): void;
  /** Drops anything pending (a newer request, a plain open, unmount). */
  cancel(): void;
}

type Timers = { set(fn: () => void, ms: number): unknown; clear(handle: unknown): void };

export function createFocusScroll(
  entries: () => readonly DisplayEntry[],
  list: () => ScrollList | null,
  timers: Timers = {
    set: (fn, ms) => setTimeout(fn, ms),
    clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  },
): FocusScroll {
  interface Request {
    seq: number;
    rowId: string;
    retried: boolean;
    retry: unknown;
    align?: (current: () => boolean) => void;
    aligning: unknown;
  }
  let pending: Request | null = null;
  const clear = (handle: unknown) => {
    if (handle !== undefined) timers.clear(handle);
  };
  const cancel = () => {
    if (pending) {
      clear(pending.retry);
      clear(pending.aligning);
    }
    pending = null;
  };
  /** Inside a group the first scroll jumps (no animation), so the call can be measured where it lands. */
  const scrollTo = (index: number, rowId: string) => {
    const entry = entries()[index];
    const grouped = entry !== undefined && entry.id !== rowId;
    list()?.scrollToIndex({ index, viewPosition: 0.5, animated: !grouped });
  };
  const scheduleAlign = (request: Request) => {
    if (!request.align) return;
    clear(request.aligning);
    request.aligning = timers.set(() => {
      if (pending !== request) return;
      request.aligning = undefined;
      request.align?.(() => pending === request);
    }, FOCUS_ALIGN_MS);
  };
  return {
    start(seq, rowId) {
      cancel();
      const index = focusIndex(entries(), rowId);
      if (index < 0) return -1;
      pending = { seq, rowId, retried: false, retry: undefined, aligning: undefined };
      scrollTo(index, rowId);
      return index;
    },
    failed(info) {
      const request = pending;
      // Only for the request in flight, and only once: the second try failing too ends it.
      if (!request || request.retried) return;
      request.retried = true;
      list()?.scrollToOffset({ offset: info.averageItemLength * info.index, animated: false });
      request.retry = timers.set(() => {
        if (pending !== request) return;
        request.retry = undefined;
        const index = focusIndex(entries(), request.rowId);
        if (index < 0) return;
        scrollTo(index, request.rowId);
        scheduleAlign(request);
      }, FOCUS_RETRY_MS);
    },
    innerReady(seq, align) {
      const request = pending;
      if (!request || request.seq !== seq) return;
      request.align = align;
      scheduleAlign(request);
    },
    cancel,
  };
}

/**
 * The scroll offset that puts a row's middle at the list's middle, from where both are on screen
 * (window coordinates) and the list's current offset; null when the row is already there. In an
 * inverted list (the chat's, newest at the bottom) a larger offset shows older rows, higher up.
 */
export function alignOffset(
  row: { y: number; height: number },
  frame: { y: number; height: number },
  scrollY: number,
  inverted = true,
): number | null {
  const delta = row.y + row.height / 2 - (frame.y + frame.height / 2);
  if (Math.abs(delta) < ALIGN_SLACK) return null;
  return Math.max(0, inverted ? scrollY - delta : scrollY + delta);
}
