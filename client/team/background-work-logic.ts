import type { getPaseoClient } from "@getpaseo/plugin/client";

export type BackgroundAgent = ReturnType<ReturnType<typeof getPaseoClient>["agents"]["ref"]>;
export type PaseoBackgroundItem = Awaited<ReturnType<BackgroundAgent["backgroundWork"]["list"]>>[number];
export type BackgroundItem = PaseoBackgroundItem & { kind: "shell" | "monitor" };
export type BackgroundFilter = "all" | BackgroundItem["kind"];
export type BackgroundScope = {
  hostId: string;
  teamId: string;
  projectId: string;
  sessionId: string;
  agentId: string;
  workspaceId: string;
};

// Paseo reads work by host + agent. Only a managed team supplies ownership for stopping it.
type AgentScope = Pick<BackgroundScope, "hostId" | "agentId" | "workspaceId">;
export type BackgroundSession = { key: string; title: string; scope: BackgroundScope | AgentScope };
const sessionId = ({ scope }: BackgroundSession) => "sessionId" in scope ? scope.sessionId : scope.agentId;
type SessionItems = BackgroundSession & { items: readonly PaseoBackgroundItem[] };

export function backgroundItemKey(item: PaseoBackgroundItem): string {
  return JSON.stringify([item.id, item.startedAt, item.stopToken, item.kind, item.command, item.command?.trim() ? null : item.description]);
}

export function canStopBackgroundItem(item: PaseoBackgroundItem): boolean {
  return Boolean(item.canStop && item.stopToken);
}

export function backgroundCommand(item: PaseoBackgroundItem, fallback: string): string {
  return (item.command?.trim() && item.command) || (item.description?.trim() && item.description) || fallback;
}

export function summarizeBackgroundCommand(command: string): string {
  const chars = Array.from(command.trim().replace(/\s+/g, " "));
  return chars.length <= 72 ? chars.join("") : chars.slice(0, 72).join("") + "…";
}

/** Whether it only waits for something to happen: a monitor, or a shell that polls or follows. A
 * guess from its command and description, so it is a hint beside the command and never stops anything. */
export function isWatchLoop(item: PaseoBackgroundItem): boolean {
  if (item.kind === "monitor") return true;
  // Agents name such work themselves ("Watch CI on main"), also when a script hides the loop.
  if (/^\s*(?:watch|wait|poll|monitor)(?:ing)?\b/i.test(item.description ?? "")) return true;
  const command = item.command ?? "";
  return /\b(?:while|until)\b[\s\S]*\bsleep\b/.test(command) || /\btail\b[^\n;|&]*\s(?:-\w*[fF]\b|--follow)/.test(command)
    || /\bgh\s+(?:run\s+watch|pr\s+checks\b[^\n;|&]*--watch|event\s+listen)\b/.test(command);
}

function startTime(item: PaseoBackgroundItem): number {
  const time = Date.parse(item.startedAt ?? "");
  return Number.isFinite(time) ? time : Infinity;
}

export function backgroundElapsed(item: PaseoBackgroundItem, now: number) {
  const start = startTime(item);
  if (!Number.isFinite(start)) return null;
  const seconds = Math.floor(Math.max(0, now - start) / 1_000);
  if (seconds >= 86_400) return { unit: "days" as const, count: Math.floor(seconds / 86_400) };
  if (seconds >= 3_600) return { unit: "hours" as const, count: Math.floor(seconds / 3_600) };
  if (seconds >= 60) return { unit: "minutes" as const, count: Math.floor(seconds / 60) };
  return { unit: "seconds" as const, count: seconds };
}

function compareIds(first: string, second: string): number {
  return first.localeCompare(second, undefined, { numeric: true })
    || (first < second ? -1 : first > second ? 1 : 0);
}

/** Shells and monitors in one session's list: the work this screen can show. The snapshot's
 * `backgroundWork.count` also counts other kinds (a heartbeat, say), which are not activity here. */
export function shownBackgroundCount(items: readonly PaseoBackgroundItem[]): number {
  return new Set(items.filter(item => item.kind === "shell" || item.kind === "monitor").map(item => item.id)).size;
}

export function summarizeBackgroundWork(sessions: readonly SessionItems[], filter: BackgroundFilter) {
  const counts = { shell: 0, monitor: 0 };
  const groups = sessions.flatMap(({ items, ...session }) => {
    // Each notification replaces the entire session list. IDs identify work within that session.
    const supportedItems = items.filter((item): item is BackgroundItem => item.kind === "shell" || item.kind === "monitor");
    const uniqueItems = new Map(supportedItems.map(item => [item.id, item]));
    const rows = [];
    for (const item of uniqueItems.values()) {
      counts[item.kind]++;
      if (filter === "all" || item.kind === filter) {
        rows.push({ key: backgroundItemKey(item), item, start: startTime(item) });
      }
    }
    rows.sort((a, b) => a.start - b.start || compareIds(a.item.id, b.item.id));
    return rows.length ? [{ ...session, rows, start: rows[0]!.start }] : [];
  });
  groups.sort((a, b) => a.start - b.start || compareIds(sessionId(a), sessionId(b)));
  const total = counts.shell + counts.monitor;
  return { summary: total > 0 ? { ...counts, total } : null, groups };
}

export function takeBackgroundRows<T extends { rows: readonly unknown[] }>(groups: readonly T[], limit: number): T[] {
  const visible = [];
  for (const group of groups) {
    if (limit <= 0) break;
    const rows = group.rows.slice(0, limit);
    visible.push({ ...group, rows });
    limit -= rows.length;
  }
  return visible;
}
