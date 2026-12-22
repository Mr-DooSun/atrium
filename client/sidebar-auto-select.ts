// Picks Atrium's sidebar view the first time Atrium runs on a device, so a fresh install shows
// the agent tree without a trip to Settings → Sidebar. Done once per device: the choice is
// recorded in the device-scoped sidebar settings, and a later switch to Paseo's default sticks.
// Paseo added `client.sidebarView` after 0.16.1; on older hosts this does nothing.
import { useEffect } from "react";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { useSettings } from "@getpaseo/plugin/client";
import { sidebarSettings } from "../shared/sidebar/settings";
import { ATRIUM_SIDEBAR_VIEW, shouldAutoSelect, type SidebarViewController } from "./sidebar-auto-select-logic";

let controller: SidebarViewController | null = null;
// Several header rows (and several Atrium installations' rows share this device's settings) may
// mount at once; one pick per JS realm is enough.
let started = false;

export function registerSidebarAutoSelect(client: PluginClientContext): () => void {
  const view = (client as { sidebarView?: Partial<SidebarViewController> }).sidebarView;
  controller = view && typeof view.select === "function" ? { select: (id) => view.select!(id) } : null;
  return () => { controller = null; };
}

/** Call from a component Paseo draws whichever sidebar view is shown (the sidebar header rows). */
export function useSidebarAutoSelect(): void {
  const settings = useSettings(sidebarSettings);
  useEffect(() => {
    if (!shouldAutoSelect(settings, controller, started) || settings.status !== "ready") return;
    const current = controller!;
    started = true;
    void (async () => {
      try {
        await current.select(ATRIUM_SIDEBAR_VIEW);
      } catch (error) {
        console.warn("[Atrium] Could not pick the Atrium sidebar view", error);
        return;
      }
      // A conflict (another window saved first) leaves it unmarked; the next launch picks again,
      // which is harmless while Atrium is still the selected view.
      await settings.save({ ...settings.values, sidebarViewChosen: true }, settings.revision).catch(() => {});
    })();
  }, [settings]);
}
