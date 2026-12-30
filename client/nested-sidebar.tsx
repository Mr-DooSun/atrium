import { Fragment, createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from "react";
import { Dimensions, PanResponder, Pressable, ScrollView, Text, View, type ViewStyle, type GestureResponderEvent } from "react-native";
import {
  useAgent,
  useAgents,
  useHosts,
  useProject,
  useProjects,
  useRpc,
  useSettings,
  useTranslation,
  useWorkspace,
  useWorkspaces,
  type AgentRef,
  type PluginSidebarViewProps,
  type ProjectRef,
  type WorkspaceRef,
} from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import type { PluginAgentSnapshot, PluginWorkspaceSnapshot } from "@getpaseo/plugin";
import { devLabel } from "./dev-label";
import { checkoutKey, worktreeKey, hiddenProjectKey, type WorktreeInfo, type HiddenProject } from "../shared/project-rpc";
import { branchesBelow, buildTree, checkoutLanes, workspacesEmptiedBy, type Lane, type TreeNode } from "../shared/tree";
import { CONNECT, PROJECT, ROW, TITLE_LINE, connectorX, slotX, palette, showsFolderChip, worktreeBadge, worktreeColor, type Palette } from "./look";
import { BESIDE_BELOW, DISABLED_OPACITY, RADIUS, SPACE, TOUCH_TARGET, TYPE, floatingClearance } from "./tokens";
import { HostAttentionMarks, ProviderMark, SessionMarks, StatusMark, WorktreeBadge, WorktreeBar, agentBucket, archiveWait, isAgentBusy, isAgentTurnActive, isBusyBucket, mostUrgent, workspaceBucket } from "./marks";
import { CountRing } from "./team/count-ring";
import type { Bucket } from "./look";
import { ChatSection, useChatDir, useStartChat, type ChatLauncher } from "./chat";
import { HostFilter } from "./host-filter";
import { CompletedWorkspaces, WorkspaceTerminalObserver } from "./completed-worktrees";
import { ArchiveAuditModal } from "./archive-audit";
import { useHostAttentionStates, useWorktreeHistory } from "./host-attention-feed";
import { summarizeHostAttention, type HostAttention } from "./host-attention";
import { getSidebarTeamHost, getTeamRoute, setSidebarTeamHost, useTeamHosts } from "./team/host-routes";
import { useOwnTeams } from "./team/own-teams";
import { isChatFolder, isGeneralWorkspace } from "../shared/chat/folder";
import {
  ArchiveModal,
  useArchive,
  useOpenIfShowing,
  NO_EMPTIED,
  type ArchiveTarget,
  type EmptiedWorkspaces,
} from "./archive";
import { RenameModal, renameFallback, useRename, useProjectRename } from "./rename";
import { DeleteSessionModal, useDelete } from "./delete";
import { canDeleteSession } from "./delete-logic";
import { useOwnHost } from "./own-host";
import { isArchiving, useArchiving } from "./archiving-store";
import { useSidebarDirectory } from "./sidebar-directory";
import { findProjectGroup, groupProjectBlocks, moveProjectToGroup, projectGroupDropAt, projectGroupKey, type ProjectGroup, type ProjectGroupDropZone, type ProjectUnit } from "../shared/project-groups";
import { ProjectGroupDialog, groupAccent, type ProjectGroupPick } from "./project-groups";
import { HiddenProjects, HideProjectModal, useHideProject, useKeepShown } from "./hide-project";
import type { PopupAnchor } from "./project-add-position";
import { PopupMenu, mixHex, usePopup } from "./popup-menu";
import { ChildAgentButton } from "./child-agent-button";
import { WorkspaceBarButton } from "./workspace-bar";
import { ProjectAddButton } from "./project-add-button";
import { MoveButton, RowMenuButton, ProjectMenu, ReorderBar, SessionMenu, isPaneDrag, outsideSidebar, useProjectOrder } from "./project-order";
import {
  beginSessionDrag,
  endSessionDrag,
  hasDropZones,
  moveSessionDrag,
  openInPanes,
  type SessionDragPayload,
} from "./panes/drop-bus";
import { useSessionDragGhost } from "./panes/drag-ghost";
import { createDragStore, sameTarget, useDragView, type Drag, type DragStore, type DragTarget, type DropMark } from "./sidebar-drag";
import {
  applyOrder,
  dropIndex,
  move,
  nodesFor,
  orderTree,
  placeAt,
  projectOrderKey,
  rootsGroup,
  sectionByHost,
  sidebarProjectRows,
  sidebarHostSections,
  hostFoldKey,
  upgradeOrder,
  type BlockLayout,
} from "../shared/project-order";
import { keepSame } from "./keep-same";
import { useKeptState } from "./kept-state";
import { anyActive, runningAmong, SessionFactsProvider, urgentAmong, urgentInProjects, useFactsStore, useSessionFacts, workspacesAmong } from "./session-facts";
import { sidebarText } from "./sidebar-strings";
import { hasTeamOwnershipHint } from "../shared/team/archive-rpc";
import { teamText } from "./team/strings";
import type { TeamRecord } from "../shared/team/model";
import { indexSidebarTeamViews, partitionProjectTeams, projectTeamNodeKeys, projectTeamRowKey, waitingRoles, type ProjectTeamRows, type TeamViewIndex } from "../shared/team/view";
import { indexProjectTeamCreations, indexWorkspaceClaims, excludedTeamRows, hideTeamWorktreeFolder, showTeamCheckout, projectTeamLeaderRoot, mergedTeamFoldNode, groupTeamRoleRows, teamRoleGroupCounts, teamRoleGroupFolded, type TeamRoleGroup } from "./team/sidebar-logic";
import { TeamAgentMark, TeamAnnotation, TeamLeaderDetails, useTeamAnnotationParts, useTeamRowPresentation, TeamProjectHeading, TeamRoleGroupHeading, TeamSidebarButton, TeamSidebarFeed, TeamWaitingRows, TeamWorkspaceSummary } from "./team/sidebar";
import { newTeamRequest, openTeamScreen } from "./team/open-bus";
import { TeamGeneratingIndicator, useMotionAllowed } from "./team/activity-indicator";
import { TEAM_ACTIVITY, type TeamCreationStatus } from "./team/status";
import {
  addToGroup,
  createGroup,
  deleteGroup,
  groupOf as groupOfKey,
  moveGroup,
  newGroupId,
  orderMembers,
  removeFromGroups,
  renameGroup,
  splitGroups,
  type GroupedNode,
  type SessionGroup,
} from "../shared/session-groups";
import { GroupMenu, GroupPicker, type GroupPick } from "./session-groups";
import { useWorktrees } from "./worktrees";
import { setRowCollapsed, setRowsCollapsed, useCollapsed, useExpanded } from "./collapsed-store";
import { ancestorRows, effectiveCollapsed, openParentRows, parentRowKeys, topLevelSessions } from "./collapse-logic";
import { sidebarSettings } from "../shared/sidebar/settings";
import { sidebarFeatures } from "../shared/sidebar/settings-logic";
import { sidebarHostName, displayedOrder, reorderGroupMembers, reorderProjectUnits, hiddenKeySet, makeBringsBack, visibleProjectBlocks } from "./sidebar-visibility";
import { workspaceCustomTitle, workspaceRowLabel } from "./workspace-naming";
import { type SubagentSummary } from "../shared/subagents/rpc";
import { useSubagentMap } from "./subagent-feed";
import { useRemoteSubagents } from "./team/directory-subagents";
import { SubagentRows } from "./subagent-rows";
import { belowLabel, belowParts, belowSummary, branchText, type BelowSummary, type BranchBelow } from "./below-summary";
import {
  soloActivityByParent,
  backgroundCount,
  soloActivityGroups,
  soloRunning,
  type SoloNode,
  countSubagentsUnder,
  descendantAgents,
  hasRunningSubagents,
  hasSubagentRows,
  nodeAgentKey,
  subagentGuideColumns,
  subagentsRunningUnder,
  subagentLookup,
  type SubagentLookup,
} from "./subagent-rows-logic";

const ROOT = "__root__";

/** Where a row sits in the tree: per ancestor column, whether its line continues; and whether
 *  the row is its parent's last child (its elbow ends the line). */
interface Trail {
  readonly continues: readonly boolean[];
  readonly last: boolean;
}
const TrailContext = createContext<Trail>({ continues: [], last: true });
/** Actual team section, not the membership of the parent row (mixed trees retain parentage). */
const TeamTreeContext = createContext<string | null>(null);

/** The group projects are dragged in; sessions are dragged among their parent's children. */
const PROJECTS = "__projects__";
/** The drag group of the projects in one host's section; all projects share one with a single host. */
const projectsGroup = (hostId: string | null) => (hostId === null ? PROJECTS : `${PROJECTS}\u0000${hostId}`);
const isProjectsGroup = (group: string) => group === PROJECTS || group.startsWith(`${PROJECTS}\u0000`);
/** The drag group of a session group's top rows, and its key for folding. */
const GROUP_PREFIX = "__session-group__\u0000";
const sessionGroupKey = (id: string) => `${GROUP_PREFIX}${id}`;
const sessionGroupId = (group: string) => (group.startsWith(GROUP_PREFIX) ? group.slice(GROUP_PREFIX.length) : null);
/** Where the line goes for an item that would land at `at` among the others. */
function dropMarkAt({ group, key }: DragTarget, { all, at }: { all: readonly BlockLayout[]; at: number }): DropMark | null {
  const others = all.filter((b) => b.key !== key);
  if (others.length === 0) return null;
  return at < others.length ? { group, key: others[at].key, edge: "top" } : { group, key: others[others.length - 1].key, edge: "bottom" };
}
/** The draggable item a row stands for; null for rows that do not move (a new chat row). */
const DragTargetContext = createContext<DragTarget | null>(null);

interface Ctx {
  view: PluginSidebarViewProps;
  /** The host's name, when more than one host is configured (the sidebar is then split by host); else null. */
  hostLabel(hostId: string): string | null;
  /**
   * How a row's checkout (worktree folder and branch) meets the rows drawn right above and below it.
   * Consecutive rows in one checkout can share an unbroken color bar.
   */
  lane(nodeKey: string): Lane | null;
  /** The git checkout of this session, when the daemon knows it. */
  rowCheckout(nodeKey: string): Extract<WorktreeInfo, { kind: "git" }> | null;
  /**
   * The branches a row's nested sessions work on, most used first, when any differs from the row's
   * own; null otherwise. Drawn under a collapsed row, or one whose nested sessions span several
   * branches (see `BelowLine`), so a parent tells them apart without a level of grouping rows.
   */
  branchesBelow(nodeKey: string): readonly BranchBelow[] | null;
  /** The drag group a project header moves in: its host's section, or all projects with one host. */
  projectsGroup(projectKey: string): string;
  p: Palette;
  compact: boolean;
  workspaceRefs: ReadonlyMap<string, WorkspaceRef>;
  projectRefs: ReadonlyMap<string, ProjectRef>;
  agentRefs: ReadonlyMap<string, AgentRef>;
  hasPendingPermission(ref: AgentRef): boolean;
  /** False once the workspace's host directory says it is gone, though Paseo still lists it. */
  liveWorkspace(ref: WorkspaceRef): boolean;
  workspaceName: ReturnType<typeof useSidebarDirectory>["workspaceName"];
  agentWorkspace: ReadonlyMap<string, string>;
  collapsed: ReadonlySet<string>;
  toggle(key: string): void;
  /** Rows the user explicitly opened; a role group with nothing running starts folded otherwise. */
  expanded: ReadonlySet<string>;
  /** Folds or opens a team role group, remembering the choice. */
  foldRoleGroup(key: string, folded: boolean): void;
  /** True while project headers show up/down buttons instead of their rows. */
  reordering: boolean;
  startReorder(): void;
  /** Moves a project one place up (-1) or down (+1). */
  moveProject(key: string, delta: -1 | 1): void;
  /** Each project's place among the projects it can move between (its host's section). */
  projectIndex: ReadonlyMap<string, { index: number; last: number }>;
  /** The running drag, read through `useDragView` by the items that show it. */
  drags: DragStore;
  /** `dy`: how far the pointer moved since the press; `pageY`: where it is now on the page. */
  dragMove(target: DragTarget, dy: number, pageY: number, pageX: number): void;
  /** Drops the dragged item where it is, or cancels the drag when `dy` is null. */
  dragEnd(target: DragTarget, dy: number | null): void;
  /** Keeps the item's view (its whole block) or its head (its own row) for measuring. */
  register(target: DragTarget, part: "item" | "head", node: View | null): void;
  /** Records the item a press started on, the one a drag would move. */
  pressed(target: DragTarget): void;
  /**
   * Wraps a press handler so it does nothing right after a drag: on the web the pointer's release
   * still ends in a click, which would fold or open whatever the drag started on.
   */
  guard<A extends unknown[]>(fn: (...args: A) => void): (...args: A) => void;
  /** The group a project's top rows are ordered in. */
  rootGroup(projectKey: string): string;
  showPanes: boolean;
  /** A session row says which session it stands for, so dragging it out can carry it. */
  setPayload(key: string, payload: SessionDragPayload | null): void;
  /** The subagents of an agent (by its sidebar key) on the plugin's own host; null when none show. */
  subagents(agentKey: string): SubagentSummary | null;
  solo: ReadonlyMap<string, readonly SoloNode[]>;
  /** Activity hidden by a fold, including solo work that outlives a turn. */
  subagentRunning(agentKey: string): boolean;
  /** Opens the dialog that puts a session (by node key) in a group. */
  pickGroup(key: string, name: string): void;
  pickProjectGroup(key: string): void;
  projectSettingsReturn: string | null;
  consumeProjectSettingsReturn(): void;
  projectGroupOf(key: string): ProjectGroup | undefined;
  folderLabel(key: string): string | undefined;
  projectAlias(key: string): string | undefined;
  saveProjectAlias(key: string, name: string | null): Promise<void>;
  teams: TeamViewIndex;
  hideTeamRow(node: TreeNode): boolean;
  projectTeams: ReadonlyMap<string, ReturnType<typeof partitionProjectTeams>>;
  projectTeamCreations: ReturnType<typeof indexProjectTeamCreations>;
  teamHost: string | null;
  /**
   * Opens a team's management screen through the installation of the team's own host: this one's
   * screen bus for its own host, a verified registry route for another. Undefined when no
   * installation on that host is ready to take it.
   */
  openTeam(team: TeamRecord): (() => void) | undefined;
  /** This sidebar can run team, archive and delete actions for the host (its own, or a ready route). */
  managedHost(hostId: string | null | undefined): boolean;
  /** The host's own Atrium is reachable (this one, or a ready route that is not another host's
   * Atrium running it): agent and project deletes run only there. */
  atriumHost(hostId: string | null | undefined): boolean;
  /** Opens team creation on the host's own Atrium; undefined when no installation can. */
  createTeam(hostId: string, projectId: string, originAgentId?: string): (() => void) | undefined;
}

/** Group keys → member keys, plus a key → ref lookup. */
function index<Ref extends { key: string }>(
  groups: readonly { key: string; items: readonly Ref[] }[],
) {
  const owner = new Map<string, string | null>();
  const refs = new Map<string, Ref>();
  for (const group of groups) {
    for (const ref of group.items) {
      owner.set(ref.key, group.key === ROOT ? null : group.key);
      refs.set(ref.key, ref);
    }
  }
  return { owner, refs };
}

const visibleWorkspace = (w: PluginWorkspaceSnapshot) => !w.background && !w.archivingAt;
// "closed" only means the agent's process is down (after a daemon restart, for instance); the
// session is still there and Paseo's own sidebar keeps it. Archived agents never reach here.
const visibleAgent = (a: PluginAgentSnapshot) => !a.background;

// ── Functions that outlive a render ────────────────────────────────────
//
// All functions written in one component share one set of that render's variables. A callback React
// keeps (useCallback, or a function made in useMemo) therefore keeps everything the render had, the
// team records too. Two such callbacks made in different renders keep each other's render, that one
// keeps an older one, and so on: hundreds of old renders stayed in memory until the app ran out of
// it. So these functions are made here, outside the component, and hold only what they are given.
// tests/sidebar-kept-renders.test.ts fails when one is written inside a component again.

type Block = { readonly projectKey: string; readonly roots: readonly TreeNode[] };
type Directory = ReturnType<typeof useSidebarDirectory>;
type Hosts = ReturnType<typeof useHosts>;
type TeamHosts = ReturnType<typeof useTeamHosts>;
type ProjectOrder = ReturnType<typeof useProjectOrder>;
type AgentRefs = Ctx["agentRefs"];
type ProjectRefs = Ctx["projectRefs"];
type ProjectRoots = ReadonlyMap<string, { orderKey: string; root: string }>;
type RowCheckouts = ReadonlyMap<string, { key: string; info: Extract<WorktreeInfo, { kind: "git" }> }>;
type UnitMap = ReadonlyMap<string, ProjectUnit<Block>>;
type Units = { projectGroupOf: Ctx["projectGroupOf"]; unitMap: UnitMap; projectUnits: readonly ProjectUnit<Block>[]; unitHost: (key: string) => string | null };
type SaveSiblings = (key: string, next: readonly string[]) => void;
type Landing = (target: DragTarget, dy: number) => { all: BlockLayout[]; at: number } | null;
type Measured = MutableRefObject<{ group: string; blocks: Map<string, BlockLayout> } | null>;
interface DragRefs {
  registry: MutableRefObject<Map<string, Map<string, { item: View | null; head: View | null }>>>;
  scroll: MutableRefObject<{ y: number; top: number; height: number; content: number }>;
  active: MutableRefObject<{ target: DragTarget; dy: number; pageY: number; pageX: number; startScroll: number } | null>;
  measuredGroups: MutableRefObject<{ zones: ProjectGroupDropZone[]; scrollY: number }>;
}

const noSubagents: SubagentLookup = () => null;
function groupAtPointer(measuredGroups: DragRefs["measuredGroups"], scroll: DragRefs["scroll"], x: number, y: number) {
  const { zones, scrollY } = measuredGroups.current;
  return projectGroupDropAt(zones, x, y + scroll.current.y - scrollY);
}
const makeHasPendingPermission = (agentStates: ReturnType<typeof useHostAttentionStates>) => (ref: AgentRef) => {
  const state = agentStates.get(ref.hostId);
  return state?.status === "ready" && !!state.agents.get(ref.id)?.requests.length;
};
const makeOnTerminals = (changeTerminals: (change: (latest: ReadonlyMap<string, ReadonlySet<string>>) => ReadonlyMap<string, ReadonlySet<string>>) => void) => (hostId: string, ids: ReadonlySet<string> | null) => {
  changeTerminals(current => {
    const next = new Map(current);
    if (ids) next.set(hostId, ids);
    else next.delete(hostId);
    return keepSame<ReadonlyMap<string, ReadonlySet<string>>>(current, next);
  });
};
const makeLiveAgent = (directory: Directory) => (a: PluginAgentSnapshot) => visibleAgent(a) && directory.hasAgent(a.ref);
const makeProjectWorkspace = (chatDir: ReturnType<typeof useChatDir>, directory: Directory) => (w: PluginWorkspaceSnapshot) =>
  visibleWorkspace(w) && directory.hasWorkspace(w.ref) && !isGeneralWorkspace(w, chatDir);
const makeInTree = (projectWorkspace: (w: PluginWorkspaceSnapshot) => boolean, completedKeys: ReadonlySet<string>) => (w: PluginWorkspaceSnapshot) => projectWorkspace(w) && !completedKeys.has(w.ref.key);
const makeRowWorktree = (rowCheckouts: RowCheckouts) => (nodeKey: string) => {
  const checkout = rowCheckouts.get(nodeKey);
  return checkout && worktreeBadge(checkout.info) ? checkout.key : null;
};
const makeRowCheckout = (rowCheckouts: RowCheckouts) => (nodeKey: string) => rowCheckouts.get(nodeKey)?.info ?? null;
const makeProjectGroupOf = (projectRefs: ProjectRefs, projectRoot: ProjectRoots, projectGroups: readonly ProjectGroup[]) => (key: string) => {
  const ref = projectRefs.get(key);
  const root = projectRoot.get(key)?.root;
  return ref && root ? findProjectGroup(projectGroups, ref.hostId, root) : undefined;
};
const makePickProjectGroup = (projectRefs: ProjectRefs, projectRoot: ProjectRoots, setProjectGroupPick: (pick: ProjectGroupPick) => void) => (key: string) => {
  const ref = projectRefs.get(key);
  const root = projectRoot.get(key)?.root;
  if (ref && root) setProjectGroupPick({ hostId: ref.hostId, root, projectKey: key });
};
const makeFolderLabel = (projectGroupOf: Ctx["projectGroupOf"], projectRoot: ProjectRoots) => (key: string) => {
  if (!projectGroupOf(key)) return undefined;
  const root = projectRoot.get(key)?.root;
  return root?.split(/[\\/]/).filter(Boolean).pop() ?? root;
};
const makeRootOf = (projectRoot: ProjectRoots) => (key: string) => projectRoot.get(key)?.orderKey ?? key;
const makeRootGroup = (rootOf: (key: string) => string) => (projectKey: string) => rootsGroup(rootOf(projectKey));
const makeNodeOrders = (nodes: ProjectOrder["nodes"], rootGroup: Ctx["rootGroup"], projectRoot: ProjectRoots) => (projectKey: string) =>
  nodesFor(nodes, rootGroup(projectKey), rootsGroup(projectRoot.get(projectKey)?.root ?? projectKey));
const makeHostLabel = (hosts: Hosts, hostSections: boolean) => (hostId: string) => (hostSections ? sidebarHostName(hosts, hostId) : null);
const makeHostOf = (hostSections: boolean, projectRefs: ProjectRefs) => (projectKey: string) => (hostSections ? (projectRefs.get(projectKey)?.hostId ?? null) : null);
const makeOpenTeam = (ownHost: string | null, teamHosts: TeamHosts) => (team: TeamRecord) => {
  if (ownHost !== null && team.hostId === ownHost) return () => openManagedTeam(team);
  if (!teamHosts.some(host => host.hostId === team.hostId && host.status === "ready")) return undefined;
  return () => {
    // Looked up on press: a route from before a reconnect refuses to open.
    try { getTeamRoute(team.hostId)?.open(teamScreenParams(team)); } catch { /* the host just went away */ }
  };
};
const makeManagedHost = (ownHost: string | null, teamHosts: TeamHosts) => (hostId: string | null | undefined) => !!hostId &&
  ((ownHost !== null && hostId === ownHost) || teamHosts.some(host => host.hostId === hostId && host.status === "ready"));
const makeAtriumHost = (ownHost: string | null, teamHosts: TeamHosts) => (hostId: string | null | undefined) => !!hostId &&
  ((ownHost !== null && hostId === ownHost) || teamHosts.some(host => host.hostId === hostId && host.status === "ready" && !host.managedBy));
const makeCreateTeam = (ownHost: string | null, managedHost: Ctx["managedHost"]) => (hostId: string, projectId: string, originAgentId?: string) => {
  if (ownHost !== null && hostId === ownHost) return () => openTeamScreen(hostId, projectId, undefined, undefined, undefined, originAgentId);
  if (!managedHost(hostId)) return undefined;
  return () => {
    try { getTeamRoute(hostId)?.open({ hostId, projectId, request: newTeamRequest(), ...(originAgentId ? { originAgentId } : {}) }); } catch { /* the host just went away */ }
  };
};
const makeTeamsForBlocks = ({ projectRefs, teamViews, agentRefs, workspaceRefs, nodeOrders }: Pick<Ctx, "projectRefs" | "agentRefs" | "workspaceRefs"> & { teamViews: TeamViewIndex; nodeOrders: (projectKey: string) => ReturnType<typeof nodesFor> }) => (blocks: readonly { projectKey: string; roots: readonly TreeNode[] }[]) => {
  const map = new Map<string, ReturnType<typeof partitionProjectTeams>>();
  for (const block of blocks) {
    const ref = projectRefs.get(block.projectKey);
    if (ref) {
      const partition = partitionProjectTeams(ref, block.roots, teamViews, agentRefs, workspaceRefs);
      const orders = nodeOrders(block.projectKey);
      map.set(block.projectKey, { ...partition,
        teams: partition.teams.map(group => ({ ...group, roots: orderTree(group.roots, projectTeamRowKey(group.team), orders) })),
      });
    }
  }
  return map;
};
const makeTeamFoldRoots = (agentRefs: AgentRefs, hideTeamRow: Ctx["hideTeamRow"]) => (value: ProjectTeamRows): readonly TreeNode[] => {
  const roots = value.roots.filter(node => !hideTeamRow(node));
  const leader = projectTeamLeaderRoot(value, agentRefs, hideTeamRow);
  return leader ? [mergedTeamFoldNode(leader, roots.filter(node => node !== leader))] : roots;
};
const makeFoldRootsFor = ({ projectTeams, teamFoldRoots, agentRefs, hideTeamRow }: Pick<Ctx, "projectTeams" | "agentRefs" | "hideTeamRow"> & { teamFoldRoots: (value: ProjectTeamRows) => readonly TreeNode[] }) => (block: { projectKey: string; roots: readonly TreeNode[] }): readonly TreeNode[] => {
  const partition = projectTeams.get(block.projectKey);
  if (!partition) return block.roots;
  return [
    ...partition.roots,
    ...partition.teams.flatMap((value): readonly TreeNode[] => {
      const roots = teamFoldRoots(value);
      if (projectTeamLeaderRoot(value, agentRefs, hideTeamRow)) return roots;
      return [{ kind: "agent", key: projectTeamRowKey(value.team), ownsWorkspace: false, children: roots }];
    }),
  ];
};
const makeUnitHost = (unitMap: UnitMap, hostSections: boolean, hostOf: (projectKey: string) => string | null) => (key: string) => {
  const unit = unitMap.get(key);
  return hostSections && unit?.group ? unit.group.hostId : hostOf(key);
};
const makeSiblingKeys = ({ projectGroupOf, unitMap, projectUnits, unitHost }: Units) => (key: string) => {
  const group = projectGroupOf(key);
  if (group) return unitMap.get(projectGroupKey(group.id))?.blocks.map((block) => block.projectKey) ?? [];
  return projectUnits.filter((unit) => unit.blocks.length > 0 && unitHost(unit.key) === unitHost(key)).map((unit) => unit.key);
};
const makeSaveProjectSiblings = ({ projectGroupOf, rootOf, order, baseOrder, unitHost, unitMap }: Omit<Units, "projectUnits"> & { rootOf: (key: string) => string; order: ProjectOrder; baseOrder: readonly string[] }) => (key: string, next: readonly string[]) => {
  const group = projectGroupOf(key);
  if (group) {
    order.save(reorderGroupMembers(baseOrder, next.map(rootOf)));
    return;
  }
  const host = unitHost(key);
  const roots = next.flatMap((unitKey) => unitMap.get(unitKey)?.blocks.map((block) => rootOf(block.projectKey)) ?? []);
  order.save(reorderProjectUnits(baseOrder, roots, host));
};
const makeMoveProject = (siblingKeys: (key: string) => readonly string[], saveProjectSiblings: SaveSiblings) => (key: string, delta: -1 | 1) => {
  const siblings = siblingKeys(key);
  saveProjectSiblings(key, move(siblings, [], key, delta));
};
const makeProjectsGroupOf = (projectGroupOf: Ctx["projectGroupOf"], unitHost: Units["unitHost"]) => (key: string) => {
  const group = projectGroupOf(key);
  return group ? `${PROJECTS}\u0000members:${group.id}` : projectsGroup(unitHost(key));
};
const makeGroupBlocks = (measured: Measured, unitMap: UnitMap) => (group: string) =>
  measured.current?.group === group
    ? [...measured.current.blocks.values()].filter((b) => b.height > 0 && unitMap.get(b.key)?.blocks.length !== 0).sort((x, y) => x.y - y.y)
    : [];
const makeMeasureGroupTargets = ({ registry, scroll, measuredGroups, projectRefs, reordering, projectGroupOf, projectUnits, projectsGroupOf }: Pick<DragRefs, "registry" | "scroll" | "measuredGroups"> & Pick<Ctx, "projectRefs" | "reordering" | "projectGroupOf"> & { projectUnits: Units["projectUnits"]; projectsGroupOf: Ctx["projectsGroup"] }) => (target: DragTarget) => {
  const measurement = { zones: [] as ProjectGroupDropZone[], scrollY: scroll.current.y };
  measuredGroups.current = measurement;
  const project = projectRefs.get(target.key);
  if (!project || reordering || !isProjectsGroup(target.group)) return;
  const current = projectGroupOf(target.key);
  // forEach for the same reason as measureGroup: the answer comes after the loop.
  projectUnits.forEach(unit => {
    const group = unit.group;
    if (!group || group.hostId !== project.hostId || group.id === current?.id || group.members.length >= 1000) return;
    const header = registry.current.get(projectsGroupOf(unit.key))?.get(unit.key)?.head;
    header?.measureInWindow((x, y, width, height) => {
      if (width > 0 && height > 0) measurement.zones.push({ id: group.id, x, y, width, height });
    });
  });
};
const makePressed = ({ pressedRef, compactRef, measureGroup, measureGroupTargets }: { pressedRef: MutableRefObject<DragTarget | null>; compactRef: MutableRefObject<boolean>; measureGroup: (group: string) => void; measureGroupTargets: (target: DragTarget) => void }) => (target: DragTarget) => {
  pressedRef.current = target;
  if (!compactRef.current) {
    measureGroup(target.group);
    measureGroupTargets(target);
  }
};
const makeLanding = (groupBlocks: (group: string) => BlockLayout[]) => ({ group, key }: DragTarget, dy: number) => {
  const all = groupBlocks(group);
  const at = dropIndex(all, key, dy);
  if (at < 0 || at === all.findIndex((b) => b.key === key)) return null;
  return { all, at };
};
const makeDragEnd = ({ active, scroll, measuredGroups, dragEndedAt, showDrag, landing, order, saveProjectSiblings, stopTimer, reordering, projectRefs, projectRoot, selectedHostId }: Pick<DragRefs, "active" | "scroll" | "measuredGroups"> & Pick<Ctx, "reordering" | "projectRefs"> & {
  dragEndedAt: MutableRefObject<number>; showDrag: (drag: null) => void; landing: Landing; order: ProjectOrder; saveProjectSiblings: SaveSiblings;
  stopTimer: () => void; projectRoot: ProjectRoots; selectedHostId: string | null;
}) => (target: DragTarget, rawDy: number | null) => {
  stopTimer();
  const a = active.current;
  active.current = null;
  showDrag(null);
  dragEndedAt.current = Date.now();
  if (rawDy === null) return;
  if (a && isProjectsGroup(target.group) && !reordering) {
    const destination = groupAtPointer(measuredGroups, scroll, a.pageX, a.pageY);
    const ref = projectRefs.get(target.key);
    const root = projectRoot.get(target.key)?.root;
    if (destination && ref && root) {
      order.saveProjectGroups((groups) => moveProjectToGroup(groups, destination, ref.hostId, root));
      return;
    }
  }
  const dy = a ? rawDy + scroll.current.y - a.startScroll : rawDy;
  const land = landing(target, dy);
  if (!land) return;
  const shown = land.all.map((b) => b.key);
  const id = sessionGroupId(target.group);
  if (isProjectsGroup(target.group)) {
    // Within the dragged project's host section; other hosts' places are left as they are.
    saveProjectSiblings(target.key, placeAt(shown, [], target.key, land.at));
  } else if (id !== null) {
    const next = placeAt(shown, [], target.key, land.at);
    // Refill the visible slots, keeping the other hosts' members in their saved positions.
    order.saveGroups(selectedHostId === null
      ? orderMembers(order.groups, id, next)
      : order.groups.map((group) => group.id === id
        ? { ...group, members: reorderGroupMembers(group.members, next) }
        : group));
  } else {
    // Only the children shown now: archived sessions do not come back, so they need no place.
    order.saveNodes(target.group, placeAt(shown, [], target.key, land.at));
  }
};
const makeSubagentsOf = (subagentOf: SubagentLookup, agentRefs: AgentRefs) => (agentKey: string) => subagentOf(agentRefs.get(agentKey));
const makeSubagentRunning = (solo: Ctx["solo"], subagentsOf: Ctx["subagents"]) => (agentKey: string) =>
  soloRunning(solo.get(agentKey)) || hasRunningSubagents(subagentsOf(agentKey));
const makeHasSubagents = ({ solo, subagentsOf, agentRefs, teamViews, teamWaitingHeaders }: Pick<Ctx, "solo" | "agentRefs"> & { subagentsOf: Ctx["subagents"]; teamViews: TeamViewIndex; teamWaitingHeaders: ReadonlySet<string> }) => (node: TreeNode) => {
  if (teamWaitingHeaders.has(node.key)) return true;
  const agentKey = nodeAgentKey(node);
  if (agentKey === null) return false;
  const reference = agentRefs.get(agentKey);
  const membership = reference && teamViews.byAgent(reference.hostId, reference.id);
  return solo.has(agentKey) || hasSubagentRows(subagentsOf(agentKey)) || (membership?.kind === "leader" && waitingRoles(membership.team).length > 0);
};
const makeToggle = ({ parentRowSet, shown, remember, toggleCollapsed }: { parentRowSet: ReadonlySet<string>; shown: ReadonlySet<string>; remember: boolean; toggleCollapsed: (key: string) => void }) => (key: string) =>
  parentRowSet.has(key) ? setRowCollapsed(key, !shown.has(key), { remember }) : toggleCollapsed(key);
const makeLane = (lanes: ReadonlyMap<string, Lane>) => (nodeKey: string) => lanes.get(nodeKey) ?? null;
const makeBranchesBelowOf = (summaries: ReadonlyMap<string, readonly BranchBelow[]>) => (nodeKey: string) => summaries.get(nodeKey) ?? null;
const makeHideTeamRow = ({ teamRecords, teamViews, teamClaims, agentRefs, workspaceRefs, archiving }: Pick<Ctx, "agentRefs" | "workspaceRefs"> & {
  teamRecords: readonly TeamRecord[]; teamViews: TeamViewIndex; teamClaims: ReturnType<typeof indexWorkspaceClaims>; archiving: ReturnType<typeof useArchiving>;
}) => {
  const hidden = excludedTeamRows(teamRecords, teamViews, teamClaims);
  // Rows the user just archived go at once; the host takes seconds to finish (archiving-store).
  const leaving = (node: TreeNode) => {
    if (!archiving.size) return false;
    const ref = node.kind === "agent" ? agentRefs.get(node.key)
      : node.agentKey ? agentRefs.get(node.agentKey) : workspaceRefs.get(node.key);
    return !!ref && isArchiving(archiving, ref.hostId, ref.id);
  };
  return (node: TreeNode) => leaving(node) || hidden(node, agentRefs, workspaceRefs);
};

export function NestedSidebar(view: PluginSidebarViewProps) {
  const { t } = useTranslation(sidebarText);
  const sidebarRef = useRef<View>(null);
  const [footerClearance, setFooterClearance] = useState(() => floatingClearance(0));
  const compactNative = view.layout.compact && view.layout.platform !== "web";
  const measureFooterClearance = () => {
    // Measure the outer frame, which includes our padding, so the result only counts space Paseo left.
    sidebarRef.current?.measureInWindow((_x, y, _width, height) => {
      if (height > 0) setFooterClearance(floatingClearance(Dimensions.get("window").height - (y + height)));
    });
  };
  const sidebarPrefs = useSettings(sidebarSettings);
  const { showSubagents, showWorktreeBadges, showPanes } = sidebarFeatures(sidebarPrefs);
  // Every host's free chat folder lives in the pinned General section below, not in the tree.
  const chatDir = useChatDir();
  const hostChat = useStartChat(view);
  const hosts = useHosts();
  const agentStates = useHostAttentionStates(hosts.filter(host => host.status === "online").map(host => host.serverId));
  const hasPendingPermission = useMemo(() => makeHasPendingPermission(agentStates), [agentStates]);
  // Paseo's rows can outlive a session archived on another host or client; each online host's own
  // directory, once complete, has the last word on which of its sessions and workspaces exist.
  const directory = useSidebarDirectory();
  const teamHosts = useTeamHosts();
  // Own-host team records partition the presentation without changing actual parent links.
  const ownHost = useOwnHost();
  const { records: ownTeams, standby: askOwnTeams, receive: receiveOwnTeams } = useOwnTeams(ownHost, teamHosts);
  // Other hosts' teams come from their own Atrium installation (a ready, verified registry
  // source), so their sessions read the same here as in that host's own sidebar: grouped in their
  // team, and dedicated or ended team workspaces not shown as stray rows. Each record keeps its host.
  const teamRecords = useMemo(() => {
    const remote = teamHosts.filter(host => host.status === "ready" && host.hostId !== ownHost)
      .flatMap(host => host.records.filter(team => team.hostId === host.hostId));
    return remote.length ? [...ownTeams, ...remote] : ownTeams;
  }, [ownTeams, ownHost, teamHosts]);
  const teamViews = useMemo(() => indexSidebarTeamViews(teamRecords), [teamRecords]);

  const liveAgent = useMemo(() => makeLiveAgent(directory), [directory]);
  const byWorkspace = useAgents({ where: liveAgent, groupBy: (a) => a.workspace.key });
  const occupied = useMemo(() => new Set(byWorkspace.map(group => group.key)), [byWorkspace]);
  const projectWorkspace = useMemo(() => makeProjectWorkspace(chatDir, directory), [chatDir, directory]);
  const workspaceHosts = useWorkspaces({ where: projectWorkspace, groupBy: w => w.hostId });
  const workspaceProjects = useWorkspaces({ where: projectWorkspace, groupBy: w => hiddenProjectKey(w.hostId, w.projectId ?? "") });
  const history = useWorktreeHistory(workspaceHosts.map(group => group.key));
  const [terminals, changeTerminals] = useKeptState<ReadonlyMap<string, ReadonlySet<string>>>(() => new Map());
  const onTerminals = useMemo(() => makeOnTerminals(changeTerminals), [changeTerminals]);
  // Archiving a session leaves its workspace active, still named after that session: Paseo
  // archives only the session (from another client, or a team close). Worktrees and local
  // checkouts alike would stay in the tree as empty rows, so both move to Completed once every
  // session that ran there is archived. A workspace no session ever ran in has no history
  // and stays. Exclude them before tree building, including manual groups.
  // A team label still protects the folder at archive time. On its own it
  // does not mean that a live chat or a team row exists to open.
  const teamClaims = useMemo(() => indexWorkspaceClaims(teamRecords), [teamRecords]);
  const completed = useWorkspaces({
    where: w => projectWorkspace(w) && !w.pinnedAt &&
      w.status === "done" && w.indicator === "done" && !occupied.has(w.ref.key) &&
      !teamClaims(w.ref) &&
      terminals.get(w.hostId)?.has(w.id) === false && history.get(w.hostId)?.ids?.has(w.id) === true,
    orderBy: ["createdAt", "desc"], groupBy: w => w.project?.key ?? ROOT,
  });
  const completedKeys = useMemo(() => new Set(completed.flatMap(group => group.items.map(r => r.key))), [completed]);
  const inTree = useMemo(() => makeInTree(projectWorkspace, completedKeys), [projectWorkspace, completedKeys]);
  // Agents only reach the tree through their workspace, so filtering workspaces is enough.
  // Ordered lists, then the same entities grouped by each relation the tree needs.
  const workspaceOrder = useWorkspaces({ where: inTree, orderBy: ["createdAt", "desc"] });
  const agentOrder = useAgents({ where: liveAgent, orderBy: ["createdAt", "asc"] });
  const byProject = useWorkspaces({ where: inTree, groupBy: (w) => w.project?.key ?? ROOT });
  const byCreator = useWorkspaces({
    where: inTree,
    groupBy: (w) => w.parentAgent?.key ?? ROOT,
  });
  const byParent = useAgents({ where: liveAgent, groupBy: (a) => a.parentAgent?.key ?? ROOT });
  // Every project, empty ones included: a project whose sessions are all archived keeps its block.
  const projects = useProjects({
    where: (pr) => !isChatFolder(pr.rootPath, chatDir),
    orderBy: ["displayName", "asc"],
  });

  const { tree, workspaceRefs, agentRefs, agentWorkspace } = useMemo(() => {
    const project = index(byProject);
    const creator = index(byCreator);
    const workspace = index(byWorkspace);
    const parent = index(byParent);
    const agentWorkspace = new Map<string, string>();
    for (const [agent, ws] of workspace.owner) if (ws) agentWorkspace.set(agent, ws);
    const workspaceProject = new Map<string, string>();
    for (const [ws, pr] of project.owner) if (pr) workspaceProject.set(ws, pr);
    return {
      tree: buildTree({
        workspaces: workspaceOrder.map((r) => r.key),
        agents: agentOrder.map((r) => r.key),
        workspaceProject,
        workspaceParentAgent: creator.owner,
        agentWorkspace,
        agentParent: parent.owner,
      }),
      workspaceRefs: project.refs,
      agentRefs: workspace.refs,
      agentWorkspace,
    };
  }, [workspaceOrder, agentOrder, byProject, byCreator, byWorkspace, byParent]);

  const worktrees = useWorktrees({ enabled: showWorktreeBadges });
  const agentsByCwd = useAgents({ where: liveAgent, groupBy: (a) => a.cwd });
  const workspacesByDir = useWorkspaces({ where: inTree, groupBy: (w) => w.directory });
  const rowCheckouts = useMemo(() => {
    const map = new Map<string, { key: string; info: Extract<WorktreeInfo, { kind: "git" }> }>();
    const add = (groups: readonly { key: string; items: readonly { key: string; hostId: string }[] }[]) => {
      for (const group of groups) {
        for (const ref of group.items) {
          const info = worktrees.get(worktreeKey(ref.hostId, group.key));
          if (info) map.set(ref.key, { key: checkoutKey(ref.hostId, info), info });
        }
      }
    };
    add(agentsByCwd);
    add(workspacesByDir);
    const useSessionCheckout = (node: TreeNode) => {
      if (node.kind === "workspace" && node.agentKey) {
        const checkout = map.get(node.agentKey);
        if (checkout) map.set(node.key, checkout);
      }
      node.children.forEach(useSessionCheckout);
    };
    for (const block of tree) block.roots.forEach(useSessionCheckout);
    return map;
  }, [agentsByCwd, workspacesByDir, worktrees, tree]);
  const rowWorktree = useMemo(() => makeRowWorktree(rowCheckouts), [rowCheckouts]);
  const rowCheckout = useMemo(() => makeRowCheckout(rowCheckouts), [rowCheckouts]);
  const projectRefs = useMemo(() => new Map(projects.map((r) => [r.key, r])), [projects]);
  // The saved order names projects by host and root folder, which outlive the project's id; the
  // same folder on two hosts is two projects with places of their own.
  const byRoot = useProjects({ where: (pr) => !isChatFolder(pr.rootPath, chatDir), groupBy: (pr) => pr.rootPath });
  const projectRoot = useMemo(() => {
    const map = new Map<string, { orderKey: string; root: string }>();
    for (const group of byRoot) {
      for (const ref of group.items) map.set(ref.key, { orderKey: projectOrderKey(ref.hostId, group.key), root: group.key });
    }
    return map;
  }, [byRoot]);
  const order = useProjectOrder();
  const [projectGroupPick, setProjectGroupPick] = useState<ProjectGroupPick | null>(null);
  const [projectSettingsReturn, setProjectSettingsReturn] = useState<string | null>(null);
  const consumeProjectSettingsReturn = useCallback(() => setProjectSettingsReturn(null), []);
  const projectGroupOf = useMemo(() => makeProjectGroupOf(projectRefs, projectRoot, order.projectGroups), [projectRefs, projectRoot, order.projectGroups]);
  const pickProjectGroup = useMemo(() => makePickProjectGroup(projectRefs, projectRoot, setProjectGroupPick), [projectRefs, projectRoot]);
  const folderLabel = useMemo(() => makeFolderLabel(projectGroupOf, projectRoot), [projectGroupOf, projectRoot]);
  const rootOf = useMemo(() => makeRootOf(projectRoot), [projectRoot]);
  // An order saved before hosts were told apart names root folders: each such entry stands for
  // that folder's projects on every host until the order is saved again.
  const savedOrder = useMemo(
    () => upgradeOrder(order.saved, [...projectRoot.values()].map((v) => ({ key: v.orderKey, root: v.root }))),
    [order.saved, projectRoot],
  );
  const rootGroup = useMemo(() => makeRootGroup(rootOf), [rootOf]);
  const nodeOrders = useMemo(() => makeNodeOrders(order.nodes, rootGroup, projectRoot), [order.nodes, rootGroup, projectRoot]);

  // With one host every project is on it, so it goes unsaid. With more, the list is split into a
  // section per host, in the app's host order, so every session sits under its host's name.
  const hostSections = hosts.length > 1;
  const hostAttention = useMemo(() => summarizeHostAttention(hosts, agentStates, teamHosts), [hosts, agentStates, teamHosts]);
  const [hostSelection, setHostSelection] = useState<string | null>(getSidebarTeamHost);
  const selectHost = useCallback((hostId: string | null) => {
    setSidebarTeamHost(hostId);
    setHostSelection(hostId);
  }, []);
  const selectedHostId = hostSections && hosts.some((host) => host.serverId === hostSelection && host.status === "online")
    ? hostSelection
    : null;
  useEffect(() => {
    setSidebarTeamHost(selectedHostId);
    if (hostSelection !== selectedHostId) setHostSelection(selectedHostId);
  }, [hostSelection, selectedHostId]);
  const hostLabel = useMemo(() => makeHostLabel(hosts, hostSections), [hosts, hostSections]);
  const hostOf = useMemo(() => makeHostOf(hostSections, projectRefs), [hostSections, projectRefs]);

  // Projects with sessions in tree order (most recent work first), then empty ones by name.
  const allBlocks = useMemo(() => {
    const all: { projectKey: string; roots: readonly TreeNode[] }[] = [...tree];
    const inTree = new Set(tree.map((b) => b.projectKey));
    for (const ref of projects) if (!inTree.has(ref.key)) all.push({ projectKey: ref.key, roots: [] });
    return all;
  }, [tree, projects]);
  // What a reorder starts from: every project where the sidebar puts it now, hidden ones included,
  // so a hidden project keeps its place even when the saved order has never named it.
  const baseOrder = useMemo(
    () => displayedOrder(allBlocks.map((b) => rootOf(b.projectKey)), savedOrder),
    [allBlocks, savedOrder, rootOf],
  );
  // A removed project comes back with the first workspace added to it since, however it was made:
  // otherwise that workspace would be nowhere in the sidebar, with nothing to say so.
  const projectOf = useMemo(() => new Map(workspaceProjects.flatMap(group => group.items.map(ref => [ref.key, group.key] as const))), [workspaceProjects]);
  const bringsBack = useMemo(() => makeBringsBack(order.hidden, projectOf, teamClaims), [order.hidden, projectOf, teamClaims]);
  const broughtBack = useWorkspaces({ where: w => projectWorkspace(w) && bringsBack(w), groupBy: w => hiddenProjectKey(w.hostId, w.projectId ?? "") });
  const [hidden, shownAgain] = useMemo(() => {
    const back = new Set(broughtBack.map(group => group.key));
    const isBack = (entry: HiddenProject) => back.has(hiddenProjectKey(entry.hostId, entry.projectId));
    return [order.hidden.filter(entry => !isBack(entry)), order.hidden.filter(isBack)];
  }, [order.hidden, broughtBack]);
  useKeepShown(shownAgain);
  const hiddenProjects = useMemo(() => hiddenKeySet(hidden), [hidden]);
  const completedRows = useMemo(() => visibleProjectBlocks(
    completed.map(group => ({ projectKey: group.key, items: group.items })), projectRefs, hiddenProjects,
  ).flatMap(group => group.items).filter(ref => !selectedHostId || ref.hostId === selectedHostId),
  [completed, projectRefs, hiddenProjects, selectedHostId]);
  const blocks = useMemo(() => {
    const shown = visibleProjectBlocks(allBlocks, projectRefs, hiddenProjects);
    // A hand-set order, when there is one, wins over recent work, for projects and the sessions
    // under them at every depth.
    const ordered = applyOrder(shown, savedOrder, (b) => rootOf(b.projectKey)).map((b) => ({
      ...b,
      roots: orderTree(b.roots, rootGroup(b.projectKey), nodeOrders(b.projectKey)),
    }));
    if (!hostSections) return ordered;
    // Hosts in the app's order, a host it no longer lists last; projects keep their order inside.
    return sectionByHost(ordered, (b) => hostOf(b.projectKey), hosts.map((h) => h.serverId));
  }, [allBlocks, projectRefs, hiddenProjects, savedOrder, rootOf, rootGroup, nodeOrders, hostSections, hosts, hostOf]);

  const projectTeamCreations = useMemo(() => indexProjectTeamCreations(teamRecords), [teamRecords]);

  const archiving = useArchiving();
  const hideTeamRow = useMemo(() => makeHideTeamRow({ teamRecords, teamViews, teamClaims, agentRefs, workspaceRefs, archiving }),
    [teamRecords, teamViews, teamClaims, agentRefs, workspaceRefs, archiving]);
  const openTeam = useMemo(() => makeOpenTeam(ownHost, teamHosts), [ownHost, teamHosts]);
  // Team, archive and delete actions on another host run on that host's own verified Atrium.
  const managedHost = useMemo(() => makeManagedHost(ownHost, teamHosts), [ownHost, teamHosts]);
  const atriumHost = useMemo(() => makeAtriumHost(ownHost, teamHosts), [ownHost, teamHosts]);
  const createTeam = useMemo(() => makeCreateTeam(ownHost, managedHost), [ownHost, managedHost]);

  const teamsForBlocks = useMemo(() => makeTeamsForBlocks({ projectRefs, teamViews, agentRefs, workspaceRefs, nodeOrders }), [projectRefs, teamViews, agentRefs, workspaceRefs, nodeOrders]);
  // Older session groups are kept intact in storage, but cannot move live team roots or their
  // descendants out of the project. A legacy shared workspace's other roots stay ordinary.
  const effectiveGroups = useMemo(() => {
    const protectedKeys = new Set<string>();
    for (const partition of teamsForBlocks(blocks).values()) {
      for (const key of projectTeamNodeKeys(partition.teams)) protectedKeys.add(key);
    }
    return order.groups.map(group => ({
      ...group,
      members: group.members.filter(key => !protectedKeys.has(key)),
    }));
  }, [blocks, order.groups, teamsForBlocks]);
  // Sessions put in a group by hand leave their project's tree and show in the group.
  const split = useMemo(() => splitGroups(blocks, effectiveGroups), [blocks, effectiveGroups]);
  const treeBlocks = split.blocks;
  const projectTeams = useMemo(() => teamsForBlocks(treeBlocks), [treeBlocks, teamsForBlocks]);
  // A merged team's presentation tree includes independent roots beneath its leader.
  // Only fold/reveal and visual lanes use these copies; session operations use real nodes.
  const teamFoldRoots = useMemo(() => makeTeamFoldRoots(agentRefs, hideTeamRow), [agentRefs, hideTeamRow]);
  const foldRootsFor = useMemo(() => makeFoldRootsFor({ projectTeams, teamFoldRoots, agentRefs, hideTeamRow }), [projectTeams, teamFoldRoots, agentRefs, hideTeamRow]);
  const projectUnits = useMemo(() => {
    const knownHosts = new Set(hosts.map((host) => host.serverId));
    const units = groupProjectBlocks(treeBlocks, projectGroupOf, order.projectGroups.filter((group) => knownHosts.has(group.hostId)));
    return hostSections ? sectionByHost(units, (unit) => unit.group?.hostId ?? hostOf(unit.key), hosts.map((host) => host.serverId)) : units;
  }, [treeBlocks, projectGroupOf, order.projectGroups, hosts, hostSections, hostOf]);
  const unitMap = useMemo(() => new Map(projectUnits.map((unit) => [unit.key, unit])), [projectUnits]);
  const unitHost = useMemo(() => makeUnitHost(unitMap, hostSections, hostOf), [unitMap, hostSections, hostOf]);
  const projectRows = useMemo(
    () => sidebarProjectRows(projectUnits, (unit) => unitHost(unit.key), hosts.map((host) => host.serverId), selectedHostId),
    [projectUnits, unitHost, hosts, selectedHostId],
  );
  const groupLists = useMemo(
    () => order.groups.map((group) => ({ group, nodes: split.groups.get(group.id) ?? [] })),
    [order.groups, split],
  );
  const visibleGroupLists = useMemo(() => {
    if (selectedHostId === null) return groupLists;
    return groupLists.map((entry) => ({
      ...entry,
      nodes: entry.nodes.filter(({ projectKey }) => projectRefs.get(projectKey)?.hostId === selectedHostId),
    })).filter(({ nodes }) => nodes.length > 0);
  }, [groupLists, projectRefs, selectedHostId]);
  const visibleGroupIds = useMemo(
    () => selectedHostId === null ? undefined : new Set(visibleGroupLists.map(({ group }) => group.id)),
    [selectedHostId, visibleGroupLists],
  );
  const [picking, setPicking] = useState<GroupPick | null>(null);
  const pickGroup = useCallback((key: string, name: string) => setPicking({ key, name }), []);

  const [reordering, setReordering] = useState(false);
  // Top-level groups and ungrouped folders move among the host's visible units. Member folders
  // move only among their own group's children; the flat saved order remains backward compatible.
  const siblingKeys = useMemo(() => makeSiblingKeys({ projectGroupOf, unitMap, projectUnits, unitHost }), [projectGroupOf, unitMap, projectUnits, unitHost]);
  const projectIndex = useMemo(() => {
    const map = new Map<string, { index: number; last: number }>();
    for (const key of [...projectUnits.map((unit) => unit.key), ...blocks.map((block) => block.projectKey)]) {
      const siblings = siblingKeys(key);
      map.set(key, { index: siblings.indexOf(key), last: siblings.length - 1 });
    }
    return map;
  }, [projectUnits, blocks, siblingKeys]);
  const saveProjectSiblings = useMemo(() => makeSaveProjectSiblings({ projectGroupOf, rootOf, order, baseOrder, unitHost, unitMap }), [projectGroupOf, rootOf, order, baseOrder, unitHost, unitMap]);
  const moveProject = useMemo(() => makeMoveProject(siblingKeys, saveProjectSiblings), [siblingKeys, saveProjectSiblings]);
  const projectsGroupOf = useMemo(() => makeProjectsGroupOf(projectGroupOf, unitHost), [projectGroupOf, unitHost]);

  // Desktop drag. The pressed item's siblings are measured when the press begins, on the page, so
  // the measures are fresh (react-native-web reports layout only when a size changes, not when a
  // row moves) and taken before the dragged item starts to move.
  const registry = useRef(new Map<string, Map<string, { item: View | null; head: View | null }>>());
  const measured = useRef<{ group: string; blocks: Map<string, BlockLayout> } | null>(null);
  const [drags] = useState(createDragStore);
  const dragEndedAt = useRef(0);
  const register = useCallback(({ group, key }: DragTarget, part: "item" | "head", node: View | null) => {
    let byKey = registry.current.get(group);
    if (!byKey) registry.current.set(group, (byKey = new Map()));
    const entry = byKey.get(key) ?? { item: null, head: null };
    entry[part] = node;
    if (entry.item || entry.head) byKey.set(key, entry);
    else byKey.delete(key);
  }, []);
  const measureGroup = useCallback((group: string) => {
    const blocks = new Map<string, BlockLayout>();
    measured.current = { group, blocks };
    // forEach, not for-of: the measures answer later, and the phone runs a loop's `const` as one
    // variable, so every answer would land on the last key.
    registry.current.get(group)?.forEach(({ item, head }, key) => {
      item?.measureInWindow((_x, y, _w, height) => {
        const prev = blocks.get(key);
        blocks.set(key, { key, y, height, head: prev?.head });
      });
      head?.measureInWindow((_x, _y, _w, height) => {
        const prev = blocks.get(key);
        blocks.set(key, { key, y: prev?.y ?? 0, height: prev?.height ?? height, head: height });
      });
    });
  }, []);
  const groupBlocks = useMemo(() => makeGroupBlocks(measured, unitMap), [unitMap]);

  // Auto-scroll: while the pointer rests near the top or bottom edge of the list, the list scrolls,
  // so an item can be dragged past a project or session too long to fit on screen. The dragged
  // item's offset counts the scroll as well as the pointer's move, so it stays under the pointer.
  const scrollRef = useRef<ScrollView>(null);
  /** The scroll view's frame, measured for where its edges are on the page. */
  const frameRef = useRef<View>(null);
  const scroll = useRef({ y: 0, top: 0, height: 0, content: 0 });
  const active = useRef<{ target: DragTarget; dy: number; pageY: number; pageX: number; startScroll: number } | null>(null);
  const measuredGroups = useRef<{ zones: ProjectGroupDropZone[]; scrollY: number }>({ zones: [], scrollY: 0 });
  const measureGroupTargets = useMemo(() => makeMeasureGroupTargets({ registry, scroll, measuredGroups, projectRefs, reordering, projectGroupOf, projectUnits, projectsGroupOf }), [projectRefs, reordering, projectGroupOf, projectUnits, projectsGroupOf]);
  /** The index the dragged item would land at among the others; null when it would stay put. */
  const landing = useMemo(() => makeLanding(groupBlocks), [groupBlocks]);
  const landingRef = useRef(landing);
  landingRef.current = landing;
  /** Shows the drag and the line where the item would land if it were dropped now. */
  const showDrag = useCallback((drag: Drag | null) => {
    const land = drag && !drag.intoGroup ? landingRef.current(drag, drag.dy) : null;
    drags.set({ drag, mark: drag && land ? dropMarkAt(drag, land) : null });
  }, [drags]);
  // The projects changed under a resting pointer: the line follows without waiting for a move.
  useLayoutEffect(() => {
    const { drag } = drags.read();
    if (drag) showDrag(drag);
  }, [landing, drags, showDrag]);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const stopTimer = useCallback(() => {
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
  }, []);
  useEffect(() => stopTimer, [stopTimer]);
  const offset = (a: NonNullable<typeof active.current>) => a.dy + scroll.current.y - a.startScroll;
  const tick = useCallback(() => {
    const a = active.current;
    const { y, top, height, content } = scroll.current;
    if (!a || height <= 0) return;
    const edge = Math.min(64, height / 4);
    let step = 0;
    if (a.pageY < top + edge) step = -Math.ceil(((top + edge - a.pageY) / edge) * 18);
    else if (a.pageY > top + height - edge) step = Math.ceil(((a.pageY - (top + height - edge)) / edge) * 18);
    if (step === 0) return;
    const next = Math.max(0, Math.min(Math.max(0, content - height), y + Math.max(-18, Math.min(18, step))));
    if (next === y) return;
    scroll.current.y = next;
    scrollRef.current?.scrollTo({ y: next, animated: false });
    showDrag({ ...a.target, dy: offset(a), intoGroup: groupAtPointer(measuredGroups, scroll, a.pageX, a.pageY) });
  }, []);
  const pressedRef = useRef<DragTarget | null>(null);
  // Pane drag: a session dragged out of the sidebar toward the panes screen. While it lasts the
  // reorder preview is off; the row stays in place, dimmed.
  const payloads = useRef(new Map<string, SessionDragPayload>());
  const setPayload = useCallback((key: string, payload: SessionDragPayload | null) => {
    if (payload) payloads.current.set(key, payload);
    else payloads.current.delete(key);
  }, []);
  const paneMode = useRef(false);
  const frameBox = useRef({ left: 0, right: 0 });
  const measureFrame = useCallback(() => {
    frameRef.current?.measureInWindow((x, _y, w) => {
      frameBox.current = { left: x, right: x + w };
    });
  }, []);
  /** Ends a running pane drag: dropped at the point, or cancelled with null coordinates. */
  const panePayload = useRef<SessionDragPayload | null>(null);
  const endPane = useCallback((at: { x: number; y: number } | null) => {
    if (!paneMode.current) return;
    paneMode.current = false;
    drags.set({ pane: null });
    dragEndedAt.current = Date.now();
    const payload = panePayload.current;
    panePayload.current = null;
    endSessionDrag(at?.x ?? null, at?.y ?? null)
      .then((accepted) => {
        // No pane area took it: released outside the sidebar, the panes screen opens with it.
        // Released back inside the sidebar (or cancelled), nothing happens.
        if (!accepted && at && payload && outsideSidebar(at.x, frameBox.current.left, frameBox.current.right)) {
          openInPanes(payload);
        }
      })
      .catch(() => undefined);
  }, []);
  useEffect(() => () => endPane(null), [endPane]);
  useEffect(() => {
    if (!showPanes) endPane(null);
  }, [showPanes, endPane]);
  const insideSidebar = useCallback(
    (x: number) => frameBox.current.right > frameBox.current.left && !outsideSidebar(x, frameBox.current.left, frameBox.current.right),
    [],
  );
  const compactRef = useRef(view.layout.compact);
  compactRef.current = view.layout.compact;
  const pressed = useMemo(() => makePressed({ pressedRef, compactRef, measureGroup, measureGroupTargets }), [measureGroup, measureGroupTargets]);
  const dragMove = useCallback(
    (target: DragTarget, dy: number, pageY: number, pageX: number) => {
      const a = active.current;
      if (!a || a.target.group !== target.group || a.target.key !== target.key) {
        active.current = { target, dy, pageY, pageX, startScroll: scroll.current.y };
        frameRef.current?.measureInWindow((_x, top, _w, height) => {
          scroll.current.top = top;
          scroll.current.height = height;
        });
        stopTimer();
        timer.current = setInterval(tick, 16);
      } else {
        a.dy = dy;
        a.pageY = pageY;
        a.pageX = pageX;
      }
      showDrag({ ...target, dy: offset(active.current!), intoGroup: groupAtPointer(measuredGroups, scroll, pageX, pageY) });
    },
    [stopTimer, tick],
  );
  const dragEnd = useMemo(() => makeDragEnd({ active, scroll, measuredGroups, dragEndedAt, showDrag, landing, order, saveProjectSiblings, stopTimer, reordering, projectRefs, projectRoot, selectedHostId }), [landing, order, saveProjectSiblings, stopTimer, reordering, projectRefs, projectRoot, selectedHostId]);
  const guard = useCallback(
    <A extends unknown[]>(fn: (...args: A) => void) =>
      (...args: A) => {
        if (Date.now() - dragEndedAt.current > 400) fn(...args);
      },
    [],
  );

  // The one drag handler, on the list's frame: an ancestor of every row, so react-native-web always
  // asks it, however fast the pointer leaves the pressed row. It moves the item the press began on.
  /** Where the press began on the page. Offsets count from here: PanResponder's own `dy` starts at
   *  the moment the drag is granted, which drops the move that started it (all of it, after a quick
   *  flick), so the item would land short of the pointer. */
  const pressY = useRef(0);
  const lastY = useRef(0);
  const pressX = useRef(0);
  const lastX = useRef(0);
  const latestDrag = useRef({ dragMove, dragEnd, endPane });
  latestDrag.current = { dragMove, dragEnd, endPane };
  /** This gesture pulled a row with no chat (a workspace with no agent yet, said so once, or one that
   *  went away) toward the panes: the rest of the gesture is dropped instead of reordering on release. */
  const noChatDrag = useRef(false);
  /** This gesture began with more sideways than vertical travel. */
  const sideways = useRef(false);
  const toast = useToast();
  const noChatText = t("panesNoChat");
  const noChatRef = useRef({ toast, noChatText });
  noChatRef.current = { toast, noChatText };
  const showPanesRef = useRef(showPanes);
  showPanesRef.current = showPanes;
  /** One step of the gesture: a reorder move, or a pane drag once the pointer leaves the sidebar. */
  const step = (target: DragTarget) => {
    const { dragMove, dragEnd, endPane } = latestDrag.current;
    const canDragToPanes = showPanes && !isProjectsGroup(target.group);
    const payload = canDragToPanes ? payloads.current.get(target.key) : undefined;
    if (noChatDrag.current) return;
    if (paneMode.current && !payload) {
      // The session being pulled is gone (archived elsewhere, say): the drag ends here. Left open, it
      // would take the next drag's release, whose own drag and scroll timer then never end.
      noChatDrag.current = true;
      endPane(null);
      return;
    }
    if (!payload && canDragToPanes && isPaneDrag({
      x: lastX.current,
      startX: pressX.current,
      left: frameBox.current.left,
      right: frameBox.current.right,
      active: false,
      dropZones: hasDropZones(),
    })) {
      // Nothing to open: put the row back and say why, instead of a drop that silently does nothing.
      noChatDrag.current = true;
      dragEnd(target, null);
      noChatRef.current.toast.show(noChatRef.current.noChatText);
      return;
    }
    if (payload) {
      // A gesture that starts sideways on a session can only be a pull toward the panes: it
      // becomes one at once, and stays one until release (letting go over the sidebar cancels).
      const toward = sideways.current || isPaneDrag({
        x: lastX.current,
        startX: pressX.current,
        left: frameBox.current.left,
        right: frameBox.current.right,
        active: paneMode.current,
        dropZones: hasDropZones(),
      });
      if (toward && !paneMode.current) {
        // Back to place, no reorder on release; the panes screen takes the gesture from here.
        dragEnd(target, null);
        paneMode.current = true;
        panePayload.current = payload;
        drags.set({ pane: target });
        beginSessionDrag(payload);
      } else if (!toward && paneMode.current) {
        endPane(null);
      }
      if (paneMode.current) {
        moveSessionDrag(lastX.current, lastY.current);
        return;
      }
    }
    dragMove(target, lastY.current - pressY.current, lastY.current, lastX.current);
  };
  const stepRef = useRef(step);
  stepRef.current = step;
  const measureFrameRef = useRef(measureFrame);
  measureFrameRef.current = measureFrame;
  const listResponder = useMemo(
    () =>
      PanResponder.create({
        // Runs first on every press in the list (capture goes from the top down), before a row
        // records itself, so a press outside any row leaves nothing to drag.
        onStartShouldSetPanResponderCapture: (e) => {
          pressedRef.current = null;
          pressY.current = lastY.current = e.nativeEvent.pageY;
          pressX.current = lastX.current = e.nativeEvent.pageX;
          measureFrameRef.current();
          return false;
        },
        onMoveShouldSetPanResponderCapture: (_, g) => {
          const target = pressedRef.current;
          if (compactRef.current || target === null) return false;
          if (Math.abs(g.dy) > 6 && Math.abs(g.dy) > Math.abs(g.dx)) return true;
          // A sideways start on a session can only be a pull toward the panes.
          return showPanesRef.current && !isProjectsGroup(target.group) && Math.abs(g.dx) > 6;
        },
        onPanResponderGrant: (e) => {
          lastY.current = e.nativeEvent.pageY;
          lastX.current = e.nativeEvent.pageX;
          sideways.current = Math.abs(lastX.current - pressX.current) > Math.abs(lastY.current - pressY.current);
          if (pressedRef.current) stepRef.current(pressedRef.current);
        },
        onPanResponderMove: (e) => {
          lastY.current = e.nativeEvent.pageY;
          lastX.current = e.nativeEvent.pageX;
          if (pressedRef.current) stepRef.current(pressedRef.current);
        },
        onPanResponderRelease: () => {
          const target = pressedRef.current;
          pressedRef.current = null;
          if (noChatDrag.current) {
            noChatDrag.current = false;
            return;
          }
          if (paneMode.current) {
            latestDrag.current.endPane({ x: lastX.current, y: lastY.current });
            return;
          }
          // The release lands where the last move left the pointer.
          if (target) latestDrag.current.dragEnd(target, lastY.current - pressY.current);
        },
        onPanResponderTerminate: () => {
          const target = pressedRef.current;
          pressedRef.current = null;
          if (noChatDrag.current) {
            noChatDrag.current = false;
            return;
          }
          if (paneMode.current) {
            latestDrag.current.endPane(null);
            return;
          }
          if (target) latestDrag.current.dragEnd(target, null);
        },
        onPanResponderTerminationRequest: () => false,
      }).panHandlers,
    [],
  );

  // Subagents: the own host's from this installation's stream, every other host's from the Atrium
  // installed there. Paseo draws this one installation's sidebar for all hosts, so the own stream
  // alone would leave every other host's sessions without subagent lines.
  const { map: subagentMap, feed: subagentFeed } = useSubagentMap(showSubagents ? ownHost : null);
  const subagentHostIds = useMemo(() => hosts.map((host) => host.serverId), [hosts]);
  const remoteSubagents = useRemoteSubagents(subagentHostIds, ownHost ?? "");
  const subagentOf = useMemo(
    () => (showSubagents ? subagentLookup(subagentMap, ownHost, remoteSubagents) : noSubagents),
    [showSubagents, subagentMap, ownHost, remoteSubagents],
  );
  const subagentsOf = useMemo(() => makeSubagentsOf(subagentOf, agentRefs), [subagentOf, agentRefs]);
  const activityGroups = useAgents({ where: liveAgent, groupBy: a => soloActivityGroups(a, isAgentTurnActive(a.status)) });
  const solo = useMemo(() => soloActivityByParent(
    agentOrder, activityGroups, subagentOf,
    ref => !!teamViews.byAgent(ref.hostId, ref.id),
  ), [agentOrder, activityGroups, subagentOf, teamViews]);
  const subagentRunning = useMemo(() => makeSubagentRunning(solo, subagentsOf), [solo, subagentsOf]);

  // Kept across reloads (web, Electron), like the project and session order.
  const [collapsed, toggleCollapsed] = useCollapsed();
  const expanded = useExpanded();
  const foldByDefault = sidebarPrefs.status === "ready" && sidebarPrefs.values.collapseParentsByDefault;
  // Until the setting is known, remember opens: one made while it loads must not be lost if it's on.
  const remember = sidebarPrefs.status !== "ready" || foldByDefault;
  const teamWaitingHeaders = useMemo(() => new Set(
    teamRecords.filter(team => teamViews.inProject(team.hostId, team.projectId).some(visible => visible.id === team.id) && !team.leader?.agentId && waitingRoles(team).length > 0).map(projectTeamRowKey),
  ), [teamRecords, teamViews]);
  const hasSubagents = useMemo(() => makeHasSubagents({ solo, subagentsOf, agentRefs, teamViews, teamWaitingHeaders }), [solo, subagentsOf, agentRefs, teamViews, teamWaitingHeaders]);
  // Active-session reveal and saved folds use the full tree across host selections.
  const allRoots = useMemo(
    () => [...treeBlocks.flatMap(foldRootsFor), ...groupLists.flatMap((g) => g.nodes.map((n) => n.node))],
    [treeBlocks, groupLists, foldRootsFor],
  );
  // Rows that fold (child sessions or subagent rows), at any depth.
  const parentRows = useMemo(() => parentRowKeys(allRoots, hasSubagents), [allRoots, hasSubagents]);
  const parentRowSet = useMemo(() => new Set(parentRows), [parentRows]);
  // What the tree draws: saved folds, plus untouched parent rows when the setting folds them.
  const shown = useMemo(
    () => effectiveCollapsed(collapsed, expanded, parentRows, foldByDefault),
    [collapsed, expanded, parentRows, foldByDefault],
  );
  // Tree rows remember an explicit open too, so the default fold leaves them alone. Projects,
  // groups and General keep the plain toggle.
  // With the setting off an open is not remembered, so turning it on later still folds the row.
  const toggle = useMemo(() => makeToggle({ parentRowSet, shown, remember, toggleCollapsed }), [parentRowSet, shown, remember, toggleCollapsed]);
  // Collapse all / Expand all and its label cover what is visible: rows inside a folded project or
  // group are left as they are.
  const openRoots = useMemo(
    () => [
      ...treeBlocks.filter((b) =>
        (selectedHostId === null || projectRefs.get(b.projectKey)?.hostId === selectedHostId) &&
        !shown.has(b.projectKey) && !shown.has(projectGroupKey(projectGroupOf(b.projectKey)?.id ?? "")),
      ).flatMap(foldRootsFor),
      ...visibleGroupLists.filter((g) => !shown.has(sessionGroupKey(g.group.id))).flatMap((g) => g.nodes.map((n) => n.node)),
    ],
    [treeBlocks, visibleGroupLists, shown, projectRefs, selectedHostId, projectGroupOf, foldRootsFor],
  );
  const bulkRows = useMemo(() => parentRowKeys(openRoots, hasSubagents), [openRoots, hasSubagents]);
  const anyOpen = useMemo(() => openParentRows(openRoots, hasSubagents, shown).length > 0, [openRoots, hasSubagents, shown]);

  // A session opened under folded rows (say a child just spawned into a pane) would be invisible,
  // so its parent rows open once when it becomes active. Only once per active session: folding
  // its parent again afterwards sticks. Waits for the setting, which can fold rows when it loads.
  const activeKey = view.active.agent?.key ?? view.active.workspace?.key ?? null;
  const revealed = useRef<string | null>(null);
  useEffect(() => {
    if (activeKey === null) {
      // Leaving no session active lets the same one reveal again when it comes back.
      revealed.current = null;
      return;
    }
    if (revealed.current === activeKey || sidebarPrefs.status === "loading") return;
    const ancestors = ancestorRows(allRoots, activeKey);
    const inTree = ancestors.length > 0 || allRoots.some((n) => n.key === activeKey || nodeAgentKey(n) === activeKey);
    if (!inTree) return;
    revealed.current = activeKey;
    const folded = ancestors.filter((key) => shown.has(key));
    if (folded.length) setRowsCollapsed(folded, false, { remember });
  }, [activeKey, allRoots, shown, remember, sidebarPrefs.status]);

  const lanes = useMemo(() => {
    const all = new Map<string, Lane>();
    for (const block of treeBlocks) {
      if (shown.has(block.projectKey)) continue;
      const partition = projectTeams.get(block.projectKey);
      const lists = partition ? [partition.roots, ...partition.teams
        .filter(value => projectTeamLeaderRoot(value, agentRefs, hideTeamRow) || !shown.has(projectTeamRowKey(value.team)))
        .map(teamFoldRoots)] : [block.roots];
      for (const roots of lists) {
        for (const [key, lane] of checkoutLanes(roots, shown, rowWorktree)) all.set(key, lane);
      }
    }
    for (const { group, nodes } of groupLists) {
      if (shown.has(sessionGroupKey(group.id))) continue;
      for (const [key, lane] of checkoutLanes(nodes.map((n) => n.node), shown, rowWorktree)) all.set(key, lane);
    }
    return all;
  }, [treeBlocks, groupLists, shown, rowWorktree, projectTeams, teamFoldRoots, agentRefs, hideTeamRow]);
  const lane = useMemo(() => makeLane(lanes), [lanes]);
  const summaries = useMemo(() => {
    const byKey = new Map<string, { label: string; worktreePath: string | null }>();
    for (const { key, info } of rowCheckouts.values()) {
      const badge = worktreeBadge(info, { includeDefault: true });
      if (badge) byKey.set(key, { label: badge.label, worktreePath: info.isMain ? null : info.worktreePath });
    }
    const all = new Map<string, BranchBelow[]>();
    const rootLists = [...treeBlocks.map((b) => b.roots), ...groupLists.map((g) => g.nodes.map((n) => n.node))];
    for (const roots of rootLists) {
      for (const [node, counts] of branchesBelow(roots, (key) => rowCheckouts.get(key)?.key ?? null)) {
        all.set(node, counts.map(({ key, count }) => ({ ...byKey.get(key)!, count })));
      }
    }
    return all;
  }, [treeBlocks, groupLists, rowCheckouts]);
  const branchesBelowOf = useMemo(() => makeBranchesBelowOf(summaries), [summaries]);

  const p = useMemo(() => palette(view.theme.colors), [view.theme]);
  useSessionDragGhost(p, insideSidebar);
  const ctx: Ctx = {
    view,
    hostLabel,
    lane,
    rowCheckout,
    branchesBelow: branchesBelowOf,
    projectsGroup: projectsGroupOf,
    p,
    compact: view.layout.compact,
    workspaceRefs,
    projectRefs,
    agentRefs,
    agentWorkspace,
    hasPendingPermission,
    liveWorkspace: directory.hasWorkspace,
    workspaceName: directory.workspaceName,
    collapsed: shown,
    toggle,
    expanded,
    foldRoleGroup: (key, folded) => setRowCollapsed(key, folded, { remember: true }),
    reordering,
    startReorder: () => setReordering(true),
    moveProject,
    projectIndex,
    drags,
    dragMove,
    dragEnd,
    register,
    pressed,
    guard,
    rootGroup,
    showPanes,
    setPayload,
    solo,
    subagents: subagentsOf,
    subagentRunning,
    pickGroup,
    pickProjectGroup,
    projectSettingsReturn,
    consumeProjectSettingsReturn,
    projectGroupOf,
    folderLabel,
    projectAlias: (key) => {
      const orderKey = projectRoot.get(key)?.orderKey;
      return orderKey ? order.projectNames[orderKey] : undefined;
    },
    saveProjectAlias: async (key, name) => {
      const root = projectRoot.get(key)?.root;
      const ref = projectRefs.get(key);
      if (!ref || !root) throw new Error("project-unavailable");
      await order.saveProjectName(ref.hostId, root, name);
    },
    teams: teamViews,
    hideTeamRow,
    projectTeams,
    projectTeamCreations,
    teamHost: ownHost,
    openTeam,
    managedHost,
    atriumHost,
    createTeam,
  };
  const pickedGroup = picking ? groupOfKey(order.groups, picking.key) : null;

  return (
    <SessionFactsProvider ownHost={ownHost}>
    <View
      ref={sidebarRef}
      onLayout={compactNative ? measureFooterClearance : undefined}
      style={{ flex: 1, paddingBottom: compactNative ? footerClearance : 0 }}
    >
    {askOwnTeams && ownHost !== null ? <TeamSidebarFeed key={ownHost} hostId={ownHost} onChange={receiveOwnTeams} /> : null}
    {subagentFeed}
    {/* A panel like the General chats one below: its own surface, a border and a rounded top edge set
        the tree apart from Paseo's own items (plugins, teams) above. The surface is lighter than the
        chats panel's, so rows still show hover on it and the chats stay the docked layer. */}
    <View
      style={{
        flex: 1,
        marginHorizontal: SPACE.sm,
        marginTop: SPACE.sm,
        borderWidth: 1,
        borderBottomWidth: 0,
        borderColor: p.guide,
        borderTopLeftRadius: RADIUS.lg,
        borderTopRightRadius: RADIUS.lg,
        backgroundColor: p.panel,
        overflow: "hidden",
      }}
    >
    {workspaceHosts.map(({ key }) => <WorkspaceTerminalObserver key={key} hostId={key} onChange={onTerminals} />)}
    {hostSections || !reordering ? (
      <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.xs, paddingHorizontal: SPACE.xs }}>
        {hostSections ? <HostFilter hosts={hosts} selectedHostId={selectedHostId} onSelect={selectHost} attention={hostAttention} compact={view.layout.compact} p={p} /> : null}
        {!reordering ? (
          <WorkspaceBarButton
            p={p}
            hidden={hidden}
            selectedHostId={selectedHostId}
            onHostSelected={selectHost}
            onOpen={(workspace, project) => {
              const group = projectGroupOf(project.key);
              setRowsCollapsed(group ? [projectGroupKey(group.id), project.key] : [project.key], false);
              view.navigation.openWorkspace(workspace);
            }}
          />
        ) : null}
        {!reordering ? (
          <ListOptions
            p={p}
            removedProjects={hidden}
            hasRows={bulkRows.length > 0}
            anyOpen={anyOpen}
            onFoldAll={() => setRowsCollapsed(bulkRows, anyOpen, { remember })}
            foldByDefault={foldByDefault}
            canSetDefault={sidebarPrefs.status === "ready" && !sidebarPrefs.saving}
            compact={view.layout.compact}
            onSetDefault={(next) => {
              if (sidebarPrefs.status === "ready") void sidebarPrefs.save({ ...sidebarPrefs.values, collapseParentsByDefault: next }, sidebarPrefs.revision);
            }}
          />
        ) : null}
      </View>
    ) : null}
    <View ref={frameRef} style={{ flex: 1 }} {...listResponder}>
    <ScrollView
      ref={scrollRef}
      style={{ flex: 1 }}
      // No text selection: a drag that starts on selected text becomes the browser's own drag of
      // that text, and the pointer events this list needs stop coming.
      // userSelect is a web style React Native's types leave out of ViewStyle.
      contentContainerStyle={{ paddingHorizontal: SPACE.xs, paddingTop: SPACE.xs, paddingBottom: 12, userSelect: "none" } as ViewStyle}
      scrollEventThrottle={16}
      onScroll={(e) => {
        scroll.current.y = e.nativeEvent.contentOffset.y;
      }}
      onLayout={(e) => {
        scroll.current.height = e.nativeEvent.layout.height;
      }}
      onContentSizeChange={(_w, h) => {
        scroll.current.content = h;
      }}
    >
      {reordering ? (
        <ReorderBar
          p={p}
          canReset={selectedHostId === null && order.saved.length > 0}
          onReset={() => { if (selectedHostId === null) order.save([]); }}
          onDone={() => setReordering(false)}
        />
      ) : null}
      {reordering
        ? null
        : visibleGroupLists.map(({ group, nodes }, index) => (
            <GroupBlock
              key={group.id}
              group={group}
              nodes={nodes}
              index={index}
              last={visibleGroupLists.length - 1}
              visibleGroupIds={visibleGroupIds}
              onSave={order.saveGroups}
              groups={order.groups}
              ctx={ctx}
            />
          ))}
      {sidebarHostSections(projectRows).map((section) => {
        const units = section.projects.map((unit) => (
          <Fragment key={unit.key}>
            {unit.group ? <ProjectFolderGroup unit={unit} onEdit={() => setProjectGroupPick({ hostId: unit.group!.hostId, group: unit.group! })} ctx={ctx} /> : <ProjectBlock project={unit.blocks[0]} ctx={ctx} />}
          </Fragment>
        ));
        if (section.hostId === null) return <Fragment key="projects">{units}</Fragment>;
        const hostId = section.hostId;
        return (
          <HostCard key={hostFoldKey(hostId)} hostId={hostId} empty={section.empty} projectKeys={section.projects.map((unit) => unit.key)}
            launcher={hostChat} attention={hostAttention?.byHost.get(hostId)} only={selectedHostId === hostId}
            onOnly={(only) => selectHost(only ? hostId : null)} ctx={ctx}>
            {units}
          </HostCard>
        );
      })}
      {!reordering && <CompletedWorkspaces refs={completedRows} view={view} p={p} hostLabel={hostLabel} />}
    </ScrollView>
    </View>
    </View>
    <ChatSection view={view} p={p} chatDir={chatDir} launcher={hostChat} subagents={subagentOf} solo={solo} showPanes={showPanes} />
    {projectGroupPick ? <ProjectGroupDialog pick={projectGroupPick} groups={order.projectGroups}
      folders={[...projectRoot.entries()].filter(([key]) => projectRefs.get(key)?.hostId === projectGroupPick.hostId).map(([, value]) => value.root)}
      onClose={() => setProjectGroupPick(null)}
      onBack={"projectKey" in projectGroupPick ? () => {
        const group = projectGroupOf(projectGroupPick.projectKey);
        if (group && shown.has(projectGroupKey(group.id))) toggle(projectGroupKey(group.id));
        setProjectSettingsReturn(projectGroupPick.projectKey);
        setProjectGroupPick(null);
      } : undefined} onChange={order.saveProjectGroups} p={p} /> : null}
    <GroupPicker
      pick={picking}
      groups={order.groups}
      current={pickedGroup}
      onClose={() => setPicking(null)}
      onAdd={(id) => picking && order.saveGroups(addToGroup(order.groups, id, picking.key))}
      onCreate={(name) => picking && order.saveGroups(createGroup(order.groups, newGroupId(), name, picking.key))}
      onRemove={() => picking && order.saveGroups(removeFromGroups(order.groups, picking.key))}
      p={p}
    />
    </View>
    </SessionFactsProvider>
  );
}

/** Shared list actions stay beside the host filter even when the tree scrolls. The ⋯ button opens
 * a small popup anchored under it, like the + menu, rather than a centered dialog. */
function ListOptions({
  removedProjects,
  hasRows,
  anyOpen,
  onFoldAll,
  foldByDefault,
  canSetDefault,
  onSetDefault,
  compact = false,
  p,
}: {
  /** Projects removed from the list can be explicitly added again from list options. */
  removedProjects: readonly HiddenProject[];
  /** Offer bulk folding only when the current view contains parent rows. */
  hasRows: boolean;
  /** Some visible parent row is open, so the button folds; otherwise it opens them all. */
  anyOpen: boolean;
  onFoldAll(): void;
  foldByDefault: boolean;
  /** False while the setting loads or saves. */
  canSetDefault: boolean;
  onSetDefault(next: boolean): void;
  /** The host's touch layout: taller rows. */
  compact?: boolean;
  p: Palette;
}) {
  const { t } = useTranslation(sidebarText);
  const popup = usePopup();
  const menu = popup.open;
  const close = popup.close;
  const [audit, setAudit] = useState(false);
  const label = anyOpen ? t("collapseAll") : t("expandAll");
  const itemStyle = ({ pressed }: { pressed: boolean }) => ({
    flexDirection: "row" as const,
    alignItems: "center" as const,
    gap: SPACE.sm,
    minHeight: compact ? TOUCH_TARGET : 34,
    paddingHorizontal: SPACE.sm,
    borderRadius: RADIUS.sm,
    backgroundColor: pressed ? p.pressed : "transparent",
  });
  const itemText = { ...TYPE.control, fontWeight: "400" as const, flex: 1, color: p.foreground };
  return (
    <>
      <View ref={popup.ref} style={{ marginStart: "auto" }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("listOptions")}
          accessibilityState={{ expanded: menu }}
          onPress={popup.show}
          style={({ pressed }) => ({
            width: TOUCH_TARGET,
            height: TOUCH_TARGET,
            alignItems: "center",
            justifyContent: "center",
            borderRadius: RADIUS.md,
            backgroundColor: pressed || menu ? p.pressed : "transparent",
          })}
        >
          <Icon name="Ellipsis" size={17} color={p.muted} />
        </Pressable>
      </View>
      <PopupMenu open={menu} anchor={popup.anchor} onClose={close} closeLabel={t("close")} label={t("listOptions")} p={p}>
          {devLabel ? (
            <Text numberOfLines={1} style={{ ...TYPE.caption, color: p.muted, paddingHorizontal: SPACE.sm, paddingVertical: SPACE.xs }}>{devLabel}</Text>
          ) : null}
          {hasRows ? (
            <Pressable
              accessibilityRole="menuitem"
              accessibilityLabel={label}
              onPress={() => {
                close();
                onFoldAll();
              }}
              style={itemStyle}
            >
              <Icon name={anyOpen ? "ChevronsDownUp" : "ChevronsUpDown"} size={15} color={p.foreground} />
              <Text style={itemText}>{label}</Text>
            </Pressable>
          ) : null}
          <Pressable
            accessibilityRole="checkbox"
            accessibilityLabel={t("collapseParentsByDefault")}
            accessibilityState={{ checked: foldByDefault, disabled: !canSetDefault }}
            disabled={!canSetDefault}
            // A setting, not an action: the menu stays open so the switch is seen to flip.
            onPress={() => onSetDefault(!foldByDefault)}
            style={(state) => ({ ...itemStyle(state), opacity: canSetDefault ? 1 : DISABLED_OPACITY })}
          >
            <Icon name="FoldVertical" size={15} color={p.foreground} />
            <Text numberOfLines={2} style={itemText}>{t("collapseParentsByDefault")}</Text>
            <MenuSwitch on={foldByDefault} p={p} />
          </Pressable>
          <View style={{ height: 1, backgroundColor: p.guide, marginVertical: SPACE.xs, marginHorizontal: SPACE.xs }} />
          <Pressable
            accessibilityRole="menuitem"
            accessibilityLabel={t("auditOpen")}
            onPress={() => {
              close();
              setAudit(true);
            }}
            style={itemStyle}
          >
            <Icon name="Archive" size={15} color={p.foreground} />
            <Text numberOfLines={2} style={itemText}>{t("auditOpen")}</Text>
          </Pressable>
          <HiddenProjects hidden={removedProjects} compact={compact} p={p} />
      </PopupMenu>
      <ArchiveAuditModal open={audit} onClose={() => setAudit(false)} p={p} />
    </>
  );
}

/** A small on/off pill for a setting row in a menu; the row itself is the pressable control. */
function MenuSwitch({ on, p }: { on: boolean; p: Palette }) {
  return (
    <View style={{
      width: 30, height: 18, borderRadius: 9, padding: 2,
      backgroundColor: on ? p.running : p.guide,
      alignItems: on ? "flex-end" : "flex-start",
      justifyContent: "center",
    }}>
      <View style={{ width: 14, height: 14, borderRadius: 7, backgroundColor: "#fff" }} />
    </View>
  );
}

/** The head of one host's section, including hosts with no visible projects. */
/** One host's projects in a bordered card. Its header folds the whole host, shows what is running
 * or waiting there (also while folded), and has a ⋯ menu for actions on this host only. */
function HostCard({ hostId, empty, projectKeys, launcher, attention, only, onOnly, children, ctx }: {
  hostId: string;
  empty: boolean;
  /** Fold keys of this host's project and group rows, for folding them all at once. */
  projectKeys: readonly string[];
  launcher: ChatLauncher;
  attention: HostAttention | undefined;
  /** The host filter shows this host alone. */
  only: boolean;
  onOnly(only: boolean): void;
  children: ReactNode;
  ctx: Ctx;
}) {
  const hosts = useHosts();
  const host = hosts.find((item) => item.serverId === hostId);
  const label = sidebarHostName(hosts, hostId);
  const { p } = ctx;
  const { t } = useTranslation(sidebarText);
  const popup = usePopup();
  const online = host?.status === "online";
  // A host that is not connected cannot open or run anything, so its card keeps only the header and
  // a status line; its projects come back on their own once Paseo reconnects.
  const reachable = online || !host;
  const key = hostFoldKey(hostId);
  // Reordering moves projects inside their host, so the card stays open while it lasts.
  const open = ctx.reordering || !ctx.collapsed.has(key);
  const running = useSessionFacts((facts) => {
    let count = 0;
    for (const agent of facts.agents.values()) if (agent.active && !agent.background && agent.ref.hostId === hostId && ctx.agentRefs.has(agent.ref.key)) count++;
    return count;
  });
  const anyProjectOpen = projectKeys.some((projectKey) => !ctx.collapsed.has(projectKey));
  const dot = online ? p.success : host?.status === "connecting" ? p.warning : p.muted;
  const canStart = online;
  const itemStyle = ({ pressed }: { pressed: boolean }) => ({
    flexDirection: "row" as const,
    alignItems: "center" as const,
    gap: SPACE.sm,
    minHeight: ctx.compact ? TOUCH_TARGET : 34,
    paddingHorizontal: SPACE.sm,
    borderRadius: RADIUS.sm,
    backgroundColor: pressed ? p.pressed : "transparent",
  });
  const itemText = { ...TYPE.control, fontWeight: "400" as const, flex: 1, color: p.foreground };
  const menuLabel = t("hostMenu", { host: label });
  return (
    <View
      testID="host-card"
      style={{
        marginHorizontal: SPACE.xs,
        marginTop: SPACE.sm,
        borderWidth: 1,
        borderColor: mixHex(p.guide, p.muted, 0.3),
        borderRadius: RADIUS.lg,
        overflow: "hidden",
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", backgroundColor: p.hover, opacity: online ? 1 : 0.7,
        borderBottomWidth: open ? 1 : 0, borderBottomColor: p.guide }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={open ? label : t("hostFolded", { host: label })}
          accessibilityState={{ expanded: open, disabled: ctx.reordering }}
          disabled={ctx.reordering}
          onPress={ctx.guard(() => ctx.toggle(key))}
          style={({ pressed }) => ({
            flex: 1,
            minWidth: 0,
            flexDirection: "row",
            alignItems: "center",
            gap: SPACE.sm,
            minHeight: ctx.compact ? TOUCH_TARGET : 40,
            paddingLeft: SPACE.sm,
            backgroundColor: pressed ? p.pressed : "transparent",
          })}
        >
          <Icon name={open ? "ChevronDown" : "ChevronRight"} size={14} color={p.muted} />
          <View>
            <Icon name="Server" size={15} color={p.foreground} />
            <View style={{ position: "absolute", right: -2, bottom: -2, width: 7, height: 7, borderRadius: 4, backgroundColor: dot, borderWidth: 1, borderColor: p.hover }} />
          </View>
          <Text numberOfLines={1} selectable={false} style={{ ...TYPE.control, flexShrink: 1, color: p.foreground, fontWeight: "700" }}>
            {label}
          </Text>
          <View style={{ marginStart: "auto", flexDirection: "row", alignItems: "center", gap: SPACE.xs }}>
            {running > 0 ? (
              <View accessible accessibilityLabel={t("hostRunning", { n: running })}>
                <CountRing testID="host-running" count={running} color={p.running} />
              </View>
            ) : null}
            {attention ? <HostAttentionMarks attention={attention} p={p} /> : null}
            {!open && reachable && projectKeys.length > 0 ? (
              <View accessible accessibilityLabel={t("hostProjects", { n: projectKeys.length })}
                style={{ flexDirection: "row", alignItems: "center", gap: SPACE.xxs }}>
                <Icon name="Folder" size={12} color={p.muted} />
                <Text style={{ ...TYPE.caption, color: p.muted, fontVariant: ["tabular-nums"] }}>{projectKeys.length}</Text>
              </View>
            ) : null}
          </View>
        </Pressable>
        {!ctx.reordering ? (
          <View ref={popup.ref}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={menuLabel}
              accessibilityState={{ expanded: popup.open }}
              onPress={popup.show}
              style={({ pressed }) => ({
                width: TOUCH_TARGET,
                height: ctx.compact ? TOUCH_TARGET : 40,
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: pressed || popup.open ? p.pressed : "transparent",
              })}
            >
              <Icon name="Ellipsis" size={16} color={p.muted} />
            </Pressable>
          </View>
        ) : null}
      </View>
      <PopupMenu open={popup.open} anchor={popup.anchor} onClose={popup.close} closeLabel={t("close")} label={menuLabel} p={p}>
        <Text numberOfLines={1} style={{ ...TYPE.caption, color: p.muted, fontWeight: "600", paddingHorizontal: SPACE.sm, paddingVertical: SPACE.xs }}>{label}</Text>
        <Pressable accessibilityRole="menuitem" accessibilityLabel={t("startChat")} accessibilityState={{ disabled: !canStart }} disabled={!canStart}
          onPress={() => { popup.close(); void launcher.start(hostId); }}
          style={(state) => ({ ...itemStyle(state), opacity: canStart ? 1 : DISABLED_OPACITY })}>
          <Icon name="SquarePen" size={15} color={p.foreground} />
          <Text style={itemText}>{t("startChat")}</Text>
        </Pressable>
        {reachable && projectKeys.length > 0 ? (
          <Pressable accessibilityRole="menuitem" accessibilityLabel={t(anyProjectOpen ? "hostFoldProjects" : "hostUnfoldProjects")}
            onPress={() => {
              popup.close();
              setRowsCollapsed([...projectKeys, ...(anyProjectOpen ? [] : [key])], anyProjectOpen);
            }}
            style={itemStyle}>
            <Icon name={anyProjectOpen ? "ChevronsDownUp" : "ChevronsUpDown"} size={15} color={p.foreground} />
            <Text numberOfLines={2} style={itemText}>{t(anyProjectOpen ? "hostFoldProjects" : "hostUnfoldProjects")}</Text>
          </Pressable>
        ) : null}
        <View style={{ height: 1, backgroundColor: p.guide, marginVertical: SPACE.xs, marginHorizontal: SPACE.xs }} />
        <Pressable accessibilityRole="menuitem" accessibilityLabel={t(only ? "hostShowAll" : "hostOnly")}
          onPress={() => { popup.close(); onOnly(!only); }}
          style={itemStyle}>
          <Icon name={only ? "Layers" : "Filter"} size={15} color={p.foreground} />
          <Text numberOfLines={2} style={itemText}>{t(only ? "hostShowAll" : "hostOnly")}</Text>
        </Pressable>
      </PopupMenu>
      {open && !reachable ? (
        <Text testID="host-unreachable" accessibilityRole="text"
          style={{ ...TYPE.caption, color: p.muted, paddingHorizontal: SPACE.md, paddingVertical: SPACE.sm }}>
          {t(host?.status === "connecting" ? "hostConnectingBody" : "hostDisconnectedBody")}
        </Text>
      ) : open ? (
        <View style={{ paddingTop: SPACE.xs, paddingBottom: empty ? 0 : SPACE.xs }}>
          {empty && !ctx.reordering ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${t("startChat")} · ${label}`}
              accessibilityState={{ disabled: !canStart }}
              disabled={!canStart}
              onPress={ctx.guard(() => void launcher.start(hostId))}
              style={({ pressed }) => ({
                flexDirection: "row",
                alignItems: "center",
                gap: SPACE.sm,
                margin: SPACE.sm,
                marginTop: SPACE.xs,
                paddingHorizontal: SPACE.md,
                minHeight: ctx.compact ? TOUCH_TARGET : ROW.minHeight,
                borderWidth: 1,
                borderColor: p.guide,
                borderRadius: RADIUS.md,
                backgroundColor: pressed ? p.pressed : p.hover,
                opacity: online ? 1 : 0.6,
              })}
            >
              <Icon name="SquarePen" size={14} color={p.muted} />
              <Text style={{ ...TYPE.control, color: p.foreground }}>{t("startChat")}</Text>
            </Pressable>
          ) : null}
          {children}
        </View>
      ) : null}
    </View>
  );
}

/** The named group sits above the existing project blocks, retaining their individual controls. */
function ProjectFolderGroup({ unit, onEdit, ctx }: {
  unit: ProjectUnit<{ projectKey: string; roots: readonly TreeNode[]; grouped?: number }>;
  onEdit(): void;
  ctx: Ctx;
}) {
  const { t } = useTranslation(sidebarText);
  const { p } = ctx;
  const [hovered, setHovered] = useState(false);
  const group = unit.group!;
  const empty = unit.blocks.length === 0;
  const open = !empty && !ctx.collapsed.has(unit.key);
  const accent = groupAccent(p, group);
  const dropping = useDragView(ctx.drags, ({ drag }) => drag?.intoGroup === group.id);
  const target = useMemo(() => ({ group: ctx.projectsGroup(unit.key), key: unit.key }), [ctx.projectsGroup, unit.key]);
  const source = useDragSource(target, ctx);
  const keys = useMemo(() => new Set(unit.blocks.map((block) => block.projectKey)), [unit.blocks]);
  const urgency = useUrgentInProjects(keys, !open, ctx);
  const agents = new Set<string>();
  if (!open) for (const block of unit.blocks) for (const node of block.roots) {
    const agent = nodeAgentKey(node);
    if (agent) agents.add(agent);
    descendantAgents(node, agents);
  }
  const pending = [...agents].some((key) => {
    const ref = ctx.agentRefs.get(key);
    return ref && ctx.hasPendingPermission(ref);
  });
  const status = pending ? "needs_input" : mostUrgent(urgency, [...agents].some(ctx.subagentRunning) ? "running" : null);
  const { index, last } = ctx.projectIndex.get(unit.key) ?? { index: 0, last: 0 };
  const count = unit.blocks.reduce((sum, block) => sum + topLevelSessions(block.roots), 0);
  const activeKey = ctx.view.active.workspace?.key ?? null;
  const active = useSessionFacts((facts) => {
    const project = !open && activeKey !== null ? facts.workspaces.get(activeKey)?.project : null;
    return !!project && keys.has(project);
  });
  return (
    <DragItem target={target} inset={0} paddingBottom={PROJECT.blockGap} ctx={ctx}>
      <View style={{ borderWidth: 1, borderColor: dropping ? accent : `${accent}85`, borderRadius: 10, backgroundColor: `${accent}12` }}>
        <View {...(empty ? { ref: source.ref } : source)} onPointerEnter={() => setHovered(true)} onPointerLeave={() => setHovered(false)}>
          <Pressable accessibilityRole="button" accessibilityLabel={group.name} accessibilityState={{ expanded: open, selected: active }}
            onPress={ctx.guard(() => { if (!ctx.reordering) { if (empty) onEdit(); else ctx.toggle(unit.key); } })}
            onLongPress={ctx.compact && !ctx.reordering ? onEdit : undefined}
            style={({ pressed }) => ({
              minHeight: 44, borderTopLeftRadius: 9, borderTopRightRadius: 9, borderBottomLeftRadius: open || ctx.reordering ? 0 : 9, borderBottomRightRadius: open || ctx.reordering ? 0 : 9, paddingHorizontal: 8, paddingRight: ctx.reordering ? 64 : 38,
              flexDirection: "row", alignItems: "center", gap: 8,
              backgroundColor: dropping ? `${accent}65` : pressed || hovered ? `${accent}35` : `${accent}25`,
            })}>
            <Icon name={ctx.reordering && !empty ? "GripVertical" : open ? "ChevronDown" : "ChevronRight"} size={15} color={accent} />
            <View style={{ width: 24, height: 24, borderRadius: 6, backgroundColor: `${accent}35`, alignItems: "center", justifyContent: "center" }}>
              <Icon name="Folder" size={16} color={accent} />
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text numberOfLines={1} style={{ color: p.foreground, fontSize: 14, fontWeight: "700" }}>{group.name}</Text>
              {dropping ? <Text numberOfLines={1} style={{ color: p.foreground, fontSize: 11, fontWeight: "600" }}>{t("projectGroupDrop")}</Text> : null}
            </View>
            {!open && count > 0 ? <Text style={{ fontSize: 12, color: p.foreground }}>{count}</Text> : null}
            {!open && status !== "done" ? <StatusMark bucket={status} p={p} /> : null}
            <View style={{ backgroundColor: `${accent}35`, borderRadius: 6, paddingHorizontal: 4, paddingVertical: 2 }}>
              <Text style={{ color: p.foreground, fontSize: 11, fontWeight: "600" }}>{unit.blocks.length}</Text>
            </View>
          </Pressable>
          {ctx.reordering ? <View style={{ position: "absolute", right: 4, top: 10, flexDirection: "row", gap: 2 }}>
            <MoveButton up disabled={empty || index === 0} onPress={() => ctx.moveProject(unit.key, -1)} p={p} />
            <MoveButton up={false} disabled={empty || index >= last} onPress={() => ctx.moveProject(unit.key, 1)} p={p} />
          </View> : <Pressable accessibilityRole="button" accessibilityLabel={t("projectGroupEdit")} onPress={ctx.guard(onEdit)} hitSlop={6}
            style={({ pressed }) => ({ position: "absolute", top: 8, right: 5, width: 28, height: 28, borderRadius: 6, alignItems: "center", justifyContent: "center", backgroundColor: pressed ? `${accent}50` : "transparent" })}>
            <Icon name="Ellipsis" size={18} color={p.foreground} />
          </Pressable>}
        </View>
        {!empty && (open || ctx.reordering) ? <View style={{ paddingHorizontal: 4, paddingTop: 4 }}>
          {unit.blocks.map((block) => <ProjectBlock key={block.projectKey} project={block} ctx={ctx} />)}
        </View> : null}
      </View>
    </DragItem>
  );
}

/** A project: its header, then its rows on the indented rail; an empty project offers a new chat. */
function ProjectBlock({
  project,
  ctx,
}: {
  project: { projectKey: string; roots: readonly TreeNode[]; grouped?: number };
  ctx: Ctx;
}) {
  const ref = ctx.projectRefs.get(project.projectKey);
  // While reordering only the headers show, so the whole list fits and moves read clearly.
  const open = !ctx.reordering && !ctx.collapsed.has(project.projectKey);
  const { p } = ctx;
  const partition = ctx.projectTeams.get(project.projectKey);
  const plain = (partition?.roots ?? project.roots).filter(node => !ctx.hideTeamRow(node));
  const teams = partition?.teams ?? [];
  const visibleRoots = project.roots.filter(node => !ctx.hideTeamRow(node));
  const creations = ref ? ctx.projectTeamCreations(ref) : [];
  const foldedCreation = !open && !ctx.reordering
    ? creations.find(({ status }) => status.activity === "generating")?.status
    : undefined;
  const hasProjectRows = plain.length > 0 || teams.length > 0 || creations.length > 0;
  const showStartChat = !hasProjectRows && !project.grouped;
  const projectsGroup = ctx.projectsGroup(project.projectKey);
  const target = useMemo(() => ({ group: projectsGroup, key: project.projectKey }), [projectsGroup, project.projectKey]);
  const group = ctx.rootGroup(project.projectKey);
  const hiddenAgents = new Set<string>();
  if (!open && !ctx.reordering) {
    for (const node of visibleRoots) {
      if (node.kind === "agent") hiddenAgents.add(node.key);
      else if (node.agentKey) hiddenAgents.add(node.agentKey);
      descendantAgents(node, hiddenAgents);
    }
  }
  const subagentsRunning = [...hiddenAgents].some(ctx.subagentRunning);
  let hasPendingPermission = false;
  for (const key of hiddenAgents) {
    const agent = ctx.agentRefs.get(key);
    if (agent && ctx.hasPendingPermission(agent)) {
      hasPendingPermission = true;
      break;
    }
  }
  if (!ref) return null;
  return (
    <DragItem target={target} inset={0} paddingBottom={open ? PROJECT.blockGap : 2} ctx={ctx}>
      <DragTargetContext.Provider value={target}>
        <ProjectRow
          reference={ref}
          open={open}
          // Top-level sessions only: sub-sessions are counted on their parent row.
          hiddenSessions={!open && !ctx.reordering ? topLevelSessions(visibleRoots) : 0}
          hasPendingPermission={hasPendingPermission}
          subagentsRunning={subagentsRunning}
          creation={foldedCreation}
          ctx={ctx}
        />
      </DragTargetContext.Provider>
      {open && (showStartChat || hasProjectRows) ? (
        // The project's line leaves its chevron and runs down to the first row.
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            left: CONNECT.x0 - 0.5,
            // From just under the chevron (centred in the header) to the first row's top.
            top: ROW.minHeight / 2 + 9,
            height: ROW.minHeight / 2 - 9 + PROJECT.gapBelow + 2,
            width: 1,
            backgroundColor: p.guide,
          }}
        />
      ) : null}
      {open && showStartChat ? (
        <TrailContext.Provider value={{ continues: [], last: true }}>
          <StartChatRow reference={ref} ctx={ctx} />
        </TrailContext.Provider>
      ) : null}
      {open
        ? plain.map((node, i) => (
            <Node
              key={node.key}
              node={node}
              group={group}
              depth={0}
              place={null}
              trail={{ continues: [], last: !teams.length && !creations.length && i === plain.length - 1 }}
              ctx={ctx}
            />
          ))
        : null}
      {open ? teams.map((team, i) => (
        <ProjectTeamBlock key={team.team.id} value={team} last={!creations.length && i === teams.length - 1} ctx={ctx} />
      )) : null}
      {open && creations.map(({ team, status }, i) => (
        <TrailContext.Provider key={projectTeamRowKey(team)} value={{ continues: [], last: i === creations.length - 1 }}>
          <ProjectTeamCreationRow team={team} status={status} ctx={ctx} />
        </TrailContext.Provider>
      ))}
    </DragItem>
  );
}

function ProjectTeamCreationRow({ team, status, ctx }: { team: TeamRecord; status: TeamCreationStatus; ctx: Ctx }) {
  const { t } = useTranslation(teamText);
  const name = team.composition.name;
  const open = ctx.openTeam(team);
  return (
    <DragTargetContext.Provider value={null}>
      <Row depth={0} active={false} label={[name, t(status.label)].join(" · ")} onPress={open ?? (() => {})} ctx={ctx}>
        {() => <>
          <Glyph name="Users" ctx={ctx} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text numberOfLines={1} style={{ ...TYPE.body, color: ctx.p.foreground }}>{name}</Text>
            <ProjectTeamCreationLabel status={status} p={ctx.p} />
          </View>
        </>}
      </Row>
    </DragTargetContext.Provider>
  );
}

function ProjectTeamCreationLabel({ status, p }: { status: TeamCreationStatus; p: Palette }) {
  const { t } = useTranslation(teamText);
  const animate = useMotionAllowed();
  const color = p[TEAM_ACTIVITY[status.activity ?? "idle"].tone];
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.xs }}>
      {status.activity === "generating" && <TeamGeneratingIndicator color={color} animate={animate} />}
      <Text numberOfLines={1} style={{ ...TYPE.meta, color, flexShrink: 1 }}>{t(status.label)}</Text>
    </View>
  );
}

function ProjectTeamBlock({ value, last, ctx }: { value: ProjectTeamRows; last: boolean; ctx: Ctx }) {
  const { team } = value;
  const roots = useMemo(() => value.roots.filter(node => !ctx.hideTeamRow(node)), [value.roots, ctx.hideTeamRow]);
  const { t } = useTranslation(sidebarText);
  const key = projectTeamRowKey(team);
  const waiting = !team.leader?.agentId && waitingRoles(team).length > 0;
  const foldable = roots.length > 0 || waiting;
  const open = !ctx.collapsed.has(key);
  const pseudo: TreeNode = useMemo(() => ({ kind: "agent", key, ownsWorkspace: false, children: roots }), [key, roots]);
  const urgent = useUrgentBelow(pseudo, !open, ctx);
  const leader = projectTeamLeaderRoot(value, ctx.agentRefs, ctx.hideTeamRow);
  const [menu, setMenu] = useState<PopupAnchor | null>(null);
  const archive = useArchive({ kind: "team", ref: { hostId: team.hostId, id: team.id }, emptied: NO_EMPTIED }, null, ctx.view.navigation.openProject);
  const { t: tt } = useTranslation(teamText);
  const archiving = useArchiving();
  // Closing a team goes through its own host's daemon; this sidebar's RPCs reach only its own.
  const canArchive = ctx.managedHost(team.hostId) && !["closed", "cancelled"].includes(team.status);
  const manage = ctx.openTeam(team);

  if (isArchiving(archiving, team.hostId, team.id)) return null;
  if (leader) return (
    <TeamTreeContext.Provider value={key}>
      <Node node={leader} group={key + ":leader"} depth={0} place={null} trail={{ continues: [], last }}
        ctx={ctx} fixed mergedLeader teamPeers={roots.filter(node => node !== leader)} />
    </TeamTreeContext.Provider>
  );
  return (
    <View>
      <ArchiveModal state={archive} title={team.composition.name} warning={tt("archiveChecking")} danger={true} team={team} p={ctx.p} />
      <SessionMenu anchor={menu} open={menu !== null} onClose={() => setMenu(null)} onManageTeam={manage} onCreateTeam={ctx.createTeam(team.hostId, team.projectId)} archiveTeamKind="close" onArchive={canArchive ? archive.begin : undefined} p={ctx.p} />
      <TrailContext.Provider value={{ continues: [], last }}>
        <DragTargetContext.Provider value={null}>
          <Row depth={0} active={false} label={team.composition.name} onPress={manage ?? (() => {})} onLongPress={event => setMenu(menuAnchor(event))} ctx={ctx}>
            {() => <><TeamProjectHeading team={team} open={open} foldable={foldable} toggleLabel={t(open ? "collapse" : "expand")} onToggle={ctx.guard(() => ctx.toggle(key))} p={ctx.p} /><RowMenuButton onPress={ctx.guard(setMenu)} p={ctx.p} /></>}
          </Row>
        </DragTargetContext.Provider>
      </TrailContext.Provider>
      {!open && urgent !== "done" ? <View pointerEvents="none" style={{ position: "absolute", right: 12, top: 8 }}><StatusMark bucket={urgent} p={ctx.p} /></View> : null}
      {open && waiting ? <TeamWaitingRows team={team} indent={slotX(1)} guides={subagentGuideColumns([!last], roots.length > 0).map(connectorX)} p={ctx.p} /> : null}
      <TeamTreeContext.Provider value={key}>
      {open ? roots.map((node, i) => (
        <Node key={node.key} node={node} group={key} depth={1} place={null}
          trail={{ continues: [!last], last: i === roots.length - 1 }} ctx={ctx} fixed />
      )) : null}
      </TeamTreeContext.Provider>
    </View>
  );
}

/**
 * A session group: its header, then its sessions from any project, each with the rows under it and
 * its project's name. The header folds it; its menu renames, moves or deletes the group.
 */
function GroupBlock({
  group,
  nodes,
  index,
  last,
  visibleGroupIds,
  groups,
  onSave,
  ctx,
}: {
  group: SessionGroup;
  nodes: readonly GroupedNode[];
  index: number;
  last: number;
  visibleGroupIds?: ReadonlySet<string>;
  groups: readonly SessionGroup[];
  onSave(groups: readonly SessionGroup[]): void;
  ctx: Ctx;
}) {
  const { t } = useTranslation(sidebarText);
  const { p } = ctx;
  const foldKey = sessionGroupKey(group.id);
  const open = !ctx.collapsed.has(foldKey);
  const [hovered, setHovered] = useState(false);
  const [menu, setMenu] = useState(false);
  // Folded, the header says how many sessions it holds and the most urgent state among them.
  const all = useMemo(
    (): TreeNode => ({ kind: "agent", key: foldKey, ownsWorkspace: false, children: nodes.map((n) => n.node) }),
    [foldKey, nodes],
  );
  const urgent = useUrgentBelow(all, !open, ctx);
  // Counted like a folded project: top-level sessions, as sub-sessions show on their parent row.
  const hidden = open ? 0 : topLevelSessions(all.children);
  const empty = nodes.length === 0;
  return (
    <View style={{ paddingBottom: open ? PROJECT.blockGap : 2 }}>
      <GroupMenu
        group={group}
        open={menu}
        onClose={() => setMenu(false)}
        onRename={(name) => onSave(renameGroup(groups, group.id, name))}
        onMove={(delta) => onSave(moveGroup(groups, group.id, delta, visibleGroupIds))}
        canMoveUp={index > 0}
        canMoveDown={index < last}
        onDelete={() => onSave(deleteGroup(groups, group.id))}
        p={p}
      />
      <View
        style={{ marginBottom: PROJECT.gapBelow }}
        onPointerEnter={() => setHovered(true)}
        onPointerLeave={() => setHovered(false)}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          accessibilityLabel={hidden > 0 ? `${group.name} · ${t("collapsedBelow", { n: hidden })}` : group.name}
          onPress={ctx.guard(() => ctx.toggle(foldKey))}
          onLongPress={ctx.compact ? () => setMenu(true) : undefined}
          style={({ pressed }) => ({
            minHeight: ROW.minHeight,
            paddingVertical: ROW.paddingVertical,
            paddingLeft: 8,
            paddingRight: 40,
            borderRadius: 8,
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            backgroundColor: pressed ? p.pressed : hovered ? p.hover : "transparent",
          })}
        >
          <View style={{ width: 16, height: 16, alignItems: "center", justifyContent: "center" }}>
            <Icon name={open ? "ChevronDown" : "ChevronRight"} size={14} color={hovered ? p.foreground : p.muted} />
          </View>
          <Icon name="MessagesSquare" size={15} color={p.muted} />
          <Text numberOfLines={1} selectable={false} style={{ flexShrink: 1, color: p.foreground, fontSize: 14, fontWeight: "600", textAlign: "left" }}>
            {group.name}
          </Text>
          {hidden > 0 ? (
            <Text selectable={false} style={{ color: p.muted, fontSize: 12, fontVariant: ["tabular-nums"] }}>
              {hidden}
            </Text>
          ) : null}
        </Pressable>
        {hovered && !ctx.compact ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("groupOptions")}
            hitSlop={6}
            onPress={ctx.guard(() => setMenu(true))}
            style={({ pressed }) => ({
              position: "absolute",
              right: 6,
              top: 6,
              width: 24,
              height: 24,
              borderRadius: 6,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: pressed ? p.pressed : "transparent",
            })}
          >
            <Icon name="Ellipsis" size={14} color={p.muted} />
          </Pressable>
        ) : !open && urgent !== "done" ? (
          <View pointerEvents="none" style={{ position: "absolute", right: 10, top: ROW.paddingVertical }}>
            <StatusMark bucket={urgent} p={p} />
          </View>
        ) : null}
      </View>
      {open && !empty ? (
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            left: CONNECT.x0 - 0.5,
            top: ROW.minHeight / 2 + 9,
            height: ROW.minHeight / 2 - 9 + PROJECT.gapBelow + 2,
            width: 1,
            backgroundColor: p.guide,
          }}
        />
      ) : null}
      {open && empty ? (
        <Text style={{ color: p.muted, fontSize: 12, lineHeight: 17, paddingLeft: slotX(0), paddingRight: 12, paddingBottom: 4 }}>
          {t("groupEmpty")}
        </Text>
      ) : null}
      {open
        ? nodes.map(({ node, projectKey }, i) => (
            <Node
              key={node.key}
              node={node}
              group={foldKey}
              depth={0}
              place={null}
              origin={projectKey}
              trail={{ continues: [], last: i === nodes.length - 1 }}
              ctx={ctx}
            />
          ))
        : null}
    </View>
  );
}

/** Under a grouped session's title: the project it belongs to. */
function ProjectOrigin({ projectKey, ctx }: { projectKey: string; ctx: Ctx }) {
  const reference = ctx.projectRefs.get(projectKey);
  return reference ? <ProjectOriginOf reference={reference} ctx={ctx} /> : null;
}

function ProjectOriginOf({ reference, ctx }: { reference: ProjectRef; ctx: Ctx }) {
  const nativeName = useProject(reference, (pr) => pr.displayName);
  const name = ctx.projectAlias(reference.key) ?? nativeName;
  if (!name) return null;
  const host = ctx.hostLabel(reference.hostId);
  const { p } = ctx;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 4, minWidth: 0 }}>
      <Icon name="Folder" size={12} color={p.muted} />
      <Text numberOfLines={1} style={{ flexShrink: 1, color: p.muted, fontSize: 12 }}>
        {host ? `${name} · ${host}` : name}
      </Text>
    </View>
  );
}

/** The one row of a project with no sessions: opens Paseo's new workspace screen for it. */
function StartChatRow({ reference, ctx }: { reference: ProjectRef; ctx: Ctx }) {
  const { t } = useTranslation(sidebarText);
  const { p } = ctx;
  return (
    <Row depth={0} active={false} label={t("startChat")} onPress={() => ctx.view.navigation.openProject(reference)} ctx={ctx}>
      {(hovered) => (
        <>
          <Glyph name="SquarePen" ctx={ctx} />
          <Text numberOfLines={1} style={{ ...titleStyle(ctx, hovered), color: hovered ? p.foreground : p.muted }}>
            {t("startChat")}
          </Text>
        </>
      )}
    </Row>
  );
}

/** `place`: the workspace the parent row lives in, so a row names its own only when it differs. */
function Node({
  node,
  group,
  depth,
  place,
  origin,
  trail,
  ctx,
  fixed = false,
  mergedLeader = false,
  teamPeers = [],
  inRoleGroup = false,
}: {
  node: TreeNode;
  /** The group it is dragged in: its parent's key, or its project's for a top row. */
  group: string;
  depth: number;
  place: string | null;
  /** A session group's top row: the project it comes from, named under its title. */
  origin?: string;
  trail: Trail;
  ctx: Ctx;
  /** Team rows remain under their project instead of joining arbitrary session groups. */
  fixed?: boolean;
  mergedLeader?: boolean;
  /** Independent team roots shown under the leader, without changing their real parentage. */
  teamPeers?: readonly TreeNode[];
  /** Drawn under a team role group heading: titled by request ID instead of the role. */
  inRoleGroup?: boolean;
}) {
  const foldNode = useMemo(() => mergedTeamFoldNode(node, teamPeers), [node, teamPeers]);
  const open = !ctx.collapsed.has(node.key);
  const lane = ctx.lane(node.key);
  const here = node.kind === "workspace" ? node.key : (ctx.agentWorkspace.get(node.key) ?? place);
  const childContinues = [...trail.continues, !trail.last];
  const target = useMemo(() => ({ group, key: node.key }), [group, node.key]);
  const agentKey = nodeAgentKey(node);
  const parentRef = agentKey ? ctx.agentRefs.get(agentKey) : undefined;
  const subagents = agentKey ? ctx.subagents(agentKey) : null;
  const solo = agentKey ? ctx.solo.get(agentKey) : undefined;
  const teamMembership = parentRef ? ctx.teams.byAgent(parentRef.hostId, parentRef.id) : undefined;
  if (ctx.hideTeamRow(node)) return null;
  // Filter only the drawing, not the node passed to destructive actions or traversal.
  const visibleChildren = foldNode.children.filter(child => !ctx.hideTeamRow(child));
  // Same-role team members fold under one heading. Drawing only: foldNode and archive/delete
  // counts still see every real row.
  const childRows = groupTeamRoleRows(node.key, visibleChildren, child => {
    const key = nodeAgentKey(child);
    const ref = key ? ctx.agentRefs.get(key) : undefined;
    return ref ? ctx.teams.byAgent(ref.hostId, ref.id) : undefined;
  });
  // The row and everything under it move as one.
  return (
    <DragItem target={target} inset={slotX(depth) - 6} ctx={ctx}>
      <TrailContext.Provider value={trail}>
        <DragTargetContext.Provider value={target}>
          {node.kind === "workspace" ? (
            <WorkspaceRow node={node} foldNode={foldNode} mergedLeader={mergedLeader} inRoleGroup={inRoleGroup} depth={depth} open={open} lane={lane} origin={origin} ctx={ctx} fixed={fixed} />
          ) : (
            <AgentRow node={node} foldNode={foldNode} mergedLeader={mergedLeader} inRoleGroup={inRoleGroup} depth={depth} open={open} away={here !== place ? here : null} lane={lane} origin={origin} ctx={ctx} fixed={fixed} />
          )}
        </DragTargetContext.Provider>
      </TrailContext.Provider>
      {open && teamMembership?.kind === "leader" ? (
        <TeamWaitingRows team={teamMembership.team} indent={slotX(depth + 1)} compact={mergedLeader}
          guides={subagentGuideColumns(childContinues, visibleChildren.length > 0 || hasSubagentRows(subagents)).map(connectorX)}
          laneColor={laneThrough(node.key, lane, ctx)} p={ctx.p} />
      ) : null}
      {/* The agent's own subagents first, then its Paseo child sessions. Not tree nodes: no drag,
          menu or fold of their own, and nothing counts them as sessions. */}
      {open && parentRef && (solo || hasSubagentRows(subagents)) ? (
        <SubagentRows
          solo={solo}
          childRowsBelow={visibleChildren.length > 0}
          summary={subagents}
          parent={parentRef}
          onOpenParent={() => ctx.view.navigation.openAgent(parentRef)}
          placement={{
            // One level in, like a child row.
            indent: slotX(depth + 1),
            guides: subagentGuideColumns(childContinues, visibleChildren.length > 0).map(connectorX),
            laneColor: laneThrough(node.key, lane, ctx),
          }}
          p={ctx.p}
          guard={ctx.guard}
        />
      ) : null}
      {open
        ? childRows.map((row, i) => {
            const trailOf = { continues: childContinues, last: i === childRows.length - 1 };
            const groupOf = (child: TreeNode) => teamPeers.includes(child) && teamMembership ? projectTeamRowKey(teamMembership.team) : node.key;
            return row.kind === "role-group" ? (
              <TeamRoleGroupRows key={row.key} group={row} depth={depth + 1} place={here} trail={trailOf} dragGroup={groupOf} ctx={ctx} fixed={fixed} />
            ) : (
              <Node
                key={row.node.key}
                node={row.node}
                group={groupOf(row.node)}
                depth={depth + 1}
                place={here}
                trail={trailOf}
                ctx={ctx}
                fixed={fixed}
              />
            );
          })
        : null}
    </DragItem>
  );
}

/**
 * Several members of one team role under the same row: a "Role ×N" heading that folds them. The
 * heading is display only (no menu, archive or drag); every member keeps its own real row.
 */
function TeamRoleGroupRows({ group, depth, place, trail, dragGroup, ctx, fixed }: {
  group: TeamRoleGroup; depth: number; place: string | null; trail: Trail;
  dragGroup(child: TreeNode): string; ctx: Ctx; fixed: boolean;
}) {
  const { t } = useTranslation(sidebarText);
  const counts = teamRoleGroupCounts(group.members);
  const folded = teamRoleGroupFolded(group.key, counts, ctx.collapsed, ctx.expanded);
  const pseudo: TreeNode = useMemo(() => ({ kind: "agent", key: group.key, ownsWorkspace: false, children: [...group.nodes] }), [group.key, group.nodes]);
  const urgent = useUrgentBelow(pseudo, folded, ctx);
  const childContinues = [...trail.continues, !trail.last];
  const label = `${group.role.name} ×${group.nodes.length}`;
  return (
    <View>
      <TrailContext.Provider value={trail}>
        <DragTargetContext.Provider value={null}>
          <Row depth={depth} active={false} label={`${label} · ${t(folded ? "expand" : "collapse")}`}
            onPress={() => ctx.foldRoleGroup(group.key, !folded)} ctx={ctx}>
            {() => <>
              <TeamRoleGroupHeading role={group.role} count={group.nodes.length} counts={counts} open={!folded} p={ctx.p} />
              {folded && urgent !== "done" ? <StatusMark bucket={urgent} p={ctx.p} /> : null}
            </>}
          </Row>
        </DragTargetContext.Provider>
      </TrailContext.Provider>
      {!folded ? group.nodes.map((child, i) => (
        <Node key={child.key} node={child} group={dragGroup(child)} depth={depth + 1} place={place}
          trail={{ continues: childContinues, last: i === group.nodes.length - 1 }} ctx={ctx} fixed={fixed} inRoleGroup />
      )) : null}
    </View>
  );
}

/**
 * Something that can be dragged among its siblings: a project with its rows, or a row with the
 * rows under it. Reports where it sits, follows the pointer while dragged, and shows the drop
 * line when the dragged item would land next to it.
 */
function DragItem({
  target,
  inset,
  paddingBottom,
  ctx,
  children,
}: {
  target: DragTarget;
  /** Where the drop line starts, so it lines up with the item's own indent. */
  inset: number;
  paddingBottom?: number;
  ctx: Ctx;
  children: ReactNode;
}) {
  const { register } = ctx;
  const ref = useCallback((node: View | null) => register(target, "item", node), [register, target]);
  const dragged = useDragView(ctx.drags, ({ drag }) => (sameTarget(drag, target) ? drag : null));
  const mark = useDragView(ctx.drags, ({ mark }) => (sameTarget(mark, target) ? mark!.edge : null));
  return (
    <View
      ref={ref}
      style={{
        paddingBottom,
        // The dragged item follows the pointer above the others.
        ...(dragged
          ? {
              transform: [{ translateY: dragged.dy }],
              zIndex: 10,
              opacity: dragged.intoGroup ? 0.35 : 0.85,
              borderRadius: 8,
              backgroundColor: ctx.p.panel,
            }
          : null),
      }}
    >
      {children}
      {mark ? (
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            left: Math.max(0, inset),
            right: 4,
            [mark]: -1,
            height: 2,
            borderRadius: 1,
            backgroundColor: ctx.p.foreground,
          }}
        />
      ) : null}
    </View>
  );
}

// ── Row chrome ─────────────────────────────────────────────────────────

/** Tree connectors: ancestor lines that continue past this row, then this row's elbow. */
function Connectors({ ctx }: { ctx: Ctx }) {
  const { continues, last } = useContext(TrailContext);
  const color = ctx.p.guide;
  const own = continues.length;
  const x = (column: number) => connectorX(column) - 0.5;
  // The elbow reaches to just short of the row's leading slot.
  const tick = slotX(own) - connectorX(own) - 2;
  return (
    <>
      {continues.map((on, column) =>
        on ? (
          <View
            key={column}
            pointerEvents="none"
            style={{ position: "absolute", left: x(column), top: -2, bottom: -2, width: 1, backgroundColor: color }}
          />
        ) : null,
      )}
      <View
        pointerEvents="none"
        style={{
          position: "absolute",
          left: x(own),
          top: -2,
          width: 1,
          backgroundColor: color,
          ...(last ? { height: CONNECT.elbowY + 2.5 } : { bottom: -2 }),
        }}
      />
      <View
        pointerEvents="none"
        style={{
          position: "absolute",
          left: x(own),
          top: CONNECT.elbowY - 0.5,
          width: tick,
          height: 1,
          backgroundColor: color,
        }}
      />
    </>
  );
}

function menuAnchor(event: GestureResponderEvent): PopupAnchor {
  const { pageX, pageY } = event.nativeEvent;
  return { x: pageX, y: pageY, width: 0, height: 0 };
}

function Row({
  depth,
  active,
  label,
  onPress,
  onLongPress,
  ctx,
  children,
}: {
  depth: number;
  active: boolean;
  label: string;
  onPress(): void;
  onLongPress?: (event: GestureResponderEvent) => void;
  ctx: Ctx;
  children: (hovered: boolean) => ReactNode;
}) {
  // pointerenter/leave ignore moves between the row and the controls inside it, so the row
  // stays hovered while the pointer is on its archive button or chevron and back again.
  const [hovered, setHovered] = useState(false);
  const { p } = ctx;
  const target = useContext(DragTargetContext);
  const dragSource = useDragSource(target, ctx);
  const toPanes = useDragView(ctx.drags, ({ pane }) => target !== null && sameTarget(pane, target));
  return (
    <View {...dragSource} style={toPanes ? { opacity: 0.5 } : undefined}>
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={ctx.guard(onPress)}
      // Desktop rows archive from their hover button; a long press there would fire while the
      // pointer rests before a drag.
      onLongPress={onLongPress && ctx.compact ? onLongPress : undefined}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      // Indent is row padding, so hover and selection still span the full width.
      style={({ pressed }) => ({
        minHeight: ROW.minHeight,
        paddingVertical: ROW.paddingVertical,
        paddingLeft: slotX(depth),
        paddingRight: 12,
        borderRadius: 8,
        marginBottom: ROW.gap,
        flexDirection: "row",
        alignItems: "flex-start",
        gap: 8,
        backgroundColor: active ? p.selected : pressed ? p.pressed : hovered ? p.hover : "transparent",
      })}
    >
      <Connectors ctx={ctx} />
      {children(hovered)}
      {toPanes ? <PaneDragCue ctx={ctx} /> : null}
    </Pressable>
    </View>
  );
}

/** On the row being pulled toward the panes: an icon and a hint, over the row's right end. */
function PaneDragCue({ ctx }: { ctx: Ctx }) {
  const { t } = useTranslation(sidebarText);
  return (
    <View
      pointerEvents="none"
      accessibilityLabel={t("paneDrag")}
      style={{ position: "absolute", right: 8, top: 0, bottom: 0, justifyContent: "center" }}
    >
      <Icon name="PanelRightOpen" size={14} color={ctx.p.foreground} />
    </View>
  );
}

/** Tells the sidebar which session a row stands for, so a drag out of it can carry the session. */
function useSessionPayload(key: string, agent: AgentRef | null | undefined, title: string | undefined, ctx: Ctx) {
  const { setPayload } = ctx;
  const payload = useMemo(
    (): SessionDragPayload | null => (agent ? { kind: "atrium.session", agent, title } : null),
    [agent, title],
  );
  useEffect(() => {
    setPayload(key, payload);
    return () => setPayload(key, null);
  }, [key, payload, setPayload]);
  return payload;
}

/** Keep the fold control at the end of the title line so the provider stays visible. */
function RowFoldToggle({ node, open, ctx }: { node: TreeNode; open: boolean; ctx: Ctx }) {
  const { t } = useTranslation(sidebarText);
  if (!foldable(node, ctx)) return null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t(open ? "collapse" : "expand")}
      accessibilityState={{ expanded: open }}
      aria-expanded={open}
      hitSlop={ctx.compact ? 8 : 6}
      onPress={ctx.guard(() => ctx.toggle(node.key))}
      style={{ width: 16, height: TITLE_LINE, alignItems: "center", justifyContent: "center" }}
    >
      <Icon name={open ? "ChevronDown" : "ChevronRight"} size={14} color={ctx.p.muted} />
    </Pressable>
  );
}

/**
 * The color of the row's checkout bar when it runs on to the row drawn after its subagent lines
 * (the lane joins below), so the lines carry it and a joined run stays one unbroken bar.
 */
function laneThrough(nodeKey: string, lane: Lane | null, ctx: Ctx): string | null {
  if (!lane?.joinBelow) return null;
  const checkout = ctx.rowCheckout(nodeKey);
  const badge = worktreeBadge(checkout, { includeDefault: true });
  if (!checkout || !badge) return null;
  return badge.tone === "linked" ? worktreeColor(ctx.p, checkout.worktreePath) : ctx.p.muted;
}

/** A row folds when it has rows under it: Paseo child sessions, or subagent rows. */
function foldable(node: TreeNode, ctx: Ctx): boolean {
  if (node.children.length > 0) return true;
  const agentKey = nodeAgentKey(node);
  if (agentKey === null) return false;
  const reference = ctx.agentRefs.get(agentKey);
  const membership = reference && ctx.teams.byAgent(reference.hostId, reference.id);
  return ctx.solo.has(agentKey) || hasSubagentRows(ctx.subagents(agentKey)) || (membership?.kind === "leader" && waitingRoles(membership.team).length > 0);
}

function countDescendants(node: TreeNode): number {
  return node.children.reduce((sum, child) => sum + 1 + countDescendants(child), 0);
}

function useDescendantAgentKeys(node: TreeNode) {
  return useMemo(() => descendantAgents(node), [node]);
}

/** How many of these agents are running now (the same "running" the rows' own marks show). */
function useRunningAmong(keys: ReadonlySet<string>, ctx: Ctx) {
  return useSessionFacts((facts) => runningAmong(facts, keys, ctx.hasPendingPermission));
}

function useHasActiveDescendants(keys: ReadonlySet<string>) {
  return useSessionFacts((facts) => anyActive(facts, keys));
}

/**
 * The most urgent state among the agents a folded row hides, so a collapsed row still says
 * that something below it is running or waiting.
 */
function useUrgentBelow(node: TreeNode, folded: boolean, ctx: Ctx): Bucket {
  const keys = useMemo(() => (folded ? descendantAgents(node) : new Set<string>()), [node, folded]);
  const bucket = useSessionFacts((facts) => urgentAmong(facts, keys, ctx.hasPendingPermission));
  // Subagents run while their parent sits idle, so they count on their own: the row's own (folded
  // away with it) and those of every agent it hides.
  return subagentsRunningUnder(node, folded, ctx.subagentRunning) ? mostUrgent(bucket, "running") : bucket;
}

/** The same for a folded project: Paseo's own state of each of its workspaces. */
function useUrgentInProject(reference: ProjectRef, folded: boolean, ctx: Ctx): Bucket {
  return useUrgentInProjects(new Set([reference.key]), folded, ctx);
}

function useUrgentInProjects(keys: ReadonlySet<string>, folded: boolean, ctx: Ctx): Bucket {
  return useSessionFacts((facts) => (folded ? urgentInProjects(facts, keys, ctx.liveWorkspace) : "done"));
}

function titleStyle(ctx: Ctx, emphasized: boolean) {
  return {
    flex: 1,
    minWidth: 0,
    color: ctx.p.foreground,
    fontSize: 14,
    lineHeight: TITLE_LINE,
    opacity: emphasized ? 1 : 0.76,
    // The layout stays left to right in every language; without this, react-native-web aligns
    // Arabic text to the right, away from its icon.
    textAlign: "left",
  } as const;
}

// ── Rows ───────────────────────────────────────────────────────────────

/** The workspaces archiving this row would leave empty, so the archive can take them too. */
function useEmptiedWorkspaces(node: TreeNode, ctx: Ctx): EmptiedWorkspaces {
  const keys = useMemo(() => new Set(workspacesEmptiedBy(node, ctx.agentWorkspace)), [node, ctx.agentWorkspace]);
  const store = useFactsStore();
  const present = useSessionFacts((facts) => {
    const { refs, worktrees } = workspacesAmong(facts, keys);
    return JSON.stringify([worktrees, ...refs.map((ref) => ref.key)]);
  });
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `present` spells out what the store says of `keys`.
  return useMemo(() => workspacesAmong(store.read(), keys), [store, keys, present]);
}

/** Closing a team needs its host's Atrium; without one a remote action archives an idle session only. */
function archiveMenuKind(membership: ReturnType<TeamViewIndex["byAgent"]>, managed: (hostId: string) => boolean) {
  if (!membership) return undefined;
  return managed(membership.team.hostId) && (membership.kind === "leader" || membership.kind === "planner")
    ? "close" : "member";
}

function openManagedTeam(team: TeamRecord) {
  // Team management is a full-screen destination; ordinary leader/member rows still open chats.
  openTeamScreen(team.hostId, team.projectId, team.workspaceId ?? undefined, team.id);
}

/** The team screen's params for a team, as this installation's screen bus sends them. */
function teamScreenParams(team: TeamRecord): Record<string, string> {
  return { hostId: team.hostId, projectId: team.projectId, ...(team.workspaceId ? { workspaceId: team.workspaceId } : {}), teamId: team.id };
}

function WorkspaceRow({
  node,
  foldNode,
  mergedLeader,
  inRoleGroup,
  depth,
  open,
  lane,
  origin,
  ctx,
  fixed,
}: {
  node: Extract<TreeNode, { kind: "workspace" }>;
  foldNode: TreeNode;
  mergedLeader: boolean;
  inRoleGroup: boolean;
  depth: number;
  open: boolean;
  /** How the checkout color bar meets the surrounding rows. */
  lane: Lane | null;
  origin?: string;
  ctx: Ctx;
  fixed: boolean;
}) {
  const reference = ctx.workspaceRefs.get(node.key);
  const confirmed = reference && ctx.workspaceName(reference);
  const ws = useWorkspace(reference ?? node.key, (w) => ({
    label: confirmed ? confirmed.title ?? confirmed.name : w.title ?? w.name,
    title: confirmed ? confirmed.title : w.title,
    customTitle: workspaceCustomTitle({ title: confirmed ? confirmed.title : w.title, branch: w.branch }),
    project: w.project,
    branch: w.branch,
    directory: w.directory,
    indicator: w.indicator,
    kind: w.kind,
    additions: w.diffStat?.additions ?? null,
    deletions: w.diffStat?.deletions ?? null,
  }));
  const { t } = useTranslation(sidebarText);
  const childAgents = useDescendantAgentKeys(node);
  const running = useRunningAmong(childAgents, ctx);
  const hasActiveDescendants = useHasActiveDescendants(childAgents);
  const below = useUrgentBelow(foldNode, !open, ctx);
  // The workspace row represents one root session, not the most recently active unrelated root.
  const rootAgent = node.agentKey ? ctx.agentRefs.get(node.agentKey) : undefined;
  const activeAgent = ctx.view.active.agent?.key ?? null;
  const inWorkspace = ctx.view.active.workspace?.key === node.key;
  const active = rootAgent
    ? activeAgent
      ? activeAgent === rootAgent.key
      : inWorkspace
    : inWorkspace && !activeAgent;
  const root = useAgent(rootAgent ?? node.key, (a) => ({
    provider: a.provider,
    title: a.title,
    busy: isAgentBusy(a),
    turn: isAgentTurnActive(a.status),
    bucket: agentBucket(a, ctx.hasPendingPermission(a.ref)),
    background: backgroundCount(a),
    teamHint: hasTeamOwnershipHint(a),
  }));
  // A workspace drawn as one row with its only agent and no name of its own reads as that agent.
  const membership = rootAgent ? ctx.teams.byAgent(rootAgent.hostId, rootAgent.id) : undefined;
  const section = useContext(TeamTreeContext);
  const inOwnTeam = !!membership && section === projectTeamRowKey(membership.team);
  const presentation = useTeamRowPresentation(membership, root?.title, inOwnTeam, mergedLeader, inRoleGroup);
  const workspaceTeams = reference ? ctx.teams.inWorkspace(reference.hostId, reference.id) : [];
  const owned = workspaceTeams.length === 1 && workspaceTeams[0].workspaceOwnership === "dedicated" ? workspaceTeams[0] : undefined;
  const label = presentation ? presentation.title : owned && !rootAgent ? owned.composition.name : ws
    ? workspaceRowLabel({ customTitle: node.sharedWorkspace ? null : ws.customTitle, name: ws.label, singleAgent: !!node.agentKey, agentTitle: root?.title })
    : undefined;
  const emptied = useEmptiedWorkspaces(node, ctx);
  const target: ArchiveTarget | null = useMemo(
    () =>
      reference && ws && (!node.agentKey || rootAgent)
        ? (node.sharedWorkspace || membership || root?.teamHint || workspaceTeams.length > 0 && rootAgent) ? (rootAgent ? { kind: "agent", ref: rootAgent, emptied } : null) : {
            kind: "workspace",
            ref: reference,
            rootAgent: rootAgent ?? null,
            worktree: ws.kind === "worktree",
            hasChanges: (ws.additions ?? 0) + (ws.deletions ?? 0) > 0,
            emptied,
          }
        : null,
    [reference, rootAgent, node.sharedWorkspace, membership, root?.teamHint, workspaceTeams.length, ws?.kind, ws?.additions, ws?.deletions, emptied],
  );
  const showing = inWorkspace || active || (activeAgent !== null && childAgents.has(activeAgent));
  const archive = useArchive(target, ws?.project ?? null, useOpenIfShowing(showing, ctx.view.navigation.openProject), childAgents);
  const deleteTarget = useMemo(
    () => (rootAgent && node.agentKey ? { kind: "session" as const, agentId: rootAgent.id, hostId: rootAgent.hostId } : null),
    [rootAgent, node.agentKey],
  );
  const del = useDelete(deleteTarget, ws?.project ?? null, ctx.view.navigation.openProject);
  const rename = useRename(node.sharedWorkspace ? null : reference ?? null, ws?.title ?? null);
  const payload = useSessionPayload(node.key, rootAgent, membership ? root?.title ?? label : label, ctx);
  const annotation = useTeamAnnotationParts(membership, label, presentation?.customName, inOwnTeam, inRoleGroup);
  const [menu, setMenu] = useState<PopupAnchor | null>(null);
  const open_ = () =>
    rootAgent
      ? ctx.view.navigation.openAgent(rootAgent)
      : reference && ctx.view.navigation.openWorkspace(reference);
  if (!ws || !reference || label === undefined || (node.agentKey && !rootAgent)) return null;
  const { p } = ctx;
  const createTeamHere = rootAgent && ws.project ? ctx.createTeam(reference.hostId, ws.project.id, rootAgent.id) : undefined;
  const manageTeam = membership ? ctx.openTeam(membership.team) : undefined;
  const hiddenSessions = open ? 0 : (mergedLeader ? countDescendants(foldNode) : childAgents.size) + countSubagentsUnder(foldNode, ctx.subagents);
  const belowLine = belowSummary({
    open,
    sessions: mergedLeader ? countDescendants(foldNode) : childAgents.size,
    // A merged team leader's details already say how its members are doing.
    running: mergedLeader ? 0 : running,
    subagents: countSubagentsUnder(foldNode, ctx.subagents),
    branches: ctx.branchesBelow(node.key),
  });
  const bucket = mostUrgent(node.sharedWorkspace ? root?.bucket ?? null : workspaceBucket(ws.indicator), root?.bucket === "needs_input" ? root.bucket : null, below);
  // Only finished work: nothing in this row or below it is running. The menu says what it waits for.
  // Another host's empty worktree is checked on that host when archived (useArchive): only a clean,
  // pushed checkout goes without its own Atrium.
  const archiveKind = archiveMenuKind(membership, ctx.managedHost);
  const wait = archiveWait({ turn: !!root?.turn || hasActiveDescendants, background: root?.background,
    workspace: node.sharedWorkspace ? null : workspaceBucket(ws.indicator), closesTeam: archiveKind === "close" });
  const canDelete = !membership && !root?.teamHint && canDeleteSession({
    // The row represents exactly one session even when other roots share its workspace.
    hasAgent: !!rootAgent && !!node.agentKey,
    running: (!node.sharedWorkspace && isBusyBucket(workspaceBucket(ws.indicator))) || !!root?.busy,
    hasActiveDescendants,
    ownHost: ctx.atriumHost(rootAgent?.hostId) ? rootAgent?.hostId : ctx.teamHost,
    hostId: rootAgent?.hostId,
  });
  const modal = target ? (
    <ArchiveModal
      state={archive}
      title={label}
      target={target}
      descendants={countDescendants(node)}
      danger={(target.kind === "workspace" && target.worktree) || target.emptied.worktrees > 0}
      team={membership?.team}
      p={p}
    />
  ) : null;
  const deleteModal = deleteTarget && rootAgent ? (
    <DeleteSessionModal title={label} agent={rootAgent} state={del} p={p} />
  ) : null;
  const renameModal = <RenameModal state={rename} fallback={renameFallback(ws.branch, ws.directory)} p={p} />;
  const worktree = ctx.rowCheckout(node.key);
  const badge = worktreeBadge(worktree, { includeDefault: true });
  // A row joined to the one above by the checkout bar is on the same checkout; the first row of the run names it.
  const hideFolder = !!badge && hideTeamWorktreeFolder(membership?.team ?? (!rootAgent ? owned : undefined), reference, badge.folder);
  // A branch line that only repeats the title ("main" under "main") says nothing; the lane bar still marks a linked worktree.
  const repeatsTitle = badge ? !badge.detached && badge.label === label && (hideFolder || !showsFolderChip(badge)) : ws.branch === label;
  const checkout = lane?.joinAbove || repeatsTitle ? null : worktree && badge ? <WorktreeBadge info={worktree} spec={badge} p={p} hideFolder={hideFolder} /> : ws.branch ? <BranchLabel branch={ws.branch} p={p} /> : null;
  const actions = !archive.confirming && !del.confirming && !rename.editing ? (
    <View style={{ flexDirection: "row", gap: SPACE.xxs }}>
      {mergedLeader && manageTeam ? <TeamSidebarButton action="manage" p={p} onPress={ctx.guard(manageTeam)} /> : !membership && !root?.teamHint && rootAgent && node.agentKey ? <ChildAgentButton parent={rootAgent} workspace={reference} p={p} guard={ctx.guard} onOpen={ctx.view.navigation.openAgent} /> : null}
      <RowMenuButton onPress={ctx.guard(setMenu)} p={p} />
    </View>
  ) : null;
  const meta = [
    membership ? annotation.length ? <TeamAnnotation view={membership} rowTitle={label} customName={presentation?.customName} inOwnTeam={inOwnTeam} inRoleGroup={inRoleGroup} p={p} /> : null
      : workspaceTeams.length ? <TeamWorkspaceSummary teams={workspaceTeams} p={p} /> : null,
    belowLine ? <BelowLine summary={belowLine} p={p} /> : null,
    origin ? <ProjectOrigin projectKey={origin} ctx={ctx} /> : null,
    showTeamCheckout(membership, reference.id, inOwnTeam) ? checkout : null,
  ];
  // Nothing to say under the title: the actions join the title line instead of a line of their own.
  const bare = !(mergedLeader && membership) && !meta.some(Boolean);
  // Confirmed while still being checked: out of sight, but mounted to ask again if need be.
  if (archive.queued) return modal;
  return (
    <>
    {modal}
    {deleteModal}
    {renameModal}
    <SessionMenu
      anchor={menu}
      open={menu !== null}
      onClose={() => setMenu(null)}
      changes={diffNumbers(ws.additions, ws.deletions, p)}
      onOpenInPanes={ctx.showPanes && payload ? () => openInPanes(payload) : undefined}
      onRename={node.sharedWorkspace ? undefined : rename.begin}
      onGroup={fixed || membership ? undefined : () => ctx.pickGroup(node.key, label)}
      onManageTeam={manageTeam}
      // A team session may start another team too; the new one gets its own workspace.
      onCreateTeam={createTeamHere}
      archiveTeamKind={archiveKind}
      onArchive={target && !wait ? archive.begin : undefined}
      archiveBlocked={target && wait ? t(wait.key, { n: wait.n }) : undefined}
      onDelete={canDelete ? del.begin : undefined}
      p={p}
    />
    <Row
      depth={depth}
      active={active}
      label={hiddenSessions > 0
        ? `${t("openRow", { name: presentation?.customName ? label + " · " + presentation.customName : label })} · ${t("collapsedBelow", { n: hiddenSessions })}`
        : t("openRow", { name: presentation?.customName ? label + " · " + presentation.customName : label })}
      onPress={open_}
      onLongPress={(event) => setMenu(menuAnchor(event))}
      ctx={ctx}
    >
      {(hovered) => (
        <>
          {worktree && badge && (badge.tone === "linked" || lane?.joinAbove || lane?.joinBelow) ? (
            <WorktreeBar info={worktree} spec={badge} lane={lane} p={p} />
          ) : null}
          {membership ? <TeamAgentMark view={membership} provider={root?.provider} p={p} /> : rootAgent && root?.provider ? (
            <ProviderMark provider={root.provider} p={p} />
          ) : (
            <Glyph name="FolderGit2" ctx={ctx} />
          )}
          <View style={{ flex: 1, minWidth: 0, gap: ROW.lineGap }}>
            <View style={{ flexDirection: "row", alignItems: "flex-start", gap: SPACE.xs }}>
              <Text numberOfLines={1} style={titleStyle(ctx, hovered || active)}>
                {label}
              </Text>
              <SessionMarks bucket={bucket} background={root?.background ?? 0} finished={root?.bucket === "attention"} onAgents={!!root && below !== "waiting"} p={p} />
              {/* After the dot, so it lines up with the "···" of rows that have a meta line. */}
              {bare ? actions : null}
              <RowFoldToggle node={foldNode} open={open} ctx={ctx} />
            </View>
            {/* One meta line at most (standards §2.1): later items give way first. */}
            {bare ? null : <RowDetails actions={actions}>
              {mergedLeader && membership ? (
                <TeamLeaderDetails team={membership.team} customName={presentation?.customName} checkout={checkout} p={p}
                  extra={belowLine ? <BelowLine summary={belowLine} p={p} /> : null} />
              ) : (
                <MetaLine items={meta} />
              )}
            </RowDetails>}
          </View>
        </>
      )}
    </Row>
    </>
  );
}

function AgentRow({
  node,
  foldNode,
  mergedLeader,
  inRoleGroup,
  depth,
  open,
  away,
  lane,
  origin,
  ctx,
  fixed,
}: {
  node: Extract<TreeNode, { kind: "agent" }>;
  foldNode: TreeNode;
  mergedLeader: boolean;
  inRoleGroup: boolean;
  depth: number;
  open: boolean;
  /** The agent's workspace when it differs from its parent's; shown under the title. */
  away: string | null;
  /** How the checkout color bar meets the surrounding rows. */
  lane: Lane | null;
  origin?: string;
  ctx: Ctx;
  fixed: boolean;
}) {
  const reference = ctx.agentRefs.get(node.key);
  const agent = useAgent(reference ?? node.key, (a) => ({
    label: a.title ?? a.provider,
    title: a.title,
    provider: a.provider,
    // Not "backgroundWork": Paseo makes that object anew with every update of a session.
    bucket: agentBucket(a, ctx.hasPendingPermission(a.ref)),
    background: backgroundCount(a),
    busy: isAgentBusy(a),
    turn: isAgentTurnActive(a.status),
    workspace: a.workspace,
    teamHint: hasTeamOwnershipHint(a),
  }));
  const workspace = useWorkspace(agent?.workspace ?? node.key, (w) => ({
    branch: w.branch,
    project: w.project,
    additions: away && node.ownsWorkspace ? w.diffStat?.additions : undefined,
    deletions: away && node.ownsWorkspace ? w.diffStat?.deletions : undefined,
  }));
  const active = ctx.view.active.agent?.key === node.key;
  const { t } = useTranslation(sidebarText);
  const childAgents = useDescendantAgentKeys(node);
  const hasActiveDescendants = useHasActiveDescendants(childAgents);
  const below = useUrgentBelow(foldNode, !open, ctx);
  const runningBelow = useRunningAmong(useDescendantAgentKeys(foldNode), ctx);
  const emptied = useEmptiedWorkspaces(node, ctx);
  const target: ArchiveTarget | null = useMemo(
    () => (reference ? { kind: "agent", ref: reference, emptied } : null),
    [reference, emptied],
  );
  const viewed = ctx.view.active.agent?.key ?? null;
  const archive = useArchive(target, workspace?.project ?? null,
    useOpenIfShowing(active || (viewed !== null && childAgents.has(viewed)), ctx.view.navigation.openProject), childAgents);
  const deleteTarget = useMemo(
    () => (reference ? { kind: "session" as const, agentId: reference.id, hostId: reference.hostId } : null),
    [reference],
  );
  const del = useDelete(deleteTarget, workspace?.project ?? null, ctx.view.navigation.openProject);
  const membership = reference ? ctx.teams.byAgent(reference.hostId, reference.id) : undefined;
  const section = useContext(TeamTreeContext);
  const inOwnTeam = !!membership && section === projectTeamRowKey(membership.team);
  const presentation = useTeamRowPresentation(membership, agent?.title, inOwnTeam, mergedLeader, inRoleGroup);
  const title = presentation?.title ?? agent?.label;
  const payload = useSessionPayload(node.key, reference, agent?.label, ctx);
  const annotation = useTeamAnnotationParts(membership, title, presentation?.customName, inOwnTeam, inRoleGroup);
  const [menu, setMenu] = useState<PopupAnchor | null>(null);
  if (!agent || !reference) return null;
  const { p } = ctx;
  const manageTeam = membership ? ctx.openTeam(membership.team) : undefined;
  const hidden = open ? 0 : countDescendants(foldNode) + countSubagentsUnder(foldNode, ctx.subagents);
  const belowLine = belowSummary({
    open,
    sessions: countDescendants(foldNode),
    running: runningBelow,
    subagents: countSubagentsUnder(foldNode, ctx.subagents),
    branches: ctx.branchesBelow(node.key),
  });
  const archiveKind = archiveMenuKind(membership, ctx.managedHost);
  const wait = archiveWait({ turn: agent.turn || hasActiveDescendants, background: agent.background, closesTeam: archiveKind === "close" });
  const canDelete = !membership && !agent.teamHint && canDeleteSession({
    hasAgent: true,
    running: agent.busy,
    hasActiveDescendants,
    ownHost: ctx.atriumHost(reference.hostId) ? reference.hostId : ctx.teamHost,
    hostId: reference.hostId,
  });
  const worktree = ctx.rowCheckout(node.key);
  const badge = worktreeBadge(worktree, { includeDefault: true });
  // A row joined to the one above by the checkout bar is on the same checkout; the first row of the run names it.
  const hideFolder = !!badge && hideTeamWorktreeFolder(membership?.team, agent.workspace, badge.folder);
  const repeatsTitle = badge ? !badge.detached && badge.label === title && (hideFolder || !showsFolderChip(badge)) : workspace?.branch === title;
  const checkout = lane?.joinAbove || repeatsTitle ? null : worktree && badge ? <WorktreeBadge info={worktree} spec={badge} p={p} hideFolder={hideFolder} /> : workspace?.branch ? <BranchLabel branch={workspace.branch} p={p} /> : null;
  const actions = !archive.confirming && !del.confirming ? (
    <View style={{ flexDirection: "row", gap: SPACE.xxs }}>
      {mergedLeader && manageTeam ? <TeamSidebarButton action="manage" p={p} onPress={ctx.guard(manageTeam)} /> : !membership && !agent.teamHint ? <ChildAgentButton parent={reference} workspace={agent.workspace} p={p} guard={ctx.guard} onOpen={ctx.view.navigation.openAgent} /> : null}
      <RowMenuButton onPress={ctx.guard(setMenu)} p={p} />
    </View>
  ) : null;
  const meta = [
    membership && annotation.length ? <TeamAnnotation view={membership} rowTitle={title} customName={presentation?.customName} inOwnTeam={inOwnTeam} inRoleGroup={inRoleGroup} p={p} /> : null,
    belowLine ? <BelowLine summary={belowLine} p={p} /> : null,
    origin ? <ProjectOrigin projectKey={origin} ctx={ctx} /> : null,
    showTeamCheckout(membership, agent.workspace.id, inOwnTeam) ? checkout : null,
  ];
  // Nothing to say under the title: the actions join the title line instead of a line of their own.
  const bare = !(mergedLeader && membership) && !meta.some(Boolean);
  const modal = target ? (
    <ArchiveModal
      state={archive}
      title={agent.label}
      target={target}
      descendants={countDescendants(node)}
      danger={target.emptied.worktrees > 0}
      team={membership?.team}
      p={p}
    />
  ) : null;
  // Confirmed while still being checked: out of sight, but mounted to ask again if need be.
  if (archive.queued) return modal;
  return (
    <>
    {modal}
    <DeleteSessionModal
      title={agent.label}
      agent={reference}
      state={del}
      p={p}
    />
    <SessionMenu
      anchor={menu}
      open={menu !== null}
      onClose={() => setMenu(null)}
      changes={diffNumbers(workspace?.additions, workspace?.deletions, p)}
      onOpenInPanes={ctx.showPanes && payload ? () => openInPanes(payload) : undefined}
      onGroup={fixed || membership ? undefined : () => ctx.pickGroup(node.key, agent.label)}
      onManageTeam={manageTeam}
      onCreateTeam={workspace?.project ? ctx.createTeam(reference.hostId, workspace.project.id, reference.id) : undefined}
      archiveTeamKind={archiveKind}
      onArchive={target && !wait ? archive.begin : undefined}
      archiveBlocked={target && wait ? t(wait.key, { n: wait.n }) : undefined}
      onDelete={canDelete ? del.begin : undefined}
      p={p}
    />
    <Row
      depth={depth}
      active={active}
      label={(() => {
        const base = t("openAgentRow", { name: presentation?.customName ? title + " · " + presentation.customName : title ?? agent.label });
        return hidden > 0 ? `${base} · ${t("collapsedBelow", { n: hidden })}` : base;
      })()}
      onPress={() => ctx.view.navigation.openAgent(reference)}
      onLongPress={(event) => setMenu(menuAnchor(event))}
      ctx={ctx}
    >
      {(hovered) => (
        <>
          {worktree && badge && (badge.tone === "linked" || lane?.joinAbove || lane?.joinBelow) ? (
            <WorktreeBar info={worktree} spec={badge} lane={lane} p={p} />
          ) : null}
          {membership
            ? <TeamAgentMark view={membership} provider={agent.provider} p={p} />
            : <ProviderMark provider={agent.provider} p={p} />}
          <View style={{ flex: 1, minWidth: 0, gap: ROW.lineGap }}>
            <View style={{ flexDirection: "row", alignItems: "flex-start", gap: SPACE.xs }}>
              <Text numberOfLines={1} style={titleStyle(ctx, hovered || active)}>
                {title}
              </Text>
              <SessionMarks bucket={mostUrgent(agent.bucket, below)} background={agent.background} p={p} />
              {/* After the dot, so it lines up with the "···" of rows that have a meta line. */}
              {bare ? actions : null}
              <RowFoldToggle node={foldNode} open={open} ctx={ctx} />
            </View>
            {bare ? null : <RowDetails actions={actions}>
              {mergedLeader && membership ? (
                <TeamLeaderDetails team={membership.team} customName={presentation?.customName} checkout={checkout} p={p}
                  extra={belowLine ? <BelowLine summary={belowLine} p={p} /> : null} />
              ) : (
                <MetaLine items={meta} />
              )}
            </RowDetails>}
          </View>
        </>
      )}
    </Row>
    </>
  );
}

/**
 * Under a parent row, the one item that speaks for the rows below it (see `belowSummary`): on a
 * folded row what the fold hides, e.g. "↳ 2 nested · 1 running · feat/x"; on an open row only the
 * branches when its nested sessions span several. Drawn once, so nothing is counted twice.
 */
function BelowLine({ summary, p }: { summary: BelowSummary; p: Palette }) {
  const { t } = useTranslation(sidebarText);
  const parts = belowParts(summary);
  const branches = branchText(summary.branches);
  return (
    <View
      accessible
      accessibilityLabel={belowLabel(summary, (key, values) => t(key, values))}
      style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 1, minWidth: 0 }}
    >
      <View style={{ flexShrink: 0 }}>
        <Icon name="CornerDownRight" size={12} color={p.muted} />
      </View>
      {/* The count is the point of the line, so the branches give way long before it. */}
      <Text numberOfLines={1} style={{ flexShrink: 1, minWidth: 0, fontSize: 12, color: p.muted }}>
        {parts.map((part, i) => (
          <Text key={part.key}>
            {i > 0 ? " · " : ""}
            <Text style={{ color: part.running ? p.running : p.muted, fontVariant: ["tabular-nums"] }}>{t(part.key, { n: part.n })}</Text>
          </Text>
        ))}
      </Text>
      {branches.length ? (
        <Text numberOfLines={1} style={{ flexShrink: 100, minWidth: 0, maxWidth: 80, fontSize: 12, color: p.muted }}>
          {`${parts.length ? "· " : ""}${branches.join(" · ")}`}
        </Text>
      ) : null}
    </View>
  );
}

/** The workspace's recorded branch while the daemon's checkout details are unavailable. */
function BranchLabel({ branch, p }: { branch: string | null; p: Palette }) {
  const { t } = useTranslation(sidebarText);
  if (!branch) return null;
  return (
    <View
      accessible
      accessibilityLabel={t("worktreeMain", { branch })}
      style={{ flexDirection: "row", alignItems: "center", gap: 4 }}
    >
      <Icon name="GitBranch" size={12} color={p.muted} />
      <Text numberOfLines={1} style={{ flexShrink: 1, color: p.muted, fontSize: 12 }}>{branch}</Text>
    </View>
  );
}

function Glyph({ name, ctx }: { name: string; ctx: Ctx }) {
  return (
    <View style={{ width: 16, height: TITLE_LINE, alignItems: "center", justifyContent: "center" }}>
      <Icon name={name} size={14} color={ctx.p.muted} />
    </View>
  );
}

/** Git line counts shown in the session's actions menu. */
function diffNumbers(additions: number | null | undefined, deletions: number | null | undefined, p: Palette) {
  if (!additions && !deletions) return null;
  return (
    <Text numberOfLines={1} style={{ ...TYPE.meta, fontVariant: ["tabular-nums"] }}>
      {additions ? <Text style={{ color: p.success }}>+{additions}</Text> : null}
      {additions && deletions ? " " : null}
      {deletions ? <Text style={{ color: p.danger }}>-{deletions}</Text> : null}
    </Text>
  );
}

function RowDetails({ actions, children }: { actions: ReactNode; children: ReactNode }) {
  if (!actions) return <>{children}</>;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.xs }}>
      <View style={{ flex: 1, minWidth: 0 }}>{children}</View>
      {actions}
    </View>
  );
}

/** A row's single meta line under its title. Pass only items that will draw something, in order of
 * importance: the first keeps its width longest, except that the count of rows below gives way last
 * (it is short, and cut off it says nothing). Nothing to show draws nothing. */
function MetaLine({ items }: { items: readonly ReactNode[] }) {
  const shown = items.filter(item => item !== null && item !== undefined && item !== false);
  if (!shown.length) return null;
  const isBelow = (item: ReactNode) => (item as { type?: unknown }).type === BelowLine;
  const besideBelow = shown.some(isBelow);
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm, minWidth: 0, overflow: "hidden" }}>
      {shown.map((item, i) => (
        <View key={i} style={{ flexDirection: "row", alignItems: "center", minWidth: besideBelow && !isBelow(item) ? BESIDE_BELOW.minWidth : 0, flexShrink: isBelow(item) ? BESIDE_BELOW.belowShrink : i + 1, overflow: "hidden" }}>{item}</View>
      ))}
    </View>
  );
}

/** Project header: a chevron where Paseo draws the project tile, then the project's colored tile
 *  and the muted name. The project's connector line starts under the chevron. */
function ProjectRow({
  reference,
  open,
  hiddenSessions,
  hasPendingPermission,
  subagentsRunning,
  creation,
  ctx,
}: {
  reference: ProjectRef;
  open: boolean;
  hiddenSessions: number;
  hasPendingPermission: boolean;
  /** A folded project hides an agent whose subagents are running. */
  subagentsRunning: boolean;
  creation?: TeamCreationStatus;
  ctx: Ctx;
}) {
  const { t } = useTranslation(sidebarText);
  const { t: tt } = useTranslation(teamText);
  const project = useProject(reference, (pr) => ({ name: pr.displayName, root: pr.rootPath }));
  const folder = ctx.folderLabel(reference.key);
  const alias = ctx.projectAlias(reference.key);
  const actualFolder = project?.root.split(/[\\/]/).filter(Boolean).pop() ?? project?.root;
  const displayName = alias ?? folder ?? project?.name;
  const rename = useProjectRename(alias ?? null, (name) => ctx.saveProjectAlias(reference.key, name));
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsAnchor, setSettingsAnchor] = useState<PopupAnchor | null>(null);
  const showSettings = (anchor: PopupAnchor) => { setSettingsAnchor(anchor); setSettingsOpen(true); };
  useEffect(() => {
    if (ctx.projectSettingsReturn !== reference.key) return;
    setSettingsOpen(true);
    ctx.consumeProjectSettingsReturn();
  }, [ctx.projectSettingsReturn, reference.key, ctx.consumeProjectSettingsReturn]);
  const host = ctx.hostLabel(reference.hostId);
  // Menus and dialogs name the host too, so the right one of two same-named projects is meant.
  const name = displayName && host ? `${displayName} · ${host}` : displayName;
  const [hovered, setHovered] = useState(false);
  const hide = useHideProject(reference);
  const { index, last } = ctx.projectIndex.get(reference.key) ?? { index: 0, last: 0 };
  const dragTarget = useContext(DragTargetContext);
  const dragSource = useDragSource(dragTarget, ctx);
  // Folded, the header stands in for its rows: it shows the most urgent state among them.
  const workspaceUrgency = useUrgentInProject(reference, !open, ctx);
  const urgent = hasPendingPermission ? "needs_input" : mostUrgent(workspaceUrgency, subagentsRunning ? "running" : null);
  // Folded over the workspace that is open right now: the header is the only place left to show it.
  const activeKey = ctx.view.active.workspace?.key ?? null;
  const holdsActive = useSessionFacts((facts) => !open && activeKey !== null && facts.workspaces.get(activeKey)?.project === reference.key);
  const { p } = ctx;
  const createTeam = ctx.createTeam(reference.hostId, reference.id);
  if (!name) return null;
  return (
    <>
    <HideProjectModal name={name} state={hide} p={p} />
    <RenameModal state={rename} fallback={{ kind: "project", name: folder ?? project?.name ?? actualFolder ?? "" }} p={p} />
    <ProjectMenu
      anchor={settingsAnchor}
      open={settingsOpen}
      name={name}
      onClose={() => setSettingsOpen(false)}
      onRename={rename.begin}
      group={ctx.projectGroupOf(reference.key)}
      onReorder={ctx.compact ? ctx.startReorder : undefined}
      onProjectGroup={() => ctx.pickProjectGroup(reference.key)}
      onHide={hide.begin}
      p={p}
    />
    {/* Hover is tracked on the whole header so moving onto its buttons keeps them shown. */}
    <View
      {...dragSource}
      style={{ marginBottom: PROJECT.gapBelow }}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open, selected: holdsActive }}
        accessibilityLabel={[name, hiddenSessions > 0 ? t("collapsedBelow", { n: hiddenSessions }) : "", creation ? tt(creation.label) : ""].filter(Boolean).join(" · ")}
        onPress={ctx.guard(() => (ctx.reordering ? undefined : ctx.toggle(reference.key)))}
        // Desktop reorders by dragging, so a long press does nothing there. Compact layouts have no
        // hover or drag: a long press opens a menu with reordering and hiding the project.
        onLongPress={ctx.compact && !ctx.reordering && project?.root ? event => showSettings(menuAnchor(event)) : undefined}
        style={({ pressed }) => ({
          minHeight: ROW.minHeight,
          paddingVertical: ROW.paddingVertical,
          paddingLeft: 8,
          paddingRight: ctx.reordering ? 64 : !open && urgent !== "done" ? 88 : 64,
          borderRadius: 8,
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          backgroundColor: pressed ? p.pressed : hovered ? p.hover : "transparent",
        })}
      >
        <View style={{ width: 16, height: 16, alignItems: "center", justifyContent: "center" }}>
          <Icon
            name={ctx.reordering ? "GripVertical" : open ? "ChevronDown" : "ChevronRight"}
            size={14}
            color={hovered ? p.foreground : p.muted}
          />
        </View>
        {/* Not selectable, so dragging the header never selects its name. */}
        <View style={{ flexShrink: 1, minWidth: 0, gap: 2 }}>
          <Text numberOfLines={1} selectable={false}
            style={{ color: holdsActive || folder || alias ? p.foreground : p.muted, fontSize: 14, lineHeight: 18, fontWeight: holdsActive ? "600" : "400" }}>
            {displayName}
          </Text>
          {alias && actualFolder && alias !== actualFolder ? <Text numberOfLines={1} selectable={false}
            style={{ color: p.muted, fontSize: 11, lineHeight: 14 }}>{actualFolder}</Text> : null}
          {creation ? <ProjectTeamCreationLabel status={creation} p={p} /> : null}
        </View>
        {hiddenSessions > 0 ? (
          <Text selectable={false} style={{ color: p.muted, fontSize: 12, fontVariant: ["tabular-nums"] }}>
            {hiddenSessions}
          </Text>
        ) : null}
      </Pressable>
      {ctx.reordering ? (
        <View style={{ position: "absolute", right: 6, top: 6, flexDirection: "row", gap: 2 }}>
          <MoveButton up disabled={index === 0} onPress={() => ctx.moveProject(reference.key, -1)} p={p} />
          <MoveButton up={false} disabled={index >= last} onPress={() => ctx.moveProject(reference.key, 1)} p={p} />
        </View>
      ) : (
      <View style={{ position: "absolute", right: 12, top: ROW.paddingVertical, flexDirection: "row", alignItems: "center", gap: 2 }}>
        <ProjectAddButton name={name} p={p} compact={ctx.compact} guard={ctx.guard}
          onChat={() => ctx.view.navigation.openProject(reference)}
          onTeam={createTeam} />
        {!hide.confirming && !rename.editing && project?.root ? (
          <RowMenuButton onPress={ctx.guard(showSettings)} p={p} />
        ) : null}
        {!open && urgent !== "done" ? <StatusMark bucket={urgent} p={p} /> : null}
      </View>
      )}
    </View>
    </>
  );
}

/**
 * Props for the row or header an item is dragged by. A press on it only records the item: the drag
 * itself is caught by the list (see `useListDrag`), because react-native-web asks only the pressed
 * element's common ancestors with the element under the pointer, and after a quick move that is no
 * longer the row.
 */
function useDragSource(target: DragTarget | null, ctx: Ctx) {
  const latest = useRef(ctx);
  latest.current = ctx;
  return useMemo(
    () =>
      target
        ? {
            onStartShouldSetResponderCapture: () => {
              latest.current.pressed(target);
              return false;
            },
            ref: (node: View | null) => latest.current.register(target, "head", node),
          }
        : {},
    [target],
  );
}
