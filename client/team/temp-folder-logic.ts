// What the ended-team list says about a team's temporary folder (shared/team/temp-rpc.ts). Pure:
// states, reasons and outcomes a newer host may send are read as "unknown" and get general words.
import { knownTempOutcome, knownTempReason, knownTempState, listTeamTempFolders, TEMP_KEPT_LINKED, type TeamTempFolder, type TeamTempReason } from "../../shared/team/temp-rpc";

/** Paseo has no error code for this, only text: a host whose Atrium predates the RPC answers so.
 * Anything else (a lost connection, a failed read) is a failure, never "no folders". */
export function isTempUnsupported(error: unknown): boolean {
  const message = (error as { message?: unknown } | null | undefined)?.message;
  return typeof message === "string" && ["does not contribute RPC ", "Unknown RPC method: "].some(text => message.includes(text + listTeamTempFolders.name));
}

/** A check or a deletion is under way; only then is the list read again. */
export const isCleaning = (folder: TeamTempFolder) => knownTempState(folder.state) === "cleaning";

/** Whether the server refuses to delete the team's record because of this folder. Said only for
 * what is known to be there: an unknown state is left to the server, and a folder Atrium cannot
 * call its own never blocks. */
export function blocksRecordDelete(folder: TeamTempFolder | undefined): boolean {
  if (!folder) return false;
  const state = knownTempState(folder.state);
  return (state === "pending" || state === "cleaning" || state === "held") && !folder.reasons.some(reason => knownTempReason(reason.code) === "not-ours");
}

export const TEMP_REASON_KEYS = {
  process: "tempReasonProcess", terminal: "tempReasonTerminal", session: "tempReasonSession",
  "check-failed": "tempReasonCheckFailed", "check-timeout": "tempReasonCheckTimeout",
  "git-uncommitted": "tempReasonUncommitted", "git-unpushed": "tempReasonUnpushed", "git-stash": "tempReasonStash",
  "git-no-remote": "tempReasonNoRemote", "git-linked-worktree": "tempReasonLinkedWorktree", "git-unknown": "tempReasonGitUnknown",
  link: "tempReasonLink", owner: "tempReasonOwner", "not-ours": "tempReasonNotOurs", mount: "tempReasonMount",
  changed: "tempReasonChanged", occupied: "tempReasonOccupied", "delete-failed": "tempReasonDeleteFailed", unknown: "tempReasonOther",
} as const satisfies Record<TeamTempReason | "unknown", string>;

/** Why one of the things that were left is still there. */
export const keptReasonKey = (reason: string) => reason === TEMP_KEPT_LINKED ? "tempKeptLinked" as const : TEMP_REASON_KEYS[knownTempReason(reason)];

/** The one line about where the folder stands. `ran`: the user ran a cleanup from this screen. */
export function tempStatusKey(folder: TeamTempFolder, ran: boolean) {
  const state = knownTempState(folder.state);
  if (state === "cleaning") return "tempCleaning";
  if (state === "deleted") return "tempDeleted";
  if (state === "pending") return "tempPending";
  if (state !== "held") return "tempUnknownState";
  if (folder.interruptedToken) return "tempInterrupted";
  const outcome = folder.lastAttempt ? knownTempOutcome(folder.lastAttempt.outcome) : null;
  if (outcome === "failed") return "tempFailed";
  if (outcome === "confirmation-changed") return "tempChanged";
  if (outcome === "interrupted") return "tempInterrupted";
  if (folder.kept) return "tempKeptOnly";
  return ran ? "tempHeldAgain" : "tempHeld";
}

/** Nothing is said about a team that has no folder, one still in use, or one deleted earlier. */
export function showsTempFolder(folder: TeamTempFolder | undefined, ran: boolean): folder is TeamTempFolder {
  if (!folder) return false;
  const state = knownTempState(folder.state);
  return state !== "active" && (state !== "deleted" || ran);
}

/** "1.2 GB": decimal units, as the system's file manager counts. Null until a check measured it. */
export function formatBytes(bytes: number | null, locale?: string): string | null {
  if (bytes === null) return null;
  const [unit, size] = bytes >= 1e9 ? ["GB", 1e9] as const : bytes >= 1e6 ? ["MB", 1e6] as const : ["KB", 1e3] as const;
  const value = bytes / size;
  let text: string;
  try { text = value.toLocaleString(locale, { maximumFractionDigits: 1 }); }
  catch { text = String(Math.round(value * 10) / 10); }
  return text + " " + unit;
}
