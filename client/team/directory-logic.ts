// Pure helpers for the team list rows (docs/design/ui-ux-standards.md §2.2): a title, one status,
// and one meta line of at most three items, the zero counts left out.
import type { TeamActivity } from "./status";

/** "3 minutes ago" in the reader's language; the exact time stays in the accessibility label. */
export function relativeTime(iso: string, now: number, locale?: string): string {
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return "";
  const seconds = Math.round((then - now) / 1000);
  const format = new Intl.RelativeTimeFormat(locale, { numeric: "auto", style: "short" });
  const steps: [Intl.RelativeTimeFormatUnit, number][] = [["second", 60], ["minute", 60], ["hour", 24], ["day", 7], ["week", 4.35], ["month", 12], ["year", Infinity]];
  let value = seconds;
  for (const [unit, size] of steps) {
    if (Math.abs(value) < size || unit === "year") return format.format(Math.round(value), unit);
    value /= size;
  }
  return "";
}

/** Quiet states (idle, plain working) show only their mark; anything that needs a look gets words. */
export function directoryStatusNeedsWords(activity: TeamActivity | null, ended: boolean, cancelled: boolean): boolean {
  if (ended) return cancelled;
  return activity !== null && activity !== "idle" && activity !== "working";
}

/** Meta line items in order; a zero running count is left out. */
export function directoryMeta(project: string, time: string, running: number, runningLabel: string): string[] {
  return [project, time, running > 0 ? runningLabel : ""].filter(Boolean);
}
