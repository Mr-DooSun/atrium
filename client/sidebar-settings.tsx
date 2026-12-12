import { useSettings, useTranslation } from "@getpaseo/plugin/client";
import { SettingsCard, SettingsSection, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { sidebarSettings } from "../shared/sidebar/settings";
import { sidebarFeatures, type SidebarFeature } from "../shared/sidebar/settings-logic";
import { sidebarText } from "./sidebar-strings";

const features: readonly SidebarFeature[] = ["showSubagents", "showWorktreeBadges", "showRecentlyArchived", "showPanes"];

export function SidebarSettings() {
  const { t } = useTranslation(sidebarText);
  const settings = useSettings(sidebarSettings);
  const values = sidebarFeatures(settings.status === "ready" ? settings.values : undefined);
  return (
    <SettingsSection title={t("sidebarSettings")}>
      <SettingsCard>
        {features.map((key) => (
          <SettingsSwitch
            key={key}
            label={t(key)}
            hint={t(`${key}Hint`)}
            value={values[key]}
            disabled={settings.status !== "ready" || settings.saving}
            error={settings.saveError ?? (settings.status === "error" || settings.status === "invalid" ? settings.error : null)}
            onValueChange={(value) => {
              if (settings.status === "ready" && !settings.saving) {
                void settings.save({ ...settings.values, [key]: value }, settings.revision);
              }
            }}
          />
        ))}
      </SettingsCard>
    </SettingsSection>
  );
}
