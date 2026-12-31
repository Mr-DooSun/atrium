// The settings screen for other programs that may run teams (docs/external-team-api.md, section 3).
import { useRpc, useTranslation } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsRow, SettingsSection, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { enableExternalPrograms, readExternalPrograms, type ExternalProgramsResult } from "../../shared/team/external-programs-rpc";
import { teamText } from "./strings";

export function ExternalProgramsSettings() {
  const { t } = useTranslation(teamText);
  const read = useRpc(readExternalPrograms);
  const enable = useRpc(enableExternalPrograms);
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [error, setError] = useState<"extStorage" | "extFailed" | null>(null);
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);

  const run = useCallback(async (call: () => Promise<ExternalProgramsResult>): Promise<void> => {
    setBusy(true);
    try {
      const result = await call();
      if (!alive.current) return;
      if (result.status === "ready") setEnabled(result.enabled);
      setError(result.status === "ready" ? null : "extStorage");
    } catch { if (alive.current) setError("extFailed"); }
    finally { if (alive.current) setBusy(false); }
  }, []);
  const load = () => { void run(() => read({})); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { alive.current = true; load(); return () => { alive.current = false; }; }, []);

  return (
    <SettingsSection title={t("extTitle")}>
      <SettingsCard>
        <SettingsSwitch
          label={t("extAllow")} hint={t("extAllowHint")} value={enabled ?? false} disabled={busy || enabled === null}
          onValueChange={next => { void run(() => enable({ enabled: next })); }}
        />
        <SettingsRow label={t("extWarningTitle")} hint={t("extWarning")} />
        {error ? (
          <View accessibilityRole="alert">
            <SettingsAction label={t(error)} actionLabel={t("tempReload")} disabled={busy} onPress={load} />
          </View>
        ) : null}
      </SettingsCard>
    </SettingsSection>
  );
}
