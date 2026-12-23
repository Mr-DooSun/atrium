// Picks Atrium's sidebar view the first time Atrium runs on a device, so a fresh install shows
// the agent tree without a trip to Settings → Sidebar. Done once per device: the choice is
// recorded in the device-scoped sidebar settings, and a later switch to Paseo's default sticks.
// While Paseo can't load Atrium (a failed build or reload) it falls back to its default sidebar and
// stays there; Atrium remembers whether its view was showing and, if no switch was seen, puts it back.
// Paseo added `client.sidebarView` after 0.16.1; on older hosts this does nothing.
import { useEffect } from "react";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { useSettings } from "@getpaseo/plugin/client";
import { sidebarSettings } from "../shared/sidebar/settings";
import { ATRIUM_SIDEBAR_VIEW, autoSelectAction, type SidebarViewController } from "./sidebar-auto-select-logic";

let controller: SidebarViewController | null = null;
// Several header rows (and several Atrium installations' rows share this device's settings) may
// mount at once; one pick per JS realm is enough.
let started = false;

export function registerSidebarAutoSelect(client: PluginClientContext): () => void {
  const view = (client as { sidebarView?: Partial<SidebarViewController> }).sidebarView;
  controller = view && typeof view.select === "function" ? {
    select: (id) => view.select!(id),
    ...(typeof view.isActive === "function" && typeof view.subscribe === "function"
      ? { isActive: (id: string) => view.isActive!(id), subscribe: (listener: () => void) => view.subscribe!(listener) } : {}),
  } : null;
  return () => { controller = null; };
}

/** Call from a component Paseo draws whichever sidebar view is shown (the sidebar header rows). */
export function useSidebarAutoSelect(): void {
  const settings = useSettings(sidebarSettings);
  useEffect(() => {
    const action = autoSelectAction(settings, controller, started);
    if (!action || settings.status !== "ready") return;
    const current = controller!;
    started = true;
    selecting = true;
    void (async () => {
      try {
        await current.select(ATRIUM_SIDEBAR_VIEW);
      } catch (error) {
        console.warn("[Atrium] Could not pick the Atrium sidebar view", error);
        return;
      } finally {
        selecting = false;
      }
      // A conflict (another window saved first) leaves it unmarked; the next launch picks again,
      // which is harmless while Atrium is still the selected view.
      await settings.save({ ...settings.values, sidebarViewChosen: true, sidebarViewActive: true }, settings.revision).catch(() => {});
    })();
  }, [settings]);
  useTrackActiveView(settings);
}

// Once per JS realm: the latest settings, and one listener recording what is showing.
let selecting = false;
let latest: ReturnType<typeof useSettings<typeof sidebarSettings.schema>> | null = null;
let tracking = false;

/** Records whether Atrium's view is showing whenever it changes while Atrium runs, so a switch
 * the user makes sticks and only a switch nobody saw (Paseo's fallback) is undone. */
function useTrackActiveView(settings: ReturnType<typeof useSettings<typeof sidebarSettings.schema>>): void {
  latest = settings;
  useEffect(() => {
    const current = controller;
    // Only after the decision above: the view seen on load may be Paseo's fallback.
    if (tracking || !current?.isActive || !current.subscribe || settings.status !== "ready" || settings.saving ||
        settings.values.sidebarViewChosen !== true) return;
    tracking = true;
    const record = () => {
      const s = latest;
      // Our own pick or restore in flight is not the user's switch.
      if (!s || s.status !== "ready" || s.saving || selecting) return;
      const active = current.isActive!(ATRIUM_SIDEBAR_VIEW);
      if (s.values.sidebarViewActive === active) return;
      void s.save({ ...s.values, sidebarViewActive: active }, s.revision).catch(() => {});
    };
    // Paseo selects asynchronously; read the state it settles in rather than the moment after load.
    const stop = current.subscribe(record);
    const first = setTimeout(record, 1_000);
    return () => { tracking = false; clearTimeout(first); stop(); };
  }, [settings.status === "ready" && !settings.saving && settings.values.sidebarViewChosen === true]); // eslint-disable-line react-hooks/exhaustive-deps
}
