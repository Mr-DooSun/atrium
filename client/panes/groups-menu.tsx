import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useTranslation } from "@getpaseo/plugin/client";
import { Icon, Modal, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import { PANE_GROUPS_MAX, capturePaneGroup, dockPaneGroup, renamePaneGroup, removePaneGroup, restorePaneGroup } from "../../shared/panes/groups";
import { migratePaneLayout, type PaneLayout } from "../../shared/panes/layout-rpc";
import { useHoldScreen } from "../screen-stack";
import { parsePanes } from "./layout";
import { type TileSide } from "./tiles";
import { panesText } from "../chat-strings";
import type { Palette } from "../look";
import { layoutSnapshot, setPaneGroups, usePaneGroups } from "./store";

export function GroupsMenu({ p, count, canReturn, canSolo, onSwitch, onSolo, onReturn, canDock, compact }: {
  p: Palette; count: number; compact: boolean; canReturn: boolean; canSolo: boolean;
  onSwitch(layout: PaneLayout): void; onSolo(): void; onReturn(): void; canDock(layout: PaneLayout): boolean;
}) {
  const { t } = useTranslation(panesText);
  const groups = usePaneGroups();
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [docking, setDocking] = useState<string | null>(null);
  useHoldScreen(open);
  const close = () => { setOpen(false); setEditing(null); setDocking(null); setName(""); };
  const button = (label: string, icon: string, action: () => void, disabled = false) => (
    <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={action}
      style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 8, maxWidth: "100%", minHeight: 40, opacity: disabled ? .4 : 1, padding: 8, borderRadius: 6, backgroundColor: pressed ? p.pressed : p.hover })}>
      <Icon name={icon} size={15} color={p.foreground} /><Text style={{ color: p.foreground, fontSize: 12, flexShrink: 1 }}>{label}</Text>
    </Pressable>
  );
  const save = () => {
    if (!name.trim() || editing === null || (editing === "" && atLimit)) return;
    if (editing === "") {
      const current = layoutSnapshot();
      const layout = migratePaneLayout(current.panes, current.tiles, current.focusedKey);
      setPaneGroups(prev => capturePaneGroup(prev, name, layout));
    } else setPaneGroups(prev => renamePaneGroup(prev, editing, name));
    setEditing(null); setName("");
  };
  const current = layoutSnapshot();
  const base = migratePaneLayout(current.panes, current.tiles, current.focusedKey);
  const result = (layout: PaneLayout, side: TileSide) => base.focusedKey ? dockPaneGroup(base, layout, base.focusedKey, side) : base;
  const members = (layout: PaneLayout) => JSON.stringify(parsePanes(layout.panes).map(p => p.key).sort());
  const atLimit = groups.length >= PANE_GROUPS_MAX && !groups.some(group => members(group.layout) === members(base));
  const directions = [["left", "dockLeft", "ArrowLeft"], ["right", "dockRight", "ArrowRight"], ["top", "dockTop", "ArrowUp"], ["bottom", "dockBottom", "ArrowDown"]] as const;
  return <>
    <Pressable accessibilityRole="button" accessibilityLabel={t("savedSplits")} onPress={() => setOpen(true)}
      style={{ flexDirection: "row", gap: 4, alignItems: "center", padding: 8, borderRadius: 6, backgroundColor: p.hover }}>
      <Icon name="Layers" size={18} color={p.foreground} />
      {!compact ? <Text style={{ color: p.foreground, fontSize: 12 }}>{t("savedSplits")}</Text> : null}
    </Pressable>
    {open ? <Modal title={t("savedSplits")} open={open} onOpenChange={v => { if (!v) close(); }}>
      <Modal.Content>
        <View style={{ gap: 8 }}>
          {editing !== null ? <View style={{ gap: 8 }}>
            <TextInput value={name} onChangeText={setName} placeholder={t("splitName")} accessibilityLabel={t("splitName")} maxLength={40}
              onSubmitEditing={save} autoFocus placeholderTextColor={p.muted} style={{ color: p.foreground, backgroundColor: p.background, borderWidth: 1, borderColor: p.guide, borderRadius: 8, padding: 12, minHeight: 44 }} />
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              {button(t("saveSplitName"), "Check", save, !name.trim())}
              {button(t("cancel"), "X", () => { setEditing(null); setName(""); })}
            </View>
          </View> : <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {button(t("saveSplit"), "Save", () => { setEditing(""); setName(""); }, count < 2 || atLimit)}
            {button(t("soloPane"), "Square", () => { close(); onSolo(); }, !canSolo)}
            {button(t("returnSplit"), "Undo2", () => { close(); onReturn(); }, !canReturn)}
          </View>}
          {atLimit ? <Text style={{ color: p.muted, fontSize: 12 }}>{t("splitLimit")}</Text> : null}
          <ScrollView style={{ maxHeight: 340 }} contentContainerStyle={{ gap: 8 }}>
            {groups.length === 0 ? <Text style={{ color: p.muted, padding: 8 }}>{t("noSavedSplits")}</Text> : groups.map(group => (
              <View key={group.id} style={{ borderWidth: 1, borderColor: p.guide, borderRadius: 8, padding: 8, gap: 8 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <Pressable accessibilityRole="button" accessibilityLabel={`${t("openSplit")}: ${group.name}`} style={{ flex: 1, padding: 8 }}
                  onPress={() => { const layout = restorePaneGroup(groups, group.id); if (layout) { close(); onSwitch(layout); } }}>
                  <Text numberOfLines={2} style={{ color: p.foreground, fontSize: 13 }}>{group.name}</Text>
                </Pressable>
                <Pressable accessibilityRole="button" accessibilityLabel={`${t("dockSplit")}: ${group.name}`}
                  disabled={!directions.some(([side]) => canDock(result(group.layout, side)) && result(group.layout, side) !== base)}
                  onPress={() => setDocking(prev => prev === group.id ? null : group.id)} style={{ padding: 8 }}>
                  <Icon name="PanelRightOpen" size={16} color={directions.some(([side]) => result(group.layout, side) !== base && canDock(result(group.layout, side))) ? p.foreground : p.muted} />
                </Pressable>
                <Pressable accessibilityRole="button" accessibilityLabel={`${t("renameSplit")}: ${group.name}`} style={{ padding: 8 }} onPress={() => { setEditing(group.id); setName(group.name); }}>
                  <Icon name="Pencil" size={16} color={p.foreground} />
                </Pressable>
                <Pressable accessibilityRole="button" accessibilityLabel={`${t("deleteSplit")}: ${group.name}`} style={{ padding: 8 }} onPress={() => setPaneGroups(prev => removePaneGroup(prev, group.id))}>
                  <Icon name="Trash2" size={16} color={p.danger} />
                </Pressable>
                </View>
                {docking === group.id ? <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                  {directions.map(([side, label, icon]) => {
                    const placed = result(group.layout, side);
                    return <View key={side}>{button(t(label), icon, () => { close(); onSwitch(placed); }, placed === base || !canDock(placed))}</View>;
                  })}
                </View> : null}
              </View>
            ))}
          </ScrollView>
        </View>
      </Modal.Content>
    </Modal> : null}
  </>;
}
