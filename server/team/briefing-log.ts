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
  /** Calls since the last message to the session or work of its own. */
  calls: number;
  activity: Activity | null;
  /** Re-briefs, and finished turns, on a host without Atrium: `idle` since the last message to the
   * session or work of its own, `total` since the last message. And the last turn counted. */
  idle: { briefs: number; turns: number };
  total: { briefs: number; turns: number };
  turnId: string | null;
}

const logs = new Map<string, Log>();
function logOf(agentId: string): Log {
  let log = logs.get(agentId);
  if (!log) logs.set(agentId, log = { used: false, reading: null, idleStarts: 0, calls: 0, activity: null, idle: { briefs: 0, turns: 0 }, total: { briefs: 0, turns: 0 }, turnId: null });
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
// The rest is for hosts without Atrium, where each answer and each re-brief starts a turn. Locally a
// re-brief never leads to another. Only turns without a message and without work count: team tools
// are no work, or a session that has finished and only looks at the ledger would never stop.
/** Answers in a row to turns that only call for the briefing. */
export const MAX_IDLE_CALLS = 12;
export const MAX_IDLE_TURNS = 30;
export const MAX_IDLE_BRIEFS = 3;
/** The last stop, between two messages, for a loop with a little work in it. A session past the
 * briefs still gets its briefing when it calls for it. */
export const MAX_TURNS_BETWEEN_MESSAGES = 200;
export const MAX_BRIEFS_BETWEEN_MESSAGES = 12;

/** Counts a call. `whole`: for the whole briefing. Returns whether it may have the full text. */
export function noteCall(agentId: string, whole: boolean, activity: Activity | null): boolean {
  const log = logOf(agentId), last = log.activity;
  if (activity) {
    const same = last?.epoch === activity.epoch;
    if (!same || activity.messageSeq > last!.messageSeq) log.calls = log.idleStarts = 0;
    if (!same || activity.workSeq > last!.workSeq) log.calls = log.idleStarts = 0;
    log.activity = activity;
  }
  log.calls++;
  if (whole) log.idleStarts++;
  return log.idleStarts <= MAX_IDLE_READINGS;
}
export const tooManyCalls = (agentId: string): boolean => (logs.get(agentId)?.calls ?? 0) > MAX_IDLE_CALLS;

/** A finished turn: whether a message from the user or the team came in it, and whether it did work. */
export function noteTurn(agentId: string, turnId: string, message: boolean, work: boolean): void {
  const log = logOf(agentId);
  if (log.turnId === turnId) return;
  log.turnId = turnId;
  if (message) log.total = { briefs: 0, turns: 0 };
  else log.total.turns++;
  if (message || work) log.idle = { briefs: 0, turns: 0 };
  else log.idle.turns++;
}
/** Counted when sent: several can be waiting before the first one starts its turn. */
export function noteBrief(agentId: string): void { const { idle, total } = logOf(agentId); idle.briefs++; total.briefs++; }
export function mayBrief(agentId: string): boolean {
  const log = logs.get(agentId);
  return !log || (log.idle.briefs < MAX_IDLE_BRIEFS && log.total.briefs < MAX_BRIEFS_BETWEEN_MESSAGES);
}
/** How many more finished turns have their calls answered: 0 for the last one, negative when over. */
export function turnsLeft(agentId: string): number {
  const log = logs.get(agentId);
  return log ? Math.min(MAX_IDLE_TURNS - log.idle.turns, MAX_TURNS_BETWEEN_MESSAGES - log.total.turns) : MAX_IDLE_TURNS;
}

/** For tests: as after a restart of the plugin. */
export function clearBriefingLog(): void { logs.clear(); }
