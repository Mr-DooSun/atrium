import { useEffect, useRef, useState } from "react";
import { BackHandler, Platform, Pressable, Text, View, type ScrollView as NativeScrollView, type TextInput as NativeTextInput } from "react-native";
import { useTranslation } from "@getpaseo/plugin/client";
import { Icon, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { ROLE_SUBWORK_LEVELS, roleSubwork, withRoleSubwork, type AiSelection, type RoleSubwork, type TeamComposition, type TeamRolePermissions, type TeamRoleStaffing } from "../../shared/team/model";
import { KeyboardScrollView } from "../keyboard";
import type { Palette } from "../theme";
import { useScreenState } from "../screen-stack";
import { TeamAiSelect, type TeamProviderCatalog } from "./ai-select";
import { LIMIT_FIELDS, aiAdjustmentFields, type TeamForm, type RoleForm } from "./form";
import { isModeUnselected, isTeamAiSelectionAvailable } from "./ai-selection";
import { LEADER_SELECTION, aiModelLabels, disclosureForLayout, disclosureForRoster, limitsSummary, modeChip, newUnnamedRole, openRoleDisclosure, profilesToName, roleDetailLayout, roleSummaryParts, splitRoleName, toggleRoleDisclosure, type RoleDetailLayout, type RoleDisclosure } from "./proposal-logic";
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
  busy?: boolean;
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
/** The pane beside the roster: wide enough that the host's settings rows (a 160px label basis) keep the selected profile and model readable. */
const ROLE_PANE_WIDTH = 400;

type ChipTone = "accent" | "muted" | "danger";
function Chip({ label, icon, tone = "muted", p }: { label: string; icon?: string; tone?: ChipTone; p: Palette }) {
  const color = tone === "accent" ? p.running : tone === "danger" ? p.danger : p.muted;
  return <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.xs, paddingHorizontal: SPACE.sm, paddingVertical: 1, borderRadius: RADIUS.sm, borderWidth: 1, borderColor: tone === "muted" ? p.guide : color, maxWidth: "100%" }}>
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

interface RoleProps {
  title: string; ai: AiSelection | null; instructions: string; permissions?: TeamRolePermissions; staffing?: TeamRoleStaffing;
  leader?: boolean; last?: boolean; showProfile: boolean; catalog: TeamProviderCatalog; p: Palette; edit?: RoleEditor; adjusted?: readonly ("model" | "thinking" | "mode")[];
  /** Set where the overview shows details beside the roster: the row selects instead of expanding. */
  selected?: boolean; onSelect?(): void;
  /** Set where the overview keeps which rows are expanded in place; without it the row keeps its own. */
  open?: boolean; onToggle?(): void;
  /** The row's pressable, so the overview can return focus to it when the pane closes. */
  rowRef?(node: unknown): void;
}

/** The team strings' translate function, as useTranslation(teamText) gives it. */
const useTeamText = () => useTranslation(teamText);
type Translate = ReturnType<typeof useTeamText>["t"];

/** What a role row and its details say, computed once for the row, the inline expansion and the side pane. */
function roleView({ title, ai, permissions, showProfile, catalog }: RoleProps, t: Translate) {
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
  // Model first; the profile only where the team has several of this family (§11.5).
  const summary = ai ? roleSummaryParts(modelLabel, reasoning, showProfile ? profileName(catalog, ai.providerId) : null) : [t("selectProvider")];
  const subworkLabel = { solo: t("subworkSolo"), app: t("subworkApp"), team: t("subworkTeam") };
  return { provider, model: modelLabel, reasoning, available, modeName, mode, heading, note, summary, chip: modeChip(ai, provider ?? undefined),
    subwork: permissions ? roleSubwork(permissions) : null, subworkLabel,
    // The row names the profile only where it must; the spoken label always does, once.
    accessibleAi: ai ? (showProfile ? summary : [profileName(catalog, ai.providerId), ...summary]).join(" · ") : summary.join(" · ") };
}

/** Everything about a role that the row leaves out. Called as a function, not mounted, so the row and the pane share it. */
function roleDetails(props: RoleProps, view: ReturnType<typeof roleView>, t: Translate) {
  const { ai, instructions, permissions, staffing, catalog, p } = props;
  return <>
    {!!instructions.trim() && <Text selectable style={{ color: p.foreground, ...TYPE.body }}>{instructions}</Text>}
    {ai && <Note p={p}>{profileName(catalog, ai.providerId)}</Note>}
    <Note p={p}>{`${t("reasoning")} · ${view.reasoning ?? t("providerDefault")}`}</Note>
    <Note p={p}>{`${t("mode")} · ${view.mode ?? t("providerDefault")}`}</Note>
    {permissions && <>
      <Note p={p}>{`${t("subwork")} · ${view.subworkLabel[roleSubwork(permissions)]}`}</Note>
      <Note p={p}>{`${t("canCreateWorktree")} · ${t(permissions.canCreateWorktree ? "permissionAllowed" : "permissionDenied")}`}</Note>
      <Note p={p}>{`${t("staffing")} · ${t(staffing === "single" ? "staffingSingle" : "staffingPool")}`}</Note>
    </>}
  </>;
}

/** The role's fields. Called as a function, not mounted, so the row and the pane share it. */
function roleEditor({ title, ai, instructions, permissions, staffing, catalog, p }: RoleProps, edit: RoleEditor, t: Translate) {
  return <>
    {edit.onNameChange && <Field label={t("roleName")} p={p} value={title} onChange={edit.onNameChange} disabled={edit.disabled} requiredMessage={t("invalidForm")} />}
    <Field label={t("instructions")} p={p} value={instructions} onChange={edit.onInstructionsChange} multiline disabled={edit.disabled} />
    <TeamAiSelect catalog={catalog} value={ai} onChange={edit.onAiChange} disabled={edit.disabled} />
    {permissions && edit.onPermissionsChange && <View style={{ gap: SPACE.md, borderTopWidth: 1, borderTopColor: p.guide, paddingTop: SPACE.md }}>
      {permissionFields(permissions, staffing, edit, p, t)}
    </View>}
    {removeRole(edit, p, t)}
  </>;
}

/** What the role may do on its own. Called as a function, like roleEditor. */
function permissionFields(permissions: TeamRolePermissions, staffing: TeamRoleStaffing | undefined, edit: RoleEditor, p: Palette, t: Translate, rowMargin = 0) {
  return <>
    <SubworkPicker value={roleSubwork(permissions)} disabled={edit.disabled} p={p}
      onChange={level => edit.onPermissionsChange?.(withRoleSubwork(permissions, level))} />
    <View style={{ gap: SPACE.xs, marginHorizontal: rowMargin }}>
      <SettingsSwitch label={t("canCreateWorktree")} value={permissions.canCreateWorktree} disabled={edit.disabled}
        onValueChange={(canCreateWorktree) => edit.onPermissionsChange?.({ ...permissions, canCreateWorktree })} />
      {edit.onStaffingChange && <SettingsSwitch label={t("staffingSingle")} value={staffing === "single"} disabled={edit.disabled}
        onValueChange={(single) => edit.onStaffingChange?.(single ? "single" : "pool")} />}
    </View>
  </>;
}

function removeRole(edit: RoleEditor, p: Palette, t: Translate, compact = true) {
  return edit.onRemove && <View style={{ gap: SPACE.xs }}>
    <Action label={t("removeRole")} p={p} danger quiet compact={compact} disabled={edit.disabled || edit.removeDisabled} onPress={edit.onRemove} />
    {edit.removeDisabled && <Note p={p}>{t("roleInUse")}</Note>}
  </View>;
}

/** A roster row, not a separate dashboard card. The entire row expands for model and role edits,
 * or, where the overview has room, selects the role for the pane beside the roster.
 * The lead heads the tree; members hang under it on a guide line (§2.2: title, one meta line,
 * two lines of instructions, and chips only for what differs from the usual). */
function ProposalRole(props: RoleProps) {
  const { title, ai, instructions, permissions, staffing, leader = false, last = false, p, edit, adjusted = [], selected = false, onSelect, open: shownOpen, onToggle, rowRef } = props;
  const { t } = useTranslation(teamText);
  const [ownOpen, setOwnOpen] = useState(!!edit && !title.trim());
  // Beside a pane the row never expands in place; its selection is the pane.
  const expanded = !onSelect && (onToggle ? !!shownOpen : ownOpen);
  const view = roleView(props, t);
  const { heading, note, summary, chip, subwork, subworkLabel, available, modeName, accessibleAi } = view;
  const expansionLabel = onSelect ? (selected ? t("closeDetails") : edit && !edit.disabled ? t("manualEdit") : t("directoryDetails"))
    : expanded ? t("directoryHideDetails") : edit && !edit.disabled ? t("manualEdit") : t("directoryDetails");
  // The editor takes the card's full width, as before the tree: the host's settings rows give their
  // label a 160px basis, so the indented column left the selected profile and model cut short.
  const editor = expanded && edit ? <View style={{ marginHorizontal: SPACE.xs, marginBottom: SPACE.sm, padding: SPACE.md, gap: SPACE.lg, borderRadius: RADIUS.md, borderWidth: 1, borderColor: p.guide, backgroundColor: p.background }}>
    {roleEditor(props, edit, t)}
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
        accessibilityState={onSelect ? { selected, expanded: selected } : { expanded }} ref={rowRef as never} onPress={() => onSelect ? onSelect() : onToggle ? onToggle() : setOwnOpen(value => !value)}
        style={({ pressed }) => ({ paddingVertical: SPACE.md, paddingHorizontal: leader ? SPACE.md : SPACE.xs, paddingRight: SPACE.md, minHeight: TOUCH_TARGET + SPACE.md, borderRadius: RADIUS.md,
          backgroundColor: pressed ? p.pressed : selected ? p.selected : "transparent" })}>
        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: SPACE.md }}>
          <RoleAvatar leader={leader} ai={ai} p={p} />
          <View style={{ flex: 1, minWidth: 0, gap: SPACE.xxs }}>
            <View style={{ flexDirection: "row", alignItems: "baseline", gap: SPACE.sm, minWidth: 0 }}>
              <Text numberOfLines={1} style={{ color: p.foreground, ...TYPE.body, fontWeight: "600", flexShrink: 1 }}>{heading}</Text>
              {note && <Text numberOfLines={1} style={{ color: p.muted, ...TYPE.meta, flexShrink: 2 }}>{note}</Text>}
            </View>
            <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: SPACE.sm, rowGap: SPACE.xxs, minWidth: 0 }}>
              <Text testID="team-role-summary" numberOfLines={1} style={{ color: p.muted, ...TYPE.meta, flexShrink: 1 }}>{summary.join(" · ")}</Text>
              {/* New roles may request helpers; a level the role was lowered to is what is worth a chip. */}
              {subwork !== null && subwork !== "team" && <Chip label={subworkLabel[subwork]} p={p} />}
              {permissions?.canCreateWorktree && <Chip label={t("worktreeChip")} icon="GitBranch" p={p} />}
              {/* New roles are single; pool (stored as no value) is the choice worth a chip. */}
              {!leader && staffing !== "single" && <Chip label={t("staffingPoolChip")} p={p} />}
              {chip && <Chip tone={chip.kind === "choose" ? "danger" : "muted"} p={p}
                label={chip.kind === "choose" ? t("chooseMode") : chip.modeId === null ? t("providerDefault") : modeName(chip.modeId)} />}
            </View>
            {!expanded && !!instructions.trim() && <Text numberOfLines={2} style={{ color: p.foreground, ...TYPE.control, fontWeight: "400", marginTop: SPACE.xxs }}>{instructions}</Text>}
            {!available && <Note error p={p}>{t("selectedUnavailable")}</Note>}
            {adjusted.length > 0 && <Text style={{ color: p.muted, ...TYPE.meta }}>{`${t("aiAdjusted")} ${adjusted.map(field => t(field === "thinking" ? "reasoning" : field)).join(" · ")}`}</Text>}
          </View>
          <Icon name={onSelect ? "ChevronRight" : expanded ? "ChevronUp" : "ChevronDown"} size={16} color={selected ? p.foreground : p.muted} />
        </View>
      </Pressable>
      {/* Read-only details line up with the text column, inside the tree. */}
      {expanded && !edit && <View style={{ paddingLeft: (leader ? SPACE.md : SPACE.xs) + TEXT_X, paddingRight: SPACE.md, paddingBottom: SPACE.lg, gap: SPACE.lg }}>
        {roleDetails(props, view, t)}
      </View>}
    </View>
  </View>
  {editor}
  </View>;
}

/** The selected role beside the roster, as tall as the roster. On the web its content stays in view while the page scrolls. */
function RoleDetailPane({ role, onClose }: { role: RoleProps; onClose(): void }) {
  const { t } = useTranslation(teamText);
  const { p, edit, leader = false } = role;
  const view = roleView(role, t);
  const sticky = Platform.OS === "web" ? { position: "sticky", top: 0 } as object : {};
  return <View testID="team-role-detail-pane" accessibilityLabel={view.heading}
    style={{ width: ROLE_PANE_WIDTH, flexShrink: 0, alignSelf: "stretch", borderLeftWidth: 1, borderLeftColor: p.guide }}>
    <View style={{ ...sticky, paddingVertical: SPACE.lg, paddingHorizontal: SPACE.md, gap: SPACE.lg }}>
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: SPACE.md }}>
        <RoleAvatar leader={leader} ai={role.ai} p={p} />
        <View style={{ flex: 1, minWidth: 0, gap: SPACE.xxs }}>
          <Text accessibilityRole="header" numberOfLines={2} style={{ color: p.foreground, ...TYPE.heading }}>{view.heading}</Text>
          {view.note && <Text style={{ color: p.muted, ...TYPE.meta }}>{view.note}</Text>}
          <Text numberOfLines={2} style={{ color: p.muted, ...TYPE.meta }}>{view.summary.join(" · ")}</Text>
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel={t("closeDetails")} onPress={onClose} hitSlop={SPACE.sm}
          style={({ pressed }) => ({ width: 28, height: 28, alignItems: "center", justifyContent: "center", borderRadius: RADIUS.md, backgroundColor: pressed ? p.pressed : "transparent" })}>
          <Icon name="X" size={16} color={p.muted} />
        </Pressable>
      </View>
      {!view.available && <Note error p={p}>{t("selectedUnavailable")}</Note>}
      {edit ? <View style={{ gap: SPACE.lg }}>{roleEditor(role, edit, t)}</View> : <View style={{ gap: SPACE.lg }}>{roleDetails(role, view, t)}</View>}
    </View>
  </View>;
}

interface ProposalEditor {
  form: TeamForm;
  disabled: boolean;
  /** Disabled only while a request is on its way: fields stay as they are instead of turning into text. */
  busy?: boolean;
  onPatch(values: Partial<TeamForm>): void;
  onRolePatch(id: string, values: Partial<RoleForm>): void;
  onAddRole(): void;
  onRemoveRole(id: string): void;
  canRemoveRole?(id: string): boolean;
}

interface ProposalSource { composition: TeamComposition; catalog: TeamProviderCatalog; p: Palette; editor?: ProposalEditor }

/** Which role shows its details, and where. The team screen holds it, because on a narrow touch
 * layout the details are a page over the whole screen (TeamRolePage), not a part of the roster. */
export interface RoleDetails {
  layout: RoleDetailLayout;
  shown: RoleDisclosure;
  setDisclosure(update: (current: RoleDisclosure) => RoleDisclosure): void;
  setWidth(width: number): void;
  close(): void;
  rowRefs: { current: Map<string, { focus?(): void }> };
}

export function useRoleDetails(roles: readonly Pick<RoleForm, "id" | "name">[], editable: boolean): RoleDetails {
  const touch = useTeamTouch();
  const [width, setWidth] = useState(0);
  // Rows added with no name open for editing, as they did before the pane.
  const [disclosure, setDisclosure] = useScreenState<RoleDisclosure>("proposal:roles", () => ({ pane: null,
    inline: editable ? roles.filter(role => !role.name.trim()).map(role => role.id) : [] }));
  const rowRefs = useRef(new Map<string, { focus?(): void }>());
  const layout = roleDetailLayout(width, touch);
  const shown = disclosureForLayout(disclosureForRoster(disclosure, roles.map(role => role.id)), layout);
  // Keep the stored state in step with the roster and layout, so a removed role stays forgotten and
  // the roles that were open stay open when the overview widens or narrows.
  useEffect(() => {
    if (shown !== disclosure) setDisclosure(shown);
  });
  return { layout, shown, setDisclosure, setWidth, rowRefs, close: () => {
    const key = shown.pane;
    setDisclosure(current => ({ ...current, pane: null }));
    // Back to the row that opened the details, so the keyboard carries on from there.
    if (key !== null) setTimeout(() => rowRefs.current.get(key)?.focus?.(), 0);
  } };
}

type RoleKeyEvent = { key?: string; isComposing?: boolean; keyCode?: number; defaultPrevented?: boolean; target?: { closest?(selector: string): unknown }; nativeEvent?: { isComposing?: boolean; keyCode?: number }; preventDefault?(): void; stopPropagation?(): void };
/** Escape closes a role's details. Inputs and open menus keep their own Escape (leave the field, close the menu). */
const closeOnEscape = (close: () => void) => (event: RoleKeyEvent) => {
  if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.nativeEvent?.isComposing || event.keyCode === 229 || event.nativeEvent?.keyCode === 229) return;
  if (event.target?.closest?.('input, textarea, select, [contenteditable="true"], [role="listbox"], [role="menu"], [role="dialog"]')) return;
  close();
  event.preventDefault?.();
  event.stopPropagation?.();
};

/** The lead and every role, with what their row, pane and page need. */
function rosterRows({ composition, catalog, p, editor }: ProposalSource, t: Translate): { key: string; role: RoleProps }[] {
  const shown = editor?.form ?? composition;
  const ais = [shown.leaderAi, ...shown.roles.map(role => role.ai)].filter((ai): ai is AiSelection => !!ai);
  // A profile without its own mark shows the generic bot, which says nothing: name it always.
  const repeated = profilesToName(ais.map(ai => ai.providerId), providerFamily);
  const named = (ai: AiSelection | null) => !!ai && (repeated.has(ai.providerId) || !providerMark(ai.providerId));
  const canAdd = !!editor && !editor.disabled;
  return [
    { key: LEADER_SELECTION, role: { leader: true, last: shown.roles.length === 0 && !canAdd, showProfile: named(shown.leaderAi),
      title: t("leader"), adjusted: aiAdjustmentFields(composition, null), ai: shown.leaderAi, instructions: shown.leaderInstructions, catalog, p,
      edit: editor && { disabled: editor.disabled, busy: editor.busy, onAiChange: leaderAi => editor.onPatch({ leaderAi, leaderAiSource: "user" }), onInstructionsChange: leaderInstructions => editor.onPatch({ leaderInstructions }) } } },
    ...shown.roles.map((role, index) => ({ key: role.id, role: { last: index === shown.roles.length - 1 && !canAdd, showProfile: named(role.ai),
      title: role.name, adjusted: aiAdjustmentFields(composition, role.id), ai: role.ai, instructions: role.instructions, permissions: role.permissions, staffing: role.staffing, catalog, p,
      edit: editor && { disabled: editor.disabled, busy: editor.busy, onAiChange: (ai: AiSelection) => editor.onRolePatch(role.id, { ai }),
        onNameChange: (name: string) => editor.onRolePatch(role.id, { name }), onInstructionsChange: (instructions: string) => editor.onRolePatch(role.id, { instructions }),
        onPermissionsChange: (permissions: TeamRolePermissions) => editor.onRolePatch(role.id, { permissions }),
        // "pool" is stored as no value, so switching back matches a role that never had one.
        onStaffingChange: (staffing: TeamRoleStaffing) => editor.onRolePatch(role.id, { staffing: staffing === "single" ? "single" : undefined }),
        onRemove: () => editor.onRemoveRole(role.id),
        removeDisabled: editor.canRemoveRole ? !editor.canRemoveRole(role.id) : false } } as RoleProps })),
  ];
}

/** The role page of a narrow touch layout: the one open role over the whole team screen. */
export function TeamRolePage({ details, inset, ...source }: ProposalSource & { details: RoleDetails; inset: number }) {
  const { t } = useTranslation(teamText);
  const row = rosterRows(source, t).find(entry => entry.key === details.shown.pane);
  // Each role starts at the top of its own first tab.
  return row ? <RolePage key={row.key} role={row.role} inset={inset} onClose={details.close} /> : null;
}

type RoleTab = "instructions" | "ai" | "permissions";
/** The instructions' height in a page `room` tall, `used` of it by what is above them. Where the keyboard
 * leaves little, the page scrolls to them, and they are no taller than the room, so the caret stays in view. */
export function instructionsHeight(room: number, used: number): number {
  return Math.max(120, Math.min(200, room - SPACE.lg * 2), room - used);
}

/** One role, with its name, current AI and permissions, and close always in view. The parts are tabs, so
 * long instructions get all the room there is and the AI choices are one press away. */
function RolePage({ role, inset, onClose }: { role: RoleProps; inset: number; onClose(): void }) {
  const { t } = useTranslation(teamText);
  const { p, edit, ai, instructions, permissions, staffing, catalog, leader = false } = role;
  const view = roleView(role, t);
  const choose = isModeUnselected(ai);
  const aiProblem = choose || !ai || !view.available;
  // What must be fixed before the team can start comes first; a role just added starts with its name.
  const [tab, setTab] = useState<RoleTab>(aiProblem && role.title.trim() ? "ai" : "instructions");
  const [room, setRoom] = useState(0);
  const [nameHeight, setNameHeight] = useState(0);
  const closeButton = useRef<View>(null);
  const close = useRef(onClose);
  useEffect(() => { close.current = onClose; });
  useEffect(() => {
    if (Platform.OS === "web") (closeButton.current as unknown as { focus?(options?: object): void } | null)?.focus?.({ preventScroll: true });
    // Android's back leaves this page, not the team screen with its unsaved changes.
    if (Platform.OS !== "android") return;
    const back = BackHandler.addEventListener("hardwareBackPress", () => { close.current(); return true; });
    return () => back.remove();
  }, []);
  // On the web the keyboard only makes the page shorter; bring the field being typed in into what is
  // left. In the apps KeyboardScrollView does this.
  const scroller = useRef<NativeScrollView>(null);
  const input = useRef<NativeTextInput>(null);
  useEffect(() => {
    if (Platform.OS === "web" && input.current?.isFocused()) scroller.current?.scrollToEnd({ animated: false });
  }, [room]);
  const tabs: { key: RoleTab; label: string; problem?: boolean }[] = [
    { key: "instructions", label: t("instructions") }, { key: "ai", label: t("roleTabAi"), problem: aiProblem },
    ...(permissions ? [{ key: "permissions" as const, label: t("roleTabPermissions") }] : []),
  ];
  const named = edit?.onNameChange;
  // Text that cannot be edited now is laid out in full to read. A short wait (saving) keeps the field.
  const reading = !edit || (edit.disabled && !edit.busy);
  // The field fills the page: its label and the page's padding are the fixed parts.
  const fieldHeight = instructionsHeight(room, (named ? nameHeight + SPACE.lg : 0) + SPACE.lg * 2 + TYPE.control.lineHeight + SPACE.sm);
  const allowed = permissions && [view.subworkLabel[roleSubwork(permissions)], permissions.canCreateWorktree ? t("worktreeChip") : null,
    staffing === "single" ? null : t("staffingPoolChip")].filter(Boolean).join(" · ");
  return <View testID="team-role-page" accessibilityLabel={view.heading} style={{ flex: 1, minHeight: 0, minWidth: 0, backgroundColor: p.background }}
    {...(Platform.OS === "web" ? { onKeyDown: closeOnEscape(onClose) } as object : {})}>
    <View style={{ borderBottomWidth: 1, borderBottomColor: p.guide, paddingHorizontal: inset }}>
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: SPACE.md, paddingTop: SPACE.sm }}>
        <View style={{ paddingTop: SPACE.sm }}><RoleAvatar leader={leader} ai={ai} p={p} /></View>
        <View style={{ flex: 1, minWidth: 0, gap: SPACE.xxs, paddingVertical: SPACE.sm }}>
          <Text accessibilityRole="header" numberOfLines={2} style={{ color: p.foreground, ...TYPE.heading }}>{view.heading}</Text>
          <Text testID="team-role-page-ai" style={{ color: p.muted, ...TYPE.meta }}>
            {[...view.summary, ...(choose || !view.mode ? [] : [view.mode])].join(" · ")}
            {choose && <Text style={{ color: p.danger }}>{` · ${t("chooseMode")}`}</Text>}
          </Text>
          {!!allowed && <Text testID="team-role-page-permissions" style={{ color: p.muted, ...TYPE.meta }}>{allowed}</Text>}
        </View>
        <Pressable ref={closeButton} accessibilityRole="button" accessibilityLabel={t("closeDetails")} onPress={onClose}
          style={({ pressed }) => ({ width: TOUCH_TARGET, height: TOUCH_TARGET, marginRight: -SPACE.md, alignItems: "center", justifyContent: "center", borderRadius: RADIUS.md, backgroundColor: pressed ? p.pressed : "transparent" })}>
          <Icon name="X" size={20} color={p.foreground} />
        </Pressable>
      </View>
      <View accessibilityRole="tablist" style={{ flexDirection: "row" }}>
        {tabs.map(({ key, label, problem }) => <Pressable key={key} accessibilityRole="tab" accessibilityLabel={problem ? `${label} · ${t(choose ? "chooseMode" : ai ? "selectedUnavailable" : "selectProvider")}` : label}
          accessibilityState={{ selected: tab === key }} onPress={() => setTab(key)}
          style={({ pressed }) => ({ flex: 1, minWidth: 0, minHeight: TOUCH_TARGET, flexDirection: "row", gap: SPACE.xs, alignItems: "center", justifyContent: "center", paddingHorizontal: SPACE.xs,
            borderBottomWidth: 2, borderBottomColor: tab === key ? p.foreground : "transparent", backgroundColor: pressed ? p.pressed : "transparent" })}>
          <Text numberOfLines={1} style={{ color: tab === key ? p.foreground : p.muted, ...TYPE.control, flexShrink: 1 }}>{label}</Text>
          {problem && <Icon name="CircleAlert" size={14} color={p.danger} />}
        </Pressable>)}
      </View>
    </View>
    <KeyboardScrollView ref={scroller} key={tab} testID={`team-role-page-${tab}`} style={{ flex: 1, minHeight: 0 }} contentContainerStyle={{ paddingHorizontal: inset, paddingVertical: SPACE.lg, gap: SPACE.lg }}
      onLayout={event => setRoom(Math.floor(event.nativeEvent.layout.height))}>
      {tab === "instructions" && <>
        {/* The heading leaves out a name's closing note, so the full name is here either way. */}
        {reading && !leader && <Fact label={t("roleName")} value={role.title.trim() || "-"} p={p} />}
        {named && !reading && <View onLayout={event => setNameHeight(Math.ceil(event.nativeEvent.layout.height))}>
          <Field label={t("roleName")} p={p} value={role.title} onChange={named} disabled={edit.disabled} requiredMessage={t("invalidForm")} />
        </View>}
        {reading ? <Text selectable style={{ color: instructions.trim() ? p.foreground : p.muted, ...TYPE.body }}>{instructions.trim() || "-"}</Text>
          : <Field inputRef={input} label={t("instructions")} p={p} value={instructions} onChange={edit.onInstructionsChange} multiline height={fieldHeight} disabled={edit.disabled} />}
      </>}
      {tab === "ai" && <>
        {!view.available && !edit && <Note error p={p}>{t("selectedUnavailable")}</Note>}
        {/* The host's rows bring their own spacing, which would set them further in than the other fields. */}
        {edit ? <View style={{ marginHorizontal: -SPACE.md }}><TeamAiSelect catalog={catalog} value={ai} onChange={edit.onAiChange} disabled={edit.disabled} expanded /></View> : <>
          {ai && <Fact label={t("provider")} value={profileName(catalog, ai.providerId)} p={p} />}
          <Fact label={t("model")} value={view.model} p={p} />
          <Fact label={t("reasoning")} value={view.reasoning ?? t("providerDefault")} p={p} />
          <Fact label={t("mode")} value={view.mode ?? t("providerDefault")} p={p} />
        </>}
      </>}
      {tab === "permissions" && permissions && (edit ? <>
        {permissionFields(permissions, staffing, edit, p, t, -SPACE.md)}
        {removeRole(edit, p, t, false)}
      </> : <>
        <Fact label={t("subwork")} value={view.subworkLabel[roleSubwork(permissions)]} p={p} />
        <Fact label={t("canCreateWorktree")} value={t(permissions.canCreateWorktree ? "permissionAllowed" : "permissionDenied")} p={p} />
        <Fact label={t("staffing")} value={t(staffing === "single" ? "staffingSingle" : "staffingPool")} p={p} />
      </>)}
    </KeyboardScrollView>
  </View>;
}

function Fact({ label, value, p }: { label: string; value: string; p: Palette }) {
  return <View style={{ gap: SPACE.xxs, minWidth: 0 }}>
    <Text style={{ color: p.muted, ...TYPE.meta }}>{label}</Text>
    <Text selectable style={{ color: p.foreground, ...TYPE.body }}>{value}</Text>
  </View>;
}

export function TeamProposalOverview({ composition, catalog, p, editor, details, includeGoal = true }: ProposalSource & { details: RoleDetails; includeGoal?: boolean }) {
  const { t } = useTranslation(teamText);
  const [goalExpanded, setGoalExpanded] = useScreenState("proposal:goal", false);
  const [limitsExpanded, setLimitsExpanded] = useScreenState("proposal:limits", false);
  const { layout, shown: shownDisclosure, setDisclosure, rowRefs } = details;
  const touch = useTeamTouch();
  const shown = editor?.form ?? composition;
  const ais = [shown.leaderAi, ...shown.roles.map(role => role.ai)].filter((ai): ai is AiSelection => !!ai);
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
  const rows = rosterRows({ composition, catalog, p, editor }, t);
  const roleIds = shown.roles.map(role => role.id);
  const pane = layout === "pane";
  const selection = shownDisclosure.pane;
  const selectedRole = rows.find(row => row.key === selection);
  // A role the user just added with "Add role" opens for editing; roles arriving any other way do not.
  const knownRoles = useRef(roleIds);
  const adding = useRef(false);
  useEffect(() => {
    const added = newUnnamedRole(knownRoles.current, shown.roles);
    knownRoles.current = roleIds;
    if (added && adding.current) setDisclosure(current => openRoleDisclosure(current, added, layout));
    // The press counts for the next roster only: an add that changed nothing must not open a later arrival.
    adding.current = false;
  });
  return <View testID="team-proposal-overview" onLayout={event => { const next = Math.floor(event.nativeEvent.layout.width); if (next > 0) details.setWidth(next); }}
    {...(Platform.OS === "web" && pane && selection !== null ? { onKeyDown: closeOnEscape(details.close) } as object : {})} style={{ gap: 24, minWidth: 0 }}>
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
      {/* Wide enough, the roster and the selected role sit side by side in one box, the pane as tall as the roster.
          No overflow clip here: it would stop the pane's content from staying in view on the web. */}
      <View style={{ borderColor: p.guide, borderWidth: 1, borderRadius: RADIUS.lg, flexDirection: "row", minWidth: 0 }}>
      <View style={{ flex: 1, minWidth: 0, paddingVertical: SPACE.xs, overflow: "hidden", borderTopLeftRadius: RADIUS.lg, borderBottomLeftRadius: RADIUS.lg,
        ...(pane && selectedRole ? {} : { borderTopRightRadius: RADIUS.lg, borderBottomRightRadius: RADIUS.lg }) }}>
        {rows.map(({ key, role }) => <ProposalRole key={key} {...role} rowRef={node => { if (node) rowRefs.current.set(key, node as { focus?(): void }); else rowRefs.current.delete(key); }}
          {...(layout !== "inline" ? { selected: selection === key, onSelect: () => setDisclosure(current => toggleRoleDisclosure(current, key, layout)) }
            : { open: shownDisclosure.inline.includes(key), onToggle: () => setDisclosure(current => toggleRoleDisclosure(current, key, "inline")) })} />)}
        {shown.roles.length === 0 && <View style={{ paddingVertical: SPACE.sm, paddingLeft: SPACE.md + TEXT_X, paddingRight: SPACE.md }}><Note p={p}>{t("noRoles")}</Note></View>}
        {/* Adding a role is the tree's last branch, so it reads as "another member under the lead". */}
        {canAdd && <View style={{ flexDirection: "row" }}>
          <View style={{ width: TREE_X + AVATAR / 2 - SPACE.xs, alignSelf: "stretch" }}>
            <View style={{ position: "absolute", left: TREE_X, top: 0, width: 1, height: SPACE.sm + AVATAR / 2, backgroundColor: p.guide }} />
            <View style={{ position: "absolute", left: TREE_X, top: SPACE.sm + AVATAR / 2, right: 0, height: 1, backgroundColor: p.guide }} />
          </View>
          <Pressable accessibilityRole="button" accessibilityLabel={t("addRole")} onPress={() => { adding.current = true; editor.onAddRole(); }}
            style={({ pressed }) => ({ flex: 1, flexDirection: "row", alignItems: "center", gap: SPACE.md, paddingVertical: SPACE.sm, paddingHorizontal: SPACE.xs, marginRight: SPACE.md, borderRadius: RADIUS.md, backgroundColor: pressed ? p.pressed : "transparent" })}>
            <View style={{ width: AVATAR, height: AVATAR, borderRadius: AVATAR / 2, alignItems: "center", justifyContent: "center", borderWidth: 1, borderStyle: "dashed", borderColor: p.muted }}>
              <Icon name="Plus" size={14} color={p.muted} />
            </View>
            <Text style={{ color: p.muted, ...TYPE.control }}>{t("addRole")}</Text>
          </Pressable>
        </View>}
      </View>
      {pane && selectedRole && <RoleDetailPane key={selectedRole.key} role={selectedRole.role} onClose={details.close} />}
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
        {limits.map(({ key, label, value }) => <View key={key} style={{ flexBasis: editor && touch && layout !== "pane" ? "100%" : 160, flexGrow: 1, minWidth: 0, gap: 4, padding: 12, borderWidth: 1, borderColor: p.guide, borderRadius: 10, backgroundColor: p.hover }}>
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
