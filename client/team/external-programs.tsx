// The settings screen for other programs that may run teams (docs/external-team-api.md, section 3).
// The token exists only in this screen's state until it is put away.
import { useRpc, useTranslation, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import {
  copyText, SettingsAction, SettingsCard, SettingsInput, SettingsRow, SettingsSection, SettingsSwitch, useToast, type SettingsInputHandle,
} from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import {
  addExternalProgram, EXTERNAL_PROGRAM_NAME_MAX, enableExternalPrograms, readExternalPrograms, removeExternalProgram, renewExternalToken,
  type ExternalProgramsErrorCode, type ExternalProgramsResult, type ExternalProgramSummary, type ExternalTokenResult,
} from "../../shared/team/external-programs-rpc";
import { TYPE } from "../tokens";
import { MONO } from "./map-look";
import { teamText } from "./strings";

const errorText = {
  "storage-error": "extStorage", "name-taken": "extNameTaken", "too-many": "extTooMany", "not-found": "extGone",
} as const satisfies Record<ExternalProgramsErrorCode, string>;
type ErrorText = (typeof errorText)[ExternalProgramsErrorCode] | "extFailed";

export function ExternalProgramsSettings({ theme }: PluginSurfaceProps) {
  const { t, locale } = useTranslation(teamText);
  const toast = useToast();
  const read = useRpc(readExternalPrograms);
  const enable = useRpc(enableExternalPrograms);
  const add = useRpc(addExternalProgram);
  const renew = useRpc(renewExternalToken);
  const remove = useRpc(removeExternalProgram);
  const [state, setState] = useState<{ enabled: boolean; programs: ExternalProgramSummary[] } | null>(null);
  const [error, setError] = useState<ErrorText | null>(null);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState("");
  const [issued, setIssued] = useState<{ programId: string; token: string } | null>(null);
  const [asking, setAsking] = useState<{ id: string; action: "renew" | "remove" } | null>(null);
  const input = useRef<SettingsInputHandle>(null);
  const alive = useRef(true);

  const run = useCallback(async (call: () => Promise<ExternalProgramsResult | ExternalTokenResult>): Promise<boolean> => {
    setBusy(true);
    try {
      const result = await call();
      if (!alive.current) return false;
      if (result.status === "error") { setError(errorText[result.code]); return false; }
      setState({ enabled: result.enabled, programs: result.programs });
      if (result.status === "issued") setIssued({ programId: result.programId, token: result.token });
      setError(null);
      return true;
    } catch {
      if (alive.current) setError("extFailed");
      return false;
    } finally { if (alive.current) setBusy(false); }
  }, []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { alive.current = true; void run(() => read({})); return () => { alive.current = false; }; }, []);

  const locked = busy || !state;
  const wanted = name.trim();
  const nameError = error === "extNameTaken" || error === "extTooMany" ? t(error) : null;
  const issuedName = issued && state?.programs.find(program => program.id === issued.programId)?.name;
  const addProgram = async () => {
    if (await run(() => add({ name: wanted }))) { setName(""); input.current?.replaceText(""); }
  };
  const confirm = async (id: string, action: "renew" | "remove") => {
    setAsking(null);
    if (await run(() => action === "renew" ? renew({ id }) : remove({ id })) && action === "remove")
      setIssued(current => current?.programId === id ? null : current);
  };
  const copy = async (token: string) => {
    try { await copyText(token); toast.show(t("extCopied"), { variant: "success" }); }
    catch { toast.error(t("extCopyFailed")); }
  };

  return (
    <View>
      <SettingsSection title={t("extTitle")}>
        <SettingsCard>
          <SettingsSwitch
            label={t("extAllow")} hint={t("extAllowHint")} value={state?.enabled ?? false} disabled={locked}
            onValueChange={enabled => { void run(() => enable({ enabled })); }}
          />
          {error && !nameError ? <View accessibilityRole="alert"><SettingsRow label={t(error)} /></View> : null}
          {!state && error ? <SettingsAction label={t("extPrograms")} actionLabel={t("tempReload")} disabled={busy} onPress={() => { void run(() => read({})); }} /> : null}
        </SettingsCard>
      </SettingsSection>

      {issued && issuedName ? (
        <SettingsSection title={t("extTokenTitle", { name: issuedName })}>
          <SettingsCard>
            <SettingsAction label={t("extTokenHint")} actionLabel={t("extCopy")} onPress={() => { void copy(issued.token); }} />
            <View style={{ paddingHorizontal: 16, paddingVertical: 12 }}>
              <Text selectable style={{ color: theme.colors.foreground, ...TYPE.body, fontFamily: MONO }}>{issued.token}</Text>
            </View>
            <SettingsAction label="" actionLabel={t("extTokenDone")} onPress={() => setIssued(null)} />
          </SettingsCard>
        </SettingsSection>
      ) : null}

      <SettingsSection title={t("extAdd")}>
        <SettingsCard>
          <SettingsInput ref={input} label={t("extName")} error={nameError} disabled={locked} onChangeText={value => { setName(value); setError(null); }} />
          <SettingsAction
            label={t("extWarningTitle")} hint={t("extWarning")} actionLabel={t("extAddAction")}
            disabled={locked || !wanted || wanted.length > EXTERNAL_PROGRAM_NAME_MAX} onPress={() => { void addProgram(); }}
          />
        </SettingsCard>
      </SettingsSection>

      {state ? (
        <SettingsSection title={t("extPrograms")}>
          <SettingsCard>
            {state.programs.length ? null : <SettingsRow label={t("extNone")} />}
            {state.programs.map(program => {
              const action = asking?.id === program.id ? asking.action : null;
              const issuedAt = t("extIssued", { date: new Date(program.tokenIssuedAt).toLocaleDateString(locale) });
              // The button that asks turns into the one that takes it back, so a double press changes nothing.
              const press = (button: "renew" | "remove") => {
                if (!action) setAsking({ id: program.id, action: button });
                else if (action === button) setAsking(null);
                else void confirm(program.id, action);
              };
              const text = (button: "renew" | "remove") =>
                !action ? button === "renew" ? "extRenew" : "extRemove" : action === button ? "extKeep" : action === "renew" ? "extRenewNow" : "extRemoveNow";
              return (
                <View key={program.id}>
                  <SettingsAction
                    label={program.name} hint={action ? t(action === "renew" ? "extRenewHint" : "extRemoveHint") : issuedAt}
                    actionLabel={t(text("renew"))} disabled={locked} onPress={() => press("renew")}
                  />
                  <SettingsAction label="" actionLabel={t(text("remove"))} disabled={locked} onPress={() => press("remove")} />
                </View>
              );
            })}
          </SettingsCard>
        </SettingsSection>
      ) : null}
    </View>
  );
}
