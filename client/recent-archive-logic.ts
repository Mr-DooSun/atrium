// Pure decisions for the "Recently archived" section: which archived sessions it lists and how
// their age reads. Kept free of React so tests can load it.

/** What the section needs from an agent the host lists, archived or not. */
import { hasTeamOwnershipHint } from "../shared/team/archive-rpc";

export interface ArchivedCandidate {
  readonly hostId: string;
  readonly id: string;
  readonly title: string | null;
  readonly archivedAt: string | null | undefined;
  readonly labels?: Readonly<Record<string, string>>;
  readonly metadata?: unknown;
  readonly background?: boolean;
  readonly internal?: boolean;
}

export interface RecentArchived {
  readonly hostId: string;
  readonly id: string;
  readonly title: string | null;
  readonly archivedAt: string;
}

/** The label Paseo puts on a sub-agent, naming the agent that started it. */
export const PARENT_LABEL = "paseo.parent-agent-id";
export const RECENT_LIMIT = 3;
export const RECENT_WINDOW_MS = 24 * 60 * 60 * 1000;
/** Archived this recently, a row stands out: most likely a tab closed by mistake a moment ago. */
export const JUST_NOW_MS = 60 * 1000;

const key = (hostId: string, id: string) => `${hostId}\u0000${id}`;

/**
 * The newest archived sessions, at most `limit`, archived within `windowMs` of `now`. A sub-agent
 * archived along with its parent is left out: the parent's row stands for the family.
 */
export function recentArchived(
  candidates: readonly ArchivedCandidate[],
  now: number,
  { limit = RECENT_LIMIT, windowMs = RECENT_WINDOW_MS }: { limit?: number; windowMs?: number } = {},
): RecentArchived[] {
  const archived = candidates.filter((c) => {
    // Team lifecycle archives are deliberate, not accidental tab closures. Reopening a team
    // session outside its approved lifecycle would leave its team record out of sync.
    if (!c.archivedAt || c.background || c.internal || hasTeamOwnershipHint(c)) return false;
    const at = Date.parse(c.archivedAt);
    return Number.isFinite(at) && now - at <= windowMs && at - now <= JUST_NOW_MS;
  });
  const ids = new Set(archived.map((c) => key(c.hostId, c.id)));
  return archived
    .filter((c) => {
      const parent = c.labels?.[PARENT_LABEL];
      return !parent || !ids.has(key(c.hostId, parent));
    })
    .sort((a, b) => Date.parse(b.archivedAt!) - Date.parse(a.archivedAt!))
    .slice(0, limit)
    .map((c) => ({ hostId: c.hostId, id: c.id, title: c.title, archivedAt: c.archivedAt! }));
}

export type ArchivedAge = { key: "archivedJustNow" } | { key: "archivedMinutesAgo" | "archivedHoursAgo"; n: number };

/** How long ago a session was archived, as a string key and its count. */
export function archivedAge(archivedAt: string, now: number): ArchivedAge {
  const ms = Math.max(0, now - Date.parse(archivedAt));
  if (!Number.isFinite(ms) || ms < JUST_NOW_MS) return { key: "archivedJustNow" };
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 60) return { key: "archivedMinutesAgo", n: minutes };
  return { key: "archivedHoursAgo", n: Math.floor(minutes / 60) };
}

/** Whether a row is fresh enough to stand out. */
export function isJustArchived(archivedAt: string, now: number): boolean {
  const ms = now - Date.parse(archivedAt);
  return Number.isFinite(ms) && ms < JUST_NOW_MS;
}
