import { useEffect, useRef, useState } from "react";
import { useRpc } from "@getpaseo/plugin/client";
import { getPaneLayout, setPaneLayout, projectPaneLayout, type PaneLayout } from "../../shared/panes/layout-rpc";
import { applyHostLayout, layoutSnapshot, subscribe, acknowledgePaneOpens } from "./store";

// A dirty partition cannot be routed once its host stops being the active surface. Retain it
// across a host switch, and only replay against the revision it was based on.
const pending = new Map<string, { revision: number; layout: PaneLayout }>();

/** Only the currently routed daemon's partition is ever sent to it. CAS prevents stale
 * windows from overwriting newer layouts; on conflict the authoritative copy wins. */
export function usePanePersistence(hostId: string) {
  const get = useRpc(getPaneLayout);
  const set = useRpc(setPaneLayout);
  const route = useRef(hostId);
  route.current = hostId;
  const [loadedHost, setLoadedHost] = useState<string | null>(null);
  const [failedHost, setFailedHost] = useState<string | null>(null);
  useEffect(() => {
    setLoadedHost(null);
    setFailedHost(null);
    let active = true;
    let revision: number | null = null;
    let saved = "";
    let running = false;
    let applying = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let finalLayout: PaneLayout | null = null;
    const projected = () => projectPaneLayout(layoutSnapshot(), hostId);
    const flush = async () => {
      if (running || revision === null || applying || route.current !== hostId) return;
      running = true;
      try {
        while (route.current === hostId && (active || finalLayout)) {
          const layout = active ? projected() : finalLayout!;
          const serialized = JSON.stringify(layout);
          if (serialized === saved) break;
          const result = await set({ expectedRevision: revision, layout });
          if (result.hostId !== hostId) return;
          if (route.current !== hostId) {
            const queued = pending.get(hostId);
            if (queued?.revision === revision) {
              if (result.status === "conflict" || JSON.stringify(queued.layout) === serialized) pending.delete(hostId);
              else pending.set(hostId, { ...queued, revision: result.revision });
            }
            return;
          }
          revision = result.revision;
          if (result.status === "conflict") {
            if (active && result.layout) {
              applying = true;
              applyHostLayout(hostId, result.layout);
              applying = false;
              saved = JSON.stringify(result.layout);
              if (JSON.stringify(projected()) !== saved) schedule();
            }
            break;
          }
          acknowledgePaneOpens(hostId, layout);
          saved = serialized;
          pending.delete(hostId);
          if (active) setFailedHost(null);
        }
      } catch {
        if (active) setFailedHost(hostId);
      } finally {
        running = false;
      }
    };
    const schedule = () => {
      if (!active || applying || revision === null) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => { timer = undefined; void flush(); }, 75);
    };
    const unsubscribe = subscribe(schedule);
    void get({}).then(result => {
      if (!active || route.current !== hostId) return;
      if (result.hostId !== hostId) {
        setFailedHost(hostId);
        setLoadedHost(hostId);
        return;
      }
      revision = result.revision;
      const queued = pending.get(hostId);
      pending.delete(hostId);
      if (queued?.revision === result.revision) {
        applying = true;
        applyHostLayout(hostId, queued.layout, false);
        applying = false;
        saved = result.layout === null ? "" : JSON.stringify(result.layout);
      } else if (result.layout !== null) {
        applying = true;
        applyHostLayout(hostId, result.layout);
        applying = false;
        saved = JSON.stringify(result.layout);
      }
      // Only an absent state migrates browser data; a saved empty layout is authoritative.
      setLoadedHost(hostId);
      schedule();
    }).catch(() => {
      if (active) {
        setFailedHost(hostId);
        setLoadedHost(hostId);
      }
    });
    return () => {
      if (timer) clearTimeout(timer);
      // Freeze the last own-host state, including edits made during a running save.
      // That running loop can drain it after its response, without reading another host.
      const dirty = projected();
      finalLayout = route.current === hostId ? dirty : null;
      if (!finalLayout && revision !== null && JSON.stringify(dirty) !== saved) {
        pending.set(hostId, { revision, layout: dirty });
      }
      active = false;
      unsubscribe();
      if (finalLayout) void flush();
    };
  }, [hostId]);
  return { ready: loadedHost === hostId, failed: failedHost === hostId };
}
