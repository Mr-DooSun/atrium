// Hand-set order of projects and sessions: the saved order from the daemon, the bar shown while reordering, and the
// long-press menu of compact layouts, where a long press used to remove the project directly.
import { useCallback, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRpc, useTranslation } from "@getpaseo/plugin/client";
import { Icon, Modal, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { getProjectOrder, setNodeOrder, setProjectOrder, setProjectName, projectOrderKey, type NodeOrders } from "../shared/project-order";
import { cleanProjectGroups, setProjectGroups, type ProjectGroup } from "../shared/project-groups";
import type { HiddenProject } from "../shared/project-rpc";
import { setSessionGroups, type SessionGroup } from "../shared/session-groups";
import { ROW, TITLE_LINE, type Palette } from "./look";
import { sidebarText } from "./sidebar-strings";
import { teamText } from "./team/strings";
import { MAX_NAME_LENGTH, type RenameState } from "./rename";

export const PROJECT_ORDER_KEY = ["projectOrder", 2] as const;
const KEY = PROJECT_ORDER_KEY;
const NONE: readonly string[] = [];
const NO_NODES: NodeOrders = {};
const NO_HIDDEN: readonly HiddenProject[] = [];
const NO_GROUPS: readonly SessionGroup[] = [];
const NO_PROJECT_GROUPS: readonly ProjectGroup[] = [];

export interface Saved {
  order: readonly string[];
  nodes: NodeOrders;
  /** Projects hidden from the Atrium sidebar, by host and id. Absent from older servers. */
  hiddenProjects?: readonly HiddenProject[];
  /** Session groups, in sidebar order. Absent from older servers. */
  groups?: readonly SessionGroup[];
  projectGroups?: readonly ProjectGroup[];
  projectNames?: Readonly<Record<string, string>>;
}

export type ProjectGroupChange = (groups: readonly ProjectGroup[]) => readonly ProjectGroup[] | null;

export interface ProjectOrder {
  /** Project root paths in the saved order; empty for the default order. */
  saved: readonly string[];
  /** Per parent, its children's keys in the saved order. */
  nodes: NodeOrders;
  save(order: readonly string[]): void;
  saveNodes(group: string, order: readonly string[]): void;
  /** Projects hidden from this sidebar (project.hide), kept by the daemon with the order. */
  hidden: readonly HiddenProject[];
  /** Session groups made by hand, kept by the daemon with the order. */
  groups: readonly SessionGroup[];
  saveGroups(groups: readonly SessionGroup[]): void;
  projectGroups: readonly ProjectGroup[];
  saveProjectGroups(change: ProjectGroupChange): void;
  projectNames: Readonly<Record<string, string>>;
  saveProjectName(hostId: string, rootPath: string, name: string | null): Promise<void>;
}

export function useProjectOrder(): ProjectOrder {
  const get = useRpc(getProjectOrder);
  const set = useRpc(setProjectOrder);
  const setNodes = useRpc(setNodeOrder);
  const setGroups = useRpc(setSessionGroups);
  const setFolderGroups = useRpc(setProjectGroups);
  const setName = useRpc(setProjectName);
  const queryClient = useQueryClient();
  const toast = useToast();
  const { t } = useTranslation(sidebarText);
  const query = useQuery({
    queryKey: KEY,
    queryFn: (): Promise<Saved> => get({}),
    staleTime: 30_000,
    retry: 2,
  });
  // Shown at once; put back if the daemon does not take it. Only what this change touched is put
  // back, onto whatever the cache holds by then: a hide/unhide answered in the meantime (its
  // hiddenProjects) or another save must not be undone with it. Then the daemon's copy is fetched.
  const optimistic = useCallback(
    (
      change: (current: Saved) => Saved,
      revert: (current: Saved, previous: Saved) => Saved,
      send: () => Promise<unknown>,
      failed: "orderFailed" | "groupsFailed" = "orderFailed",
    ) => {
      const previous = queryClient.getQueryData<Saved>(KEY) ?? { order: NONE, nodes: NO_NODES };
      queryClient.setQueryData<Saved>(KEY, change(previous));
      send().catch(() => {
        const current = queryClient.getQueryData<Saved>(KEY);
        if (current) queryClient.setQueryData<Saved>(KEY, revert(current, previous));
        void queryClient.invalidateQueries({ queryKey: KEY });
        toast.error(t(failed));
      });
    },
    [queryClient, toast, t],
  );
  const save = useCallback(
    (order: readonly string[]) =>
      optimistic(
        (current) => ({ ...current, order: [...order] }),
        (current, previous) => ({ ...current, order: previous.order }),
        () => set({ order: [...order] }),
      ),
    [optimistic, set],
  );
  const saveNodes = useCallback(
    (group: string, order: readonly string[]) =>
      optimistic(
        (current) => ({ ...current, nodes: { ...current.nodes, [group]: [...order] } }),
        (current, previous) => ({ ...current, nodes: withGroup(current.nodes, group, previous.nodes[group]) }),
        () => setNodes({ group, order: [...order] }),
      ),
    [optimistic, setNodes],
  );
  const saveGroups = useCallback(
    (groups: readonly SessionGroup[]) =>
      optimistic(
        (current) => ({ ...current, groups: [...groups] }),
        (current, previous) => ({ ...current, groups: previous.groups }),
        () => setGroups({ groups: groups.map((g) => ({ ...g, members: [...g.members] })) }),
        "groupsFailed",
      ),
    [optimistic, setGroups],
  );
  // Group edits are immediate. Read each update from the cache and serialize the writes so a
  // quick series of checks, color changes or name edits cannot overwrite a more recent choice.
  const groupWrites = useRef<{ pending: ProjectGroup[] | null; running: boolean }>({ pending: null, running: false });
  const saveProjectGroups = useCallback((change: ProjectGroupChange) => {
    const previous = queryClient.getQueryData<Saved>(KEY) ?? { order: NONE, nodes: NO_NODES };
    const before = previous.projectGroups ?? NO_PROJECT_GROUPS;
    const result = change(before);
    if (!result) return;
    const next = cleanProjectGroups(result);
    void queryClient.cancelQueries({ queryKey: KEY });
    queryClient.setQueryData<Saved>(KEY, { ...previous, projectGroups: next });
    const writes = groupWrites.current;
    writes.pending = next;
    if (writes.running) return;
    writes.running = true;
    void (async () => {
      let confirmed = before;
      while (writes.pending) {
        const groups = writes.pending;
        writes.pending = null;
        try {
          await setFolderGroups({ groups });
          confirmed = groups;
        } catch {
          // A queued snapshot already includes prior changes. Only roll back if the latest save fails.
          if (!writes.pending) {
            queryClient.setQueryData<Saved>(KEY, (current) => current && { ...current, projectGroups: confirmed });
            toast.error(t("groupsFailed"));
          }
        }
      }
      writes.running = false;
      void queryClient.invalidateQueries({ queryKey: KEY });
    })();
  }, [queryClient, setFolderGroups, toast, t]);
  const saveProjectName = useCallback(async (hostId: string, rootPath: string, name: string | null) => {
    const result = await setName({ hostId, rootPath, name });
    const key = projectOrderKey(hostId, rootPath);
    await queryClient.cancelQueries({ queryKey: KEY });
    queryClient.setQueryData<Saved>(KEY, (current) => {
      const base = current ?? { order: NONE, nodes: NO_NODES };
      const names = { ...base.projectNames };
      if (result.name === null) delete names[key];
      else names[key] = result.name;
      return { ...base, projectNames: names };
    });
    void queryClient.invalidateQueries({ queryKey: KEY });
  }, [setName, queryClient]);
  return {
    projectNames: query.data?.projectNames ?? {},
    saveProjectName,
    projectGroups: query.data?.projectGroups ?? NO_PROJECT_GROUPS,
    saveProjectGroups,
    saved: query.data?.order ?? NONE,
    nodes: query.data?.nodes ?? NO_NODES,
    hidden: query.data?.hiddenProjects ?? NO_HIDDEN,
    groups: query.data?.groups ?? NO_GROUPS,
    save,
    saveGroups,
    saveNodes,
  };
}

/** `nodes` with one group's order set back to `order`, or the group dropped when it had none. */
function withGroup(nodes: NodeOrders, group: string, order: readonly string[] | undefined): NodeOrders {
  const { [group]: _dropped, ...rest } = nodes;
  return order === undefined ? rest : { ...rest, [group]: order };
}

/** Pinned above the projects while reordering. */
export function ReorderBar({ onDone, onReset, canReset, p }: { onDone(): void; onReset(): void; canReset: boolean; p: Palette }) {
  const { t } = useTranslation(sidebarText);
  return (
    <View
      style={{
        minHeight: ROW.minHeight,
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        paddingLeft: 8,
        paddingRight: 4,
        marginBottom: 6,
      }}
    >
      <Icon name="ArrowUpDown" size={14} color={p.muted} />
      <Text numberOfLines={1} style={{ flex: 1, color: p.muted, fontSize: 13 }}>
        {t("reordering")}
      </Text>
      {canReset ? <BarButton label={t("resetOrder")} onPress={onReset} p={p} /> : null}
      <BarButton label={t("done")} onPress={onDone} p={p} primary />
    </View>
  );
}

function BarButton({ label, onPress, p, primary }: { label: string; onPress(): void; p: Palette; primary?: boolean }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={4}
      onPress={onPress}
      style={({ pressed }) => ({
        paddingHorizontal: 10,
        paddingVertical: 4,
        borderRadius: 6,
        backgroundColor: primary ? p.foreground : pressed ? p.pressed : "transparent",
        opacity: primary && pressed ? 0.85 : 1,
      })}
    >
      <Text style={{ color: primary ? p.background : p.muted, fontSize: 12, fontWeight: primary ? "600" : "400" }}>
        {label}
      </Text>
    </Pressable>
  );
}

/** One place up or down, beside a project header while reordering. */
export function MoveButton({ up, disabled, onPress, p }: { up: boolean; disabled: boolean; onPress(): void; p: Palette }) {
  const { t } = useTranslation(sidebarText);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={up ? t("moveUp") : t("moveDown")}
      accessibilityState={{ disabled }}
      disabled={disabled}
      hitSlop={4}
      onPress={onPress}
      style={({ pressed }) => ({
        width: 24,
        height: 24,
        borderRadius: 6,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: pressed ? p.pressed : "transparent",
        opacity: disabled ? 0.3 : 1,
      })}
    >
      <Icon name={up ? "ChevronUp" : "ChevronDown"} size={14} color={p.foreground} />
    </Pressable>
  );
}

/** Project settings directly edit the alias and show current membership. */
export function ProjectMenu({ name, rename, fallback, group, onProjectGroup, onReorder, onDelete, p }: {
  name: string;
  rename: RenameState;
  fallback: string;
  group?: ProjectGroup;
  onProjectGroup?: () => void;
  /** Compact layouts still need an accessible alternative to drag-and-drop. */
  onReorder?: () => void;
  onDelete?: () => void;
  p: Palette;
}) {
  const { t } = useTranslation(sidebarText);
  const run = (action: () => void) => {
    if (rename.pending) return;
    rename.cancel();
    action();
  };
  const action = (icon: string, label: string, onPress: () => void, danger = false) => (
    <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={rename.pending}
      onPress={() => run(onPress)}
      style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 10, padding: 10,
        borderRadius: 8, backgroundColor: pressed ? p.pressed : "transparent", opacity: rename.pending ? 0.45 : 1 })}>
      <Icon name={icon} size={16} color={danger ? p.danger : p.foreground} />
      <Text style={{ color: danger ? p.danger : p.foreground, fontSize: 14, flexShrink: 1 }}>{label}</Text>
    </Pressable>
  );
  return <Modal title={name} icon={<Icon name="Folder" size={16} color={p.foreground} />}
    open={rename.editing} onOpenChange={(next) => { if (!next && !rename.pending) rename.cancel(); }}>
    <Modal.Content contentContainerStyle={{ padding: 16, gap: 16 }}>
      <View style={{ gap: 7 }}>
        <Text style={{ color: p.muted, fontSize: 12, fontWeight: "600" }}>{t("displayName")}</Text>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <TextInput accessibilityLabel={t("displayName")} value={rename.draft} onChangeText={rename.setDraft}
            placeholder={fallback} placeholderTextColor={p.muted} editable={!rename.pending}
            maxLength={MAX_NAME_LENGTH} onSubmitEditing={rename.save} returnKeyType="done"
            style={{ flex: 1, minWidth: 0, borderWidth: 1, borderColor: p.guide, borderRadius: 8,
              paddingHorizontal: 10, paddingVertical: 9, color: p.foreground, fontSize: 14 }} />
          <Pressable accessibilityRole="button" accessibilityLabel={t("save")} disabled={rename.pending}
            onPress={rename.save} style={({ pressed }) => ({ paddingHorizontal: 14, paddingVertical: 10,
              borderRadius: 8, backgroundColor: pressed ? p.pressed : p.selected, opacity: rename.pending ? 0.5 : 1 })}>
            <Text style={{ color: p.foreground, fontWeight: "600", fontSize: 13 }}>{t(rename.pending ? "saving" : "save")}</Text>
          </Pressable>
        </View>
        <Text style={{ color: p.muted, fontSize: 12 }}>{t("renameFallbackProject", { name: fallback })}</Text>
      </View>
      {onProjectGroup ? <View style={{ gap: 7 }}>
        <Text style={{ color: p.muted, fontSize: 12, fontWeight: "600" }}>{t("projectGroupOptions")}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel={`${t("projectGroupOptions")}: ${group?.name ?? t("noProjectGroup")}`}
          disabled={rename.pending} onPress={() => run(onProjectGroup)}
          style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 8, padding: 10,
            borderWidth: 1, borderColor: p.guide, borderRadius: 8, backgroundColor: pressed ? p.pressed : p.hover })}>
          <Icon name="Layers" size={16} color={group?.color === undefined ? p.muted : p.projects[group.color] ?? p.muted} />
          <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: p.foreground, fontSize: 14 }}>{group?.name ?? t("noProjectGroup")}</Text>
          <Icon name="ChevronRight" size={15} color={p.muted} />
        </Pressable>
      </View> : null}
      {onReorder ? action("ArrowUpDown", t("reorder"), onReorder) : null}
      {onDelete ? <View style={{ borderTopWidth: 1, borderTopColor: p.guide, paddingTop: 5 }}>
        {action("Trash2", t("deleteWorkspace"), onDelete, true)}
      </View> : null}
    </Modal.Content>
  </Modal>;
}

// ── Session → pane drag ────────────────────────────────────────────────

/** How far past the sidebar's edge the pointer must go to start a pane drag, and how far back it
 *  must come to return to reordering (the gap keeps a pointer on the edge from flickering). */
export const PANE_DRAG_ENTER = 12;
/** Horizontal travel that starts a pane drag even inside the sidebar (a very wide one). */
export const PANE_DRAG_FAR = 220;
export const PANE_DRAG_FAR_EXIT = 180;

/** Whether `x` is beyond the sidebar's edges by more than `margin`; false when the edges are unknown. */
export function outsideSidebar(x: number, left: number, right: number, margin = 0): boolean {
  return right > left && (x > right + margin || x < left - margin);
}

/**
 * Whether a session drag at `x` is a drag toward the panes rather than a reorder. Pure: `left` and
 * `right` are the sidebar's edges on the page (right <= left when unknown), `startX` is where the
 * press began, `active` whether the gesture already is a pane drag (it then leaves more slowly).
 * `dropZones`: whether the panes screen is mounted. With it, leaving the sidebar or travelling far
 * sideways counts; without it only leaving the sidebar does (a drop then opens the panes screen).
 */
export function isPaneDrag(args: {
  x: number;
  startX: number;
  left: number;
  right: number;
  active: boolean;
  dropZones: boolean;
}): boolean {
  if (outsideSidebar(args.x, args.left, args.right, args.active ? 0 : PANE_DRAG_ENTER)) return true;
  if (!args.dropZones) return false;
  return Math.abs(args.x - args.startX) > (args.active ? PANE_DRAG_FAR_EXIT : PANE_DRAG_FAR);
}

/** A single row-actions entry replaces the separate hover buttons. */
export function RowMenuButton({ onPress, p }: { onPress: () => void; p: Palette }) {
  const { t } = useTranslation(sidebarText);
  return <Pressable accessibilityRole="button" accessibilityLabel={t("rowOptions")}
    hitSlop={6} onPress={onPress}
    style={({ pressed }) => ({ width: 22, height: TITLE_LINE, borderRadius: 5, alignItems: "center",
      justifyContent: "center", backgroundColor: pressed ? p.pressed : "transparent" })}>
    <Icon name="Ellipsis" size={15} color={p.muted} />
  </Pressable>;
}

/** Compact layouts have no hover: a long press on a session row offers these. */
export function SessionMenu({
  name,
  open,
  onClose,
  onOpenInPanes,
  onRename,
  onGroup,
  onCreateTeam,
  onManageTeam,
  onArchive,
  onDelete,
  p,
}: {
  name: string;
  open: boolean;
  onClose(): void;
  /** Keyboard-, touch-, and mouse-accessible alternative to dragging a session. */
  onOpenInPanes?: () => void;
  /** Workspace rows only: always offer the accessible rename action. */
  onRename?: () => void;
  /** Put the session in a group, or take it out. */
  onGroup?: () => void;
  onCreateTeam?: () => void;
  onManageTeam?: () => void;
  onArchive?: () => void;
  onDelete?: () => void;
  p: Palette;
}) {
  const { t } = useTranslation(sidebarText);
  const { t: teamT } = useTranslation(teamText);
  const item = (icon: string, label: string, onPress: () => void, danger = false) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={() => {
        onClose();
        onPress();
      }}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        paddingHorizontal: 10,
        paddingVertical: 10,
        borderRadius: 8,
        backgroundColor: pressed ? p.pressed : "transparent",
      })}
    >
      <Icon name={icon} size={16} color={danger ? p.danger : p.foreground} />
      <Text style={{ color: danger ? p.danger : p.foreground, fontSize: 14, flexShrink: 1 }}>{label}</Text>
    </Pressable>
  );
  return (
    <Modal
      title={name}
      icon={<Icon name="MessageSquare" size={16} color={p.foreground} />}
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <Modal.Content>
        {onCreateTeam ? item("Users", teamT("createTeam"), onCreateTeam) : null}
        {onManageTeam ? item("Settings2", teamT("manageTeam"), onManageTeam) : null}
        {onOpenInPanes ? item("PanelRightOpen", t("openInPanes"), onOpenInPanes) : null}
        {onRename ? item("Pencil", t("rename"), onRename) : null}
        {onGroup ? item("Layers", t("addToGroup"), onGroup) : null}
        {onArchive ? item("Archive", t("archive"), onArchive) : null}
        {onDelete ? item("Trash2", t("deleteSession"), onDelete, true) : null}
      </Modal.Content>
    </Modal>
  );
}
