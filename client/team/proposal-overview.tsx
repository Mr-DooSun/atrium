import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useTranslation } from "@getpaseo/plugin/client";
import { Icon, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { type AiSelection, type TeamComposition, type TeamRolePermissions } from "../../shared/team/model";
import type { Palette } from "../theme";
import { TeamAiSelect, type TeamProviderCatalog } from "./ai-select";
import { LIMIT_FIELDS, aiAdjustmentFields, type TeamForm, type RoleForm } from "./form";
import { isTeamAiSelectionAvailable, selectedTeamModel } from "./ai-selection";
import { Action, Field, Note, TeamSection } from "./controls";
import { teamText } from "./strings";

/** Exact profile IDs remain visible because several accounts can share a friendly name. */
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
  removeDisabled?: boolean;
}

/** A roster row, not a separate dashboard card. The entire row expands for model and role edits. */
function ProposalRole({ title, ai, instructions, permissions, leader = false, catalog, p, edit, adjusted = [] }: {
  title: string; ai: AiSelection | null; instructions: string; permissions?: TeamRolePermissions;
  leader?: boolean; catalog: TeamProviderCatalog; p: Palette; edit?: RoleEditor; adjusted?: readonly ("model" | "thinking" | "mode")[];
}) {
  const { t } = useTranslation(teamText);
  const [expanded, setExpanded] = useState(!!edit && !title.trim());
  const provider = ai && catalog.providers.find(entry => entry.id === ai.providerId);
  const model = provider && ai && selectedTeamModel(provider, ai.modelId);
  const modelLabel = model?.label ?? ai?.modelId ?? (ai ? t("providerDefault") : t("selectProvider"));
  // An unchosen lead is not an unavailable one; the selector below asks for a profile instead.
  const available = catalog.state !== "ready" || !ai || isTeamAiSelectionAvailable(catalog.providers, ai);
  const reasoning = model?.thinkingOptions.find(entry => entry.id === ai?.thinkingOptionId)?.label ?? ai?.thinkingOptionId;
  const mode = provider?.modes.find(entry => entry.id === ai?.modeId)?.label ?? ai?.modeId;
  const heading = title.trim() || t("roleName");
  const expansionLabel = expanded ? t("directoryHideDetails") : edit && !edit.disabled ? t("manualEdit") : t("directoryDetails");
  return <View style={{ minWidth: 0, borderBottomWidth: 1, borderBottomColor: p.guide }}>
    <Pressable accessibilityRole="button" accessibilityLabel={`${heading} · ${expansionLabel}`}
      accessibilityState={{ expanded }} onPress={() => setExpanded(value => !value)}
      style={({ pressed }) => ({ paddingVertical: 12, paddingHorizontal: 14, gap: 6, minHeight: 56, backgroundColor: pressed ? p.pressed : leader ? p.hover : p.background })}>
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 12 }}>
        <View style={{ width: 36, height: 36, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: p.guide,
          borderRadius: 10, backgroundColor: p.background }}>
          <Icon name={leader ? "Network" : "Bot"} size={18} color={p.foreground} />
        </View>
        <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
          <Text style={{ color: p.foreground, fontSize: 15, lineHeight: 20, fontWeight: "700" }}>{heading}</Text>
          <Text style={{ color: p.muted, fontSize: 12, lineHeight: 17 }}>{modelLabel} · {ai ? profileName(catalog, ai.providerId) : t("selectProvider")}</Text>
          {!expanded && !!instructions.trim() && <Text numberOfLines={2} style={{ color: p.foreground, fontSize: 13, lineHeight: 19, marginTop: 2 }}>{instructions}</Text>}
          {!available && <Note error p={p}>{t("selectedUnavailable")}</Note>}
          {adjusted.length > 0 && <Note p={p}>{`${t("aiAdjusted")} ${adjusted.map(field => t(field === "thinking" ? "reasoning" : field)).join(" · ")}`}</Note>}
        </View>
        <Icon name={expanded ? "ChevronUp" : "ChevronDown"} size={16} color={p.muted} />
      </View>
    </Pressable>
    {expanded && <View style={{ padding: 16, gap: 16, borderTopWidth: 1, borderTopColor: p.guide, backgroundColor: p.background }}>
      {edit ? <>
        {edit.onNameChange && <Field label={t("roleName")} p={p} value={title} onChange={edit.onNameChange} disabled={edit.disabled} requiredMessage={t("invalidForm")} />}
        <Field label={t("instructions")} p={p} value={instructions} onChange={edit.onInstructionsChange} multiline disabled={edit.disabled} />
        <TeamAiSelect catalog={catalog} value={ai} onChange={edit.onAiChange} disabled={edit.disabled} />
        {permissions && edit.onPermissionsChange && <View style={{ gap: 4, borderTopWidth: 1, borderTopColor: p.guide, paddingTop: 8 }}>
          <SettingsSwitch label={t("canDelegate")} value={permissions.canDelegate} disabled={edit.disabled}
            onValueChange={(canDelegate) => edit.onPermissionsChange?.({ ...permissions, canDelegate })} />
          <SettingsSwitch label={t("canCreateWorktree")} value={permissions.canCreateWorktree} disabled={edit.disabled}
            onValueChange={(canCreateWorktree) => edit.onPermissionsChange?.({ ...permissions, canCreateWorktree })} />
        </View>}
        {edit.onRemove && <View style={{ gap: 4 }}>
          <Action label={t("removeRole")} p={p} danger quiet compact disabled={edit.disabled || edit.removeDisabled} onPress={edit.onRemove} />
          {edit.removeDisabled && <Note p={p}>{t("roleInUse")}</Note>}
        </View>}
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
  canRemoveRole?(id: string): boolean;
}

export function TeamProposalOverview({ composition, catalog, p, editor, includeGoal = true }: {
  composition: TeamComposition; catalog: TeamProviderCatalog; p: Palette; editor?: ProposalEditor; includeGoal?: boolean;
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
  return <View testID="team-proposal-overview" style={{ gap: 20, minWidth: 0 }}>
    {includeGoal && <View style={{ borderRadius: 12, backgroundColor: p.hover, padding: 16, gap: 10 }}>
      <Pressable accessibilityRole="button" accessibilityLabel={t(goalExpanded ? "directoryHideDetails" : editor ? "manualEdit" : "directoryDetails")}
        accessibilityState={{ expanded: goalExpanded }} onPress={() => setGoalExpanded(value => !value)} style={{ gap: 8, minHeight: 44 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <View style={{ flex: 1, gap: 4, minWidth: 0 }}>
            <Note p={p}>{t("goal")}</Note>
            <Text style={{ color: p.foreground, fontSize: 22, fontWeight: "700", lineHeight: 29, letterSpacing: -0.4 }}>{shown.name || t("teamName")}</Text>
          </View>
          <Icon name={goalExpanded ? "ChevronUp" : "ChevronDown"} size={16} color={p.muted} />
        </View>
        {(goalExpanded || shown.goal.trim() !== shown.name.trim()) && <Text selectable={goalExpanded} numberOfLines={goalExpanded ? undefined : 3} style={{ color: p.foreground, fontSize: 14, lineHeight: 21 }}>{shown.goal}</Text>}
      </Pressable>
      {goalExpanded && editor && <View style={{ gap: 12 }}>
        <Field label={t("teamName")} p={p} value={shown.name} disabled={editor.disabled} onChange={name => editor.onPatch({ name })} />
        <Field label={t("goal")} p={p} value={shown.goal} disabled={editor.disabled} multiline onChange={goal => editor.onPatch({ goal })} />
      </View>}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12 }}>
        {[...profileCounts].map(([id, count]) => <Text key={id} style={{ color: p.muted, fontSize: 12, lineHeight: 17, maxWidth: "100%" }}>{profileName(catalog, id)} · {count}</Text>)}
      </View>
    </View>}
    <TeamSection p={p} title={`${t("roles")} · ${shown.roles.length + 1}`}>
      <View style={{ borderColor: p.guide, borderWidth: 1, borderRadius: 12, overflow: "hidden" }}>
        <ProposalRole leader title={t("leader")} adjusted={aiAdjustmentFields(composition, null)} ai={shown.leaderAi} instructions={shown.leaderInstructions} catalog={catalog} p={p}
          edit={editor && { disabled: editor.disabled, onAiChange: leaderAi => editor.onPatch({ leaderAi, leaderAiSource: "user" }), onInstructionsChange: leaderInstructions => editor.onPatch({ leaderInstructions }) }} />
        {shown.roles.map(role => <ProposalRole key={role.id} title={role.name} adjusted={aiAdjustmentFields(composition, role.id)} ai={role.ai} instructions={role.instructions} permissions={role.permissions} catalog={catalog} p={p}
          edit={editor && { disabled: editor.disabled, onAiChange: ai => editor.onRolePatch(role.id, { ai }),
            onNameChange: name => editor.onRolePatch(role.id, { name }), onInstructionsChange: instructions => editor.onRolePatch(role.id, { instructions }),
            onPermissionsChange: permissions => editor.onRolePatch(role.id, { permissions }), onRemove: () => editor.onRemoveRole(role.id),
            removeDisabled: editor.canRemoveRole ? !editor.canRemoveRole(role.id) : false }} />)}
        {shown.roles.length === 0 && <View style={{ padding: 14 }}><Note p={p}>{t("noRoles")}</Note></View>}
        {editor && !editor.disabled && <View style={{ paddingHorizontal: 8, paddingVertical: 4 }}>
          <Action label={t("addRole")} p={p} compact quiet onPress={editor.onAddRole} />
        </View>}
      </View>
    </TeamSection>
    <View style={{ gap: 12, borderTopWidth: 1, borderTopColor: p.guide, paddingTop: 12 }}>
      <Pressable testID="team-limits-disclosure" accessibilityRole="button" accessibilityLabel={t("limits")} accessibilityState={{ expanded: limitsExpanded }}
        onPress={() => setLimitsExpanded(value => !value)}
        style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 44, paddingHorizontal: 8, borderRadius: 8, backgroundColor: pressed ? p.pressed : p.background })}>
        <Icon name="SlidersHorizontal" size={16} color={p.muted} />
        <Text style={{ flex: 1, color: p.foreground, fontSize: 13, fontWeight: "600" }}>{t("limits")}</Text>
        <Icon name={limitsExpanded ? "ChevronUp" : "ChevronDown"} color={p.muted} size={16} />
      </Pressable>
      {limitsExpanded && <View style={{ paddingHorizontal: 8, flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {limits.map(({ key, label, value }) => <View key={key} style={{ flexBasis: 160, flexGrow: 1, minWidth: 0, gap: 4, padding: 10, borderWidth: 1, borderColor: p.guide, borderRadius: 10, backgroundColor: p.hover }}>
          {editor
            ? <Field label={label} p={p} value={value === null ? "" : String(value)} placeholder={t("unlimited")} numeric disabled={editor.disabled}
                onChange={next => editor.onPatch({ limits: { ...editor.form.limits, [key]: next.trim() ? next : null } })} />
            : <>
                <Text style={{ color: p.muted, fontSize: 12, lineHeight: 17 }}>{label}</Text>
                <Text style={{ color: p.foreground, fontSize: 15, fontWeight: "600" }}>{value ?? t("unlimited")}</Text>
              </>}
        </View>)}
      </View>}
    </View>
  </View>;
}
