// What a drag in the sidebar shows right now. It changes on every pointer move, so it is kept beside
// the sidebar rather than in its state: a move redraws the item under the pointer and the one or two
// that show the drop line, not the whole list.
import { useSyncExternalStore } from "react";

export interface DragTarget {
  readonly group: string;
  readonly key: string;
}
export interface Drag extends DragTarget {
  readonly dy: number;
  /** The project group the pointer is over, which takes the item instead of a place in the list. */
  readonly intoGroup?: string;
}
/** Where the dragged item would land: on this item's top or bottom edge. */
export interface DropMark extends DragTarget {
  readonly edge: "top" | "bottom";
}
export interface DragView {
  /** The item being dragged on desktop and how far it moved; null when none is. */
  readonly drag: Drag | null;
  readonly mark: DropMark | null;
  /** The session being dragged toward the panes screen; null when none is. */
  readonly pane: DragTarget | null;
}

export const sameTarget = (a: DragTarget | null, b: DragTarget | null): boolean =>
  a === b || (a !== null && b !== null && a.group === b.group && a.key === b.key);
const sameDrag = (a: Drag | null, b: Drag | null) => sameTarget(a, b) && a?.dy === b?.dy && a?.intoGroup === b?.intoGroup;
const sameMark = (a: DropMark | null, b: DropMark | null) => sameTarget(a, b) && a?.edge === b?.edge;

export interface DragStore {
  read(): DragView;
  set(next: Partial<DragView>): void;
  subscribe(listener: () => void): () => void;
}
/** One per sidebar on screen: two sidebars never show each other's drag. */
export function createDragStore(): DragStore {
  let view: DragView = { drag: null, mark: null, pane: null };
  const listeners = new Set<() => void>();
  return {
    read: () => view,
    set(change) {
      const next = { ...view, ...change };
      if (sameDrag(next.drag, view.drag) && sameMark(next.mark, view.mark) && sameTarget(next.pane, view.pane)) return;
      view = next;
      for (const listener of [...listeners]) listener();
    },
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
}

/** One answer from the drag. The caller redraws only when the answer is not the same as before. */
export function useDragView<T>(store: DragStore, ask: (view: DragView) => T): T {
  const answer = () => ask(store.read());
  return useSyncExternalStore(store.subscribe, answer, answer);
}
