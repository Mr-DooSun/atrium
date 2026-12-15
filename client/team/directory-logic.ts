// Pure helpers for the team list rows (docs/design/ui-ux-standards.md §2.2): a title, one status,
// and one meta line of at most three items, the zero counts left out.
import type { AutoTeam } from "./auto-team-logic";
import type { TeamActivity } from "./status";
import type { TeamRecord } from "../../shared/team/model";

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

// ── Team cards (docs/design/team-live-view.md, directory section) ───────────────────────────────
// The list shows what the team record already holds: no timeline subscription, no invented progress.

export const DIRECTORY_DOT_CAP = 8;
/** Attention order of standards §5.2, most urgent first; the dots are cut from the end. */
export type CardDot = "error" | "blocked" | "running" | "idle";
const DOT_ORDER: readonly CardDot[] = ["error", "blocked", "running", "idle"];
const GONE = ["archived", "removed", "cancelled", "missing"];

function dotOf(status: string): CardDot | null {
  if (status === "failed" || status === "creation-failed") return "error";
  if (status === "blocked") return "blocked";
  if (status === "running" || status === "creating") return "running";
  if (status === "idle") return "idle";
  return null; // queued, archived, removed, cancelled, missing: not a live member
}

export interface TeamCardSummary {
  /** Visible dots after the cap, most urgent first, and how many are folded into "+N". */
  dots: CardDot[];
  hidden: number;
  /** Per-state counts over every live session, for the accessibility label. */
  counts: Record<CardDot, number>;
  memberCount: number;
  runningCount: number;
  recent: { role: string | null; text: string; kind: "task" | "note" | "assignment"; at: string } | null;
  progress: { done: number; total: number } | null;
}

const oneLine = (text: string, max = 120) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? flat.slice(0, max - 1).trimEnd() + "…" : flat;
};

/** Leader first in the count, then members; a failed member stays counted (it is what the dots warn about). */
export function summarizeTeamCard(team: TeamRecord): TeamCardSummary {
  const live = [team.leader, ...team.members].flatMap(session => session ? [session] : [])
    .filter(session => !GONE.includes(session.status));
  const summary = summarizeSessions(live);
  const sessionRole = (sessionId: string | null) => {
    const member = sessionId ? team.members.find(entry => entry.id === sessionId) : undefined;
    return member ? team.composition.roles.find(role => role.id === member.roleId)?.name ?? null : null;
  };
  const tasks = team.tasks;
  let recent: TeamCardSummary["recent"] = null;
  const latest = tasks.reduce<typeof tasks[number] | null>((best, task) =>
    !best || Date.parse(task.updatedAt) > Date.parse(best.updatedAt) ? task : best, null);
  if (latest) {
    const note = latest.notes.at(-1);
    const noteIsNewest = !!note && Date.parse(note.at) >= Date.parse(latest.updatedAt);
    const role = sessionRole(noteIsNewest ? note!.by : latest.assigneeId);
    recent = noteIsNewest
      ? { role, text: oneLine(note!.text), kind: "note", at: note!.at }
      : { role, text: oneLine(latest.title), kind: "task", at: latest.updatedAt };
  } else {
    const working = team.members.filter(member => member.status === "running" && member.task.trim())
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0];
    if (working) recent = { role: sessionRole(working.id), text: oneLine(working.task), kind: "assignment", at: working.createdAt };
  }
  const counted = tasks.filter(task => task.status !== "dropped");
  return {
    ...summary, recent,
    progress: counted.length ? { done: counted.filter(task => task.status === "done").length, total: counted.length } : null,
  };
}

function summarizeSessions(live: readonly { status: string }[]) {
  const counts: Record<CardDot, number> = { error: 0, blocked: 0, running: 0, idle: 0 };
  const states: CardDot[] = [];
  for (const session of live) {
    const dot = dotOf(session.status);
    if (dot) { counts[dot]++; states.push(dot); }
  }
  // Stable sort: equal states keep the roster order.
  const sorted = states.map((state, index) => ({ state, index }))
    .sort((a, b) => DOT_ORDER.indexOf(a.state) - DOT_ORDER.indexOf(b.state) || a.index - b.index).map(entry => entry.state);
  const overflow = sorted.length > DIRECTORY_DOT_CAP;
  // With an overflow the last slot carries "+N", so DOT_CAP - 1 dots stay visible.
  const shown = overflow ? sorted.slice(0, DIRECTORY_DOT_CAP - 1) : sorted;
  return { dots: shown, hidden: sorted.length - shown.length, counts, memberCount: sorted.length, runningCount: counts.running };
}

export function summarizeAutoCard(team: AutoTeam): { card: TeamCardSummary; activity: TeamActivity; failures: number } {
  const sessions = [team.leader, ...team.members];
  const summary = summarizeSessions(sessions);
  const working = summary.runningCount > 0 || sessions.some(s => s.backgroundCount || s.subagentCount);
  const activity = team.leader.status === "failed" ? "error" : summary.counts.blocked ? "reply" : working ? "working" : "idle";
  return { card: { ...summary, recent: null, progress: null }, activity,
    failures: team.members.filter(s => s.status === "failed").length };
}

// ── Waiting for an answer ───────────────────────────────────────────────────────────────────────
// A session is waiting for the user when Paseo says it has a permission request or a question
// open ("blocked"); a planner that asked something counts too. Queued work is not waiting on anyone.

/** Sessions of a team that wait for the user's answer now. */
export function teamWaitingCount(team: { status: string; leader: { status: string } | null; planner: { status: string } | null; members: readonly { status: string }[] }): number {
  if (["closed", "cancelled"].includes(team.status)) return 0;
  return [team.planner, team.leader, ...team.members].filter(session => session?.status === "blocked").length;
}

/** The same for an automatic team. */
export function autoWaitingCount(team: { leader: { status: string }; members: readonly { status: string }[] }): number {
  return [team.leader, ...team.members].filter(session => session.status === "blocked").length;
}

export interface DirectoryTotals {
  /** Sessions running now. */
  running: number;
  /** Sessions waiting for the user's answer. */
  waiting: number;
  /** Teams whose lead reported done. */
  done: number;
}

/** What the summary at the top of the list counts, over the current teams. */
export function directoryTotals(rows: readonly { running: number; waiting: number; done: boolean }[]): DirectoryTotals {
  return rows.reduce((sum, row) => ({ running: sum.running + row.running, waiting: sum.waiting + row.waiting, done: sum.done + (row.done ? 1 : 0) }),
    { running: 0, waiting: 0, done: 0 });
}
