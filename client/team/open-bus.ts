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

type DirectoryListener = (params?: Record<string, string>) => void;
const directoryListeners = new Set<DirectoryListener>();

/** Back to the team list from a team's own screen (screens get no openScreen of their own). */
export function openTeamDirectory(params?: Record<string, string>): void {
  for (const listener of [...directoryListeners]) listener(params);
}

export function onOpenTeamDirectory(listener: DirectoryListener): () => void {
  directoryListeners.add(listener);
  return () => { directoryListeners.delete(listener); };
}
