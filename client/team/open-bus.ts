export interface TeamScreenTarget {
  hostId: string;
  projectId: string;
  workspaceId?: string | null;
  teamId?: string;
  view?: "configuration";
  originAgentId?: string;
  clone?: boolean;
}

type Listener = (target: TeamScreenTarget) => void;
const listeners = new Set<Listener>();

/** A sidebar view only has entity navigation, not openScreen. The plugin entry handles the
 * screen navigation when the user requests it from an Atrium project or workspace menu. */
export function openTeamScreen(hostId: string, projectId: string, workspaceId?: string | null, teamId?: string, view?: "configuration", originAgentId?: string, clone?: boolean): void {
  for (const listener of [...listeners]) listener({ hostId, projectId, workspaceId, teamId, ...(view ? { view } : {}), ...(originAgentId ? { originAgentId } : {}), ...(clone ? { clone } : {}) });
}

export function onOpenTeamScreen(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

const directoryListeners = new Set<() => void>();

/** Back to the team list from a team's own screen (screens get no openScreen of their own). */
export function openTeamDirectory(): void {
  for (const listener of [...directoryListeners]) listener();
}

export function onOpenTeamDirectory(listener: () => void): () => void {
  directoryListeners.add(listener);
  return () => { directoryListeners.delete(listener); };
}
