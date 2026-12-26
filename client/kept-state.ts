import { useCallback, useRef, useState } from "react";

/**
 * State for a feed. `change` gets the latest value and returns the next one; returning the same
 * object means nothing changed, and React is not told.
 *
 * `setState(previous => …)` is not free, even when it returns `previous`: React queues it, with
 * everything the function holds (the whole event), until the component has drawn twice more. A screen
 * that is not drawing, such as a chat tab in the background, still receives events and would keep
 * every one of them. So the value lives here, only the latest one, and React's queue gets a number.
 *
 * Several changes before the next draw each see the one before. Call `change` from events and
 * effects, not while rendering. It runs at once: check first whether the event is still wanted.
 */
export function useKeptState<T>(initial: () => T): [T, (change: (latest: T) => T) => void] {
  const [first] = useState(initial);
  const latest = useRef(first);
  const [, redraw] = useState(0);
  const change = useCallback((next: (latest: T) => T) => {
    const value = next(latest.current);
    if (Object.is(value, latest.current)) return;
    latest.current = value;
    redraw(count => count + 1);
  }, []);
  return [latest.current, change];
}
