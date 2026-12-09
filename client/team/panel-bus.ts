export interface TeamPanelTarget {
  hostId: string;
  workspaceId: string;
  agentId: string;
  fallback?: { projectId: string; workspaceId?: string; teamId: string };
}

type Listener = (target: TeamPanelTarget) => void;
const listeners = new Set<Listener>();

/** The registered client contribution opens the panel after verifying the exact host and session. */
export function openTeamPanel(hostId: string, workspaceId: string, agentId: string, fallback?: TeamPanelTarget["fallback"]): void {
  for (const listener of [...listeners]) listener({ hostId, workspaceId, agentId, ...(fallback ? { fallback } : {}) });
}

export function onOpenTeamPanel(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
