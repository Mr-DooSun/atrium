// Session groups in the sidebar: the button on a session row, the dialog that puts a session in a
// group (or makes one), and the group header's menu. The groups themselves are kept by the daemon
// with the sidebar order (see `useProjectOrder`).
import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useTranslation } from "@getpaseo/plugin/client";
import { Icon, Modal, TextInput } from "@getpaseo/plugin/client/ui";
import { MAX_GROUP_NAME, MAX_GROUPS, type SessionGroup } from "../shared/session-groups";
import { TITLE_LINE, type Palette } from "./look";
import { sidebarText } from "./sidebar-strings";

/** Hover button on a session row: opens the group dialog for it. */
export function GroupButton({ onPress, p }: { onPress(): void; p: Palette }) {
  const [hovered, setHovered] = useState(false);
  const { t } = useTranslation(sidebarText);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t("addToGroup")}
      hitSlop={6}
      onPress={onPress}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      style={{
        width: 20,
        height: TITLE_LINE,
        borderRadius: 5,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: hovered ? p.pressed : "transparent",
      }}
    >
      <Icon name="Layers" size={13} color={hovered ? p.foreground : p.muted} />
    </Pressable>
  );
}

function MenuItem({
  icon,
  label,
  onPress,
  p,
  danger,
  checked,
  disabled,
}: {
  icon: string;
  label: string;
  onPress(): void;
  p: Palette;
  danger?: boolean;
  checked?: boolean;
  disabled?: boolean;
}) {
  const { t } = useTranslation(sidebarText);
  const color = danger ? p.danger : p.foreground;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={checked ? `${label} · ${t("currentGroup")}` : label}
      accessibilityState={{ selected: !!checked, disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        paddingHorizontal: 10,
        paddingVertical: 10,
        borderRadius: 8,
        backgroundColor: pressed ? p.pressed : "transparent",
        opacity: disabled ? 0.4 : 1,
      })}
    >
      <Icon name={icon} size={16} color={color} />
      <Text numberOfLines={1} style={{ flex: 1, color, fontSize: 14 }}>{label}</Text>
      {checked ? <Icon name="Check" size={16} color={p.foreground} /> : null}
    </Pressable>
  );
}

function NameInput({
  value,
  onChange,
  onSubmit,
  submitLabel,
  p,
  autoFocus,
}: {
  value: string;
  onChange(value: string): void;
  onSubmit(): void;
  submitLabel: string;
  p: Palette;
  autoFocus?: boolean;
}) {
  const { t } = useTranslation(sidebarText);
  const empty = value.trim().length === 0;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      <TextInput
        accessibilityLabel={t("groupName")}
        autoFocus={autoFocus}
        value={value}
        onChangeText={onChange}
        onSubmitEditing={() => {
          if (!empty) onSubmit();
        }}
        maxLength={MAX_GROUP_NAME}
        placeholder={t("groupName")}
        placeholderTextColor={p.muted}
        returnKeyType="done"
        style={{
          flex: 1,
          minWidth: 0,
          color: p.foreground,
          fontSize: 14,
          paddingHorizontal: 10,
          paddingVertical: 8,
          borderRadius: 8,
          borderWidth: 1,
          borderColor: p.guide,
        }}
      />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={submitLabel}
        accessibilityState={{ disabled: empty }}
        disabled={empty}
        onPress={onSubmit}
        style={({ pressed }) => ({
          paddingHorizontal: 14,
          paddingVertical: 8,
          borderRadius: 8,
          backgroundColor: p.foreground,
          opacity: empty ? 0.4 : pressed ? 0.85 : 1,
        })}
      >
        <Text style={{ color: p.background, fontSize: 13, fontWeight: "600" }}>{submitLabel}</Text>
      </Pressable>
    </View>
  );
}

export interface GroupPick {
  /** The session's tree node key. */
  readonly key: string;
  readonly name: string;
}

/** Puts one session in a group, makes a new group with it, or takes it out of its group. */
export function GroupPicker({
  pick,
  groups,
  current,
  onClose,
  onAdd,
  onCreate,
  onRemove,
  p,
}: {
  pick: GroupPick | null;
  groups: readonly SessionGroup[];
  /** The group the session is in now, by id. */
  current: string | null;
  onClose(): void;
  onAdd(groupId: string): void;
  onCreate(name: string): void;
  onRemove(): void;
  p: Palette;
}) {
  const { t } = useTranslation(sidebarText);
  const [draft, setDraft] = useState("");
  useEffect(() => {
    if (pick) setDraft("");
  }, [pick]);
  const done = (fn: () => void) => () => {
    onClose();
    fn();
  };
  return (
    <Modal
      title={pick?.name ?? t("addToGroup")}
      icon={<Icon name="Layers" size={16} color={p.foreground} />}
      open={pick !== null}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <Modal.Content>
        {groups.map((g) => (
          <MenuItem
            key={g.id}
            icon="Layers"
            label={g.name}
            checked={g.id === current}
            onPress={done(() => (g.id === current ? undefined : onAdd(g.id)))}
            p={p}
          />
        ))}
        {current ? <MenuItem icon="X" label={t("removeFromGroup")} onPress={done(onRemove)} p={p} /> : null}
        {groups.length < MAX_GROUPS ? (
          <View style={{ gap: 6, marginTop: groups.length > 0 ? 6 : 0 }}>
            <Text style={{ color: p.muted, fontSize: 12 }}>{t("newGroup")}</Text>
            <NameInput
              value={draft}
              onChange={setDraft}
              onSubmit={done(() => onCreate(draft))}
              submitLabel={t("createGroup")}
              autoFocus={groups.length === 0}
              p={p}
            />
          </View>
        ) : null}
      </Modal.Content>
    </Modal>
  );
}

/** A group header's options: rename, move, delete (its sessions go back to their projects). */
export function GroupMenu({
  group,
  open,
  onClose,
  onRename,
  onMove,
  canMoveUp,
  canMoveDown,
  onDelete,
  p,
}: {
  group: SessionGroup;
  open: boolean;
  onClose(): void;
  onRename(name: string): void;
  onMove(delta: -1 | 1): void;
  canMoveUp: boolean;
  canMoveDown: boolean;
  onDelete(): void;
  p: Palette;
}) {
  const { t } = useTranslation(sidebarText);
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState(group.name);
  useEffect(() => {
    if (open) {
      setRenaming(false);
      setDraft(group.name);
    }
  }, [open, group.name]);
  const done = (fn: () => void) => () => {
    onClose();
    fn();
  };
  return (
    <Modal
      title={group.name}
      icon={<Icon name="Layers" size={16} color={p.foreground} />}
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <Modal.Content>
        {renaming ? (
          <NameInput
            value={draft}
            onChange={setDraft}
            onSubmit={done(() => onRename(draft))}
            submitLabel={t("save")}
            autoFocus
            p={p}
          />
        ) : (
          <MenuItem icon="Pencil" label={t("renameGroup")} onPress={() => setRenaming(true)} p={p} />
        )}
        <MenuItem icon="ChevronUp" label={t("moveUp")} disabled={!canMoveUp} onPress={done(() => onMove(-1))} p={p} />
        <MenuItem icon="ChevronDown" label={t("moveDown")} disabled={!canMoveDown} onPress={done(() => onMove(1))} p={p} />
        <MenuItem icon="Trash2" label={t("deleteGroup")} danger onPress={done(onDelete)} p={p} />
        <Text style={{ color: p.muted, fontSize: 12, lineHeight: 17, paddingHorizontal: 10 }}>{t("deleteGroupBody")}</Text>
      </Modal.Content>
    </Modal>
  );
}
