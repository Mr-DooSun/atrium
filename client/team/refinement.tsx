import type { Ref } from "react";
import { ActivityIndicator, Text, View, type TextInput as NativeTextInput, type ViewProps } from "react-native";
import { useTranslation } from "@getpaseo/plugin/client";
import type { TeamRecord } from "../../shared/team/model";
import type { Palette } from "../theme";
import { Action, Field, Note } from "./controls";
import { teamText } from "./strings";

/** The currently saved draft is the source of truth, not the planner's earlier reply. */
export function buildRefinementPrompt(message: string): string {
  return [
    "The user requests changes to the team draft for review (not execution).",
    "Read the latest saved draft with team_roster. Apply only the requested changes, preserving other role IDs, AI settings and instructions unless the user requests otherwise. Respect the configured limits.",
    "For requested AI changes, use the current providerCatalog returned by team_roster. Select exact available provider/profile, model, effort and mode IDs appropriate to each role. When only the account profile changes, keep that role's model, effort and mode; the server keeps them or adjusts them and reports it as adjusted (a mode it cannot map is left as atrium:choose-mode and blocks the start); mention adjusted values in your summary and choose an explicit mode where needed. For Claude choose the profiles with the highest usable quota headroom; set preserveProfileAssignments only if the user explicitly requests exact account profiles. Do not copy the planner or leader AI automatically. If the user explicitly requests a different lead model/profile, or team_roster shows leaderAi null (lead not chosen yet), supply leaderAi to team_propose. Use each group's teamDefaultModeId as the mode for new roles and a new lead unless the user asks otherwise. Use both Claude and GPT/Codex when requested or when useful, and respect explicit user preferences. If the catalog is unavailable, retry team_roster instead of guessing.",
    "Add, merge or remove roles only as the request requires; there is no fixed role template.",
    "Save the revised composition with team_propose, then summarize what changed in the user's language. Do not start agents or implement the project. Ask for clarification if the request cannot be applied, rather than claim an unsaved change.",
    "User request:",
    message.trim(),
  ].join("\n\n");
}

/** Retry an empty/failed proposal even if the planner was created by an older plugin version. */
export function buildProposalRetryPrompt(): string {
  return buildRefinementPrompt(
    "Generate a concrete team proposal for the saved feature goal. Use the current provider catalog and as many roles as the work actually needs (one is fine for a small change); there is no fixed role template. Choose a lead AI suited to the goal with leaderAi, and if nameSource is \"auto\" give a short teamName. When both Claude and GPT/Codex are available, prefer a role-suitable mix unless there is a specific reason not to. Inspect any additional project context only if necessary. Submit the proposal now.",
  );
}

export function canRequestRefinement({ record, disabled, dirty, revising, message }: {
  record: TeamRecord | null; disabled: boolean; dirty: boolean; revising: boolean; message: string;
}): boolean {
  return !disabled && !dirty && !revising && Boolean(message.trim()) && record?.status === "draft" &&
    !!record.planner?.agentId && ["idle", "failed"].includes(record.planner.status) && !record.planner.pendingMessage;
}

export function TeamRefinement({ p, message, onMessageChange, onSend, onOpenConversation, onClose, onLayout, inputRef, disabled, revising, unsaved }: {
  p: Palette;
  message: string;
  onMessageChange(message: string): void;
  onSend(): void;
  onOpenConversation?: () => void;
  onClose?: () => void;
  onLayout?: ViewProps["onLayout"];
  inputRef?: Ref<NativeTextInput>;
  disabled: boolean;
  revising: boolean;
  unsaved: boolean;
}) {
  const { t } = useTranslation(teamText);
  const locked = disabled || revising || unsaved;
  return <View onLayout={onLayout} style={{ gap: 12, borderWidth: 1, borderColor: p.guide, borderRadius: 12, padding: 16, backgroundColor: p.background, minWidth: 0 }}>
    <Text accessibilityRole="header" style={{ color: p.foreground, fontWeight: "600", fontSize: 15, lineHeight: 21 }}>{t("refinementTitle")}</Text>
    <Note p={p}>{t("refinementHint")}</Note>
    <Field inputRef={inputRef} label={t("plannerMessage")} p={p} value={message} onChange={onMessageChange} disabled={locked}
      placeholder={t("refinementPlaceholder")} multiline />
    {unsaved && <Note p={p}>{t("refinementUnsaved")}</Note>}
    {revising && <View accessibilityRole="alert" style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      <ActivityIndicator size="small" color={p.running} /><Note p={p}>{t("refinementProgress")}</Note>
    </View>}
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
      <Action label={t("refinementSend")} p={p} primary compact disabled={locked || !message.trim()} onPress={() => {
        if (!locked && message.trim()) onSend();
      }} />
      {onOpenConversation && <Action label={t("refinementConversation")} p={p} quiet compact onPress={onOpenConversation} />}
      {onClose && <Action label={t("cancel")} p={p} quiet compact disabled={revising} onPress={onClose} />}
    </View>
  </View>;
}
