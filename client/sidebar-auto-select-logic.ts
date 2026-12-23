// The decision behind sidebar-auto-select.ts, free of React and Paseo imports so tests can load it.
export const ATRIUM_SIDEBAR_VIEW = "atrium";

export interface SidebarViewController {
  select(viewId: string): Promise<void>;
  /** Absent on Paseo versions without it; then the view is never restored, only picked once. */
  isActive?(viewId: string): boolean;
  subscribe?(listener: () => void): () => void;
}

type AutoSelectSettings =
  | { status: "ready"; saving: boolean; values: { sidebarViewChosen?: boolean; sidebarViewActive?: boolean } }
  | { status: "loading" | "error" | "invalid"; saving?: boolean };

/** What this render should do about the sidebar view: pick it for the first time, put it back
 * after Paseo fell back while Atrium was down, or nothing. */
export function autoSelectAction(settings: AutoSelectSettings, controller: SidebarViewController | null, started: boolean): "pick" | "restore" | null {
  if (controller === null || started || settings.status !== "ready" || settings.saving) return null;
  if (settings.values.sidebarViewChosen !== true) return "pick";
  // Showing when Atrium last ran and not showing now: no switch was seen, so Paseo made it.
  if (settings.values.sidebarViewActive === true && controller.isActive && !controller.isActive(ATRIUM_SIDEBAR_VIEW)) return "restore";
  return null;
}

/** Whether this render should pick Atrium's view now (first pick only; kept for callers and tests). */
export function shouldAutoSelect(settings: AutoSelectSettings, controller: SidebarViewController | null, started: boolean): boolean {
  return autoSelectAction(settings, controller, started) === "pick";
}
