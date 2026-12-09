// Pure tree building: no React, no Paseo runtime. Keys are entity ref keys.
//
// Depth means parentage and nothing else: an agent sits directly under the agent that started
// it, wherever it runs inside the same project; a parent in another project makes it a root of its own. Where it runs (a worktree workspace) is an attribute of its row, not a
// level of the tree. Top-level rows represent root sessions (or empty workspaces). Independent roots sharing a
// workspace are siblings, never children of an artificial workspace/session row.

export interface TreeInput {
  /** Workspace keys in display order. */
  readonly workspaces: readonly string[];
  /** Agent keys in display order. */
  readonly agents: readonly string[];
  readonly workspaceProject: ReadonlyMap<string, string>;
  /** The agent that created the workspace, when Paseo recorded one. */
  readonly workspaceParentAgent: ReadonlyMap<string, string | null>;
  readonly agentWorkspace: ReadonlyMap<string, string>;
  readonly agentParent: ReadonlyMap<string, string | null>;
}

export type TreeNode =
  | {
      readonly kind: "workspace";
      readonly key: string;
      /** Set for the representative root; additional independent roots have their own rows. */
      readonly agentKey: string | null;
      /** Other independent roots share this workspace; row actions must target only its agent. */
      readonly sharedWorkspace?: boolean;
      readonly children: readonly TreeNode[];
    }
  | {
      readonly kind: "agent";
      readonly key: string;
      /**
       * True for the first agent (by display order) in its workspace. A workspace's diff is one
       * number for the whole worktree, so only this agent's row carries it.
       */
      readonly ownsWorkspace: boolean;
      readonly children: readonly TreeNode[];
    };

export interface ProjectTree {
  readonly projectKey: string;
  readonly roots: readonly TreeNode[];
}

export function buildTree(input: TreeInput): ProjectTree[] {
  const { workspaces, agents, agentWorkspace, agentParent, workspaceParentAgent } = input;
  const known = new Set(agents.filter((a) => agentWorkspace.has(a)));
  const projectOfWorkspace = (workspace: string | undefined) =>
    workspace ? (input.workspaceProject.get(workspace) ?? null) : null;
  const projectOfAgent = (agent: string) => projectOfWorkspace(agentWorkspace.get(agent));
  const sameProject = (a: string, b: string) => {
    const pa = projectOfAgent(a);
    return pa !== null && pa === projectOfAgent(b);
  };

  // Parent links that point at a known agent, with cycles cut.
  const parentOf = new Map<string, string>();
  for (const agent of known) {
    const parent = agentParent.get(agent) ?? null;
    // Parentage only counts inside one project: an agent started from another project's session
    // is a root of its own project, so every project shows its own sessions.
    if (parent && known.has(parent) && parent !== agent && sameProject(agent, parent)) parentOf.set(agent, parent);
  }
  for (const agent of known) {
    const seen = new Set<string>([agent]);
    let current = parentOf.get(agent);
    while (current) {
      if (seen.has(current)) {
        parentOf.delete(agent);
        break;
      }
      seen.add(current);
      current = parentOf.get(current);
    }
  }

  const childAgents = new Map<string, string[]>();
  const rootAgentsOf = new Map<string, string[]>();
  const agentCount = new Map<string, number>();
  for (const agent of agents) {
    if (!known.has(agent)) continue;
    const workspace = agentWorkspace.get(agent)!;
    agentCount.set(workspace, (agentCount.get(workspace) ?? 0) + 1);
    const parent = parentOf.get(agent);
    if (parent) push(childAgents, parent, agent);
    else push(rootAgentsOf, workspace, agent);
  }

  // A workspace with no agent of its own yet still belongs under the agent that created it.
  const emptyCreated = new Map<string, string[]>();
  const placedUnderAgent = new Set<string>();
  for (const workspace of workspaces) {
    if (agentCount.has(workspace)) continue;
    const creator = workspaceParentAgent.get(workspace) ?? null;
    if (creator && known.has(creator) && projectOfWorkspace(workspace) === projectOfAgent(creator)) {
      push(emptyCreated, creator, workspace);
      placedUnderAgent.add(workspace);
    }
  }

  const firstInWorkspace = new Map<string, string>();
  for (const agent of agents) {
    const workspace = agentWorkspace.get(agent);
    if (workspace && known.has(agent) && !firstInWorkspace.has(workspace)) {
      firstInWorkspace.set(workspace, agent);
    }
  }
  const agentNode = (agent: string): TreeNode => ({
    kind: "agent",
    key: agent,
    ownsWorkspace: firstInWorkspace.get(agentWorkspace.get(agent)!) === agent,
    children: childrenOfAgent(agent),
  });

  // Siblings that share a workspace sit together, in order of that workspace's first sibling.
  function groupByWorkspace(siblings: readonly string[]): string[] {
    const groups = new Map<string, string[]>();
    for (const agent of siblings) push(groups, agentWorkspace.get(agent)!, agent);
    return [...groups.values()].flat();
  }

  const visiting = new Set<string>();
  function childrenOfAgent(agent: string): TreeNode[] {
    if (visiting.has(agent)) return [];
    visiting.add(agent);
    const nodes: TreeNode[] = [
      ...groupByWorkspace(childAgents.get(agent) ?? []).map(agentNode),
      ...(emptyCreated.get(agent) ?? []).map(workspaceNode),
    ];
    visiting.delete(agent);
    return nodes;
  }

  function workspaceNode(workspace: string): TreeNode {
    const roots = rootAgentsOf.get(workspace) ?? [];
    if (roots.length) {
      return {
        kind: "workspace",
        key: workspace,
        agentKey: roots[0],
        ...(roots.length > 1 ? { sharedWorkspace: true } : {}),
        children: childrenOfAgent(roots[0]),
      };
    }
    return { kind: "workspace", key: workspace, agentKey: null, children: [] };
  }

  // The oldest root keeps the historic workspace row key so existing order/group/collapse
  // preferences survive when a planner or another independent session is started.
  function workspaceRoots(workspace: string): TreeNode[] {
    return [workspaceNode(workspace), ...(rootAgentsOf.get(workspace) ?? []).slice(1).map(agentNode)];
  }

  // Top level: workspaces holding a root agent, or holding nothing and claimed by no agent.
  // A workspace whose agents all have parents elsewhere appears only through those agents.
  const byProject = new Map<string, string[]>();
  for (const workspace of workspaces) {
    if (placedUnderAgent.has(workspace)) continue;
    const hasAgents = agentCount.has(workspace);
    if (hasAgents && !rootAgentsOf.has(workspace)) continue;
    const project = input.workspaceProject.get(workspace);
    if (project) push(byProject, project, workspace);
  }
  return [...byProject].map(([projectKey, roots]) => ({
    projectKey,
    roots: roots.flatMap(workspaceRoots),
  }));
}

function push(map: Map<string, string[]>, key: string, value: string) {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

/**
 * Workspaces left with no agent once `node`'s row is archived: Paseo archives the row's agent
 * with everything under it, but the workspaces those agents ran in stay behind, empty. A
 * workspace counts when every agent in it (per `agentWorkspace`) is in the subtree; empty
 * workspaces placed under the subtree's agents count too. A workspace row's own workspace is
 * left out, since archiving that row already archives it.
 */
export function workspacesEmptiedBy(
  node: TreeNode,
  agentWorkspace: ReadonlyMap<string, string>,
): string[] {
  const agents = new Set<string>();
  const candidates = new Set<string>();
  const walk = (n: TreeNode, top: boolean) => {
    if (n.kind === "agent") {
      agents.add(n.key);
      const workspace = agentWorkspace.get(n.key);
      if (workspace) candidates.add(workspace);
    } else {
      if (!top) candidates.add(n.key);
      if (n.agentKey) agents.add(n.agentKey);
    }
    for (const child of n.children) walk(child, false);
  };
  walk(node, true);
  if (node.kind === "workspace") candidates.delete(node.key);
  const occupied = new Set<string>();
  for (const [agent, workspace] of agentWorkspace) {
    if (!agents.has(agent)) occupied.add(workspace);
  }
  return [...candidates].filter((w) => !occupied.has(w));
}

/** How a row's worktree color bar meets its neighbours on screen; see `checkoutLanes`. */
export interface Lane {
  /** The bar runs on into the row above: same checkout there. */
  readonly joinAbove: boolean;
  /** The bar runs on into the row below: same checkout there. */
  readonly joinBelow: boolean;
  /**
   * First row of a run of two or more: the run's branch goes on a header line drawn above it, and
   * no row in the run repeats it. A lone row (no join either way) keeps its own badge.
   */
  readonly runStart: boolean;
}

/**
 * Walks a project's rows in the order they are drawn (children under their parent, nothing under a
 * collapsed row) and tells each row how its checkout relates to the rows drawn right above and below
 * it. Consecutive rows in one checkout form a run: one bar from top to bottom under a header line
 * naming the branch. Runs only follow what is on screen, so a row after a parent's last child
 * continues that child.
 */
export function checkoutLanes(
  roots: readonly TreeNode[],
  collapsed: ReadonlySet<string>,
  checkout: (key: string) => string | null,
): Map<string, Lane> {
  const order: string[] = [];
  const walk = (nodes: readonly TreeNode[]) => {
    for (const node of nodes) {
      order.push(node.key);
      if (!collapsed.has(node.key)) walk(node.children);
    }
  };
  walk(roots);
  const lanes = new Map<string, Lane>();
  const keys = order.map(checkout);
  order.forEach((key, i) => {
    const own = keys[i];
    const above = i > 0 ? keys[i - 1] : null;
    const below = i < order.length - 1 ? keys[i + 1] : null;
    const joinAbove = own !== null && own === above;
    const joinBelow = own !== null && own === below;
    lanes.set(key, { joinAbove, joinBelow, runStart: joinBelow && !joinAbove });
  });
  return lanes;
}

/** One branch among a row's nested sessions, and how many of them work on it. */
export interface BranchCount {
  readonly key: string;
  readonly count: number;
}

/**
 * For each row, the branches its nested sessions (children, grandchildren, collapsed or not) work
 * on, most used first (ties keep the order they are drawn in). A row gets an entry only when some
 * nested session is on a branch other than the row's own, so a parent and children all in one
 * checkout say nothing: the color bar already shows that. Sessions with no known branch are left out.
 */
export function branchesBelow(
  roots: readonly TreeNode[],
  branchOf: (key: string) => string | null,
): Map<string, BranchCount[]> {
  const result = new Map<string, BranchCount[]>();
  // Returns the subtree's branches in drawn order, each with its count (the node itself included).
  const walk = (node: TreeNode): Map<string, number> => {
    const below = new Map<string, number>();
    for (const child of node.children) {
      for (const [key, n] of walk(child)) below.set(key, (below.get(key) ?? 0) + n);
    }
    const own = branchOf(node.key);
    if ([...below.keys()].some((key) => key !== own)) {
      const order = [...below.keys()];
      result.set(
        node.key,
        [...below]
          .map(([key, count]) => ({ key, count }))
          .sort((a, b) => b.count - a.count || order.indexOf(a.key) - order.indexOf(b.key)),
      );
    }
    const all = new Map<string, number>();
    if (own !== null) all.set(own, 1);
    for (const [key, n] of below) all.set(key, (all.get(key) ?? 0) + n);
    return all;
  };
  for (const root of roots) walk(root);
  return result;
}
