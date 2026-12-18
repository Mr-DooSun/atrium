import { useEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  getPaseoClient, useHosts, useProject, useProjects, useTranslation, useWorkspaces,
  type ProjectRef, type WorkspaceRef,
} from "@getpaseo/plugin/client";
import { Icon, Modal, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import { isChatFolder } from "../shared/chat/folder";
import type { HiddenProject } from "../shared/project-rpc";
import { useUnhideProject } from "./hide-project";
import type { Palette } from "./look";
import { ProjectTile } from "./project-tile";
import { sidebarText } from "./sidebar-strings";
import { DISABLED_OPACITY, RADIUS, SPACE, TOUCH_TARGET, TYPE } from "./tokens";

interface Props {
  p: Palette;
  selectedHostId: string | null;
  onHostSelected?(hostId: string): void;
  hidden: readonly HiddenProject[];
  onOpen(workspace: WorkspaceRef, project: ProjectRef): void;
}

export function WorkspaceBarButton(props: Props) {
  const { p } = props;
  const { t } = useTranslation(sidebarText);
  const [open, setOpen] = useState(false);
  const multipleHosts = useHosts().length > 1;
  return (
    <>
      <Pressable accessibilityRole="button" accessibilityLabel={t("workspaceBarAdd")} accessibilityState={{ expanded: open }}
        onPress={() => setOpen(true)}
        style={({ pressed }) => ({
          flexDirection: "row", alignItems: "center", gap: SPACE.sm,
          minHeight: TOUCH_TARGET, paddingHorizontal: SPACE.sm, flexShrink: 1, maxWidth: multipleHosts ? "45%" : "100%",
          backgroundColor: pressed || open ? p.pressed : "transparent", borderRadius: RADIUS.md,
        })}>
        <Icon name="FolderPlus" size={16} color={p.muted} />
        <Text numberOfLines={1} style={{ ...TYPE.control, flexShrink: 1, color: p.foreground }}>
          {t(multipleHosts ? "unhide" : "workspaceBarAdd")}
        </Text>
      </Pressable>
      {open ? <WorkspaceBarDialog {...props} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function ProjectChoice({ project, p, path, disabled, choose }: {
  project: ProjectRef; p: Palette; path: string; disabled: boolean; choose(path: string): void;
}) {
  const item = useProject(project, pr => ({ name: pr.displayName, path: pr.rootPath }));
  if (!item) return null;
  const selected = path === item.path;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={item.name + " · " + item.path}
      accessibilityState={{ selected, disabled }} disabled={disabled} onPress={() => choose(item.path)}
      style={({ pressed }) => ({
        flexDirection: "row", alignItems: "center", gap: SPACE.sm, minHeight: TOUCH_TARGET,
        padding: SPACE.sm, borderRadius: RADIUS.md, backgroundColor: selected ? p.selected : pressed ? p.pressed : "transparent",
      })}>
      <ProjectTile project={project} p={p} size={16} />
      <View style={{ flex: 1 }}>
        <Text numberOfLines={1} style={{ ...TYPE.control, color: p.foreground }}>{item.name}</Text>
        <Text numberOfLines={1} ellipsizeMode="middle" style={{ ...TYPE.meta, color: p.muted }}>{item.path}</Text>
      </View>
      {selected ? <Icon name="Check" size={14} color={p.foreground} /> : null}
    </Pressable>
  );
}

function WorkspaceBarDialog({ p, selectedHostId, onHostSelected, hidden, onOpen, onClose }: Props & { onClose(): void }) {
  const { t } = useTranslation(sidebarText);
  const hosts = useHosts();
  const [hostId, setHostId] = useState(() => selectedHostId ?? hosts.find(h => h.status === "online")?.serverId);
  const online = hosts.some(h => h.serverId === hostId && h.status === "online");
  const [path, setPath] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const generation = useRef(0);
  const unhide = useUnhideProject();
  const projects = useProjects({
    where: pr => pr.hostId === hostId && !isChatFolder(pr.rootPath, null),
    orderBy: ["displayName", "asc"],
  });

  // Use Paseo's live refs, even when the reply precedes the sidebar's subscription update.
  const [opening, setOpening] = useState<{ hostId: string; projectId: string; id: string } | null>(null);
  const workspace = useWorkspaces({
    where: w => !!opening && w.hostId === opening.hostId && w.projectId === opening.projectId &&
      w.id === opening.id && !w.background && !w.archivingAt,
  })[0];
  const project = opening && projects.find(pr => pr.hostId === opening.hostId && pr.id === opening.projectId);
  const fail = (message: string) => {
    busy.current = false;
    setOpening(null);
    setPending(false);
    setError(message);
  };
  useEffect(() => {
    // A new connection to the same server has the same IDs. An old request
    // must not change visibility or navigate when that connection comes up.
    if (!online && busy.current) fail(t("workspaceBarOffline"));
    return () => { generation.current++; };
  }, [hostId, online]);
  useEffect(() => {
    if (online && opening && project && workspace) {
      if (selectedHostId && selectedHostId !== opening.hostId) onHostSelected?.(opening.hostId);
      onClose();
      onOpen(workspace, project);
    }
  }, [online, opening, project, workspace, selectedHostId, onHostSelected, onClose, onOpen]);
  const syncError = t("workspaceBarSync");
  useEffect(() => {
    if (!opening) return;
    const timer = setTimeout(() => fail(syncError), 8000);
    return () => clearTimeout(timer);
  }, [opening, syncError]);

  const choose = (value: string) => { setPath(value); setError(""); };
  const add = async () => {
    const folder = path.trim();
    if (!hostId || !online || !folder || busy.current) return;
    if (isChatFolder(folder, null) || !/^(?:[\\/]|~[\\/]|[a-z]:[\\/])/i.test(folder)) {
      setError(t("workspaceBarFailed"));
      return;
    }
    const attempt = ++generation.current;
    busy.current = true;
    setPending(true);
    setError("");
    try {
      // open reuses the local checkout for this host/path, without creating a session.
      const { id, projectId } = await getPaseoClient(hostId).workspaces.open(folder);
      if (generation.current !== attempt) return;
      if (!id || !projectId) return fail(t("workspaceBarFailed"));
      if (hidden.some(entry => entry.hostId === hostId && entry.projectId === projectId)) {
        try { await unhide({ hostId, projectId }); }
        catch { if (generation.current === attempt) fail(t("unhideFailed")); return; }
      }
      if (generation.current === attempt) setOpening({ hostId, projectId, id });
    } catch {
      if (generation.current === attempt) fail(t("workspaceBarFailed"));
    }
  };
  const disabled = pending || !online || !path.trim();
  return (
    <Modal title={t("workspaceBarAdd")} open icon={<Icon name="FolderPlus" size={16} color={p.foreground} />}
      onOpenChange={next => { if (!next && !busy.current) onClose(); }}>
      <Modal.Content>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: SPACE.sm }}>
          {hosts.map(host => {
            const selected = host.serverId === hostId;
            const unavailable = pending || host.status !== "online";
            const name = host.label.trim() || t("unnamedHost");
            const label = hosts.some(h => h.serverId !== host.serverId && h.label.trim() === host.label.trim()) ? name + " · " + host.serverId : name;
            return (
              <Pressable key={host.serverId} accessibilityRole="button" accessibilityLabel={label}
                accessibilityState={{ selected, disabled: unavailable }} disabled={unavailable}
                onPress={() => { if (!selected) { setHostId(host.serverId); choose(""); } }}
                style={({ pressed }) => ({
                  flexDirection: "row", alignItems: "center", gap: SPACE.sm, maxWidth: "100%", minHeight: TOUCH_TARGET,
                  paddingHorizontal: SPACE.md, borderRadius: RADIUS.md, borderWidth: 1, borderColor: selected ? p.foreground : p.guide,
                  backgroundColor: selected ? p.selected : pressed ? p.pressed : "transparent", opacity: unavailable ? DISABLED_OPACITY : 1,
                })}>
                <Icon name={selected ? "Check" : "Server"} size={14} color={p.foreground} />
                <Text numberOfLines={1} style={{ ...TYPE.control, flexShrink: 1, color: p.foreground }}>{label}</Text>
              </Pressable>
            );
          })}
        </View>
        <TextInput accessibilityLabel={t("workspaceBarPath")} placeholder={t("workspaceBarPath")} placeholderTextColor={p.muted}
          editable={!pending && online} autoCorrect={false} autoCapitalize="none" value={path} onChangeText={choose}
          onSubmitEditing={add} style={{ ...TYPE.body, minHeight: TOUCH_TARGET, padding: SPACE.md, color: p.foreground,
            backgroundColor: p.hover, borderWidth: 1, borderColor: p.guide, borderRadius: RADIUS.md }} />
        {projects.length ? <ScrollView style={{ maxHeight: 200 }} nestedScrollEnabled keyboardShouldPersistTaps="handled">
          {projects.map(pr => <ProjectChoice key={pr.key} project={pr} path={path} p={p} disabled={pending || !online} choose={choose} />)}
        </ScrollView> : null}
        {error || !online ? <Text accessibilityRole="alert" style={{ ...TYPE.body, color: p.danger }}>{error || t("workspaceBarOffline")}</Text> : null}
        <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: SPACE.sm }}>
          <Pressable accessibilityRole="button" accessibilityLabel={t("cancel")} disabled={pending} onPress={onClose}
            style={{ padding: SPACE.md, opacity: pending ? DISABLED_OPACITY : 1 }}>
            <Text style={{ ...TYPE.control, color: p.foreground }}>{t("cancel")}</Text>
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel={t("workspaceBarAdd")} disabled={disabled}
            accessibilityState={{ disabled, busy: pending }} onPress={add}
            style={({ pressed }) => ({ padding: SPACE.md, borderRadius: RADIUS.md, backgroundColor: p.foreground,
              opacity: disabled ? DISABLED_OPACITY : pressed ? 0.8 : 1 })}>
            <Text style={{ ...TYPE.control, color: p.background }}>{pending ? t("workspaceBarAdding") : t("unhide")}</Text>
          </Pressable>
        </View>
      </Modal.Content>
    </Modal>
  );
}
