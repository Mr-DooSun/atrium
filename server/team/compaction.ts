import { createHash } from "node:crypto";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type { TeamRecord } from "../../shared/team/model";
import { hasUsedBriefing, mayBrief, noteBrief, noteTurn, readAllSince } from "./briefing-log";
import { summarizeTaskLedger } from "./ledger";
import type { createTeamOperations } from "./operations";
import { CALL_CLOSE, CALL_OPEN, CALL_RESULTS_PREFIX } from "./remote-protocol";
import { isWork, toMessage } from "./session-messages";
import { plannedAgentId, REBRIEF_MESSAGE_PREFIX } from "./sessions";

export { REBRIEF_MESSAGE_PREFIX };
/** A compacted session tends to repeat its last report, and a message ID cannot carry a second text. */
export const ALREADY_SENT = "You may have sent reports or messages you no longer remember: check the ledger before you repeat one, and give every new message a new messageId.";
/** On a host without Atrium a report written as plain text is not delivered either. The session cannot
 * see its earlier replies, so it is told how to send again without harm, not to judge what happened. */
export const ALREADY_SENT_REMOTE = "You may have sent reports you no longer remember, or written one outside a team_message block, which reaches nobody. If you are not sure one arrived, check the ledger first; to send it again, use a new messageId and say that it may be a repeat.";
export const LEDGER_SOURCE_OF_TRUTH = "The ledger is the source of truth; re-read it with `team_tasks` and continue.";
const MAX_KEY = 512;
/** Session states that may receive a re-brief: live and not ended or failed. */
export const REBRIEF_STATUSES: readonly string[] = ["idle", "running", "blocked"];

type Paseo = PluginHandlerContext["paseo"];
type Operations = Pick<ReturnType<typeof createTeamOperations>, "rebriefCompactions">;

function clip(text: string, max: number): string {
  const line = text.trim();
  return line.length > max ? line.slice(0, max - 1) + "…" : line;
}

function digest(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/**
 * Comparable mark of one compaction entry: `v1:<time ms>:<seq>:<epoch>`.
 * - Within one timeline epoch, seq orders entries strictly.
 * - A new epoch means the daemon replaced the agent's history (a fresh random epoch, seqs restart),
 *   so seqs of different epochs cannot be compared; the entry's timestamp orders them instead. A
 *   compaction of another epoch is new only when it is strictly later than the stored mark, so a late
 *   hook that still reads the old epoch, or old entries replayed with their own timestamps, can never
 *   re-send. (If the daemon re-stamps replayed rows with the replacement time, a turn.after for a
 *   turn from before the replacement that is handled after it could count once more; a turn.after
 *   always follows its own turn, so this needs a replacement in between.)
 */
export function compactionKey(epoch: string, seq: number, timestamp: string): string {
  const at = Date.parse(timestamp);
  const id = epoch.length <= 128 && !epoch.includes(":") ? epoch : `sha256-${digest(epoch)}`;
  return `v1:${Number.isFinite(at) && at > 0 ? Math.floor(at) : 0}:${Math.floor(seq)}:${id}`;
}

function parseKey(key: string): { at: number; seq: number; epoch: string } | null {
  const match = /^v1:(\d+):(-?\d+):(.+)$/.exec(key);
  return match ? { at: Number(match[1]), seq: Number(match[2]), epoch: match[3] } : null;
}

/** True when compaction `key` is strictly newer than the stored mark `than` (absent: always). */
export function isNewerCompaction(key: string, than: string | undefined): boolean {
  if (than === undefined) return true;
  const next = parseKey(key);
  if (!next) return false;
  const previous = parseKey(than);
  // A mark from an earlier key format of this unreleased change is superseded once.
  if (!previous) return true;
  return next.epoch === previous.epoch ? next.seq > previous.seq : next.at > previous.at;
}

/** Stable per session and compaction, so an SDK retry of the same send is recognized as the same message. */
export function rebriefMessageId(sessionId: string, key: string): string {
  return REBRIEF_MESSAGE_PREFIX + digest(JSON.stringify([sessionId, key])).slice(0, 40);
}

/** Whole-turn pages read back from the tail to find the hook's turn: the latest turn plus up to
 * this many older ones, for follow-up turns that started before the hook's read. */
export const MAX_TURN_PAGES = 4;

/**
 * Reads the completed turn and returns the dedup key of its last completed compaction, or null.
 * Pages back one whole turn at a time from the tail (bounded) until the turn is found, since a
 * follow-up turn may already have started. Only entry kinds, turn IDs, sequence numbers and
 * message IDs are inspected; no timeline text is returned or retained. A turn that a re-brief
 * message started is never reported, so the re-brief cannot feed itself. Nor is a turn that began
 * with a briefing (its call was answered, on a host without Atrium) and compacted before any work:
 * the briefing itself filled the context, and its text came after the compaction before it.
 */
export async function completedTurnCompaction(paseo: Paseo, agentId: string, turnId: string): Promise<string | null> {
  try {
    const timeline = paseo.agents.ref(agentId).timeline;
    let page = await timeline.refetch({ direction: "tail", limit: 1, wholeTurns: true, projection: "canonical" });
    const epoch = page.epoch;
    for (let pages = 1; ; pages++) {
      if (page.agentId !== agentId || page.error || page.gap || page.staleCursor || page.epoch !== epoch) return null;
      // A whole-turn page starts at a turn boundary, so a turn found here is complete.
      const turn = page.entries.filter(entry => entry.turnId === turnId);
      if (turn.length) {
        const startedByRebrief = turn.some(({ item }) => item.type === "user_message" &&
          [item.messageId, item.clientMessageId].some(id => typeof id === "string" && id.startsWith(REBRIEF_MESSAGE_PREFIX)));
        noteTurn(agentId, turnId, turn.some(entry => toMessage(entry) !== null), turn.some(({ item }) => isWork(item)));
        if (startedByRebrief) return null;
        const last = turn.findLastIndex(({ item }) => item.type === "compaction" && item.status === "completed");
        const compaction = turn[last];
        const startedByBriefing = turn.some(({ item }) => item.type === "user_message" && /^\d+\. team_briefing: /m.test(item.text) &&
          [item.messageId, item.clientMessageId].some(id => typeof id === "string" && id.startsWith(CALL_RESULTS_PREFIX)));
        if (startedByBriefing && !turn.slice(0, last).some(({ item }) => isWork(item))) return null;
        return compaction ? compactionKey(epoch, compaction.seqStart, compaction.timestamp) : null;
      }
      if (pages >= MAX_TURN_PAGES || !page.hasOlder || !page.startCursor) return null;
      page = await timeline.refetch({ direction: "before", cursor: page.startCursor, limit: 1, wholeTurns: true, projection: "canonical" });
    }
  } catch {
    // A missing history page or an unavailable daemon: no evidence, no message.
    return null;
  }
}

/** Where a session runs, as far as its brief depends on it. */
export interface BriefPlace {
  /** On a host without Atrium, where the session writes its tool calls in its reply. */
  remote?: boolean;
  tempFolder?: string | null;
  /** The session whose turn just ended with a call for its whole briefing: the answer is on its way. */
  reading?: string;
  /** The whole briefing as one message. On a host without Atrium every call costs a turn, so the
   * text comes by itself instead of a brief that asks for it. */
  whole?(sessionId: string): Promise<string | null>;
}
const MAX_SHORT_BRIEF = 2_000;
const MAX_SHORT_TASKS = 12;

/**
 * The re-brief for the team's current lead or one of its live members, or null for anyone else
 * (planner, former leads, ended sessions) and for a team that is not running. A session that has
 * really called team_briefing gets a short one that points there. Every other session gets the full
 * length: that it was opened with the tool is no evidence (briefing-log.ts).
 */
export function compactionBrief(team: TeamRecord, sessionId: string, place: BriefPlace = {}): string | null {
  if (team.status !== "active") return null;
  const isLeader = team.leader?.id === sessionId;
  const member = isLeader ? undefined : team.members.find(candidate => candidate.id === sessionId);
  const session = isLeader ? team.leader : member;
  // A failed session has ended its run; a brief would start it again, so it gets none.
  if (!session?.agentId || !REBRIEF_STATUSES.includes(session.status)) return null;
  if (!place.remote && hasUsedBriefing(session.agentId)) {
    for (let max = MAX_SHORT_TASKS; ; max--) {
      const brief = shortBrief(team, sessionId, max);
      if (brief.length <= MAX_SHORT_BRIEF || max === 1) return brief;
    }
  }
  const lines = [
    "Your context was compacted, so here is your team briefing again from the Atrium team record.",
    `Team: ${team.composition.name}`,
    `Team goal: ${clip(team.composition.goal, 2000)}`,
  ];
  if (isLeader) {
    lines.push(
      `Your role: lead (coordinator) of this team, session ${sessionId}.`,
      "You report to: the user (submit the final result with team_report_completion).",
      "Your tasks:", summarizeTaskLedger(team, { assigneeId: sessionId }),
      "Whole task ledger:", summarizeTaskLedger(team),
    );
  } else if (member) {
    const role = team.composition.roles.find(candidate => candidate.id === member.roleId);
    const reportsTo = member.parentMemberId === null
      ? `the team lead (session ${team.leader?.id ?? "unavailable"})`
      : `the member that requested you (session ${member.parentMemberId})`;
    lines.push(
      `Your role: ${role?.name ?? member.roleId} (role ${member.roleId}), session ${sessionId}.`,
      ...(role?.instructions ? [`Role instructions: ${clip(role.instructions, 1500)}`] : []),
      `Your first assignment (later work came as messages and tasks): ${clip(member.task, 1500)}`,
      `You report to: ${reportsTo}, with team_message.`,
      "Your tasks (assigned to you or created by you):", summarizeTaskLedger(team, { mine: sessionId }),
    );
  } else return null;
  if (place.tempFolder) lines.push(`Temporary files belong in ${place.tempFolder}.`);
  lines.push(place.remote
    ? `Long texts above are cut. Read your full instructions, the team rules and the user's messages to you before you continue: write ${CALL_OPEN}{"tool":"team_briefing","input":{}}${CALL_CLOSE} on its own line in your reply and end your turn; the result is your next message. Other team tools are called the same way.`
    : "Long texts above are cut. If you have the tool team_briefing, call it before you continue and read every page it announces: it has your full instructions, the team rules and the user's messages to you. If you do not have it, team_roster has the full goal, instructions and assignments.");
  lines.push(ALREADY_SENT, LEDGER_SOURCE_OF_TRUTH);
  return lines.join("\n");
}

/** What a session gets that asks for its whole briefing again and again without doing anything else. */
export function smallBriefing(team: TeamRecord, sessionId: string): string {
  return "You asked for the whole briefing several times in a row without other work in between, so your context seems too small to keep it. Go on with this short version, or end your turn if nothing is left to do.\n" +
    shortBrief(team, sessionId, 3).split("\n").slice(1).join("\n");
}

function shortBrief(team: TeamRecord, sessionId: string, maxTasks: number): string {
  const member = team.members.find(candidate => candidate.id === sessionId);
  const role = member && team.composition.roles.find(candidate => candidate.id === member.roleId);
  return [
    "Your context was compacted. If you have not read team_briefing since then, call it now without input, before any other tool, read every page it announces and make the call it names for messages marked CUT: it has your full instructions, the team rules and the user's messages to you.",
    `Team: ${team.composition.name}`,
    member ? `Your role: ${role?.name ?? member.roleId}, session ${sessionId}.` : `Your role: lead (coordinator) of this team, session ${sessionId}.`,
    `Team goal (start): ${clip(team.composition.goal, 300)}`,
    ...(member ? [`Your first assignment (start; later work came as messages and tasks): ${clip(member.task, 300)}`] : []),
    member ? "Your open tasks:" : "Open tasks:", summarizeTaskLedger(team, { ...(member ? { mine: sessionId } : {}), openOnly: true, max: maxTasks }),
    ALREADY_SENT, LEDGER_SOURCE_OF_TRUTH,
  ].join("\n");
}

/**
 * Lifecycle hook of a verified team session. When its completed turn compacted the context of the
 * team's lead or a live member, record one re-brief for that compaction; then deliver any deferred
 * re-briefs of this team that can be delivered now. Failures are swallowed: a re-brief is
 * best-effort and must never block lifecycle reconciliation.
 */
export async function rebriefAfterCompaction(paseo: Paseo, operations: Operations, team: TeamRecord, sessionId: string, turnId: string | null,
  readPlace: () => Promise<BriefPlace> = async () => ({})): Promise<void> {
  try {
    // Cheap checks first: sessions that would never get a brief cost no timeline read.
    const key = turnId && compactionBrief(team, sessionId)
      ? await completedTurnCompaction(paseo, plannedAgentId(team.hostId, team.id, sessionId), turnId) : null;
    const deferred = [team.leader, ...team.members].some(session => session?.compactionPending);
    if (!key && !deferred) return;
    const place = await readPlace();
    const agentIdOf = (id: string) => plannedAgentId(team.hostId, team.id, id);
    const waiting = [team.leader, ...team.members].flatMap(session => session && (session.compactionPending || (key && session.id === sessionId)) ? [session.id] : []);
    const whole = new Map(place.whole ? await Promise.all(waiting.map(async id => [id, await place.whole!(id).catch(() => null)] as const)) : []);
    const result = await operations.rebriefCompactions(team.id, turnId ? { sessionId, turnId } : null, key ? { sessionId, key } : null, isNewerCompaction,
      (current, id, compaction) => {
        // Read to the end since this compaction, in the same turn: a brief would only repeat it.
        if (id === place.reading || (!place.remote && readAllSince(agentIdOf(id), parseKey(compaction)?.at ?? Infinity))) return null;
        // Whatever keeps such a session compacting, it ends here until somebody writes to it.
        if (place.remote && !mayBrief(agentIdOf(id))) return null;
        const brief = compactionBrief(current, id, place);
        const message = brief && (whole.get(id) ?? brief);
        return message ? { message, messageId: rebriefMessageId(id, compaction) } : null;
      });
    if (result.status !== "saved") return;
    const notified = (record: TeamRecord, id: string) => [record.leader, ...record.members].find(session => session?.id === id)?.compactionNotified;
    for (const id of waiting) if (notified(result.team, id) !== notified(team, id)) noteBrief(agentIdOf(id));
  } catch { /* Best-effort; the ledger stays readable with team_tasks. */ }
}
