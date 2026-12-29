// An ended team's temporary folder under its row, and the confirmation before anything that
// cannot be brought back is deleted.
import { Text, View } from "react-native";
import { useTranslation } from "@getpaseo/plugin/client";
import { Modal, ScrollView } from "@getpaseo/plugin/client/ui";
import { knownTempReason, type TeamTempFolder } from "../../shared/team/temp-rpc";
import type { Palette } from "../theme";
import { RADIUS, SPACE, TYPE } from "../tokens";
import { Action, Note } from "./controls";
import { freesText } from "./disk-usage-logic";
import { formatBytes, isCleaning, keptReasonKey, TEMP_REASON_KEYS, tempStatusKey } from "./temp-folder-logic";
import type { TempDialog, TempRun } from "./use-temp-folders";
import { teamText } from "./strings";

export function TempFolderSection({ folder, run, disabled, p, onClean, onResume }: {
  folder: TeamTempFolder; run: TempRun | null; disabled: boolean; p: Palette; onClean(): void; onResume(): void;
}) {
  const { t, locale } = useTranslation(teamText);
  const cleaning = isCleaning(folder) || run === "running";
  const status = run === "running" ? "tempCleaning" : tempStatusKey(folder, run === "done");
  const deleted = status === "tempDeleted";
  const size = deleted ? null : formatBytes(folder.bytes, locale);
  const frees = size && freesText(folder, size, bytes => formatBytes(bytes, locale)!);
  const example = (value: string) => value === "." ? t("tempRoot") : value;
  return <View testID="team-temp-folder" style={{ marginLeft: 36, marginBottom: SPACE.md, padding: SPACE.md, gap: SPACE.sm, borderRadius: RADIUS.md, backgroundColor: p.hover }}>
    <Text style={{ color: p.foreground, ...TYPE.control, fontWeight: "600" }}>{t("tempTitle") + (size ? " · " + t("tempSize", { size }) : "") + (frees ? " · " + t(frees.key, { size: frees.size }) : "")}</Text>
    <Note p={p} error={status === "tempFailed" || status === "tempInterrupted"}>{t(status)}</Note>
    {!cleaning && status === "tempKeptOnly" && folder.kept!.items.map(item => <View key={item.path} style={{ gap: SPACE.xxs }}>
      <Text selectable style={{ color: p.foreground, ...TYPE.control }}>{item.path}</Text>
      <Text style={{ color: p.muted, ...TYPE.meta }}>{item.reasons.map(reason => t(keptReasonKey(reason))).join(" ")}</Text>
    </View>)}
    {!cleaning && status === "tempKeptOnly" && folder.kept!.total > folder.kept!.items.length && <Note p={p}>{t("tempMoreRepositories", { n: folder.kept!.total - folder.kept!.items.length })}</Note>}
    {!cleaning && !deleted && status !== "tempKeptOnly" && folder.reasons.map(reason => <View key={reason.code} style={{ gap: SPACE.xxs }}>
      <Note p={p}>{"• " + t(TEMP_REASON_KEYS[knownTempReason(reason.code)]) + (reason.count > 1 ? " (" + reason.count + ")" : "")}</Note>
      {reason.examples.length > 0 && <Text style={{ color: p.muted, ...TYPE.meta, marginLeft: SPACE.md }}>{reason.examples.map(example).join(", ")}</Text>}
    </View>)}
    {!deleted && !!folder.path && <Text selectable style={{ color: p.muted, ...TYPE.meta }}>{folder.path}</Text>}
    {run === "failed" && <Note p={p} error>{t("tempRequestFailed")}</Note>}
    {!deleted && (folder.interruptedToken
      ? <Action p={p} compact danger label={t("tempResume")} disabled={disabled || cleaning} onPress={onResume} />
      : <Action p={p} compact label={t("tempClean")} disabled={disabled || cleaning} onPress={onClean} />)}
  </View>;
}

export function TempConfirmDialog({ dialog, valid, teamName, disabled, p, onCancel, onConfirm }: {
  dialog: TempDialog | null; valid: boolean; teamName: string; disabled: boolean; p: Palette; onCancel(): void; onConfirm(): void;
}) {
  const { t, locale } = useTranslation(teamText);
  const resume = dialog?.kind === "resume";
  const repositories = dialog?.folder.noRemoteRepositories;
  const size = dialog ? formatBytes(dialog.folder.bytes, locale) : null;
  const title = t(resume ? "tempResume" : "tempConfirmTitle");
  const when = (iso: string | null) => iso && Number.isFinite(Date.parse(iso)) ? t("tempLastCommit", { time: new Date(iso).toLocaleString(locale) }) : "";
  return <Modal title={title} open={!!dialog} onOpenChange={open => { if (!open) onCancel(); }}>
    <Modal.Content>
      {dialog && <Text style={{ color: p.foreground, ...TYPE.heading }}>{[teamName, size && t("tempSize", { size })].filter(Boolean).join(" · ")}</Text>}
      {dialog?.changed && <Note p={p} error>{t("tempChangedAsk")}</Note>}
      {dialog && <Note p={p}>{t(resume ? "tempResumeHint" : "tempConfirmHint")}</Note>}
      {!resume && repositories && <>
        <Note p={p}>{t("tempRepositories", { n: repositories.total })}</Note>
        <ScrollView style={{ maxHeight: 240, flexGrow: 0, flexShrink: 1 }} contentContainerStyle={{ gap: SPACE.sm }}>
          {repositories.items.map(repository => <View key={repository.path} style={{ gap: SPACE.xxs }}>
            <Text style={{ color: p.foreground, ...TYPE.control }}>{repository.path === "." ? t("tempRoot") : repository.path}</Text>
            <Text style={{ color: p.muted, ...TYPE.meta }}>{[t("tempCommits", { n: repository.commits }), when(repository.lastCommitAt)].filter(Boolean).join(" · ")}</Text>
          </View>)}
          {repositories.total > repositories.items.length && <Note p={p}>{t("tempMoreRepositories", { n: repositories.total - repositories.items.length })}</Note>}
        </ScrollView>
      </>}
      {dialog && !valid && <Note p={p} error>{t("tempStale")}</Note>}
      <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: SPACE.sm }}>
        <Action p={p} label={t("cancel")} onPress={onCancel} />
        <Action p={p} danger label={t(resume ? "tempResume" : "tempConfirmDelete")} disabled={disabled || !valid} onPress={onConfirm} />
      </View>
    </Modal.Content>
  </Modal>;
}
