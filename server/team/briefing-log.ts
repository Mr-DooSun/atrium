// What each team session has really read with team_briefing since this plugin started, and how many
// messages Atrium sent it on its own. Memory only: after a restart nothing is known, and a session
// nothing is known about gets the longer re-brief.
// Opening a session is deliberately no evidence. Paseo also runs the open hook as a rehearsal, and
// may put off the real reopen while the session has background work, so a session can be running
// without the tool although the hook handed it over.

interface Reading {
  /** The text as it was when page 1 was read, so later pages continue the same text. */
  pages: string[];
  startedAt: number;
  served: Set<number>;
  /** User messages the text shows only in part and the session has not opened yet. */
  unopened: Set<string>;
}

/** Where a session's timeline stands: the newest message to it, and the newest ordinary work. */
export interface Activity { epoch: string; messageSeq: number; workSeq: number }

interface Log {
  used: boolean;
  reading: Reading | null;
  /** Whole briefings asked for in a row without a message to the session or work of its own. */
  idleStarts: number;
  /** Calls since the last message to the session, whatever it did in between. */
  calls: number;
  activity: Activity | null;
  /** Re-briefs, and finished turns, since the last message to the session; the last turn counted. */
  briefs: number;
  turns: number;
  turnId: string | null;
}

const logs = new Map<string, Log>();
function logOf(agentId: string): Log {
  let log = logs.get(agentId);
  if (!log) logs.set(agentId, log = { used: false, reading: null, idleStarts: 0, calls: 0, activity: null, briefs: 0, turns: 0, turnId: null });
  return log;
}

/** Any successful call proves that the session has the tool. */
export function noteBriefingUse(agentId: string): void { logOf(agentId).used = true; }
export const hasUsedBriefing = (agentId: string): boolean => logs.get(agentId)?.used ?? false;

export function startReading(agentId: string, pages: string[], startedAt: number, cutMessages: readonly string[]): void {
  logOf(agentId).reading = { pages, startedAt, served: new Set(), unopened: new Set(cutMessages) };
}

/** The session got these messages to their end. */
export function noteMessagesOpened(agentId: string, messageIds: readonly string[]): void {
  for (const id of messageIds) logs.get(agentId)?.reading?.unopened.delete(id);
}

/** A page of the text being read, or null when there is none to continue. */
export function takePage(agentId: string, page: number): string | null {
  const reading = logs.get(agentId)?.reading;
  const text = reading?.pages[page - 1];
  if (!reading || text === undefined) return null;
  reading.served.add(page);
  noteBriefingUse(agentId);
  return text;
}

/** Whether the session began a reading after `time`, got every page and opened every cut message. */
export function readAllSince(agentId: string, time: number): boolean {
  const reading = logs.get(agentId)?.reading;
  return !!reading && reading.startedAt > time && reading.served.size === reading.pages.length && !reading.unopened.size;
}

// A reading can itself fill a small context, whose compaction then asks for the next reading. The
// limits below end that whatever causes it.
/** Whole briefings in a row; after that the session gets a short one, until it works again. */
export const MAX_IDLE_READINGS = 3;
/** Answers to calls for the briefing between two messages, on a host without Atrium, where each starts a turn. */
export const MAX_CALLS_BETWEEN_MESSAGES = 12;
/** All turns there between two messages. Well above what a session needs that is getting on. */
export const MAX_TURNS_BETWEEN_MESSAGES = 30;
/** Re-briefs between two messages to a session. */
export const MAX_BRIEFS_BETWEEN_MESSAGES = 3;

/** Counts a call. `whole`: for the whole briefing. Returns whether it may have the full text. */
export function noteCall(agentId: string, whole: boolean, activity: Activity | null): boolean {
  const log = logOf(agentId), last = log.activity;
  if (activity) {
    const same = last?.epoch === activity.epoch;
    if (!same || activity.messageSeq > last!.messageSeq) log.calls = log.idleStarts = 0;
    if (!same || activity.workSeq > last!.workSeq) log.idleStarts = 0;
    log.activity = activity;
  }
  log.calls++;
  if (whole) log.idleStarts++;
  return log.idleStarts <= MAX_IDLE_READINGS;
}
export const tooManyCalls = (agentId: string): boolean => (logs.get(agentId)?.calls ?? 0) > MAX_CALLS_BETWEEN_MESSAGES;

/** A finished turn, and whether a message from the user or the team came in it. */
export function noteTurn(agentId: string, turnId: string, message: boolean): void {
  const log = logOf(agentId);
  if (log.turnId === turnId) return;
  log.turnId = turnId;
  if (message) log.briefs = log.turns = 0;
  else log.turns++;
}
/** Counted when sent: several can be waiting before the first one starts its turn. */
export function noteBrief(agentId: string): void { logOf(agentId).briefs++; }
export const mayBrief = (agentId: string): boolean => (logs.get(agentId)?.briefs ?? 0) < MAX_BRIEFS_BETWEEN_MESSAGES;

export const turnsSinceMessage = (agentId: string): number => logs.get(agentId)?.turns ?? 0;

/** For tests: as after a restart of the plugin. */
export function clearBriefingLog(): void { logs.clear(); }
