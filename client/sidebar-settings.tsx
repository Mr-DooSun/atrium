import { useSettings, useTranslation } from "@getpaseo/plugin/client";
import { SettingsCard, SettingsRow, SettingsSection, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { View } from "react-native";
import { sidebarSettings } from "../shared/sidebar/settings";
import { sidebarFeatures, type SidebarFeature } from "../shared/sidebar/settings-logic";
import { sidebarText } from "./sidebar-strings";

const features: readonly SidebarFeature[] = ["showSubagents", "showWorktreeBadges", "showRecentlyArchived", "showPanes"];
type SettingKey = SidebarFeature | "collapseParentsByDefault";

export function SidebarSettings() {
  const { t } = useTranslation(sidebarText);
  const settings = useSettings(sidebarSettings);
  const values = sidebarFeatures(settings);
  const error = settings.saveError ?? (settings.status === "error" || settings.status === "invalid" ? settings.error : null);
  const disabled = settings.status !== "ready" || settings.saving;
  const save = (key: SettingKey, value: boolean) => {
    if (settings.status === "ready" && !settings.saving) {
      void settings.save({ ...settings.values, [key]: value }, settings.revision);
    }
  };
  return (
    <SettingsSection title={t("sidebarSettings")}>
      <SettingsCard>
        {features.map((key) => (
          <SettingsSwitch
            key={key}
            label={t(key)}
            hint={t(`${key}Hint`)}
            value={values[key]}
            disabled={disabled}
            onValueChange={(value) => save(key, value)}
          />
        ))}
        <SettingsSwitch
          label={t("collapseParentsByDefault")}
          value={settings.status === "ready" && settings.values.collapseParentsByDefault}
          disabled={disabled}
          onValueChange={(value) => save("collapseParentsByDefault", value)}
        />
        {error ? <View accessibilityRole="alert"><SettingsRow label={error} /></View> : null}
      </SettingsCard>
    </SettingsSection>
  );
}
