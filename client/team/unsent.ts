// What the user typed into "create team" and has not sent, kept outside the screen so leaving it
// loses nothing. One entry per piece of writing, not per place: while one is being sent the user
// may start another in the same place, and neither may replace the other.
// The web and the desktop app also write entries to localStorage. A phone has none; there
// `UnsentTeamsOnDevice` (unsent-device.tsx) moves them to and from the device's plugin settings.
import type { AiSelection } from "../../shared/team/model";
import { newGroupId } from "../../shared/session-groups";
import type { GoalImageDraft } from "./form";

const STORAGE_KEY = "atrium.team.unsent.v1";
export const MAX_UNSENT = 20;
export const UNSENT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

/** What the user changed in the form; anything untouched is empty or null. */
export interface UnsentContent {
  goal: string;
  name: string;
  /** Null while the planner is the one the form starts with. */
  plannerAi: AiSelection | null;
  /** Null until switched here. Alone it is no reason to keep an entry: the device remembers it. */
  askFirst: boolean | null;
  /** In memory only: too large for device storage. */
  images: readonly GoalImageDraft[];
  /** The source conversation as edited here. In memory only: it is not ours to write to disk. */
  origin: { text: string; include: boolean } | null;
}
export interface UnsentTeam extends UnsentContent {
  id: string;
  key: string;
  at: number;
  /** Set once a create was sent: the ID it reserved, and the question setting it carried. The
   * draft may exist although no answer came, so a retry must use the same ID. */
  sent: { draftId: string; askFirst: boolean } | null;
  /** Its create is on the way (this app only). */
  sending: boolean;
  /** Its create failed after its screen was gone, so nobody has seen that yet (this app only). */
  failed: boolean;
  /** It had images that this app no longer holds. */
  imagesLost: boolean;
}

interface MaybeStorage { getItem(key: string): string | null; setItem(key: string, value: string): void }
function storage(): MaybeStorage | null {
  try {
    const found = (globalThis as { localStorage?: MaybeStorage }).localStorage;
    return found && typeof found.getItem === "function" ? found : null;
  } catch { return null; }
}

/** Where a screen was opened for. Not the press that opened it: that differs every time. */
export const unsentKey = (scope: { hostId: string; projectId: string; workspaceId: string | null; originAgentId?: string }): string =>
  JSON.stringify([scope.hostId, scope.projectId, scope.workspaceId, scope.originAgentId ?? null]);

const hasText = (content: Pick<UnsentContent, "goal" | "name" | "plannerAi">) => !!content.goal.trim() || !!content.name.trim() || content.plannerAi !== null;
export const isBlankUnsent = (content: UnsentContent): boolean => !hasText(content) && !content.images.length && content.origin === null;
export const sameUnsent = (a: UnsentContent, b: UnsentContent): boolean => a.goal === b.goal && a.name === b.name && a.askFirst === b.askFirst &&
  a.images === b.images && JSON.stringify([a.plannerAi, a.origin]) === JSON.stringify([b.plannerAi, b.origin]);

/** What may be written to the device. */
const saved = ({ id, key, at, goal, name, plannerAi, askFirst, sent, images, imagesLost }: UnsentTeam) =>
  ({ id, key, at, goal, name, plannerAi, askFirst, sent, hadImages: images.length > 0 || imagesLost });

const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const textOrNull = (value: unknown) => value === null || typeof value === "string";
const isAi = (value: unknown): value is AiSelection => record(value) && typeof value.providerId === "string" &&
  textOrNull(value.modelId) && textOrNull(value.thinkingOptionId) && textOrNull(value.modeId);

/** Entries as written by any version; whatever cannot be read is left out. */
export function parseUnsent(value: unknown, now: number): UnsentTeam[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item): UnsentTeam[] => {
    if (!record(item) || typeof item.id !== "string" || typeof item.key !== "string" || typeof item.at !== "number" ||
      typeof item.goal !== "string" || typeof item.name !== "string" || now - item.at > UNSENT_MAX_AGE_MS) return [];
    const sent = record(item.sent) && typeof item.sent.draftId === "string" ? { draftId: item.sent.draftId, askFirst: item.sent.askFirst !== false } : null;
    const entry = { id: item.id, key: item.key, at: item.at, goal: item.goal, name: item.name, plannerAi: isAi(item.plannerAi) ? item.plannerAi : null,
      askFirst: typeof item.askFirst === "boolean" ? item.askFirst : null, images: [], origin: null, sent, sending: false, failed: false, imagesLost: item.hadImages === true };
    return hasText(entry) ? [entry] : [];
  });
}

const newestLast = (a: UnsentTeam, b: UnsentTeam) => a.at - b.at;

export function createUnsentTeams(now: () => number = Date.now) {
  const entries = new Map<string, UnsentTeam>();
  /** Entries known to be in localStorage: one missing there later was removed by another window. */
  const stored = new Set<string>();
  /** Taken out here; a device copy read later must not bring them back. */
  const removed = new Set<string>();
  const failedStarts = new Set<string>();
  const listeners = new Set<() => void>();
  let clock = 0;
  let version = 0;
  let savedVersion = 0;
  let deviceRead = false;
  const tick = () => (clock = Math.max(clock + 1, now()));

  /** Null where there is no storage or it cannot be read now; [] for text nobody can read. */
  function readStorage(): UnsentTeam[] | null {
    try {
      const target = storage();
      if (!target) return null;
      const text = target.getItem(STORAGE_KEY);
      try { return parseUnsent(JSON.parse(text ?? "[]"), now()); } catch { return []; }
    } catch { return null; }
  }
  /** Windows share the storage: start from what it holds now and change only this entry. */
  function write(id: string) {
    version++;
    const entry = entries.get(id);
    const others = readStorage();
    if (others) {
      const next = others.filter(item => item.id !== id);
      if (entry && hasText(entry)) next.push(entry);
      const kept = next.sort(newestLast).slice(-MAX_UNSENT);
      try {
        storage()!.setItem(STORAGE_KEY, JSON.stringify(kept.map(saved)));
        if (kept.some(item => item.id === id)) stored.add(id); else stored.delete(id);
      } catch { /* full or blocked: memory still holds it */ }
    }
    for (const listener of [...listeners]) listener();
  }
  function put(entry: UnsentTeam) {
    entries.set(entry.id, entry);
    const extra = [...entries.values()].filter(item => !item.sending).sort(newestLast).slice(0, -MAX_UNSENT);
    for (const item of extra) entries.delete(item.id);
    write(entry.id);
  }
  function remove(id: string | null) {
    if (id === null || !entries.has(id)) return;
    entries.delete(id);
    removed.add(id);
    write(id);
  }
  /** Takes in what other windows wrote or removed. */
  function sync() {
    const outside = readStorage();
    if (!outside) return;
    const ids = new Set(outside.map(item => item.id));
    for (const id of [...stored]) if (!ids.has(id)) { stored.delete(id); if (!entries.get(id)?.sending) entries.delete(id); }
    for (const item of outside) {
      const own = entries.get(item.id);
      if (removed.has(item.id) || own && own.at >= item.at) continue;
      stored.add(item.id);
      entries.set(item.id, own ? { ...item, images: own.images, origin: own.origin, imagesLost: item.imagesLost && !own.images.length } : item);
    }
  }

  return {
    /** The newest writing to continue in this place. One being sent is not offered again. */
    find(key: string): UnsentTeam | null {
      sync();
      return [...entries.values()].filter(item => item.key === key && !item.sending).sort(newestLast).at(-1) ?? null;
    },
    /** Keeps an edit and returns the entry that holds it. An entry that was sent, cleared or is
     * being sent by another screen is left alone; the edit then starts one of its own. */
    keep(id: string | null, key: string, content: UnsentContent): string {
      const own = id === null ? undefined : entries.get(id);
      const base = own && !own.sending ? own : null;
      const entry: UnsentTeam = { ...content, id: base?.id ?? newGroupId(), key, at: tick(), sent: base?.sent ?? null, sending: false, failed: false,
        imagesLost: !!base?.imagesLost && !content.images.length };
      put(entry);
      return entry.id;
    },
    remove,
    /** A create leaves with this content. */
    send(id: string | null, key: string, content: UnsentContent, sent: NonNullable<UnsentTeam["sent"]>): string {
      const own = id === null ? undefined : entries.get(id);
      const entry: UnsentTeam = { ...content, id: own && !own.sending ? own.id : newGroupId(), key, at: tick(), sent, sending: true, failed: false, imagesLost: false };
      put(entry);
      return entry.id;
    },
    /** The create did not succeed: the writing can be continued again. `unseen`: its screen is gone. */
    unsend(id: string, unseen: boolean) {
      const own = entries.get(id);
      if (own) put({ ...own, sending: false, failed: unseen });
    },
    /** The reserved ID became another draft: the writing goes on under a new one. */
    forgetSent(entry: UnsentTeam): UnsentTeam {
      const next = { ...entry, sent: null, failed: false };
      put(next);
      return next;
    },
    /** A planner start that failed, until its draft is started again. */
    startFailed(teamId: string, failed: boolean) { if (failed) failedStarts.add(teamId); else failedStarts.delete(teamId); },
    didStartFail: (teamId: string): boolean => failedStarts.has(teamId),

    /** False only where entries are in the device's settings and those were not read yet. */
    ready: (): boolean => deviceRead || storage() !== null,
    onDevice: (): boolean => storage() === null,
    /** The device's copy, once. Newer writing here stays; older writing there is kept beside it. */
    readDevice(value: unknown) {
      if (deviceRead) return;
      deviceRead = true;
      for (const item of parseUnsent(value, now())) if (!removed.has(item.id) && !entries.has(item.id)) entries.set(item.id, item);
    },
    forDevice: (): unknown[] => [...entries.values()].filter(hasText).sort(newestLast).slice(-MAX_UNSENT).map(item => JSON.parse(JSON.stringify(saved(item)))),
    version: () => version,
    dirty: () => version > savedVersion,
    savedToDevice(at: number) { savedVersion = Math.max(savedVersion, at); },
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
}

export const unsentTeams = createUnsentTeams();
