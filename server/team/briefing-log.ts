// What each team session has really read with team_briefing since this plugin started. Memory only:
// after a restart nothing is known, and a session nothing is known about gets the longer re-brief.
// Opening a session is deliberately no evidence. Paseo also runs the open hook as a rehearsal, and
// may put off the real reopen while the session has background work, so a session can be running
// without the tool although the hook handed it over.

interface Reading {
  /** The text as it was when page 1 was read, so later pages continue the same text. */
  pages: string[] | null;
  total: number;
  startedAt: number;
  served: Set<number>;
  /** User messages the text shows only in part and the session has not opened yet. */
  unopened: Set<string>;
}

const readings = new Map<string, Reading | null>();

/** Any successful call proves that the session has the tool. */
export function noteBriefingUse(agentId: string): void {
  if (!readings.has(agentId)) readings.set(agentId, null);
}
export const hasUsedBriefing = (agentId: string): boolean => readings.has(agentId);

export function startReading(agentId: string, pages: string[], startedAt: number, cutMessages: readonly string[]): void {
  readings.set(agentId, { pages, total: pages.length, startedAt, served: new Set(), unopened: new Set(cutMessages) });
}

/** The session got these messages to their end. */
export function noteMessagesOpened(agentId: string, messageIds: readonly string[]): void {
  for (const id of messageIds) readings.get(agentId)?.unopened.delete(id);
}

/** A page of the text being read, or null when there is none to continue. */
export function takePage(agentId: string, page: number): string | null {
  const reading = readings.get(agentId);
  const text = reading?.pages?.[page - 1];
  if (!reading || text === undefined) return null;
  reading.served.add(page);
  // Read to the end: only the fact is needed from here on.
  if (reading.served.size === reading.total) reading.pages = null;
  return text;
}

/** Whether the session began a reading after `time`, got every page and opened every cut message. */
export function readAllSince(agentId: string, time: number): boolean {
  const reading = readings.get(agentId);
  return !!reading && reading.startedAt > time && reading.served.size === reading.total && !reading.unopened.size;
}

/** For tests: as after a restart of the plugin. */
export function clearBriefingLog(): void { readings.clear(); }
