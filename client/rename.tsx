import { useCallback, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { usePaseo, useTranslation, type WorkspaceRef } from "@getpaseo/plugin/client";
import { Icon, Modal, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { TITLE_LINE, type Palette } from "./look";
import { refreshSidebarDirectory } from "./sidebar-directory";
import { sidebarText } from "./sidebar-strings";

/** Longest display name the dialog takes. */
export const MAX_NAME_LENGTH = 80;

export interface RenameFallback {
  kind: "branch" | "folder" | "project";
  name: string;
}

/** Paseo derives an untitled workspace's name from its branch, or from its folder outside git. */
export function renameFallback(branch: string | null, directory: string): RenameFallback {
  if (branch) return { kind: "branch", name: branch };
  const parts = directory.split(/[\\/]/).filter(Boolean);
  return { kind: "folder", name: parts[parts.length - 1] ?? directory };
}

export interface RenameState {
  editing: boolean;
  pending: boolean;
  draft: string;
  setDraft(value: string): void;
  begin(): void;
  cancel(): void;
  save(): void;
}

/**
 * A workspace's display name is its Paseo title, stored by the daemon, so Paseo's own sidebar
 * and every other client show the same name. An empty name clears the title and the row falls
 * back to the name Paseo derives (branch, else folder).
 */
export function useRename(ref: WorkspaceRef | null, current: string | null): RenameState {
  const paseo = usePaseo();
  const toast = useToast();
  const { t } = useTranslation(sidebarText);
  const key = ref && JSON.stringify([ref.hostId, ref.id]);
  const [requested, setRequested] = useState<string | null>(null);
  const editing = !!requested && requested === key;
  const activeKey = useRef<string | null>(null);
  activeKey.current = editing ? key : null;
  const saving = useRef(false);
  const [pending, setPending] = useState(false);
  const [draft, setDraft] = useState("");

  const save = useCallback(async () => {
    if (!ref?.hostId || !editing || activeKey.current !== key || saving.current) return;
    const next = draft.trim() || null;
    if (next === current) {
      setRequested(null);
      return;
    }
    saving.current = true;
    setPending(true);
    try {
      // Host resolution itself can throw synchronously after a disconnect.
      await paseo.workspaces.ref(ref).setTitle(next);
      setRequested(null);
    } catch (error: unknown) {
      toast.error(error instanceof Error ? error.message : t("renameFailed"));
    } finally {
      saving.current = false;
      setPending(false);
      refreshSidebarDirectory(ref.hostId);
    }
  }, [paseo, ref, current, draft, editing, key, toast, t]);

  return {
    editing,
    pending,
    draft,
    setDraft,
    begin: useCallback(() => {
      if (!ref?.hostId || saving.current) return;
      setDraft(current ?? "");
      setRequested(key);
    }, [ref, current, key]),
    cancel: useCallback(() => setRequested(null), []),
    save,
  };
}

/** Alias only: it does not rename the checkout or the native project. */
export function useProjectRename(current: string | null, persist: (name: string | null) => Promise<void>): RenameState {
  const toast = useToast();
  const { t } = useTranslation(sidebarText);
  const [editing, setEditing] = useState(false);
  const [pending, setPending] = useState(false);
  const [draft, setDraft] = useState("");
  const saving = useRef(false);
  const save = () => {
    if (saving.current) return;
    const next = draft.trim() || null;
    if (next === current) { setEditing(false); return; }
    saving.current = true;
    setPending(true);
    void persist(next).then(() => setEditing(false)).catch(() => toast.error(t("projectRenameFailed")))
      .finally(() => { saving.current = false; setPending(false); });
  };
  return { editing, pending, draft, setDraft, save, cancel: () => setEditing(false),
    begin: () => { setDraft(current ?? ""); setEditing(true); } };
}

/** Trailing button shown on hover, before the archive button. */
export function RenameButton({ onPress, p }: { onPress(): void; p: Palette }) {
  const [hovered, setHovered] = useState(false);
  const { t } = useTranslation(sidebarText);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t("rename")}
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
      <Icon name="Pencil" size={13} color={hovered ? p.foreground : p.muted} />
    </Pressable>
  );
}

/** Rendered beside the row, like the archive dialog, so its presses never reach the row. */
export function RenameModal({
  state,
  fallback,
  p,
}: {
  state: RenameState;
  /** What Paseo names the workspace without a title (its branch, else its folder): the
   *  placeholder, and what an empty name falls back to. */
  fallback: RenameFallback;
  p: Palette;
}) {
  const { t } = useTranslation(sidebarText);
  return (
    <Modal
      title={t("displayName")}
      icon={<Icon name="Pencil" size={16} color={p.foreground} />}
      open={state.editing}
      onOpenChange={(open) => {
        if (!open && !state.pending) state.cancel();
      }}
    >
      <Modal.Content>
        <TextInput
          autoFocus
          accessibilityLabel={t("displayName")}
          value={state.draft}
          onChangeText={state.setDraft}
          onSubmitEditing={state.save}
          // Long names push the project name out of Paseo's header; Paseo itself sets no limit.
          maxLength={MAX_NAME_LENGTH}
          placeholder={fallback.name}
          placeholderTextColor={p.muted}
          editable={!state.pending}
          returnKeyType="done"
          style={{
            color: p.foreground,
            fontSize: 14,
            paddingHorizontal: 12,
            paddingVertical: 8,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: p.guide,
          }}
        />
        <Text style={{ color: p.muted, fontSize: 12, lineHeight: 17 }}>
          {t(fallback.kind === "branch" ? "renameFallbackBranch" : fallback.kind === "project" ? "renameFallbackProject" : "renameFallbackFolder", { name: fallback.name })}
        </Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 8, marginTop: 4 }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("cancel")}
            disabled={state.pending}
            onPress={state.cancel}
            style={({ pressed }) => ({
              paddingHorizontal: 16,
              paddingVertical: 8,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: p.guide,
              backgroundColor: pressed ? p.pressed : "transparent",
            })}
          >
            <Text style={{ color: p.foreground, fontSize: 13 }}>{t("cancel")}</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("save")}
            disabled={state.pending}
            onPress={state.save}
            style={({ pressed }) => ({
              paddingHorizontal: 16,
              paddingVertical: 8,
              borderRadius: 8,
              backgroundColor: p.foreground,
              opacity: state.pending ? 0.6 : pressed ? 0.85 : 1,
            })}
          >
            <Text style={{ color: p.background, fontSize: 13, fontWeight: "600" }}>
              {t(state.pending ? "saving" : "save")}
            </Text>
          </Pressable>
        </View>
      </Modal.Content>
    </Modal>
  );
}
