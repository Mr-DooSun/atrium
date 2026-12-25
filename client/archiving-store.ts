// Rows the user just confirmed to archive. The host re-checks and archives for seconds (a team
// goes session by session, leaf-first), so the sidebar hides these rows at once and brings them back only if the
// archive fails. Once the host reports them archived they leave the lists on their own; the
// entries expire after that as a fallback, so nothing stays hidden that was not archived.
import { useSyncExternalStore } from "react";

/** How long a successful archive keeps its rows hidden while the host's lists catch up. */
export const ARCHIVED_HIDE_MS = 30_000;
/** For an ordinary archive: short, so a session restored right after it is not kept hidden. */
export const ORDINARY_HIDE_MS = 5_000;

const key = (hostId: string, id: string) => hostId + "\u0000" + id;
let hidden: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();

function set(next: ReadonlySet<string>) {
  hidden = next;
  for (const listener of listeners) listener();
}

/** Hides the team, agents and workspaces until `settle` is called; returns that. */
export function hideArchiving(hostId: string, ids: readonly string[], hideMs = ARCHIVED_HIDE_MS): (archived: boolean) => void {
  const keys = ids.map(id => key(hostId, id));
  set(new Set([...hidden, ...keys]));
  const release = () => set(new Set([...hidden].filter(k => !keys.includes(k))));
  let settled = false;
  return (archived) => {
    if (settled) return;
    settled = true;
    if (archived) setTimeout(release, hideMs);
    else release();
  };
}

export function isArchiving(set: ReadonlySet<string>, hostId: string, id: string): boolean {
  return set.has(key(hostId, id));
}

const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const read = () => hidden;
export function useArchiving(): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, read, read);
}
