export const sidebarFeatureDefaults = {
  showSubagents: true,
  showWorktreeBadges: true,
  showRecentlyArchived: true,
  showPanes: true,
} satisfies Record<string, boolean>;

export type SidebarFeature = keyof typeof sidebarFeatureDefaults;
export type SidebarFeatures = Record<SidebarFeature, boolean>;

type SidebarFeatureSettings =
  | { status: "ready"; values: Partial<SidebarFeatures> }
  | { status: "loading" | "error" | "invalid" };

/** Keep the default sidebar visible while settings load or if they cannot be read. */
export function sidebarFeatures(settings: SidebarFeatureSettings): SidebarFeatures {
  const values = settings.status === "ready" ? settings.values : undefined;
  return {
    showSubagents: values?.showSubagents ?? sidebarFeatureDefaults.showSubagents,
    showWorktreeBadges: values?.showWorktreeBadges ?? sidebarFeatureDefaults.showWorktreeBadges,
    showRecentlyArchived: values?.showRecentlyArchived ?? sidebarFeatureDefaults.showRecentlyArchived,
    showPanes: values?.showPanes ?? sidebarFeatureDefaults.showPanes,
  };
}
