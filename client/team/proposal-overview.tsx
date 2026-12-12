import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useTranslation } from "@getpaseo/plugin/client";
import { Icon, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { ROLE_SUBWORK_LEVELS, roleSubwork, withRoleSubwork, type AiSelection, type RoleSubwork, type TeamComposition, type TeamRolePermissions, type TeamRoleStaffing } from "../../shared/team/model";
import type { Palette } from "../theme";
import { TeamAiSelect, type TeamProviderCatalog } from "./ai-select";
import { LIMIT_FIELDS, aiAdjustmentFields, type TeamForm, type RoleForm } from "./form";
import { isModeUnselected, isTeamAiSelectionAvailable } from "./ai-selection";
import { aiModelLabels, limitsSummary, modeChip, profilesToName, roleSummaryParts, splitRoleName } from "./proposal-logic";
import { providerMark } from "../provider-icons";
import { DISABLED_OPACITY, RADIUS, SPACE, TOUCH_TARGET, TYPE } from "../tokens";
import { Action, Field, Note } from "./controls";
import { useTeamTouch } from "./menu";
import { teamText } from "./strings";

/** A profile by the name the host gives it. teamProviders never keeps an account email as a
 * label, so a profile whose only name was an email reads as its ID. The ID is added only where
 * another profile in the catalog has the same name, so two accounts stay apart. */
export function profileName(catalog: Pick<TeamProviderCatalog, "providers">, id: string): string {
  const provider = catalog.providers.find(entry => entry.id === id);
  if (!provider || provider.label === id) return id;
  return catalog.providers.some(entry => entry.id !== id && entry.label === provider.label) ? `${provider.label} (${id})` : provider.label;
}

/** Roles of one provider family share a mark; the mark is the family, the profile ID tells accounts apart. */
function providerFamily(id: string): string {
  return providerMark(id)?.svg ?? id;
}

interface RoleEditor {
  disabled: boolean;
  onAiChange(ai: AiSelection): void;
  onInstructionsChange(instructions: string): void;
  onNameChange?(name: string): void;
  onPermissionsChange?(permissions: TeamRolePermissions): void;
  onStaffingChange?(staffing: TeamRoleStaffing): void;
  onRemove?(): void;
  removeDisabled?: boolean;
}

const AVATAR = 28;
/** Where the tree line runs: the middle of the lead's avatar, so members hang under it. */
const TREE_X = SPACE.md + AVATAR / 2;
/** The text column starts after the avatar; expanded panels line up with it. */
const TEXT_X = AVATAR + SPACE.md;

type ChipTone = "accent" | "muted" | "danger";
function Chip({ label, icon, tone = "muted", p }: { label: string; icon?: string; tone?: ChipTone; p: Palette }) {
  const color = tone === "accent" ? p.running : tone === "danger" ? p.danger : p.muted;
  return <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.xxs + 1, paddingHorizontal: SPACE.xs + 2, paddingVertical: 1, borderRadius: RADIUS.sm, borderWidth: 1, borderColor: tone === "muted" ? p.guide : color, maxWidth: "100%" }}>
    {icon && <Icon name={icon} size={11} color={color} />}
    <Text numberOfLines={1} style={{ color, ...TYPE.caption, flexShrink: 1 }}>{label}</Text>
  </View>;
}

function RoleAvatar({ leader, ai, p }: { leader: boolean; ai: AiSelection | null; p: Palette }) {
  const mark = ai ? providerMark(ai.providerId) : null;
  return <View style={{ width: AVATAR, height: AVATAR, borderRadius: AVATAR / 2, alignItems: "center", justifyContent: "center",
    backgroundColor: leader ? p.foreground : p.hover, borderWidth: leader ? 0 : 1, borderColor: p.guide }}>
    {leader ? <Icon name="Network" size={15} color={p.background} />
      : mark ? <Icon icon={{ svg: mark.svg }} size={15} color={mark.color ?? p.foreground} /> : <Icon name="Bot" size={15} color={p.foreground} />}
  </View>;
}

/** Three steps from alone to team helpers, shown together so the difference is visible before choosing. */
function SubworkPicker({ value, onChange, disabled, p }: { value: RoleSubwork; onChange(level: RoleSubwork): void; disabled: boolean; p: Palette }) {
  const { t } = useTranslation(teamText);
  const label = { solo: t("subworkSolo"), app: t("subworkApp"), team: t("subworkTeam") };
  const hint = { solo: t("subworkSoloHint"), app: t("subworkAppHint"), team: t("subworkTeamHint") };
  // 44pt on touch and compact layouts (standards §8.3); a long label wraps the row of steps, never past it.
  const touch = useTeamTouch();
  return <View style={{ gap: SPACE.sm }}>
    <Text style={{ color: p.foreground, ...TYPE.control }}>{t("subwork")}</Text>
    <View accessibilityRole="radiogroup" accessibilityLabel={t("subwork")} style={{ flexDirection: "row", flexWrap: "wrap", gap: SPACE.xs, padding: SPACE.xxs, borderRadius: RADIUS.md, backgroundColor: p.hover, alignSelf: "flex-start", maxWidth: "100%" }}>
      {ROLE_SUBWORK_LEVELS.map(level => {
        const selected = level === value;
        return <Pressable key={level} accessibilityRole="radio" accessibilityLabel={label[level]} accessibilityHint={hint[level]}
          accessibilityState={{ checked: selected, disabled }} disabled={disabled} onPress={() => onChange(level)}
          style={({ pressed }) => ({ minHeight: touch ? TOUCH_TARGET : 32, minWidth: touch ? TOUCH_TARGET : undefined, maxWidth: "100%", justifyContent: "center", paddingHorizontal: SPACE.md, borderRadius: RADIUS.sm,
            backgroundColor: selected ? p.background : pressed ? p.pressed : "transparent", borderWidth: 1, borderColor: selected ? p.guide : "transparent",
            opacity: disabled ? DISABLED_OPACITY : 1 })}>
          <Text numberOfLines={1} style={{ color: selected ? p.foreground : p.muted, ...TYPE.control, fontWeight: selected ? "600" : "400", flexShrink: 1 }}>{label[level]}</Text>
        </Pressable>;
      })}
    </View>
    <Note p={p}>{hint[value]}</Note>
  </View>;
}

/** A roster row, not a separate dashboard card. The entire row expands for model and role edits.
 * The lead heads the tree; members hang under it on a guide line (§2.2: title, one meta line,
 * two lines of instructions, and chips only for what differs from the usual). */
function ProposalRole({ title, ai, instructions, permissions, staffing, leader = false, last = false, showProfile, catalog, p, edit, adjusted = [] }: {
  title: string; ai: AiSelection | null; instructions: string; permissions?: TeamRolePermissions; staffing?: TeamRoleStaffing;
  leader?: boolean; last?: boolean; showProfile: boolean; catalog: TeamProviderCatalog; p: Palette; edit?: RoleEditor; adjusted?: readonly ("model" | "thinking" | "mode")[];
}) {
  const { t } = useTranslation(teamText);
  const [expanded, setExpanded] = useState(!!edit && !title.trim());
  const provider = ai && catalog.providers.find(entry => entry.id === ai.providerId);
  const { model: modelLabel, reasoning } = aiModelLabels(ai, provider, {
    providerDefault: t("providerDefault"), selectProvider: t("selectProvider"), loading: t("modelLoading"), unknown: t("modelUnknown"),
  }, catalog.state === "ready");
  // An unchosen lead is not an unavailable one; the selector below asks for a profile instead.
  const available = catalog.state !== "ready" || !ai || isTeamAiSelectionAvailable(catalog.providers, ai);
  // Never the stored sentinel (atrium:choose-mode): say what to do instead.
  // Never a stored ID: a mode the catalog does not name reads as a translated status.
  const modeName = (id: string) => catalog.state !== "ready" ? t("modelLoading") : provider?.modes.find(entry => entry.id === id)?.label || t("modeUnknown");
  const mode = isModeUnselected(ai) ? t("modeChoiceRequired") : ai?.modeId == null ? undefined : modeName(ai.modeId);
  const { title: heading, note } = title.trim() ? splitRoleName(title) : { title: t("roleName"), note: null };
  const expansionLabel = expanded ? t("directoryHideDetails") : edit && !edit.disabled ? t("manualEdit") : t("directoryDetails");
  // Model first; the profile only where the team has several of this family (§11.5).
  const summary = ai ? roleSummaryParts(modelLabel, reasoning, showProfile ? profileName(catalog, ai.providerId) : null) : [t("selectProvider")];
  const chip = modeChip(ai, provider ?? undefined);
  const subwork = permissions ? roleSubwork(permissions) : null;
  const subworkLabel = { solo: t("subworkSolo"), app: t("subworkApp"), team: t("subworkTeam") };
  // The row names the profile only where it must; the spoken label always does, once.
  const accessibleAi = ai ? (showProfile ? summary : [profileName(catalog, ai.providerId), ...summary]).join(" · ") : summary.join(" · ");
  // The editor takes the card's full width, as before the tree: the host's settings rows give their
  // label a 160px basis, so the indented column left the selected profile and model cut short.
  const editor = expanded && edit ? <View style={{ marginHorizontal: SPACE.xs, marginBottom: SPACE.sm, padding: SPACE.md, gap: SPACE.lg, borderRadius: RADIUS.md, borderWidth: 1, borderColor: p.guide, backgroundColor: p.background }}>
    {edit.onNameChange && <Field label={t("roleName")} p={p} value={title} onChange={edit.onNameChange} disabled={edit.disabled} requiredMessage={t("invalidForm")} />}
    <Field label={t("instructions")} p={p} value={instructions} onChange={edit.onInstructionsChange} multiline disabled={edit.disabled} />
    <TeamAiSelect catalog={catalog} value={ai} onChange={edit.onAiChange} disabled={edit.disabled} />
    {permissions && edit.onPermissionsChange && <View style={{ gap: SPACE.md, borderTopWidth: 1, borderTopColor: p.guide, paddingTop: SPACE.md }}>
      <SubworkPicker value={roleSubwork(permissions)} disabled={edit.disabled} p={p}
        onChange={level => edit.onPermissionsChange?.(withRoleSubwork(permissions, level))} />
      <View style={{ gap: SPACE.xs }}>
        <SettingsSwitch label={t("canCreateWorktree")} value={permissions.canCreateWorktree} disabled={edit.disabled}
          onValueChange={(canCreateWorktree) => edit.onPermissionsChange?.({ ...permissions, canCreateWorktree })} />
        {edit.onStaffingChange && <SettingsSwitch label={t("staffingSingle")} value={staffing === "single"} disabled={edit.disabled}
          onValueChange={(single) => edit.onStaffingChange?.(single ? "single" : "pool")} />}
      </View>
    </View>}
    {edit.onRemove && <View style={{ gap: SPACE.xs }}>
      <Action label={t("removeRole")} p={p} danger quiet compact disabled={edit.disabled || edit.removeDisabled} onPress={edit.onRemove} />
      {edit.removeDisabled && <Note p={p}>{t("roleInUse")}</Note>}
    </View>}
  </View> : null;
  return <View style={{ minWidth: 0 }}>
  <View style={{ minWidth: 0, flexDirection: "row" }}>
    {/* The guide line: down from the lead's avatar, through every member; the last one ends at its elbow. */}
    {!leader && <View style={{ width: TREE_X + AVATAR / 2 - SPACE.xs, alignSelf: "stretch" }}>
      <View style={{ position: "absolute", left: TREE_X, top: 0, width: 1, backgroundColor: p.guide, ...(last ? { height: SPACE.md + AVATAR / 2 } : { bottom: 0 }) }} />
      <View style={{ position: "absolute", left: TREE_X, top: SPACE.md + AVATAR / 2, right: 0, height: 1, backgroundColor: p.guide }} />
    </View>}
    <View style={{ flex: 1, minWidth: 0 }}>
      {leader && !last && <View style={{ position: "absolute", left: TREE_X, top: SPACE.md + AVATAR, bottom: 0, width: 1, backgroundColor: p.guide }} />}
      <Pressable accessibilityRole="button" accessibilityLabel={`${title.trim() || heading} · ${accessibleAi} · ${expansionLabel}`}
        accessibilityState={{ expanded }} onPress={() => setExpanded(value => !value)}
        style={({ pressed }) => ({ paddingVertical: SPACE.md, paddingHorizontal: leader ? SPACE.md : SPACE.xs, paddingRight: SPACE.md, minHeight: TOUCH_TARGET + SPACE.md, borderRadius: RADIUS.md, backgroundColor: pressed ? p.pressed : "transparent" })}>
        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: SPACE.md }}>
          <RoleAvatar leader={leader} ai={ai} p={p} />
          <View style={{ flex: 1, minWidth: 0, gap: SPACE.xxs }}>
            <View style={{ flexDirection: "row", alignItems: "baseline", gap: SPACE.sm, minWidth: 0 }}>
              <Text numberOfLines={1} style={{ color: p.foreground, ...TYPE.body, fontWeight: "600", flexShrink: 1 }}>{heading}</Text>
              {note && <Text numberOfLines={1} style={{ color: p.muted, ...TYPE.meta, flexShrink: 2 }}>{note}</Text>}
            </View>
            <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: SPACE.sm, rowGap: SPACE.xxs, minWidth: 0 }}>
              <Text testID="team-role-summary" numberOfLines={1} style={{ color: p.muted, ...TYPE.meta, flexShrink: 1 }}>{summary.join(" · ")}</Text>
              {subwork === "team" && <Chip label={subworkLabel.team} icon="GitFork" tone="accent" p={p} />}
              {subwork === "solo" && <Chip label={subworkLabel.solo} p={p} />}
              {permissions?.canCreateWorktree && <Chip label={t("worktreeChip")} icon="GitBranch" p={p} />}
              {/* New roles are single; pool (stored as no value) is the choice worth a chip. */}
              {staffing !== "single" && <Chip label={t("staffingPoolChip")} p={p} />}
              {chip && <Chip tone={chip.kind === "choose" ? "danger" : "muted"} p={p}
                label={chip.kind === "choose" ? t("chooseMode") : chip.modeId === null ? t("providerDefault") : modeName(chip.modeId)} />}
            </View>
            {!expanded && !!instructions.trim() && <Text numberOfLines={2} style={{ color: p.foreground, ...TYPE.control, fontWeight: "400", marginTop: SPACE.xxs }}>{instructions}</Text>}
            {!available && <Note error p={p}>{t("selectedUnavailable")}</Note>}
            {adjusted.length > 0 && <Text style={{ color: p.muted, ...TYPE.meta }}>{`${t("aiAdjusted")} ${adjusted.map(field => t(field === "thinking" ? "reasoning" : field)).join(" · ")}`}</Text>}
          </View>
          <Icon name={expanded ? "ChevronUp" : "ChevronDown"} size={16} color={p.muted} />
        </View>
      </Pressable>
      {/* Read-only details line up with the text column, inside the tree. */}
      {expanded && !edit && <View style={{ paddingLeft: (leader ? SPACE.md : SPACE.xs) + TEXT_X, paddingRight: SPACE.md, paddingBottom: SPACE.lg, gap: SPACE.lg }}>
        {!!instructions.trim() && <Text selectable style={{ color: p.foreground, ...TYPE.body }}>{instructions}</Text>}
        {ai && <Note p={p}>{profileName(catalog, ai.providerId)}</Note>}
        <Note p={p}>{`${t("reasoning")} · ${reasoning ?? t("providerDefault")}`}</Note>
        <Note p={p}>{`${t("mode")} · ${mode ?? t("providerDefault")}`}</Note>
        {permissions && <>
          <Note p={p}>{`${t("subwork")} · ${subworkLabel[roleSubwork(permissions)]}`}</Note>
          <Note p={p}>{`${t("canCreateWorktree")} · ${t(permissions.canCreateWorktree ? "permissionAllowed" : "permissionDenied")}`}</Note>
          <Note p={p}>{`${t("staffing")} · ${t(staffing === "single" ? "staffingSingle" : "staffingPool")}`}</Note>
        </>}
      </View>}
    </View>
  </View>
  {editor}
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
  const ais = [shown.leaderAi, ...shown.roles.map(role => role.ai)].filter((ai): ai is AiSelection => !!ai);
  // A profile without its own mark shows the generic bot, which says nothing: name it always.
  const repeated = profilesToName(ais.map(ai => ai.providerId), providerFamily);
  const named = { has: (id: string) => repeated.has(id) || !providerMark(id) };
  // One count per family (mark), not per account: the heading says what kinds of AI the team mixes.
  const families = new Map<string, { providerIds: Set<string>; count: number; mark: ReturnType<typeof providerMark> }>();
  for (const ai of ais) {
    const key = providerFamily(ai.providerId);
    const entry = families.get(key) ?? { providerIds: new Set(), count: 0, mark: providerMark(ai.providerId) };
    entry.providerIds.add(ai.providerId);
    entry.count++;
    families.set(key, entry);
  }
  const labels = { concurrentMembers: t("maxConcurrent"), totalMembers: t("maxTotal"), delegationDepth: t("maxDepth") };
  const limits = LIMIT_FIELDS.map(key => ({ key, label: labels[key], value: shown.limits[key] }));
  const limitsLine = limitsSummary(shown.limits, {
    concurrent: n => t("limitConcurrentShort", { n }), total: n => t("limitTotalShort", { n }), depth: n => t("limitDepthShort", { n }), unlimited: t("unlimited"),
  });
  const canAdd = !!editor && !editor.disabled;
  return <View testID="team-proposal-overview" style={{ gap: 20, minWidth: 0 }}>
    {includeGoal && <View style={{ borderRadius: RADIUS.lg, backgroundColor: p.hover, padding: SPACE.lg, gap: SPACE.sm }}>
      <Pressable accessibilityRole="button" accessibilityLabel={t(goalExpanded ? "directoryHideDetails" : editor ? "manualEdit" : "directoryDetails")}
        accessibilityState={{ expanded: goalExpanded }} onPress={() => setGoalExpanded(value => !value)} style={{ gap: SPACE.xs, minHeight: TOUCH_TARGET }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm }}>
          <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: p.muted, ...TYPE.meta }}>{t("goal") + " · " + (shown.name || t("teamName"))}</Text>
          <Icon name={goalExpanded ? "ChevronUp" : "ChevronDown"} size={16} color={p.muted} />
        </View>
        <Text selectable={goalExpanded} numberOfLines={goalExpanded ? undefined : 2} style={{ color: p.foreground, ...TYPE.body }}>{shown.goal}</Text>
      </Pressable>
      {goalExpanded && editor && <View style={{ gap: SPACE.md }}>
        <Field label={t("teamName")} p={p} value={shown.name} disabled={editor.disabled} onChange={name => editor.onPatch({ name })} />
        <Field label={t("goal")} p={p} value={shown.goal} disabled={editor.disabled} multiline onChange={goal => editor.onPatch({ goal })} />
      </View>}
    </View>}
    <View style={{ gap: SPACE.sm, minWidth: 0 }}>
      {/* The heading carries the AI families the team mixes, as marks with counts; profile names stay in the rows that need them. */}
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: SPACE.md, rowGap: SPACE.xs }}>
        <Text accessibilityRole="header" style={{ color: p.foreground, ...TYPE.heading }}>{`${t("roles")} ${shown.roles.length + 1}`}</Text>
        {[...families.values()].map(({ providerIds, count, mark }) => <View key={[...providerIds].join(",")} testID="team-roster-family"
          accessibilityLabel={`${[...providerIds].map(id => profileName(catalog, id)).join(", ")} ${count}`}
          style={{ flexDirection: "row", alignItems: "center", gap: SPACE.xs }}>
          {mark ? <Icon icon={{ svg: mark.svg }} size={14} color={mark.color ?? p.muted} /> : <Icon name="Bot" size={14} color={p.muted} />}
          <Text style={{ color: p.muted, ...TYPE.meta }}>{String(count)}</Text>
        </View>)}
      </View>
      <View style={{ borderColor: p.guide, borderWidth: 1, borderRadius: RADIUS.lg, overflow: "hidden", paddingVertical: SPACE.xs }}>
        <ProposalRole leader last={shown.roles.length === 0 && !canAdd} showProfile={!!shown.leaderAi && named.has(shown.leaderAi.providerId)}
          title={t("leader")} adjusted={aiAdjustmentFields(composition, null)} ai={shown.leaderAi} instructions={shown.leaderInstructions} catalog={catalog} p={p}
          edit={editor && { disabled: editor.disabled, onAiChange: leaderAi => editor.onPatch({ leaderAi, leaderAiSource: "user" }), onInstructionsChange: leaderInstructions => editor.onPatch({ leaderInstructions }) }} />
        {shown.roles.map((role, index) => <ProposalRole key={role.id} last={index === shown.roles.length - 1 && !canAdd} showProfile={!!role.ai && named.has(role.ai.providerId)}
          title={role.name} adjusted={aiAdjustmentFields(composition, role.id)} ai={role.ai} instructions={role.instructions} permissions={role.permissions} staffing={role.staffing} catalog={catalog} p={p}
          edit={editor && { disabled: editor.disabled, onAiChange: ai => editor.onRolePatch(role.id, { ai }),
            onNameChange: name => editor.onRolePatch(role.id, { name }), onInstructionsChange: instructions => editor.onRolePatch(role.id, { instructions }),
            onPermissionsChange: permissions => editor.onRolePatch(role.id, { permissions }),
            // "pool" is stored as no value, so switching back matches a role that never had one.
            onStaffingChange: staffing => editor.onRolePatch(role.id, { staffing: staffing === "single" ? "single" : undefined }),
            onRemove: () => editor.onRemoveRole(role.id),
            removeDisabled: editor.canRemoveRole ? !editor.canRemoveRole(role.id) : false }} />)}
        {shown.roles.length === 0 && <View style={{ paddingVertical: SPACE.sm, paddingLeft: SPACE.md + TEXT_X, paddingRight: SPACE.md }}><Note p={p}>{t("noRoles")}</Note></View>}
        {/* Adding a role is the tree's last branch, so it reads as "another member under the lead". */}
        {canAdd && <View style={{ flexDirection: "row" }}>
          <View style={{ width: TREE_X + AVATAR / 2 - SPACE.xs, alignSelf: "stretch" }}>
            <View style={{ position: "absolute", left: TREE_X, top: 0, width: 1, height: SPACE.sm + AVATAR / 2, backgroundColor: p.guide }} />
            <View style={{ position: "absolute", left: TREE_X, top: SPACE.sm + AVATAR / 2, right: 0, height: 1, backgroundColor: p.guide }} />
          </View>
          <Pressable accessibilityRole="button" accessibilityLabel={t("addRole")} onPress={editor.onAddRole}
            style={({ pressed }) => ({ flex: 1, flexDirection: "row", alignItems: "center", gap: SPACE.md, paddingVertical: SPACE.sm, paddingHorizontal: SPACE.xs, marginRight: SPACE.md, borderRadius: RADIUS.md, backgroundColor: pressed ? p.pressed : "transparent" })}>
            <View style={{ width: AVATAR, height: AVATAR, borderRadius: AVATAR / 2, alignItems: "center", justifyContent: "center", borderWidth: 1, borderStyle: "dashed", borderColor: p.muted }}>
              <Icon name="Plus" size={14} color={p.muted} />
            </View>
            <Text style={{ color: p.muted, ...TYPE.control }}>{t("addRole")}</Text>
          </Pressable>
        </View>}
      </View>
    </View>
    <View style={{ gap: 12, borderTopWidth: 1, borderTopColor: p.guide, paddingTop: 12 }}>
      <Pressable testID="team-limits-disclosure" accessibilityRole="button" accessibilityLabel={t("limits")} accessibilityState={{ expanded: limitsExpanded }}
        onPress={() => setLimitsExpanded(value => !value)}
        style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 44, paddingHorizontal: 8, borderRadius: 8, backgroundColor: pressed ? p.pressed : p.background })}>
        <Icon name="SlidersHorizontal" size={16} color={p.muted} />
        <Text style={{ color: p.foreground, ...TYPE.control }}>{t("limits")}</Text>
        <Text testID="team-limits-summary" numberOfLines={1} style={{ flex: 1, minWidth: 0, color: p.muted, ...TYPE.meta, textAlign: "right" }}>{limitsExpanded ? "" : limitsLine}</Text>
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
