import { useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useTranslation } from "@getpaseo/plugin/client";
import { Icon, Modal, TextInput } from "@getpaseo/plugin/client/ui";
import { editProjectGroup, moveProjectToGroup, type ProjectGroup } from "../shared/project-groups";
import { newGroupId } from "../shared/session-groups";
import { projectColor, projectColorIndex, type Palette } from "./look";
import { readableOn } from "./panes/layout";
import type { ProjectGroupChange } from "./project-order";
import { sidebarText } from "./sidebar-strings";

export type ProjectGroupPick = { hostId: string; root: string; projectKey: string } | { hostId: string; group: ProjectGroup };

export function groupAccent(p: Palette, group: Pick<ProjectGroup, "hostId" | "id" | "color">): string {
  return projectColor(p, group.hostId, group.id, group.color);
}

const folderName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

function GroupChoice({ label, detail, icon, accent, checked, checkbox, onPress, disabled, p }: {
  label: string;
  detail?: string;
  icon: string;
  accent?: string;
  checked?: boolean;
  checkbox?: boolean;
  onPress(): void;
  disabled?: boolean;
  p: Palette;
}) {
  const color = accent ?? p.foreground;
  return (
    <Pressable accessibilityRole={checkbox ? "checkbox" : "button"} accessibilityLabel={detail ? `${label} · ${detail}` : label}
      accessibilityState={{ selected: !!checked, checked: checkbox ? !!checked : undefined, disabled: !!disabled }} disabled={disabled} onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row", alignItems: "center", gap: 10, padding: 10, borderRadius: 8,
        borderWidth: 1, borderColor: checked ? color : p.guide,
        backgroundColor: checked ? p.selected : pressed ? p.pressed : p.hover,
        opacity: disabled ? 0.45 : 1,
      })}>
      <View style={{ width: 30, height: 30, borderRadius: 7, alignItems: "center", justifyContent: "center", backgroundColor: accent ? `${accent}30` : p.pressed }}>
        <Icon name={icon} size={17} color={color} />
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
        <Text style={{ color: p.foreground, fontSize: 14, fontWeight: "600" }}>{label}</Text>
        {detail ? <Text style={{ color: p.muted, fontSize: 12, lineHeight: 16 }}>{detail}</Text> : null}
      </View>
      {checkbox ? <View style={{ width: 19, height: 19, borderRadius: 5, borderWidth: 1, borderColor: checked ? color : p.muted, backgroundColor: checked ? color : "transparent", alignItems: "center", justifyContent: "center" }}>
        {checked ? <Icon name="Check" size={14} color={readableOn(color)} /> : null}
      </View> : <Icon name={checked ? "Check" : "ChevronRight"} size={17} color={checked ? color : p.muted} />}
    </Pressable>
  );
}

function DialogAction({ label, onPress, p, danger }: {
  label: string; onPress(): void; p: Palette; danger?: boolean;
}) {
  return (
    <Pressable accessibilityRole="button" onPress={onPress}
      style={({ pressed }) => ({
        flex: 1, alignItems: "center", justifyContent: "center", paddingVertical: 11, paddingHorizontal: 10,
        borderRadius: 8, borderWidth: 1, borderColor: p.guide,
        backgroundColor: pressed ? p.pressed : p.hover,
      })}>
      <Text style={{ fontSize: 13, fontWeight: "600", color: danger ? p.danger : p.foreground }}>{label}</Text>
    </Pressable>
  );
}

export function ProjectGroupDialog({ pick, groups, folders, onClose, onBack, onChange, p }: {
  pick: ProjectGroupPick;
  groups: readonly ProjectGroup[];
  folders: readonly string[];
  onClose(): void;
  onBack?: () => void;
  onChange(change: ProjectGroupChange): void;
  p: Palette;
}) {
  const { t } = useTranslation(sidebarText);
  const existing = "group" in pick ? pick.group : undefined;
  const root = "root" in pick ? pick.root : undefined;
  const current = groups.find((g) => g.hostId === pick.hostId && root !== undefined && g.members.includes(root));
  const [id, setId] = useState(() => existing?.id ?? newGroupId());
  const initialName = existing?.name ?? (root ? folderName(root).slice(0, 60) : t("projectGroupCreate"));
  const [draft, setDraft] = useState(initialName);
  const [fallbackColor, setFallbackColor] = useState(() => projectColorIndex(p, pick.hostId, id, existing?.color));
  const [editing, setEditing] = useState(!!existing);
  const live = groups.find((group) => group.id === id);
  const selected = live?.members ?? [];
  const color = live?.color ?? fallbackColor;
  const accent = p.projects[color];
  const choices = [...new Set([...(existing?.members ?? (root ? [root] : [])), ...folders, ...selected])];

  const updateGroup = (change: (group: ProjectGroup) => ProjectGroup | null, create = false) => {
    onChange((latest) => {
      const found = latest.find((group) => group.id === id);
      if (!found && !create) return null;
      const group = found ?? { id, hostId: pick.hostId, name: draft.trim() || initialName, color, members: [] };
      const next = change(group);
      return next ? editProjectGroup(latest, next) : null;
    });
  };
  const rename = (value: string) => {
    setDraft(value);
    const name = value.trim();
    if (name) updateGroup((group) => group.name === name ? null : { ...group, name });
  };
  const chooseColor = (value: number) => {
    setFallbackColor(value);
    updateGroup((group) => group.color === value ? null : { ...group, color: value });
  };
  const toggleFolder = (folder: string) => {
    updateGroup((group) => {
      const members = group.members.includes(folder) ? group.members.filter((member) => member !== folder) : [...group.members, folder];
      return { ...group, members };
    }, true);
  };
  const createGroup = () => {
    if (!root) return;
    updateGroup((group) => ({ ...group, members: [root] }), true);
    setEditing(true);
  };
  const dissolve = () => {
    onChange((latest) => latest.filter((group) => group.id !== id));
    onClose();
  };
  const goBack = () => {
    if (!editing) { onBack?.(); return; }
    // Creating a group saves immediately; going back only navigates, never undoes membership.
    const nextId = newGroupId();
    setId(nextId);
    setDraft(initialName);
    setFallbackColor(projectColorIndex(p, pick.hostId, nextId));
    setEditing(false);
  };
  const title = editing ? t(existing ? "projectGroupEdit" : "projectGroupCreate") : t("projectGroupOptions");
  const labelStyle = { color: p.foreground, fontSize: 13, fontWeight: "600" as const };
  return (
    <Modal title={title} icon={<Icon name="Layers" size={18} color={accent} />} open onOpenChange={(open) => { if (!open) onClose(); }}>
      <Modal.Content>
        <View style={{ gap: 14 }}>
          {onBack ? <Pressable accessibilityRole="button" accessibilityLabel={t("projectGroupBack")} onPress={goBack}
            style={({ pressed }) => ({ alignSelf: "flex-start", flexDirection: "row", alignItems: "center", gap: 6,
              paddingHorizontal: 8, paddingVertical: 6, borderRadius: 6, backgroundColor: pressed ? p.pressed : "transparent" })}>
            <Icon name="ChevronLeft" size={17} color={p.muted} />
            <Text style={{ color: p.foreground, fontSize: 13 }}>{t("projectGroupBack")}</Text>
          </Pressable> : null}
          {editing ? <>
            <View style={{ gap: 7 }}>
              <Text style={labelStyle}>{t("groupName")}</Text>
              <TextInput autoFocus={!existing} value={draft} onChangeText={rename} onBlur={() => setDraft(live?.name ?? (draft.trim() || initialName))} maxLength={60} placeholder={t("groupName")} placeholderTextColor={p.muted}
                style={{ color: p.foreground, backgroundColor: p.hover, fontSize: 15, borderColor: accent, borderWidth: 1, borderRadius: 8, padding: 12 }} />
            </View>
            <View style={{ gap: 7 }}>
              <Text style={labelStyle}>{t("projectGroupColor")}</Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                {p.projects.map((swatch, index) => (
                  <Pressable key={index} accessibilityRole="button" accessibilityLabel={`${t("projectGroupColor")} ${index + 1}`}
                    accessibilityState={{ selected: index === color }} onPress={() => chooseColor(index)}
                    style={{ width: 30, height: 30, borderRadius: 8, backgroundColor: swatch, borderWidth: index === color ? 2 : 1,
                      borderColor: index === color ? p.foreground : p.guide, alignItems: "center", justifyContent: "center" }}>
                    {index === color ? <Icon name="Check" size={17} color={readableOn(swatch)} /> : null}
                  </Pressable>
                ))}
              </View>
            </View>
            <View style={{ gap: 6 }}>
              <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                <Text style={labelStyle}>{t("projectGroupFolders")}</Text>
                <Text style={{ color: p.muted, fontSize: 12 }}>{selected.length} / {choices.length}</Text>
              </View>
              <ScrollView style={{ maxHeight: 250 }} contentContainerStyle={{ gap: 6 }}>
                {choices.map((folder) => <GroupChoice key={folder} label={folderName(folder)} detail={folder} icon="Folder"
                  accent={selected.includes(folder) ? accent : undefined} checked={selected.includes(folder)} checkbox disabled={!selected.includes(folder) && selected.length >= 1000} p={p}
                  onPress={() => toggleFolder(folder)} />)}
              </ScrollView>
            </View>
            {live ? <View style={{ flexDirection: "row", borderTopWidth: 1, borderTopColor: p.guide, paddingTop: 12 }}>
              <DialogAction label={t("projectGroupDissolve")} onPress={dissolve} p={p} danger />
            </View> : null}
          </> : <>
            {root ? <View style={{ borderWidth: 1, borderColor: p.guide, borderRadius: 8, padding: 10, backgroundColor: p.hover, gap: 4 }}>
              <Text style={labelStyle}>{folderName(root)}</Text>
              <Text style={{ color: p.muted, fontSize: 12 }}>{root}</Text>
            </View> : null}
            <ScrollView style={{ maxHeight: 280 }} contentContainerStyle={{ gap: 6 }}>
              {groups.filter((g) => g.hostId === pick.hostId).map((g) => <GroupChoice key={g.id} label={g.name}
                detail={`${t("projectGroupFolders")} · ${g.members.length}`} icon="Layers" disabled={g.id !== current?.id && g.members.length >= 1000} accent={groupAccent(p, g)} checked={g.id === current?.id} p={p}
                onPress={() => { if (root) onChange((latest) => moveProjectToGroup(latest, g.id, pick.hostId, root)); onClose(); }} />)}
            </ScrollView>
            <GroupChoice label={t("projectGroupCreate")} icon="Plus" accent={accent} onPress={createGroup} disabled={groups.length >= 100} p={p} />
            {current ? <DialogAction label={t("removeFromGroup")} onPress={() => { onChange((latest) => latest.map((g) => g.id === current.id ? { ...g, members: g.members.filter((r) => r !== root) } : g)); onClose(); }} p={p} /> : null}
          </>}
        </View>
      </Modal.Content>
    </Modal>
  );
}
