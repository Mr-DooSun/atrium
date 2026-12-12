export const sidebarFeatureDefaults = {
  showSubagents: true,
  showWorktreeBadges: true,
  showRecentlyArchived: true,
  showPanes: true,
} satisfies Record<string, boolean>;

export type SidebarFeature = keyof typeof sidebarFeatureDefaults;
export type SidebarFeatures = Record<SidebarFeature, boolean>;

/** Visibility follows device preferences and defaults to the existing sidebar while they load. */
export function sidebarFeatures(values?: Partial<SidebarFeatures>): SidebarFeatures {
  return {
    showSubagents: values?.showSubagents ?? sidebarFeatureDefaults.showSubagents,
    showWorktreeBadges: values?.showWorktreeBadges ?? sidebarFeatureDefaults.showWorktreeBadges,
    showRecentlyArchived: values?.showRecentlyArchived ?? sidebarFeatureDefaults.showRecentlyArchived,
    showPanes: values?.showPanes ?? sidebarFeatureDefaults.showPanes,
  };
}
