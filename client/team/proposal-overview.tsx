import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useTranslation } from "@getpaseo/plugin/client";
import { SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { DEFAULT_TEAM_LIMITS, type AiSelection, type TeamComposition, type TeamRolePermissions } from "../../shared/team/model";
import type { Palette } from "../theme";
import { TeamAiSelect, type TeamProviderCatalog } from "./ai-select";
import { LIMIT_FIELDS, type TeamForm, type RoleForm } from "./form";
import { isTeamAiSelectionAvailable, selectedTeamModel } from "./ai-selection";
import { Action, Field, Note, TeamSection } from "./controls";
import { teamText } from "./strings";

/** Show actual profile IDs alongside friendly names (several accounts may share a display label). */
function profileName(catalog: TeamProviderCatalog, id: string): string {
  const provider = catalog.providers.find(entry => entry.id === id);
  return provider && provider.label !== id ? `${provider.label} (${id})` : id;
}

interface RoleEditor {
  disabled: boolean;
  onAiChange(ai: AiSelection): void;
  onInstructionsChange(instructions: string): void;
  onNameChange?(name: string): void;
  onPermissionsChange?(permissions: TeamRolePermissions): void;
  onRemove?(): void;
}

function ProposalRole({ title, ai, instructions, permissions, leader = false, catalog, p, edit }: {
  title: string; ai: AiSelection | null; instructions: string; permissions?: TeamRolePermissions;
  leader?: boolean; catalog: TeamProviderCatalog; p: Palette; edit?: RoleEditor;
}) {
  const { t } = useTranslation(teamText);
  const [expanded, setExpanded] = useState(!!edit && !title.trim());
  const provider = ai && catalog.providers.find(entry => entry.id === ai.providerId);
  const model = provider && ai && selectedTeamModel(provider, ai.modelId);
  const modelLabel = model?.label ?? ai?.modelId ?? (ai ? t("providerDefault") : t("selectProvider"));
  const available = catalog.state !== "ready" || isTeamAiSelectionAvailable(catalog.providers, ai);
  const reasoning = model?.thinkingOptions.find(entry => entry.id === ai?.thinkingOptionId)?.label ?? ai?.thinkingOptionId;
  const mode = provider?.modes.find(entry => entry.id === ai?.modeId)?.label ?? ai?.modeId;
  const heading = title.trim() || t("roleName");
  const expansionLabel = expanded ? t("directoryHideDetails") : edit ? t("manualEdit") : t("directoryDetails");
  return <View style={{ backgroundColor: p.background, borderWidth: 1, borderColor: leader ? p.running : p.guide, borderRadius: 10, overflow: "hidden", minWidth: 0 }}>
    <Pressable accessibilityRole="button" accessibilityLabel={`${heading} · ${expansionLabel}`}
      accessibilityState={{ expanded }} onPress={() => setExpanded(value => !value)}
      style={({ pressed }) => ({ padding: 12, gap: 6, minHeight: 44, backgroundColor: pressed ? p.pressed : p.background })}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
          <Text style={{ color: p.foreground, fontSize: 15, lineHeight: 20, fontWeight: "700" }}>{heading}</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
            <Text style={{ color: p.foreground, fontSize: 12, fontWeight: "600", flexShrink: 1, paddingHorizontal: 7, paddingVertical: 3, borderRadius: 5, backgroundColor: p.hover }}>{modelLabel}</Text>
            <Text selectable style={{ color: p.muted, fontSize: 12, lineHeight: 17, flexShrink: 1 }}>{ai ? profileName(catalog, ai.providerId) : t("selectedUnavailable")}</Text>
          </View>
        </View>
        <Text style={{ color: edit && !expanded ? p.running : p.muted, fontSize: 12, fontWeight: "600" }}>{edit ? expansionLabel + (expanded ? " ▾" : " ▸") : expanded ? "▾" : "▸"}</Text>
      </View>
      {!expanded && !!instructions.trim() && <Text numberOfLines={2} style={{ color: p.muted, fontSize: 13, lineHeight: 19 }}>{instructions}</Text>}
      {!available && <Note error p={p}>{t("selectedUnavailable")}</Note>}
    </Pressable>
    {expanded && <View style={{ padding: 12, gap: 8, borderTopWidth: 1, borderTopColor: p.guide }}>
      {edit ? <>
        {edit.onNameChange && <Field label={t("roleName")} p={p} value={title} onChange={edit.onNameChange} disabled={edit.disabled} />}
        <TeamAiSelect catalog={catalog} value={ai} onChange={edit.onAiChange} disabled={edit.disabled} />
        <Field label={t("instructions")} p={p} value={instructions} onChange={edit.onInstructionsChange} multiline disabled={edit.disabled} />
        {permissions && edit.onPermissionsChange && <>
          <SettingsSwitch label={t("canDelegate")} value={permissions.canDelegate} disabled={edit.disabled}
            onValueChange={(canDelegate) => edit.onPermissionsChange?.({ ...permissions, canDelegate })} />
          <SettingsSwitch label={t("canCreateWorktree")} value={permissions.canCreateWorktree} disabled={edit.disabled}
            onValueChange={(canCreateWorktree) => edit.onPermissionsChange?.({ ...permissions, canCreateWorktree })} />
        </>}
        {edit.onRemove && <Action label={t("removeRole")} p={p} danger compact disabled={edit.disabled} onPress={edit.onRemove} />}
      </> : <>
      {!!instructions.trim() && <Text selectable style={{ color: p.foreground, fontSize: 13, lineHeight: 20 }}>{instructions}</Text>}
      <Note p={p}>{`${t("reasoning")} · ${reasoning ?? t("providerDefault")}`}</Note>
      <Note p={p}>{`${t("mode")} · ${mode ?? t("providerDefault")}`}</Note>
      {permissions && <>
        <Note p={p}>{`${t("canDelegate")} · ${t(permissions.canDelegate ? "permissionAllowed" : "permissionDenied")}`}</Note>
        <Note p={p}>{`${t("canCreateWorktree")} · ${t(permissions.canCreateWorktree ? "permissionAllowed" : "permissionDenied")}`}</Note>
      </>}
      </>}
    </View>}
  </View>;
}

interface ProposalEditor {
  form: TeamForm;
  disabled: boolean;
  onPatch(values: Partial<TeamForm>): void;
  onRolePatch(id: string, values: Partial<RoleForm>): void;
  onAddRole(): void;
  onRemoveRole(id: string): void;
}

export function TeamProposalOverview({ composition, catalog, p, editor }: {
  composition: TeamComposition; catalog: TeamProviderCatalog; p: Palette; editor?: ProposalEditor;
}) {
  const { t } = useTranslation(teamText);
  const [goalExpanded, setGoalExpanded] = useState(false);
  const [limitsExpanded, setLimitsExpanded] = useState(false);
  const shown = editor?.form ?? composition;
  const profileCounts = new Map<string, number>();
  for (const ai of [shown.leaderAi, ...shown.roles.map(role => role.ai)]) {
    if (ai) profileCounts.set(ai.providerId, (profileCounts.get(ai.providerId) ?? 0) + 1);
  }
  const labels = { concurrentMembers: t("maxConcurrent"), totalMembers: t("maxTotal"), delegationDepth: t("maxDepth") };
  const limits = LIMIT_FIELDS.map(key => ({ key, label: labels[key], value: shown.limits[key] }));
  return <View testID="team-proposal-overview" style={{ gap: 16 }}>
    <View style={{ borderWidth: 1, borderColor: p.guide, borderRadius: 10, backgroundColor: p.hover, padding: 14, gap: 10 }}>
      <View style={{ gap: 4 }}>
        <Note p={p}>{t("goal")}</Note>
        <Text style={{ color: p.foreground, fontSize: 19, fontWeight: "700", lineHeight: 26 }}>{shown.name || t("teamName")}</Text>
      </View>
      <Pressable accessibilityRole="button" accessibilityLabel={t(goalExpanded ? "directoryHideDetails" : editor ? "manualEdit" : "directoryDetails")}
        accessibilityState={{ expanded: goalExpanded }} onPress={() => setGoalExpanded(value => !value)} style={{ gap: 4, minHeight: 44 }}>
        <Text selectable={goalExpanded} numberOfLines={goalExpanded ? undefined : 3} style={{ color: p.foreground, fontSize: 14, lineHeight: 21 }}>{shown.goal}</Text>
        <Text style={{ color: p.muted, fontSize: 12, lineHeight: 18 }}>{t(goalExpanded ? "directoryHideDetails" : editor ? "manualEdit" : "directoryDetails")} {goalExpanded ? "▾" : "▸"}</Text>
      </Pressable>
      {goalExpanded && editor && <View style={{ gap: 8 }}>
        <Field label={t("teamName")} p={p} value={shown.name} disabled={editor.disabled} onChange={name => editor.onPatch({ name })} />
        <Field label={t("goal")} p={p} value={shown.goal} disabled={editor.disabled} multiline onChange={goal => editor.onPatch({ goal })} />
      </View>}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {[...profileCounts].map(([id, count]) => <View key={id} style={{ borderRadius: 6, backgroundColor: p.background, borderWidth: 1, borderColor: p.guide, paddingHorizontal: 8, paddingVertical: 5, maxWidth: "100%" }}>
          <Text style={{ color: p.foreground, fontSize: 12, lineHeight: 17 }}>{profileName(catalog, id)} · {count}</Text>
        </View>)}
      </View>
    </View>
    <TeamSection p={p} title={t("leader")}>
      <ProposalRole leader title={t("leader")} ai={shown.leaderAi} instructions={shown.leaderInstructions} catalog={catalog} p={p}
        edit={editor && { disabled: editor.disabled, onAiChange: leaderAi => editor.onPatch({ leaderAi, leaderAiSource: "user" }), onInstructionsChange: leaderInstructions => editor.onPatch({ leaderInstructions }) }} />
    </TeamSection>
    <TeamSection p={p} title={`${t("roles")} · ${shown.roles.length}`}>
      {shown.roles.map(role => <ProposalRole key={role.id} title={role.name} ai={role.ai} instructions={role.instructions} permissions={role.permissions} catalog={catalog} p={p}
        edit={editor && { disabled: editor.disabled, onAiChange: ai => editor.onRolePatch(role.id, { ai }),
          onNameChange: name => editor.onRolePatch(role.id, { name }), onInstructionsChange: instructions => editor.onRolePatch(role.id, { instructions }),
          onPermissionsChange: permissions => editor.onRolePatch(role.id, { permissions }), onRemove: () => editor.onRemoveRole(role.id) }} />)}
      {shown.roles.length === 0 && <Note p={p}>{t("noRoles")}</Note>}
      {editor && <Action label={t("addRole")} p={p} compact disabled={editor.disabled} onPress={editor.onAddRole} />}
    </TeamSection>
    <TeamSection p={p} title={t("limits")}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {limits.map(({ label, value }) => <View key={label} style={{ flexBasis: 120, flexGrow: 1, minWidth: 0, gap: 4, padding: 10, borderWidth: 1, borderColor: p.guide, borderRadius: 8, backgroundColor: p.hover }}>
          <Text style={{ color: p.foreground, fontSize: 15, fontWeight: "600" }}>{value ?? t("unlimited")}</Text>
          <Text style={{ color: p.muted, fontSize: 12, lineHeight: 17 }}>{label}</Text>
        </View>)}
      </View>
      {editor && <>
        <Action label={t(limitsExpanded ? "directoryHideDetails" : "manualEdit")} p={p} compact onPress={() => setLimitsExpanded(value => !value)} />
        {limitsExpanded && <View style={{ gap: 8 }}>
          {limits.map(({ key, label, value }) => <View key={key} style={{ gap: 4 }}>
            <SettingsSwitch label={label + " · " + t("unlimited")} disabled={editor.disabled} value={value === null}
              onValueChange={(unlimited) => editor.onPatch({ limits: { ...editor.form.limits, [key]: unlimited ? null : String(DEFAULT_TEAM_LIMITS[key]) } })} />
            {value !== null && <Field label={label} p={p} value={String(value)} numeric disabled={editor.disabled}
              onChange={next => editor.onPatch({ limits: { ...editor.form.limits, [key]: next } })} />}
          </View>)}
        </View>}
      </>}
    </TeamSection>
  </View>;
}
