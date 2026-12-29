// Hide a project from the Atrium sidebar, and show it again. Only this sidebar's view changes: the
// Paseo project, its sessions and its files stay as they are, and Paseo's own sidebar still lists
// it. The daemon keeps the hidden list with the project order (project.hide / project.unhide).
//
// The entry lives with the Atrium on the project's own host when that installation is reachable
// here (see project-order-hosts), else on this plugin's own daemon: a project of any host can be
// hidden, even while that host is offline. Each entry names the project's own host.
import { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useQueryClient } from "@tanstack/react-query";
import { sidebarHostName } from "./sidebar-visibility";
import { useHosts, useProjects, useRpc, useTranslation, type ProjectRef } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { hideProject, unhideProject, type HiddenProject } from "../shared/project-rpc";
import { ArchiveModal, type ArchiveState } from "./archive";
import { ROW, type Palette } from "./look";
import { RADIUS, SPACE, TOUCH_TARGET, TYPE } from "./tokens";
import { PROJECT_ORDER_KEY, hostSettingsKey, type Saved } from "./project-order";
import { useOwnHost } from "./own-host";
import { getReadyAtriumRoute } from "./team/host-routes";
import { ProjectTile } from "./project-tile";
import { sidebarText } from "./sidebar-strings";

export interface HideProjectState extends ArchiveState {
  /** Why the last attempt failed; shown in the dialog, which stays open. */
  error: string | null;
}

/** Puts the daemon's answer in the order query at once, then refetches it. */
function useApplyHidden() {
  const queryClient = useQueryClient();
  return useCallback(
    (hiddenProjects: readonly HiddenProject[]) => {
      const current = queryClient.getQueryData<Saved>(PROJECT_ORDER_KEY);
      if (current) queryClient.setQueryData<Saved>(PROJECT_ORDER_KEY, { ...current, hiddenProjects: [...hiddenProjects] });
      void queryClient.invalidateQueries({ queryKey: PROJECT_ORDER_KEY });
    },
    [queryClient],
  );
}

export function useHideProject(reference: ProjectRef): HideProjectState {
  const localHide = useRpc(hideProject);
  const ownHost = useOwnHost();
  const queryClient = useQueryClient();
  const applyHidden = useApplyHidden();
  const { t } = useTranslation(sidebarText);
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const confirm = useCallback(() => {
    if (pending) return;
    // The entry is kept by the project's own host id; without one there is nothing to name it by.
    if (!reference.hostId) {
      setError(t("hideFailed"));
      return;
    }
    setPending(true);
    setError(null);
    const route = ownHost !== null && reference.hostId !== ownHost ? getReadyAtriumRoute(reference.hostId) : null;
    const hide = route ? route.settings.hide : localHide;
    hide({ projectId: reference.id, hostId: reference.hostId })
      .then(({ hiddenProjects }) => {
        if (route) void queryClient.invalidateQueries({ queryKey: PROJECT_ORDER_KEY });
        else applyHidden(hiddenProjects);
        setConfirming(false);
      })
      .catch((failure: unknown) => {
        setError(failure instanceof Error && failure.message ? failure.message : t("hideFailed"));
      })
      .finally(() => setPending(false));
  }, [localHide, ownHost, queryClient, applyHidden, reference.id, reference.hostId, pending, t]);
  return {
    confirming,
    pending,
    error,
    begin: useCallback(() => {
      setError(null);
      setConfirming(true);
    }, []),
    cancel: useCallback(() => setConfirming(false), []),
    confirm,
  };
}

export function useUnhideProject() {
  const unhide = useRpc(unhideProject);
  const applyHidden = useApplyHidden();
  const queryClient = useQueryClient();
  return async (entry: HiddenProject) => {
    // Hidden anywhere is hidden: clear it from every reachable daemon that still lists it.
    const held = (saved: Saved | undefined) => !!saved?.hiddenProjects?.some((h) => h.hostId === entry.hostId && h.projectId === entry.projectId);
    const remote = queryClient.getQueriesData<Saved>({ queryKey: [...PROJECT_ORDER_KEY, "host"] })
      .filter(([, saved]) => held(saved)).map(([key]) => String(key[key.length - 1]));
    for (const host of remote) {
      const route = getReadyAtriumRoute(host);
      if (!route) throw new Error("Host settings unavailable");
      await route.settings.unhide(entry);
      queryClient.setQueryData<Saved>(hostSettingsKey(host), (saved) => saved && { ...saved,
        hiddenProjects: (saved.hiddenProjects ?? []).filter((h) => !(h.hostId === entry.hostId && h.projectId === entry.projectId)) });
    }
    if (remote.length === 0 || held(queryClient.getQueryData<Saved>(PROJECT_ORDER_KEY))) applyHidden((await unhide(entry)).hiddenProjects);
    else void queryClient.invalidateQueries({ queryKey: PROJECT_ORDER_KEY });
  };
}

/** Forgets that these projects were removed: each got a new workspace since. The sidebar shows them
 * already; this makes it last. Tried once per removal, so a host that refuses is not asked again and again. */
export function useKeepShown(entries: readonly HiddenProject[]) {
  const unhide = useUnhideProject();
  const tried = useRef(new Set<string>());
  useEffect(() => {
    for (const { hostId, projectId, hiddenAt } of entries) {
      const key = JSON.stringify([hostId, projectId, hiddenAt]);
      if (tried.current.has(key)) continue;
      tried.current.add(key);
      void unhide({ hostId, projectId }).catch(() => {});
    }
  }, [entries]);
}

/** The confirmation: what hiding does and does not touch. */
export function HideProjectModal({
  name,
  state,
  p,
}: {
  name: string;
  state: HideProjectState;
  p: Palette;
}) {
  const { t } = useTranslation(sidebarText);
  return (
    <ArchiveModal
      state={state}
      title={name}
      warning={t("hideBody")}
      error={state.error}
      confirmHidden={false}
      danger={false}
      p={p}
      labels={{
        heading: t("hideTitle"),
        icon: "FolderMinus",
        confirm: t("hideConfirm"),
        pending: t("hiding"),
        cancel: t("cancel"),
      }}
    />
  );
}

/**
 * At the bottom of the sidebar: how many projects are hidden, unfolding to each with "Show
 * again". Hidden projects can be on any host; with more than one host, each row names its host.
 */
export function HiddenProjects({ hidden, compact = false, p }: { hidden: readonly HiddenProject[]; compact?: boolean; p: Palette }) {
  const { t } = useTranslation(sidebarText);
  const hosts = useHosts();
  const [open, setOpen] = useState(false);
  if (hidden.length === 0) return null;
  return (
    <View>
      {/* Laid out like the other list-menu items: icon, label, then the count and a chevron on the end. */}
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={t("hiddenProjects", { n: hidden.length })}
        onPress={() => setOpen((v) => !v)}
        style={({ pressed }) => ({
          minHeight: compact ? TOUCH_TARGET : 34,
          paddingHorizontal: SPACE.sm,
          borderRadius: RADIUS.sm,
          flexDirection: "row",
          alignItems: "center",
          gap: SPACE.sm,
          backgroundColor: pressed ? p.pressed : "transparent",
        })}
      >
        <Icon name="FolderPlus" size={15} color={p.foreground} />
        <Text numberOfLines={1} style={{ ...TYPE.control, fontWeight: "400", flex: 1, color: p.foreground, textAlign: "left" }}>
          {t("addProjects")}
        </Text>
        <View style={{ minWidth: 20, paddingHorizontal: SPACE.xs + 2, paddingVertical: 1, borderRadius: RADIUS.sm, backgroundColor: p.hover, alignItems: "center" }}>
          <Text style={{ ...TYPE.caption, color: p.muted, fontWeight: "600" }}>{hidden.length}</Text>
        </View>
        <Icon name={open ? "ChevronDown" : "ChevronRight"} size={14} color={p.muted} />
      </Pressable>
      {open
        ? hidden.map((entry) => (
            <HiddenProjectRow
              key={`${entry.hostId}\u0000${entry.projectId}`}
              entry={entry}
              // Keep the unnamed-host fallback for absent or unlabeled machines.
              host={hosts.length > 1 ? sidebarHostName(hosts, entry.hostId, t("unnamedHost")) : null}
              p={p}
            />
          ))
        : null}
    </View>
  );
}

/** `host` is the project's host name, shown when the sidebar has more than one host; else null. */
function HiddenProjectRow({ entry, host, p }: { entry: HiddenProject; host: string | null; p: Palette }) {
  const { t } = useTranslation(sidebarText);
  const toast = useToast();
  const unhide = useUnhideProject();
  const [pending, setPending] = useState(false);
  // The name, when the project is still on that host; it may have been removed in Paseo since.
  // The same group's ref feeds the tile, so the row needs no second query.
  const group = useProjects({
    where: (pr) => pr.ref.hostId === entry.hostId && pr.ref.id === entry.projectId,
    groupBy: (pr) => pr.displayName,
  })[0];
  const name = group?.key;
  const ref = group?.items[0];
  const show = () => {
    if (pending) return;
    setPending(true);
    unhide({ projectId: entry.projectId, hostId: entry.hostId })
      .catch((error: unknown) => toast.error(error instanceof Error && error.message ? error.message : t("unhideFailed")))
      .finally(() => setPending(false));
  };
  return (
    <View style={{ minHeight: ROW.minHeight, flexDirection: "row", alignItems: "center", gap: 8, paddingLeft: SPACE.sm + 15 + SPACE.sm, paddingRight: SPACE.xs }}>
      {/* Panes of a hidden project still show its tile, so the list shows it too and a pane can be
          traced back here. A project gone from its host has no root folder and so no color; the
          spacer keeps its name in line with the others. */}
      {ref ? <ProjectTile project={ref} p={p} size={16} faded /> : <View style={{ width: 16, height: 16 }} />}
      <Text numberOfLines={1} style={{ flex: 1, color: p.muted, fontSize: 13, textAlign: "left" }}>
        {typeof name === "string" && name ? name : t("hiddenMissing", { id: entry.projectId })}
      </Text>
      {host ? (
        <Text numberOfLines={1} style={{ flexShrink: 1, maxWidth: "40%", color: p.muted, fontSize: 11, textAlign: "right" }}>
          {host}
        </Text>
      ) : null}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("unhide")}
        disabled={pending}
        onPress={show}
        hitSlop={4}
        style={({ pressed }) => ({
          paddingHorizontal: 8,
          paddingVertical: 4,
          borderRadius: 6,
          backgroundColor: pressed ? p.pressed : p.hover,
          opacity: pending ? 0.6 : 1,
        })}
      >
        <Text style={{ color: p.foreground, fontSize: 12 }}>{t("unhide")}</Text>
      </Pressable>
    </View>
  );
}
