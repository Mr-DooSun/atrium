// Subagent rows for a remote host that has no Atrium of its own. Its daemon cannot serve
// `sidebar.subagents`, so this installation runs the same hub the plugin server runs
// (shared/subagents/hub.ts) on that host's public PaseoApi from `getPaseoClient`. Same reads, same
// 4-at-a-time limit, same coalescing and expiry, so a remote host costs what the own host costs.
import { getPaseoClient } from "@getpaseo/plugin/client";
import { createSubagentHub } from "../../shared/subagents/hub";
import { applySubagentEvent, type SubagentMap } from "../subagent-rows-logic";

type Listener = (map: SubagentMap) => void;
type Hub = ReturnType<typeof createSubagentHub>;

// One hub per host for the whole app: the sidebar, the directory and team views share its single
// daemon stream. A hub left alone keeps its store for its grace period, so a quick remount (host
// blip, settings toggle) reseeds only what changed.
const hubs = new Map<string, Hub>();

/** Starts listening to `hostId`'s subagents; the returned function stops. Never throws: a host
 * that cannot be reached, or answers in a shape the hub does not know, simply shows no rows. */
export function observeDirectSubagents(hostId: string, listener: Listener): () => void {
  const controller = new AbortController();
  let map: SubagentMap = new Map();
  try {
    // Read once per subscription: when the host goes away the caller stops, and a returning
    // host subscribes again with the client Paseo hands out then.
    const paseo = getPaseoClient(hostId);
    let hub = hubs.get(hostId);
    if (!hub) hubs.set(hostId, hub = createSubagentHub());
    hub.subscribe({
      paseo,
      signal: controller.signal,
      push: async (event) => {
        if (controller.signal.aborted) return;
        map = applySubagentEvent(map, event);
        listener(map);
      },
    });
  } catch (error) {
    console.warn("Subagent rows: could not watch a remote host", error);
  }
  return () => controller.abort();
}
