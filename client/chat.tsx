import type { PopupAnchor } from "./project-add-position";
// General: conversations that belong to no project. Paseo now has workspaces with no project
// (its "No project" chats, each in a folder Paseo manages), and General starts new chats there.
// Hosts too old for them, and chats from before, use one scratch folder on each daemon
// (~/.paseo-chat). The section is pinned under the tree and gathers both kinds from every host
// into one list; the tree leaves them out.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, Text, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import {
  getPaseoClient,
  useAgent,
  useAgents,
  useHosts,
  useProjects,
  useRpc,
  useSettings,
  useTranslation,
  useWorkspace,
  useWorkspaces,
  type AgentRef,
  type PluginSidebarViewProps,
} from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { ensureChatDir } from "../shared/chat/rpc";
import { CHAT_DIR_NAME, isChatFolder, isGeneralWorkspace } from "../shared/chat/folder";
import { chatSettings, DEFAULT_CHAT_LIMIT, MAX_CHAT_LIMIT } from "../shared/chat/settings";
import { useOwnHost } from "./own-host";
import { HostFilter } from "./host-filter";
import { sidebarHostName } from "./sidebar-visibility";
import { useSidebarDirectory } from "./sidebar-directory";
import { chatText } from "./chat-strings";
import { sidebarText } from "./sidebar-strings";
import { ROW, TITLE_LINE, type Palette } from "./look";
import { RADIUS, SPACE, TOUCH_TARGET, TYPE } from "./tokens";
import { PopupMenu, usePopup } from "./popup-menu";
import { ProviderMark, StatusMark, URGENT, agentBucket, isAgentTurnActive, mostUrgent, workspaceBucket } from "./marks";
import { hasTeamOwnershipHint } from "../shared/team/archive-rpc";
import { useReadyTeamRoute } from "./team/host-routes";
import { ArchiveModal, useArchive, useOpenIfShowing, NO_EMPTIED, type ArchiveTarget } from "./archive";
import { DeleteSessionModal, useDelete } from "./delete";
import { canDeleteSession, chatFamily } from "./delete-logic";
import { RowMenuButton, SessionMenu } from "./project-order";
import { openInPanes } from "./panes/drop-bus";
import { useCollapsed } from "./collapsed-store";
import type { SubagentSummary } from "../shared/subagents/rpc";
import { SubagentRows } from "./subagent-rows";
import { hasRunningSubagents, hasSubagentRows, type SoloNode } from "./subagent-rows-logic";

/** General's own host filter, apart from the project tree's; kept for the app's lifetime like that one. */
let chatHostSelection: string | null = null;

/** The General section's key in the folded set; never a ref key. */
const GENERAL_KEY = "atrium:general";

/** The chat folder's absolute path on the daemon, created on first use. */
export function useChatDir(): string | null {
  const ensure = useRpc(ensureChatDir);
  const query = useQuery({
    queryKey: ["chat", "dir"],
    queryFn: () => ensure({}),
    staleTime: Infinity,
    retry: 2,
  });
  return query.data?.path ?? null;
}

export interface ChatLauncher {
  startingHost: string | null;
  start(hostId: string): Promise<void>;
}

/** What a start is waiting to see in the SDK before it navigates. */
type Opening = { hostId: string; kind: "workspace" | "project"; id: string };

/**
 * Open the General composer against the requested host, even before its first project exists.
 * A new chat is a Paseo workspace with no project (one Paseo-managed folder per chat); an empty
 * one that was never prompted is reused rather than made again. A host too old for those opens
 * its chat folder (~/.paseo-chat) instead, as General did before.
 */
export function useStartChat(view: PluginSidebarViewProps, chatDir: string | null): ChatLauncher {
  const toast = useToast();
  const { t } = useTranslation(chatText);
  const ensure = useRpc(ensureChatDir);
  const ownHost = useOwnHost();
  const hosts = useHosts();
  const projects = useProjects({ where: (project) => isChatFolder(project.rootPath, chatDir) });
  // Projectless workspaces nobody ever prompted in, nor holds an agent: a chat started and left.
  const projectless = useWorkspaces({
    where: (w) => w.projectId === null && !w.background && !w.archivingAt && w.lastPromptAt === null,
  });
  const projectlessKeys = useMemo(() => new Set(projectless.map((w) => w.key)), [projectless]);
  const occupied = useAgents({ where: (a) => projectlessKeys.has(a.workspace.key), groupBy: (a) => a.workspace.key });
  const unused = useMemo(() => {
    const taken = new Set(occupied.map((group) => String(group.key)));
    return projectless.filter((w) => !taken.has(w.key));
  }, [projectless, occupied]);
  const [startingHost, setStartingHost] = useState<string | null>(null);
  const [opening, setOpening] = useState<Opening | null>(null);
  const busy = useRef(false);

  const finish = useCallback(() => {
    busy.current = false;
    setOpening(null);
    setStartingHost(null);
  }, []);

  // Which start is current. A host that drops (or is removed) while its folder is being opened ends
  // that start for good: an answer that arrives after it reconnects (same host id) must not
  // navigate the user.
  const attempt = useRef(0);
  const startingEntry = hosts.find((item) => item.serverId === startingHost);
  const startingGone = startingHost !== null &&
    (startingEntry === undefined || (startingEntry.status !== undefined && startingEntry.status !== "online"));
  useEffect(() => {
    if (!startingGone) return;
    attempt.current += 1;
    finish();
  }, [startingGone, finish]);

  const pendingProject = opening?.kind === "project"
    ? projects.find((item) => item.hostId === opening.hostId && item.id === opening.id) ?? null
    : null;
  const pendingWorkspace = opening?.kind === "workspace"
    ? projectless.find((item) => item.hostId === opening.hostId && item.id === opening.id) ?? null
    : null;
  useEffect(() => {
    if (!opening || startingGone) return;
    if (pendingProject || pendingWorkspace) {
      finish();
      if (pendingWorkspace) view.navigation.openWorkspace(pendingWorkspace);
      else if (pendingProject) view.navigation.openProject(pendingProject);
      return;
    }
    const timer = setTimeout(() => {
      finish();
      toast.error(t("openFailed"));
    }, 5000);
    return () => clearTimeout(timer);
  }, [opening, pendingProject, pendingWorkspace, startingGone, view.navigation, toast, t, finish]);

  /** The host's chat folder as a project, for hosts that cannot make a workspace with no project. */
  const openChatFolder = async (hostId: string, mine: number) => {
    const project = projects.find((item) => item.hostId === hostId);
    if (project) {
      finish();
      view.navigation.openProject(project);
      return;
    }
    const path = hostId === ownHost ? chatDir ?? (await ensure({})).path : `~/${CHAT_DIR_NAME}`;
    if (attempt.current !== mine) return;
    const workspace = await getPaseoClient(hostId).workspaces.open(path);
    if (attempt.current !== mine) return;
    if (!workspace.projectId) throw new Error(t("openFailed"));
    setOpening({ hostId, kind: "project", id: workspace.projectId });
  };

  const start = async (hostId: string) => {
    if (busy.current) return;
    const reusable = unused.find((item) => item.hostId === hostId);
    if (reusable) {
      view.navigation.openWorkspace(reusable);
      return;
    }
    busy.current = true;
    const mine = ++attempt.current;
    setStartingHost(hostId);
    try {
      let created: { id: string; projectId: string | null } | null = null;
      try {
        created = await getPaseoClient(hostId).workspaces.create({ source: { kind: "managed_directory" } });
      } catch (error: unknown) {
        // An older host refuses a workspace with no project; its chat folder still works.
        console.warn("Atrium: could not start a chat with no project; opening the chat folder.", error);
      }
      if (attempt.current !== mine) return;
      if (created && created.projectId === null) {
        setOpening({ hostId, kind: "workspace", id: created.id });
        return;
      }
      await openChatFolder(hostId, mine);
    } catch (error: unknown) {
      if (attempt.current !== mine) return;
      finish();
      const message = error instanceof Error ? error.message : t("openFailed");
      const host = hosts.find((item) => item.serverId === hostId)?.label || hostId;
      toast.error(hostId !== ownHost && message.startsWith("Directory not found:")
        ? t("missingHostFolder", { host })
        : message);
    }
  };
  return { startingHost, start };
}

/** The limits the gear menu offers, plus the saved one when it is none of them (set before this
 * list existed), so the current value always shows its check. */
export const CHAT_LIMIT_CHOICES = [1, 3, 5, MAX_CHAT_LIMIT] as const;
export function chatLimitChoices(current: number): number[] {
  return [...new Set([...CHAT_LIMIT_CHOICES, current])].sort((a, b) => a - b);
}

export function ChatSection({
  view,
  p,
  chatDir,
  launcher,
  subagents,
  solo,
  showPanes,
}: {
  view: PluginSidebarViewProps;
  p: Palette;
  chatDir: string | null;
  launcher: ChatLauncher;
  solo?: ReadonlyMap<string, readonly SoloNode[]>;
  /** A chat's subagents (own host only), from the sidebar's one stream; null when none show. */
  subagents?: (agent: AgentRef) => SubagentSummary | null;
  showPanes: boolean;
}) {
  const { t } = useTranslation(chatText);
  const { t: tSidebar } = useTranslation(sidebarText);
  const { startingHost, start: newChat } = launcher;
  // Folded state kept across reloads with the tree's (web, Electron).
  const [collapsed, toggleCollapsed] = useCollapsed();
  const open = !collapsed.has(GENERAL_KEY);
  const { compact } = view.layout;
  const [expandedHosts, setExpandedHosts] = useState<ReadonlySet<string>>(() => new Set());
  const hosts = useHosts();
  const multipleHosts = hosts.length > 1;
  // General filters by host on its own, so the tree can show one host while the chats show another.
  const [hostSelection, setHostSelection] = useState<string | null>(() => chatHostSelection);
  const selectHost = useCallback((hostId: string | null) => {
    chatHostSelection = hostId;
    setHostSelection(hostId);
  }, []);
  // A host that goes away or offline drops the filter for good, as the tree's filter does.
  const selectedHostId = multipleHosts && hosts.some((host) => host.serverId === hostSelection && host.status === "online")
    ? hostSelection
    : null;
  useEffect(() => {
    chatHostSelection = selectedHostId;
    if (hostSelection !== selectedHostId) setHostSelection(selectedHostId);
  }, [hostSelection, selectedHostId]);
  useEffect(() => {
    setExpandedHosts((current) => current.size > 0 ? new Set() : current);
  }, [selectedHostId]);
  const limitPopup = usePopup();
  const limitOpen = limitPopup.open;
  const settings = useSettings(chatSettings);
  const limit = settings.status === "ready" ? settings.values.visibleChats : DEFAULT_CHAT_LIMIT;

  const ownHost = useOwnHost();
  // The host's own list can contradict what the SDK still holds (an archive made on another
  // client): the displayed rows follow it, while the delete scope below keeps the SDK's full view.
  const directory = useSidebarDirectory();
  const workspaces = useWorkspaces({
    where: (w) => isGeneralWorkspace(w, chatDir) && !w.background && !w.archivingAt,
  });
  // Folded, the header stands in for its chats, as a folded project's header does: the most urgent
  // of Paseo's own state for the chat workspaces, one query per state in a fixed order. Only the
  // hosts the filter shows, so the mark and the count describe the same chats.
  const urgentCounts = URGENT.map(
    (level) =>
      // eslint-disable-next-line react-hooks/rules-of-hooks -- URGENT is a constant list
      useWorkspaces({
        where: (w) => !open && isGeneralWorkspace(w, chatDir) && !w.background && !w.archivingAt && workspaceBucket(w.indicator) === level &&
          directory.hasWorkspace(w.ref) && (selectedHostId === null || w.ref.hostId === selectedHostId),
      }).length,
  );
  const workspaceKeys = useMemo(() => new Set(workspaces.map((w) => w.key)), [workspaces]);
  // Every active agent in the chat folder, sub-agents included, for the delete scope.
  const byWorkspace = useAgents({
    where: (a) => workspaceKeys.has(a.workspace.key) && !a.background,
    groupBy: (a) => a.workspace.key,
  });
  // What deleting a chat takes with it: its sub-sessions, and its workspace if nothing else is in it.
  const byParent = useAgents({
    where: (a) => workspaceKeys.has(a.workspace.key) && !a.background && !!a.parentAgent,
    groupBy: (a) => a.parentAgent?.key ?? "",
  });
  const activeKeys = useAgents({
    where: (a) => workspaceKeys.has(a.workspace.key) && isAgentTurnActive(a.status),
  });
  const family = useMemo(() => {
    const children = new Map(byParent.map((g) => [String(g.key), g.items.map((ref) => ref.key)]));
    const inWorkspace = new Map(byWorkspace.map((g) => [String(g.key), g.items.map((ref) => ref.key)]));
    const active = new Set(activeKeys.map((ref) => ref.key));
    return (root: AgentRef, workspaceKey: string): ChatFamily => {
      const { descendants, emptiesWorkspace } = chatFamily(root.key, children, inWorkspace.get(workspaceKey) ?? [root.key]);
      return { descendants: descendants.length, activeBelow: descendants.some((key) => active.has(key)), emptiesWorkspace };
    };
  }, [byParent, byWorkspace, activeKeys]);
  // One conversation per root agent; sub-agents it starts open from its own tabs.
  const chats = useAgents({
    where: (a) => workspaceKeys.has(a.workspace.key) && !a.background && !a.parentAgent &&
      directory.hasAgent(a.ref) && directory.hasWorkspace(a.workspace),
    orderBy: ["lastActivityAt", "desc"],
  });

  const defaultHost = selectedHostId ?? ownHost;
  const visibleHosts = hosts.filter((host) => selectedHostId === null || host.serverId === selectedHostId);
  const visibleHostIds = new Set(visibleHosts.map((host) => host.serverId));
  const filteredChats = chats.filter((chat) => visibleHostIds.has(chat.hostId));
  const count = filteredChats.length;
  // Subagents run while their chat sits idle, so they count on their own, as in the tree.
  const folded = mostUrgent(
    URGENT[urgentCounts.findIndex((n) => n > 0)],
    !open && filteredChats.some((chat) => solo?.has(chat.key) || hasRunningSubagents(subagents?.(chat))) ? "running" : null,
  );

  const resetExpansion = () => setExpandedHosts(new Set());

  const toggleHost = (hostId: string) => {
    setExpandedHosts((current) => {
      const next = new Set(current);
      if (next.has(hostId)) next.delete(hostId);
      else next.add(hostId);
      return next;
    });
  };

  /** True once the limit is saved (or already was); the popup closes only then, so a failed save
   * leaves its error in view. */
  const selectLimit = async (visibleChats: number) => {
    if (settings.status !== "ready" || settings.saving) return false;
    if (visibleChats !== limit) {
      if (!(await settings.save({ visibleChats }, settings.revision))) return false;
      resetExpansion();
    }
    return true;
  };

  const choiceRow = (n: number) => {
    const checked = n === limit;
    const disabled = settings.status !== "ready" || settings.saving;
    return (
      <Pressable
        key={n}
        accessibilityRole="radio"
        accessibilityLabel={t("chatCount", { n })}
        accessibilityState={{ checked, disabled }}
        disabled={disabled}
        onPress={() => void selectLimit(n).then((saved) => { if (saved) limitPopup.close(); })}
        style={({ pressed }) => ({
          flexDirection: "row",
          alignItems: "center",
          gap: SPACE.sm,
          minHeight: compact ? TOUCH_TARGET : 34,
          paddingHorizontal: SPACE.sm,
          borderRadius: RADIUS.sm,
          backgroundColor: pressed ? p.pressed : checked ? p.selected : "transparent",
        })}
      >
        <Text style={{ ...TYPE.control, fontWeight: checked ? "600" : "400", flex: 1, color: p.foreground }}>{t("chatCount", { n })}</Text>
        <View style={{ width: 16 }}>{checked ? <Icon name="Check" size={15} color={p.foreground} /> : null}</View>
      </Pressable>
    );
  };

  const moreButton = (remaining: number, isExpanded: boolean, onPress: () => void, host?: string) => (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: isExpanded }}
      accessibilityHint={host}
      onPress={onPress}
      style={({ pressed }) => ({
        paddingLeft: 30,
        paddingVertical: compact ? ROW.paddingVertical : 6,
        minHeight: compact ? ROW.minHeight : undefined,
        justifyContent: "center",
        borderRadius: RADIUS.md,
        backgroundColor: pressed ? p.pressed : "transparent",
      })}
    >
      <Text style={{ color: p.muted, fontSize: 12 }}>
        {isExpanded ? t("showLess") : t("showMore", { n: remaining })}
      </Text>
    </Pressable>
  );

  return (
    <View
      style={{
        flexShrink: 1,
        // Never more than about a third of the sidebar, on phones too: the project tree above
        // stays the larger list, and the chats scroll inside their own panel.
        maxHeight: "35%",
        marginHorizontal: SPACE.sm,
        marginTop: SPACE.xs,
        borderWidth: 1,
        borderBottomWidth: 0,
        borderColor: p.guide,
        borderTopLeftRadius: RADIUS.lg,
        borderTopRightRadius: RADIUS.lg,
        backgroundColor: p.hover,
        paddingHorizontal: SPACE.xs,
        paddingTop: SPACE.xs,
        paddingBottom: SPACE.sm,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", minHeight: ROW.minHeight }}>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          accessibilityLabel={t("title")}
          onPress={() => {
            resetExpansion();
            limitPopup.close();
            toggleCollapsed(GENERAL_KEY);
          }}
          style={({ pressed }) => ({
            flex: 1,
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            paddingLeft: 8,
            paddingVertical: ROW.paddingVertical,
            borderRadius: 8,
            backgroundColor: pressed ? p.pressed : "transparent",
          })}
        >
          <Icon name={open ? "ChevronDown" : "ChevronRight"} size={14} color={p.muted} />
          {/* The icon carries the meaning on its own, whatever the language. */}
          <Icon name="MessagesSquare" size={14} color={p.foreground} />
          <Text numberOfLines={1} style={{ flex: 1, color: p.foreground, fontSize: 14, fontWeight: "600", textAlign: "left" }}>
            {t("title")}
            {count > 0 ? ` ${count}` : ""}
          </Text>
          {!open && folded !== "done" ? <StatusMark bucket={folded} p={p} /> : null}
        </Pressable>
        <View ref={limitPopup.ref}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("visibleChats")}
          accessibilityValue={{ text: String(limit) }}
          accessibilityState={{ expanded: limitOpen }}
          hitSlop={4}
          onPress={limitPopup.show}
          style={({ pressed }) => ({
            width: 28,
            height: 28,
            borderRadius: 6,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: pressed ? p.pressed : limitOpen ? p.selected : "transparent",
          })}
        >
          <Icon name="Settings" size={14} color={limitOpen ? p.foreground : p.muted} />
        </Pressable>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("newChat")}
          hitSlop={6}
          disabled={defaultHost === null || startingHost !== null}
          onPress={() => { if (defaultHost !== null) void newChat(defaultHost); }}
          style={({ pressed }) => ({
            width: 24,
            height: 24,
            marginRight: 8,
            borderRadius: 6,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: pressed ? p.pressed : "transparent",
          })}
        >
          {startingHost !== null || defaultHost === null ? (
            <ActivityIndicator size="small" color={p.muted} />
          ) : (
            <Icon name="SquarePen" size={14} color={p.muted} />
          )}
        </Pressable>
      </View>
      {/* A small popup under the gear, like the ⋯ list menu, so the setting never pushes the chats down. */}
      <PopupMenu open={limitOpen} anchor={limitPopup.anchor} onClose={limitPopup.close} closeLabel={tSidebar("close")} label={t("visibleChats")} width={220} p={p}>
        <Text numberOfLines={2} style={{ ...TYPE.meta, color: p.muted, paddingHorizontal: SPACE.sm, paddingTop: SPACE.xs, fontWeight: "600" }}>{t("visibleChats")}</Text>
        <View style={{ height: 1, backgroundColor: p.guide, marginVertical: SPACE.xs, marginHorizontal: SPACE.xs }} />
        {settings.status === "loading" ? <ActivityIndicator size="small" color={p.muted} style={{ margin: SPACE.sm }} /> : null}
        {settings.status === "ready" ? (
          <View accessibilityRole="radiogroup" accessibilityLabel={t("visibleChats")}>
            {chatLimitChoices(limit).map(choiceRow)}
          </View>
        ) : null}
        {settings.status === "error" || settings.status === "invalid" || settings.saveError ? (
          <Text accessibilityRole="alert" style={{ ...TYPE.meta, color: p.danger, paddingHorizontal: SPACE.sm, paddingBottom: SPACE.xs }}>
            {settings.status === "error" || settings.status === "invalid" ? settings.error : settings.saveError}
          </Text>
        ) : null}
      </PopupMenu>
      {open ? (
        <>
          {multipleHosts ? (
            <View style={{ flexDirection: "row", marginBottom: SPACE.xs }}>
              <HostFilter hosts={hosts} selectedHostId={selectedHostId} onSelect={selectHost} compact={compact} p={p} />
            </View>
          ) : null}
          <ScrollView style={{ flexGrow: 0, flexShrink: 1, maxHeight: ROW.minHeight * (compact ? 4 : 6) }}>
            {visibleHosts.map(({ serverId: hostId }) => {
              // Each host shows its own first chats and its own "more", so a busy host never
              // pushes another host's chats out of view.
              const hostChats = filteredChats.filter((chat) => chat.hostId === hostId);
              const hostExpanded = expandedHosts.has(hostId);
              const shown = hostExpanded ? hostChats : hostChats.slice(0, limit);
              const remaining = hostChats.length - limit;
              const label = sidebarHostName(hosts, hostId);
              return (
                <View key={hostId} style={compact ? { marginBottom: ROW.gap } : undefined}>
                  {multipleHosts ? (
                    <View style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 8,
                      paddingLeft: 16,
                      paddingRight: 12,
                      minHeight: compact ? ROW.minHeight : undefined,
                      paddingVertical: compact ? ROW.paddingVertical : 4,
                    }}>
                      <Icon name="Server" size={12} color={p.muted} />
                      <Text accessibilityRole="header" numberOfLines={1} style={{ flex: 1, color: p.muted, fontSize: 11, fontWeight: "600" }}>
                        {label}
                      </Text>
                    </View>
                  ) : null}
                  {shown.map((ref) => (
                    <ChatRow
                      key={ref.key}
                      reference={ref}
                      family={family}
                      solo={solo?.get(ref.key)}
                      subagents={subagents?.(ref) ?? null}
                      showPanes={showPanes}
                      folded={collapsed.has(ref.key)}
                      onToggle={() => toggleCollapsed(ref.key)}
                      view={view}
                      p={p}
                    />
                  ))}
                  {shown.length === 0 ? (
                    <Pressable
                      accessibilityRole="button"
                      disabled={startingHost !== null}
                      onPress={() => void newChat(hostId)}
                      style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingLeft: 30, paddingVertical: 8 }}
                    >
                      {startingHost === hostId ? <ActivityIndicator size="small" color={p.muted} /> : <Icon name="SquarePen" size={12} color={p.muted} />}
                      <Text style={{ color: p.muted, fontSize: 12 }}>{tSidebar("startChat")}</Text>
                    </Pressable>
                  ) : null}
                  {remaining > 0 ? moreButton(remaining, hostExpanded, () => toggleHost(hostId), multipleHosts ? label : undefined) : null}
                </View>
              );
            })}
          </ScrollView>
        </>
      ) : null}
    </View>
  );
}

interface ChatFamily {
  descendants: number;
  activeBelow: boolean;
  emptiesWorkspace: boolean;
}

function ChatRow({
  reference,
  family,
  subagents,
  solo,
  showPanes,
  folded,
  onToggle,
  view,
  p,
}: {
  reference: AgentRef;
  family: (root: AgentRef, workspaceKey: string) => ChatFamily;
  subagents: SubagentSummary | null;
  solo?: readonly SoloNode[];
  showPanes: boolean;
  /** The chat's subagent lines are folded away (same folded set as the tree's rows). */
  folded: boolean;
  onToggle(): void;
  view: PluginSidebarViewProps;
  p: Palette;
}) {
  const { t } = useTranslation(chatText);
  const { t: tSidebar } = useTranslation(sidebarText);
  const agent = useAgent(reference, (a) => ({
    label: a.title ?? t("untitled"),
    provider: a.provider,
    status: a.status,
    requiresAttention: a.requiresAttention,
    attentionReason: a.attentionReason,
    workspace: a.workspace,
    teamHint: hasTeamOwnershipHint(a),
  }));
  const [hovered, setHovered] = useState(false);
  const [menuOpen, setMenuOpen] = useState<PopupAnchor | null>(null);
  // General renders sessions, not workspaces. Keep the original workspace so recent archive
  // can restore the same agent ID and workspace ID; Paseo's public SDK cannot recover an
  // archived workspace by ID. Permanent delete still cleans the workspace when truly empty.
  const target: ArchiveTarget | null = useMemo(
    () => agent ? { kind: "agent", ref: reference, emptied: NO_EMPTIED } : null,
    [!!agent, reference],
  );
  const project = useWorkspace(agent?.workspace ?? reference.key, (w) => w.project);
  const archive = useArchive(target, project, useOpenIfShowing(view.active.agent?.key === reference.key, view.navigation.openProject));
  const ownHost = useOwnHost();
  const routed = useReadyTeamRoute(reference.hostId !== ownHost ? reference.hostId : null);
  const deleteTarget = useMemo(
    () => ({ kind: "session" as const, agentId: reference.id, hostId: reference.hostId }),
    [reference],
  );
  const del = useDelete(deleteTarget, project, view.navigation.openProject);
  if (!agent) return null;
  const active = view.active.agent?.key === reference.key;
  // Like a tree row: a chat with subagent lines folds them, and folded it shows their running state.
  const foldable = !!solo?.length || hasSubagentRows(subagents);
  const bucket = mostUrgent(agentBucket(agent), folded && foldable ? "running" : null);
  const toggleLabel = tSidebar(folded ? "expand" : "collapse");
  const canArchive = !isAgentTurnActive(agent.status);
  const below = family(reference, agent.workspace.key);
  const canDelete = !agent.teamHint && canDeleteSession({
    hasAgent: true,
    running: isAgentTurnActive(agent.status),
    hasActiveDescendants: below.activeBelow,
    ownHost: routed ? reference.hostId : ownHost,
    hostId: reference.hostId,
  });
  return (
    <>
      {/* Long press (compact layouts have no hover) offers the same actions as the hover buttons. */}
      <SessionMenu
        anchor={menuOpen}
        open={menuOpen !== null}
        onClose={() => setMenuOpen(null)}
        onOpenInPanes={showPanes ? () => openInPanes({ kind: "atrium.session", agent: reference, title: agent.label }) : undefined}
        onArchive={canArchive ? archive.begin : undefined}
        onDelete={canDelete ? del.begin : undefined}
        p={p}
      />
      {target ? (
        <ArchiveModal state={archive} title={agent.label} target={target} descendants={0} danger={false} p={p} />
      ) : null}
      {/* The chat folder is never a worktree; the server archives the workspace the delete empties. */}
      <DeleteSessionModal
        title={agent.label}
        descendants={below.descendants}
        emptied={{ workspaces: below.emptiesWorkspace ? 1 : 0, worktrees: 0 }}
        state={del}
        p={p}
      />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={tSidebar("openRow", { name: agent.label })}
        onPress={() => view.navigation.openAgent(reference)}
        // Desktop has the hover buttons; the menu is for touch layouts only.
        onLongPress={view.layout.compact ? (event) => setMenuOpen({ x: event.nativeEvent.pageX, y: event.nativeEvent.pageY, width: 0, height: 0 }) : undefined}
        onPointerEnter={() => setHovered(true)}
        onPointerLeave={() => setHovered(false)}
        style={({ pressed }) => ({
          minHeight: ROW.minHeight,
          paddingVertical: ROW.paddingVertical,
          paddingLeft: 30,
          paddingRight: 12,
          borderRadius: 8,
          marginBottom: ROW.gap,
          flexDirection: "row",
          alignItems: "flex-start",
          gap: 8,
          // The panel itself is p.hover, so a hovered row steps up to p.pressed to show.
          backgroundColor: active ? p.selected : pressed || hovered ? p.pressed : "transparent",
        })}
      >
        {foldable && !view.layout.compact && (hovered || folded) ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={toggleLabel}
            hitSlop={6}
            onPress={onToggle}
            style={{ width: 16, height: TITLE_LINE, alignItems: "center", justifyContent: "center" }}
          >
            <Icon name={folded ? "ChevronRight" : "ChevronDown"} size={14} color={p.muted} />
          </Pressable>
        ) : (
          <ProviderMark provider={agent.provider} p={p} />
        )}
        <Text
          numberOfLines={1}
          style={{
            flex: 1,
            minWidth: 0,
            color: p.foreground,
            fontSize: 14,
            lineHeight: TITLE_LINE,
            opacity: hovered || active ? 1 : 0.76,
            textAlign: "left",
          }}
        >
          {agent.label}
        </Text>
        {hovered && !archive.confirming && !del.confirming ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
            <RowMenuButton onPress={setMenuOpen} p={p} />
            <StatusMark bucket={bucket} p={p} />
          </View>
        ) : (
          <StatusMark bucket={bucket} p={p} />
        )}
        {/* Compact layouts have no hover, so a foldable chat keeps a trailing toggle. */}
        {foldable && view.layout.compact ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={toggleLabel}
            hitSlop={8}
            onPress={onToggle}
            style={{ height: TITLE_LINE, justifyContent: "center" }}
          >
            <Icon name={folded ? "ChevronRight" : "ChevronDown"} size={14} color={p.muted} />
          </Pressable>
        ) : null}
      </Pressable>
      {foldable && !folded ? (
        // One level in from the chat's provider mark (at 30); General draws no tree lines or lanes.
        <SubagentRows solo={solo} summary={subagents} parent={reference} placement={{ indent: 30 + 24, guides: [], laneColor: null }} p={p}
          onOpenParent={() => view.navigation.openAgent(reference)} />
      ) : null}
    </>
  );
}
