// Where a map stands in its frame and how large it is. It changes on every move of a drag or turn of
// the wheel, so it is kept beside the map rather than in its state: only what stands or scales with
// the camera (the frame, the zoom bar) redraws, not the nodes, and nothing is laid out again.
import { useSyncExternalStore } from "react";
import type { MapCamera } from "./team-map-logic";

export interface MapCameraStore {
  /** What the user moved the map to; null: "Show all". */
  read(): MapCamera | null;
  set(next: MapCamera | null): void;
  subscribe(listener: () => void): () => void;
}
/** One per map on screen. */
export function createMapCamera(): MapCameraStore {
  let camera: MapCamera | null = null;
  const listeners = new Set<() => void>();
  return {
    read: () => camera,
    set(next) {
      if (next === camera || (next && camera && next.x === camera.x && next.y === camera.y && next.scale === camera.scale)) return;
      camera = next;
      for (const listener of [...listeners]) listener();
    },
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
}
export const useMapCamera = (store: MapCameraStore): MapCamera | null => useSyncExternalStore(store.subscribe, store.read, store.read);
