// What a tree row says about the rows under it, in one place: "↳ 2 nested · 1 running · Subagents 1
// · feat/x". Before this, a folded row counted the same sessions up to three times (a number next to
// the title, "N running below", and "N nested:" with the branches). Pure, so it can be unit tested.

/** A branch among a row's nested sessions, ready to draw. */
export interface BranchBelow {
  readonly label: string;
  /** The worktree's folder for a linked worktree (its color); null for the main checkout. */
  readonly worktreePath: string | null;
  readonly count: number;
}

export interface BelowSummary {
  /** Sessions under the row (0 when only subagents are hidden). */
  readonly sessions: number;
  /** How many of those sessions run now; never more than `sessions`. */
  readonly running: number;
  /** Running built-in subagents hidden by the fold. */
  readonly subagents: number;
  /** The branches the sessions work on, when any differs from the row's own; else empty. */
  readonly branches: readonly BranchBelow[];
}

/**
 * The single "below" item of a row's meta line, or null when there is nothing to say.
 * - Folded: everything the fold hides (sessions, how many run, subagents, branches).
 * - Open: the rows themselves are drawn right below, so only branches spread over two or more
 *   checkouts are worth a line (they tell nested sessions apart at a glance).
 */
export function belowSummary(input: {
  open: boolean;
  sessions: number;
  running: number;
  subagents: number;
  branches: readonly BranchBelow[] | null;
}): BelowSummary | null {
  const branches = input.branches ?? [];
  if (input.open) {
    if (branches.length < 2) return null;
    const sessions = branches.reduce((n, b) => n + b.count, 0);
    return { sessions, running: 0, subagents: 0, branches };
  }
  const sessions = Math.max(0, input.sessions);
  const subagents = Math.max(0, input.subagents);
  if (sessions === 0 && subagents === 0) return null;
  return {
    sessions,
    running: Math.min(Math.max(0, input.running), sessions),
    subagents,
    branches: sessions > 0 ? branches : [],
  };
}

export type BelowKey = "belowCount" | "runningBelow" | "belowRunning" | "soloSubagents";

/** One piece of the line, in order; `running` pieces take the running color. */
export interface BelowPart {
  readonly key: BelowKey;
  readonly n: number;
  readonly running: boolean;
}

/**
 * The words of a summary. All sessions running reads "2 running below" rather than "2 nested · 2
 * running". Branch labels follow the words (see `branchText`).
 */
export function belowParts(summary: BelowSummary): BelowPart[] {
  const parts: BelowPart[] = [];
  if (summary.sessions > 0) {
    if (summary.running > 0 && summary.running === summary.sessions) {
      parts.push({ key: "runningBelow", n: summary.sessions, running: true });
    } else {
      parts.push({ key: "belowCount", n: summary.sessions, running: false });
      if (summary.running > 0) parts.push({ key: "belowRunning", n: summary.running, running: true });
    }
  }
  if (summary.subagents > 0) parts.push({ key: "soloSubagents", n: summary.subagents, running: true });
  return parts;
}

/** Branch labels: a single branch by name, several with their counts ("feat/x 2 · main 1"). */
export function branchText(branches: readonly BranchBelow[]): string[] {
  if (branches.length === 1) return [branches[0].label];
  return branches.map((b) => `${b.label} ${b.count}`);
}

/** The whole line as plain text, for its accessibility label. */
export function belowLabel(summary: BelowSummary, t: (key: BelowKey, values: { n: number }) => string): string {
  return [...belowParts(summary).map((part) => t(part.key, { n: part.n })), ...branchText(summary.branches)].join(" · ");
}
