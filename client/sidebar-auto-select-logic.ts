// The decision behind sidebar-auto-select.ts, free of React and Paseo imports so tests can load it.
export const ATRIUM_SIDEBAR_VIEW = "atrium";

export interface SidebarViewController {
  select(viewId: string): Promise<void>;
}

type AutoSelectSettings =
  | { status: "ready"; saving: boolean; values: { sidebarViewChosen?: boolean } }
  | { status: "loading" | "error" | "invalid"; saving?: boolean };

/** Whether this render should pick Atrium's view now. */
export function shouldAutoSelect(settings: AutoSelectSettings, controller: SidebarViewController | null, started: boolean): boolean {
  return controller !== null && !started && settings.status === "ready" && !settings.saving && settings.values.sidebarViewChosen !== true;
}
