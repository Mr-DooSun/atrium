// Pure helpers for the team list rows (docs/design/ui-ux-standards.md §2.2): a title, one status,
// and one meta line of at most three items, the zero counts left out.
import type { TeamActivity } from "./status";

type IntlLike = Partial<Pick<typeof Intl, "RelativeTimeFormat" | "DateTimeFormat">>;

/** "3 minutes ago" in the app's language; the exact time stays in the accessibility label.
 * Hermes (React Native) can ship Intl without RelativeTimeFormat, so it is feature-checked: without
 * it the row shows the short absolute date instead, and without any Intl the ISO date. Never throws. */
export function relativeTime(iso: string, now: number, locale?: string, intl: IntlLike | undefined = globalThis.Intl): string {
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return "";
  try {
    if (typeof intl?.RelativeTimeFormat === "function") {
      const format = new intl.RelativeTimeFormat(locale, { numeric: "auto", style: "short" });
      const steps: [Intl.RelativeTimeFormatUnit, number][] = [["second", 60], ["minute", 60], ["hour", 24], ["day", 7], ["week", 4.35], ["month", 12], ["year", Infinity]];
      let value = (then - now) / 1000;
      for (const [unit, size] of steps) {
        if (Math.abs(value) < size || unit === "year") return format.format(Math.round(value), unit);
        value /= size;
      }
    }
    if (typeof intl?.DateTimeFormat === "function") {
      return new intl.DateTimeFormat(locale, { month: "short", day: "numeric" }).format(new Date(then));
    }
  } catch { /* An unsupported locale or option: fall through to the plain date. */ }
  return new Date(then).toISOString().slice(0, 10);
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

/** List rows say a planner's state in the short status words (standards §9: 2-4 words); the full
 * proposal sentence stays in the row's accessibility label and on the team's own screen. */
export function directoryStatusWord(proposal: string | null | undefined): string | null {
  switch (proposal) {
    case "proposalStarting":
    case "proposalAnalyzing": return "statusGenerating";
    case "proposalBlocked": return "statusAwaitingReply";
    case "proposalReady": return "statusAwaitingApproval";
    case "proposalFailed": return "sessionFailed";
    default: return null;
  }
}
