interface FamilyAgent {
  id: string;
  labels?: Readonly<Record<string, string>>;
  parentAgentId?: string | null;
}

/** Legacy local links omit the server label. Explicit labels must identify this daemon. */
export function hasLocalParentHost(agent: FamilyAgent, hostId: string | undefined): boolean {
  const parentHost = agent.labels?.["paseo.parent-server-id"]?.trim();
  return !parentHost || parentHost === hostId;
}

/**
 * Resolve actual descendants leaf first, including each root once. Paseo 0.20.2 can
 * cascade on the parent agent ID alone. Excluding foreign links from the family is
 * therefore insufficient: callers must refuse mutation when collision is true.
 */
export function agentFamily<T extends FamilyAgent>(rootIds: readonly string[], agents: readonly T[], hostId: string | undefined) {
  const byId = new Map(agents.map((agent) => [agent.id, agent]));
  const unsafeParents = new Set<string>();
  const children = new Map<string, T[]>();
  for (const agent of agents) {
    const parent = (agent.labels?.["paseo.parent-agent-id"] ?? agent.parentAgentId)?.trim();
    if (parent && !hasLocalParentHost(agent, hostId)) {
      unsafeParents.add(parent);
      continue;
    }
    if (!parent || parent === agent.id) continue;
    const siblings = children.get(parent) ?? [];
    siblings.push(agent);
    children.set(parent, siblings);
  }
  const seen = new Set<string>();
  const ordered: T[] = [];
  // Iterative traversal avoids a stack overflow in a very deep delegation tree.
  const pending: { agent: T; expanded: boolean }[] = [];
  for (const id of rootIds) {
    const agent = byId.get(id);
    if (agent) pending.push({ agent, expanded: false });
  }
  while (pending.length) {
    const { agent, expanded } = pending.pop()!;
    if (expanded) {
      ordered.push(agent);
      continue;
    }
    if (seen.has(agent.id)) continue;
    seen.add(agent.id);
    pending.push({ agent, expanded: true });
    for (const child of children.get(agent.id) ?? []) pending.push({ agent: child, expanded: false });
  }
  return { members: ordered, collision: ordered.some(agent => unsafeParents.has(agent.id)) };
}
