// Hand-set order of projects and sessions: the saved order from the daemon, the bar shown while reordering, and the
// long-press menu of compact layouts, where a long press used to remove the project directly.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Modal as NativeModal, Pressable, Text, View, useWindowDimensions } from "react-native";
import { projectAddPosition, type PopupAnchor } from "./project-add-position";
import { DISABLED_OPACITY, TYPE } from "./tokens";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRpc, useSubscription, useTranslation } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { getProjectOrder, projectOrderChanges, setNodeOrder, setProjectOrder, setProjectName, projectOrderKey, type NodeOrders } from "../shared/project-order";
import { cleanProjectGroups, setProjectGroups, type ProjectGroup } from "../shared/project-groups";
import type { HiddenProject } from "../shared/project-rpc";
import { setSessionGroups, type SessionGroup } from "../shared/session-groups";
import { ROW, TITLE_LINE, type Palette } from "./look";
import { sidebarText } from "./sidebar-strings";
import { teamText } from "./team/strings";
import { useOwnHost } from "./own-host";
import { getReadyAtriumRoute, useTeamHosts } from "./team/host-routes";
import { mergeSettings, nodeGroupHost, orderKeyHost, recordOfflineEdit, settingsOwner, splitOrder, splitProjectGroups, staleCopies, takeOfflineEdits, unreachableHost } from "./project-order-hosts";

export const PROJECT_ORDER_KEY = ["projectOrder", 2] as const;
const KEY = PROJECT_ORDER_KEY;
const NONE: readonly string[] = [];
const NO_NODES: NodeOrders = {};
const NO_HIDDEN: readonly HiddenProject[] = [];
const NO_GROUPS: readonly SessionGroup[] = [];
const NO_PROJECT_GROUPS: readonly ProjectGroup[] = [];
/** After the change feed closes (daemon restart, lost connection), it is opened again this soon. */
export const ORDER_FEED_RETRY_MS = 5_000;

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

/** Where another host's settings are cached; a prefix match of PROJECT_ORDER_KEY, so one refresh reads all. */
export const hostSettingsKey = (hostId: string) => [...KEY, "host", hostId] as const;

interface SettingsCalls {
  get(input: Record<string, never>): Promise<Saved>;
  setOrder(input: { order: string[]; expected?: string[] }): Promise<unknown>;
  setNodes(input: { group: string; order: string[] }): Promise<unknown>;
  setProjectGroups(input: { groups: ProjectGroup[]; expected?: ProjectGroup[] }): Promise<unknown>;
  setName(input: { hostId: string; rootPath: string; name: string | null }): Promise<{ name: string | null }>;
}

/** Each write goes to the daemon that owns it; failures revert only what that daemon refused. */
interface Edit {
  host: string;
  change(current: Saved): Saved;
  revert(current: Saved, previous: Saved): Saved;
  send(previous: Saved): Promise<unknown>;
}

const copyGroups = (groups: readonly ProjectGroup[]) => groups.map((g) => ({ ...g, members: [...g.members] }));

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
  // The drawing daemon's file. Before it names itself, it is the only file (the old behavior).
  const ownHost = useOwnHost();
  const self = ownHost ?? "";
  const teamHosts = useTeamHosts();
  const remotes = useMemo(() => ownHost === null ? [] :
    teamHosts.filter((host) => host.status === "ready" && !host.managedBy && host.hostId !== ownHost).map((host) => host.hostId), [teamHosts, ownHost]);
  const remoteKey = remotes.join("\n");
  const cacheKey = useCallback((host: string) => host === self ? KEY : hostSettingsKey(host), [self]);
  const local: SettingsCalls = useMemo(() => ({
    get: (input) => get(input), setOrder: (input) => set(input), setNodes: (input) => setNodes(input),
    setProjectGroups: (input) => setFolderGroups(input), setName: (input) => setName(input),
  }), [get, set, setNodes, setFolderGroups, setName]);
  const calls = useCallback((host: string): SettingsCalls => {
    if (host === self) return local;
    const route = getReadyAtriumRoute(host);
    if (!route) throw new Error("Host settings unavailable");
    return route.settings as unknown as SettingsCalls;
  }, [self, local]);
  // While this sidebar's own writes are in flight, the daemons' copies are not read back: an answer
  // from before them would put the old order on screen. Whatever asked for it meanwhile (another
  // client's change, a failure) is read once the last write settles.
  const writes = useRef({ pending: 0, stale: false });
  const refresh = useCallback(() => {
    if (writes.current.pending > 0) writes.current.stale = true;
    else void queryClient.invalidateQueries({ queryKey: KEY });
  }, [queryClient]);
  const begin = useCallback(() => {
    writes.current.pending++;
    void queryClient.cancelQueries({ queryKey: KEY });
  }, [queryClient]);
  const end = useCallback((stale: boolean) => {
    const w = writes.current;
    w.pending = Math.max(0, w.pending - 1);
    if (stale) w.stale = true;
    if (w.pending === 0 && w.stale) {
      w.stale = false;
      void queryClient.invalidateQueries({ queryKey: KEY });
    }
  }, [queryClient]);
  const read = useCallback((key: readonly unknown[], fetch: () => Promise<Saved>) => async (): Promise<Saved> => {
    const saved = await fetch();
    const held = queryClient.getQueryData<Saved>(key);
    if (writes.current.pending > 0 && held) {
      writes.current.stale = true;
      return held;
    }
    return saved;
  }, [queryClient]);
  const query = useQuery({
    queryKey: KEY,
    queryFn: read(KEY, () => get({})),
    staleTime: 30_000,
    retry: 2,
  });
  const remoteQueries = useQueries({
    queries: remotes.map((host) => ({
      queryKey: hostSettingsKey(host),
      queryFn: read(hostSettingsKey(host), () => calls(host).get({})),
      staleTime: 30_000,
      retry: 2,
    })),
  });
  // Saves from other clients reach this one as they happen, not on the next focus or mount.
  const [attempt, setAttempt] = useState(0);
  const feed = useSubscription(projectOrderChanges, { attempt }, refresh);
  useEffect(() => {
    if (feed.status !== "closed" && feed.status !== "error") return;
    const timer = setTimeout(() => setAttempt((n) => n + 1), ORDER_FEED_RETRY_MS);
    return () => clearTimeout(timer);
  }, [feed.status]);
  // The same for each other host's daemon, through its own installation.
  const [remoteAttempt, setRemoteAttempt] = useState(0);
  useEffect(() => {
    let retry: ReturnType<typeof setTimeout> | undefined;
    const lost = () => { clearTimeout(retry); retry = setTimeout(() => setRemoteAttempt((n) => n + 1), ORDER_FEED_RETRY_MS); };
    const handles = remoteKey ? remoteKey.split("\n").map((host) => {
      try { return getReadyAtriumRoute(host)?.settings.observe(refresh, lost) ?? null; } catch { return null; }
    }) : [];
    return () => {
      clearTimeout(retry);
      for (const handle of handles) void handle?.release().catch(() => {});
    };
  }, [remoteKey, remoteAttempt, refresh]);

  // useQueries returns a new array each render; rebuild only when a result changed.
  const remoteStamp = remoteQueries.map((q) => q.dataUpdatedAt).join(",");
  const remoteData = useRef(remoteQueries);
  remoteData.current = remoteQueries;
  const files = useMemo(() => {
    const map = new Map<string, Saved>();
    if (query.data) map.set(self, query.data);
    remotes.forEach((host, index) => { const data = remoteData.current[index]?.data; if (data) map.set(host, data); });
    return map;
  }, [query.data, self, remotes, remoteStamp]);
  const merged = useMemo(() => files.size > 1 ? mergeSettings(self, files) as Saved : query.data, [files, self, query.data]);
  const filesRef = useRef(files);
  filesRef.current = files;

  // Shown at once; put back if a daemon does not take it. Only what this change touched is put
  // back, onto whatever the cache holds by then: a hide/unhide answered in the meantime (its
  // hiddenProjects) or another save must not be undone with it. A failure that comes after a newer
  // save of the same part puts nothing back: the newer one stands. Then the daemons' copies are read.
  const latest = useRef(new Map<string, number>());
  const optimistic = useCallback(
    (part: string, edits: readonly Edit[], failed: "orderFailed" | "groupsFailed" = "orderFailed") => {
      if (!edits.length) return;
      const id = (latest.current.get(part) ?? 0) + 1;
      latest.current.set(part, id);
      begin();
      const sent = edits.map((edit) => {
        const key = cacheKey(edit.host);
        const previous = queryClient.getQueryData<Saved>(key) ?? { order: NONE, nodes: NO_NODES };
        queryClient.setQueryData<Saved>(key, edit.change(previous));
        let sending: Promise<unknown>;
        try { sending = edit.send(previous); } catch (error) { sending = Promise.reject(error); }
        return sending.then(() => true, () => {
          const current = queryClient.getQueryData<Saved>(key);
          if (current && latest.current.get(part) === id) queryClient.setQueryData<Saved>(key, edit.revert(current, previous));
          return false;
        });
      });
      void Promise.all(sent).then((done) => {
        const ok = done.every(Boolean);
        if (!ok) toast.error(t(failed));
        end(!ok || edits.some((edit) => edit.host !== self));
      });
    },
    [queryClient, toast, t, begin, end, cacheKey, self],
  );
  const save = useCallback(
    (order: readonly string[]) => {
      for (const host of new Set(order.map(orderKeyHost))) if (ownHost !== null && unreachableHost(host, self, files)) recordOfflineEdit(self, { kind: "order", host, key: host });
      const split = files.size > 1 ? splitOrder(self, files, order) : new Map([[self, [...order]]]);
      optimistic("order", [...split].map(([host, next]) => ({
        host,
        change: (current) => ({ ...current, order: next }),
        revert: (current, previous) => ({ ...current, order: previous.order }),
        // Made from the order shown: if another app saved since, the daemon refuses it rather than
        // dropping that save (another host's section, say), and the order is read again.
        send: (previous) => calls(host).setOrder({ order: next, expected: [...previous.order] }),
      })));
    },
    [optimistic, files, self, calls, ownHost],
  );
  const saveNodes = useCallback(
    (group: string, order: readonly string[]) => {
      const owner = settingsOwner(nodeGroupHost(group), self, files);
      const groupHost = nodeGroupHost(group);
      if (ownHost !== null && unreachableHost(groupHost, self, files)) recordOfflineEdit(self, { kind: "nodes", host: groupHost, key: group });
      const stale = nodeGroupHost(group) === null ? [] : staleCopies(owner, files, (s) => !!s.nodes[group]?.length);
      optimistic(`nodes:${group}`, [owner, ...stale].map((host) => {
        const next = host === owner ? [...order] : [];
        return {
          host,
          change: (current) => ({ ...current, nodes: withGroup(current.nodes, group, next.length ? next : undefined) }),
          revert: (current, previous) => ({ ...current, nodes: withGroup(current.nodes, group, previous.nodes[group]) }),
          send: () => calls(host).setNodes({ group, order: next }),
        };
      }));
    },
    [optimistic, files, self, calls, ownHost],
  );
  const saveGroups = useCallback(
    (groups: readonly SessionGroup[]) =>
      optimistic("groups", [{
        host: self,
        change: (current) => ({ ...current, groups: [...groups] }),
        revert: (current, previous) => ({ ...current, groups: previous.groups }),
        send: (previous) => setGroups({
          groups: groups.map((g) => ({ ...g, members: [...g.members] })),
          expected: (previous.groups ?? NO_GROUPS).map((g) => ({ ...g, members: [...g.members] })),
        }),
      }], "groupsFailed"),
    [optimistic, setGroups, self],
  );
  // Group edits are immediate. Read each update from what is shown and serialize the writes so a
  // quick series of checks, color changes or name edits cannot overwrite a more recent choice.
  // Each daemon keeps its own hosts' groups and is checked against what it last confirmed.
  const groupWrites = useRef<{ pending: ProjectGroup[] | null; running: boolean }>({ pending: null, running: false });
  const saveProjectGroups = useCallback((change: ProjectGroupChange) => {
    const shown = filesRef.current.size > 1 ? mergeSettings(self, filesRef.current) : queryClient.getQueryData<Saved>(KEY);
    const result = change(shown?.projectGroups ?? NO_PROJECT_GROUPS);
    if (!result) return;
    const next = cleanProjectGroups(result);
    for (const host of new Set([...next, ...(shown?.projectGroups ?? [])].map((group) => group.hostId)))
      if (ownHost !== null && unreachableHost(host, self, filesRef.current)) recordOfflineEdit(self, { kind: "groups", host, key: host });
    const writes = groupWrites.current;
    if (!writes.running) begin();
    else void queryClient.cancelQueries({ queryKey: KEY });
    const confirmed = new Map<string, ProjectGroup[]>();
    for (const [host, saved] of filesRef.current) if (!writes.running) confirmed.set(host, [...(saved.projectGroups ?? NO_PROJECT_GROUPS)]);
    const split = filesRef.current.size > 1 ? splitProjectGroups(self, filesRef.current, next) : new Map([[self, next]]);
    for (const [host, groups] of split) queryClient.setQueryData<Saved>(cacheKey(host), (current) => current && { ...current, projectGroups: groups });
    writes.pending = next;
    if (writes.running) return;
    writes.running = true;
    void (async () => {
      while (writes.pending) {
        const groups = writes.pending;
        writes.pending = null;
        const files = filesRef.current;
        const targets = files.size > 1 ? splitProjectGroups(self, new Map([...files].map(([host, saved]) =>
          [host, { ...saved, projectGroups: confirmed.get(host) ?? saved.projectGroups }])), groups) : new Map([[self, groups]]);
        for (const [host, target] of targets) {
          const expected = confirmed.get(host) ?? [...(files.get(host)?.projectGroups ?? NO_PROJECT_GROUPS)];
          try {
            await calls(host).setProjectGroups({ groups: copyGroups(target), expected: copyGroups(expected) });
            confirmed.set(host, target);
          } catch {
            // A queued snapshot already includes prior changes. Only roll back if the latest save fails.
            if (!writes.pending) {
              queryClient.setQueryData<Saved>(cacheKey(host), (current) => current && { ...current, projectGroups: expected });
              toast.error(t("groupsFailed"));
            }
          }
        }
      }
      writes.running = false;
      end(true);
    })();
  }, [queryClient, toast, t, begin, end, self, cacheKey, calls, ownHost]);
  const saveProjectName = useCallback(async (hostId: string, rootPath: string, name: string | null) => {
    const key = projectOrderKey(hostId, rootPath);
    const current = filesRef.current;
    const owner = settingsOwner(hostId, self, current);
    if (ownHost !== null && unreachableHost(hostId, self, current)) recordOfflineEdit(self, { kind: "name", host: hostId, key });
    begin();
    try {
      const result = await calls(owner).setName({ hostId, rootPath, name });
      // An older copy elsewhere would otherwise show through while the owner has none.
      for (const host of staleCopies(owner, current, (s) => !!s.projectNames?.[key])) {
        try { await calls(host).setName({ hostId, rootPath, name: null }); } catch { /* read again below */ }
      }
      await queryClient.cancelQueries({ queryKey: KEY });
      for (const host of current.size ? current.keys() : [self]) {
        queryClient.setQueryData<Saved>(cacheKey(host), (saved) => {
          const base = saved ?? { order: NONE, nodes: NO_NODES };
          const names = { ...base.projectNames };
          if (result.name === null || host !== owner) delete names[key];
          else names[key] = result.name;
          return { ...base, projectNames: names };
        });
      }
    } finally {
      end(true);
    }
  }, [calls, queryClient, begin, end, self, cacheKey, ownHost]);
  // Edits saved here while their host's Atrium was away are newer than that host's own copy, which
  // would win once it is back. Move them to it as soon as its file can be read.
  const actions = useRef({ save, saveNodes, saveProjectGroups, saveProjectName, merged });
  actions.current = { save, saveNodes, saveProjectGroups, saveProjectName, merged };
  useEffect(() => {
    if (ownHost === null || !files.has(self) || files.size < 2) return;
    for (const { source, edit } of takeOfflineEdits(files)) {
      const kept = files.get(source)!;
      const { save, saveNodes, saveProjectGroups, saveProjectName, merged } = actions.current;
      // Only what that daemon still holds: another installation may have moved it already.
      if (edit.kind === "name") {
        const name = kept.projectNames?.[edit.key];
        const parsed = orderKeyHost(edit.key) !== null ? JSON.parse(edit.key) as [string, string] : null;
        if (name !== undefined && parsed) void saveProjectName(parsed[0], parsed[1], name).catch(() => toast.error(t("orderFailed")));
      } else if (edit.kind === "nodes") {
        if (kept.nodes[edit.key]?.length) saveNodes(edit.key, kept.nodes[edit.key]);
      } else if (edit.kind === "order") {
        const moved = kept.order.filter((key) => orderKeyHost(key) === edit.host);
        if (moved.length) save([...(merged?.order ?? NONE).filter((key) => orderKeyHost(key) !== edit.host), ...moved]);
      } else {
        const moved = (kept.projectGroups ?? NO_PROJECT_GROUPS).filter((group) => group.hostId === edit.host);
        if (moved.length) saveProjectGroups((groups) => [...groups.filter((group) => group.hostId !== edit.host), ...moved]);
      }
    }
  }, [files, self, ownHost, toast, t]);
  return {
    projectNames: merged?.projectNames ?? {},
    saveProjectName,
    projectGroups: merged?.projectGroups ?? NO_PROJECT_GROUPS,
    saveProjectGroups,
    saved: merged?.order ?? NONE,
    nodes: merged?.nodes ?? NO_NODES,
    hidden: merged?.hiddenProjects ?? NO_HIDDEN,
    groups: merged?.groups ?? NO_GROUPS,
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
        marginBottom: 8,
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
        paddingHorizontal: 12,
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

/** Project actions use the same anchored menu as ordinary sidebar actions. Editing and
 * confirmation each have a dedicated dialog, so the common menu stays small. */
export function ProjectMenu({ anchor, open, name, group, onClose, onRename, onProjectGroup, onReorder, onHide, p }: {
  anchor: PopupAnchor | null;
  open: boolean;
  name: string;
  group?: ProjectGroup;
  onClose(): void;
  onRename(): void;
  onProjectGroup?: () => void;
  onReorder?: () => void;
  onHide: () => void;
  p: Palette;
}) {
  const { t } = useTranslation(sidebarText);
  const { width, height } = useWindowDimensions();
  const [measuredHeight, setMeasuredHeight] = useState(154);
  const [highlight, setHighlight] = useState<string | null>(null);
  const close = () => { setHighlight(null); onClose(); };
  const item = (icon: string, label: string, action: () => void, detail?: string, hide = false) => {
    const active = highlight === icon;
    const color = p.foreground;
    return <Pressable accessibilityRole="button" accessibilityLabel={detail ? `${label}: ${detail}` : label}
      accessibilityHint={hide ? t("hideBody") : undefined}
      onPress={() => { close(); action(); }}
      onPointerEnter={() => setHighlight(icon)} onPointerLeave={() => setHighlight(value => value === icon ? null : value)}
      onFocus={() => setHighlight(icon)} onBlur={() => setHighlight(value => value === icon ? null : value)}
      style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 12, minHeight: 38,
        paddingVertical: 8, paddingHorizontal: 12, borderRadius: 5,
        backgroundColor: pressed ? p.pressed : active ? p.selected : "transparent" })}>
      <Icon name={icon} size={16} color={active ? p.foreground : p.muted} />
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text style={{ color, fontSize: 13, lineHeight: 18 }}>{label}</Text>
        {detail ? <Text numberOfLines={1} style={{ color: p.muted, fontSize: 12, lineHeight: 16 }}>{detail}</Text> : null}
      </View>
      {!hide ? <Icon name="ChevronRight" size={14} color={p.muted} /> : null}
    </Pressable>;
  };
  return open ? <NativeModal visible transparent animationType="none" onRequestClose={close}>
    <View style={{ flex: 1 }}>
      <Pressable accessibilityRole="button" accessibilityLabel={t("close")} onPress={close}
        style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0 }} />
      <View accessibilityViewIsModal accessibilityLabel={t("projectSettingsTitle", { name })}
        onLayout={({ nativeEvent }) => { const next = Math.ceil(nativeEvent.layout.height); if (next > 0) setMeasuredHeight(next); }}
        style={{ position: "absolute", ...projectAddPosition(anchor, width, height, measuredHeight, 246),
          padding: 4, gap: 1, backgroundColor: p.hover, borderColor: p.guide, borderWidth: 1, borderRadius: 8,
          shadowColor: "#000", shadowOpacity: 0.2, shadowRadius: 7, shadowOffset: { width: 0, height: 3 }, elevation: 5 }}>
        {item("Pencil", t("displayName"), onRename, name)}
        {onProjectGroup ? item("Folder", t("projectGroupOptions"), onProjectGroup, group?.name ?? t("noProjectGroup")) : null}
        {onReorder ? item("ArrowUpDown", t("reorder"), onReorder) : null}
        <View style={{ borderTopWidth: 1, borderTopColor: p.guide, paddingTop: 4, marginTop: 2 }}>
          {item("FolderMinus", t("hide"), onHide, undefined, true)}
        </View>
      </View>
    </View>
  </NativeModal> : null;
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
export function RowMenuButton({ onPress, p }: { onPress: (anchor: PopupAnchor) => void; p: Palette }) {
  const { t } = useTranslation(sidebarText);
  const button = useRef<View>(null);
  return <Pressable ref={button} accessibilityRole="button" accessibilityLabel={t("rowOptions")}
    hitSlop={6} onPress={() => button.current?.measureInWindow((x, y, width, height) => onPress({ x, y, width, height }))}
    style={({ pressed }) => ({ width: 22, height: TITLE_LINE, borderRadius: 5, alignItems: "center",
      justifyContent: "center", backgroundColor: pressed ? p.pressed : "transparent" })}>
    <Icon name="Ellipsis" size={15} color={p.muted} />
  </Pressable>;
}

/** Compact layouts have no hover: a long press on a session row offers these. */
export function SessionMenu({
  anchor,
  open,
  onClose,
  changes,
  onOpenInPanes,
  onRename,
  onGroup,
  onManageTeam,
  onCreateTeam,
  onArchive,
  archiveBlocked,
  archiveTeamKind,
  onDelete,
  p,
}: {
  anchor: PopupAnchor | null;
  open: boolean;
  onClose(): void;
  changes?: ReactNode;
  /** Keyboard-, touch-, and mouse-accessible alternative to dragging a session. */
  onOpenInPanes?: () => void;
  /** Workspace rows only: always offer the accessible rename action. */
  onRename?: () => void;
  /** Put the session in a group, or take it out. */
  onGroup?: () => void;
  onManageTeam?: () => void;
  onCreateTeam?: () => void;
  onArchive?: () => void;
  /** Why archiving has to wait: the entry stays, dimmed, and says so. */
  archiveBlocked?: string;
  archiveTeamKind?: "close" | "member";
  onDelete?: () => void;
  p: Palette;
}) {
  const { t } = useTranslation(sidebarText);
  const { t: teamT } = useTranslation(teamText);
  const { width, height } = useWindowDimensions();
  const [measuredHeight, setMeasuredHeight] = useState(240);
  const archiveLabel = archiveTeamKind ? teamT(archiveTeamKind === "close" ? "archiveTeam" : "archiveSession") : t("archive");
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
        gap: 12,
        paddingHorizontal: 8,
        paddingVertical: 8,
        borderRadius: 5,
        backgroundColor: pressed ? p.pressed : "transparent",
      })}
    >
      <Icon name={icon} size={16} color={danger ? p.danger : p.foreground} />
      <Text style={{ color: danger ? p.danger : p.foreground, fontSize: 13, flexShrink: 1 }}>{label}</Text>
    </Pressable>
  );
  return (
    open ? <NativeModal visible transparent animationType="none" onRequestClose={onClose}>
      <View style={{ flex: 1 }}>
        <Pressable accessibilityRole="button" accessibilityLabel={t("close")} onPress={onClose}
          style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0 }} />
        <View accessibilityViewIsModal onLayout={({ nativeEvent }) => setMeasuredHeight(Math.ceil(nativeEvent.layout.height))}
          style={{ position: "absolute", ...projectAddPosition(anchor, width, height, measuredHeight),
            padding: 4, gap: 1, backgroundColor: p.hover, borderColor: p.guide, borderWidth: 1, borderRadius: 7,
            shadowColor: "#000", shadowOpacity: 0.2, shadowRadius: 7, shadowOffset: { width: 0, height: 3 }, elevation: 5 }}>
        {changes ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 12, padding: 8, borderBottomWidth: 1, borderBottomColor: p.guide }}>
            <Icon name="GitCompare" size={16} color={p.muted} />
            {changes}
          </View>
        ) : null}
        {onManageTeam ? item("Settings2", teamT("manageTeam"), onManageTeam) : null}
        {onCreateTeam ? item("Users", teamT("createTeam"), onCreateTeam) : null}
        {onOpenInPanes ? item("PanelRightOpen", t("openInPanes"), onOpenInPanes) : null}
        {onRename ? item("Pencil", t("rename"), onRename) : null}
        {onGroup ? item("MessagesSquare", t("addToGroup"), onGroup) : null}
        {onArchive ? item("Archive", archiveLabel, onArchive) : archiveBlocked ? (
          <View accessible accessibilityRole="button" accessibilityState={{ disabled: true }} accessibilityLabel={`${archiveLabel}. ${archiveBlocked}`}
            style={{ flexDirection: "row", alignItems: "flex-start", gap: 12, padding: 8 }}>
            <View style={{ opacity: DISABLED_OPACITY }}><Icon name="Archive" size={16} color={p.foreground} /></View>
            <View style={{ flexShrink: 1, gap: 2 }}>
              <Text style={{ color: p.foreground, fontSize: 13, opacity: DISABLED_OPACITY }}>{archiveLabel}</Text>
              <Text style={{ ...TYPE.meta, color: p.muted }}>{archiveBlocked}</Text>
            </View>
          </View>
        ) : null}
        {onDelete ? <View style={{ borderTopWidth: 1, borderTopColor: p.guide, paddingTop: 4 }}>{item("Trash2", t("deleteSession"), onDelete, true)}</View> : null}
        </View>
      </View>
    </NativeModal> : null
  );
}
