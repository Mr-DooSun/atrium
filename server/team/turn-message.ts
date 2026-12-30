import { createHash } from "node:crypto";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { splitTeamLaunchPrompt } from "../../shared/team/launch-prompt";
import { plannedAgentId, type TeamSessionTarget } from "./sessions";

type Paseo = PluginHandlerContext["paseo"];

/** The caller has already reconciled this exact session's identity. Only the completed
 * turn's message IDs are inspected; no timeline text is retained or sent elsewhere. */
export async function completedTurnContainsMessage(
  paseo: Paseo, hostId: string, target: TeamSessionTarget, turnId: string, messageId: string,
): Promise<boolean> {
  const agentId = plannedAgentId(hostId, target.teamId, target.sessionId);
  try {
    const page = await paseo.agents.ref(agentId).timeline.refetch({
      direction: "tail", limit: 1, wholeTurns: true, projection: "canonical",
    });
    if (page.agentId !== agentId || page.error || page.gap || page.staleCursor) return false;
    return page.entries.some(entry => entry.turnId === turnId && entry.item.type === "user_message" &&
      (entry.item.messageId === messageId || entry.item.clientMessageId === messageId));
  } catch {
    // A newer turn, a missing history page, or an unavailable daemon cannot release capacity.
    return false;
  }
}

/** delivered: the session took this message and answered in its turn. refused: the history has another
 * message under the same ID. Paseo compares a message with the earlier one of its ID before taking it,
 * so this one never arrives. */
export type MessageFate = "delivered" | "refused";

const PAGE_ENTRIES = 200;
const MAX_PAGES = 50;
const MAX_READ_MS = 5_000;
/** After a read that failed or took too long. Every refresh of the team asks again, under its lock. */
const RETRY_AFTER_MS = 60_000;
/** Paseo 0.16.1 to 0.22.4 remember the ID of a delivered message for good, later versions for 14 days.
 * After that a new message under the old ID could be on its way. */
const ID_REMEMBERED_MS = 13 * 24 * 60 * 60_000;
/** How Paseo names the row of another session's message. */
const AGENT_MESSAGE_CALL = "paseo-agent-message:";
/** Paseo writes a failed turn, and a start the provider refused, as if the session had said it. */
const SYSTEM_ERROR = "[System Error]";
/** What Paseo leaves in place of the rest of a long text (from about 32,000 characters on). */
const CUT_TEXT = "…[truncated";

type Item = { type: string; text?: string; messageId?: string; clientMessageId?: string; callId?: string;
  agentMessage?: { event?: string; text?: string } };

/** The turn that took the message, while its answer is awaited. */
type Taken = { turnId: string; timestamp: string };
/** What was read without an answer, per session, so the next look reads only what is new. */
type Searched = { message: string; epoch: string; through: number; notBefore: number; taken: Taken | null };
const searched = new Map<string, Searched>();

const sameText = (text: string, digest: string) => createHash("sha256").update(text).digest("hex") === digest;

/** Whether this row is the message of that ID, and if so whether its text is the one looked for.
 * Paseo keeps another session's message apart from what it adds, so a different text there is a
 * different message, unless it is a launch prompt, which sessions.ts sends with notes the digest does
 * not cover. A user's row may carry additions or lose outer spaces, so there a mismatch says nothing.
 * Of a text that was cut nothing is known: even an equal one may be a copy of what was left. */
function compare(item: Item, message: { id: string; digest: string }): "same" | "different" | "unclear" | null {
  if (item.type === "tool_call") {
    if (item.callId !== AGENT_MESSAGE_CALL + message.id) return null;
    const text = item.agentMessage?.event === "message" ? item.agentMessage.text : undefined;
    if (typeof text !== "string" || text.includes(CUT_TEXT)) return "unclear";
    if (sameText(text, message.digest)) return "same";
    return splitTeamLaunchPrompt(text) ? "unclear" : "different";
  }
  if (item.type !== "user_message" || (item.messageId !== message.id && item.clientMessageId !== message.id)) return null;
  const text = item.text ?? "";
  if (text.includes(CUT_TEXT)) return "unclear";
  return sameText(text, message.digest) || sameText(text.trim(), message.digest) ? "same" : "unclear";
}

/** Only what a model itself produces. Paseo puts messages, notices, its own errors and provider
 * switches into the same history, and later versions may add more. */
function isOwnOutput(item: Item): boolean {
  if (item.type === "assistant_message") return !!item.text?.trim() && !item.text.startsWith(SYSTEM_ERROR);
  return item.type === "reasoning" || (item.type === "tool_call" && !item.agentMessage && !item.callId?.startsWith("paseo-"));
}

/**
 * What the session's history shows about a message, or null while it shows nothing certain. An ID
 * that is not there proves nothing: Paseo may still hold the message in the session's queue. Neither
 * does the row alone: Paseo also records a user's message whose turn the provider refused to start,
 * without a turn. (It records no row for another session's message then.) So a message counts as
 * delivered only when its row has a turn and the session answered later in that very turn.
 * The caller has seen the session at rest. No text is kept or sent elsewhere.
 */
export async function findTeamMessage(paseo: Paseo, agentId: string, message: { id: string; digest: string }, clock: () => number = Date.now): Promise<MessageFate | null> {
  const key = message.id + " " + message.digest;
  const kept = searched.get(agentId);
  const before = kept?.message === key ? kept : null;
  const started = clock();
  if (before && started < before.notBefore) return null;
  const postpone = () => {
    searched.set(agentId, { message: key, epoch: before?.epoch ?? "", through: before?.through ?? -1, notBefore: clock() + RETRY_AFTER_MS, taken: before?.taken ?? null });
    return null;
  };
  const recent = (timestamp: string) => clock() - Date.parse(timestamp) < ID_REMEMBERED_MS;
  const settled = (fate: MessageFate) => { searched.delete(agentId); return fate; };
  try {
    const timeline = paseo.agents.ref(agentId).timeline;
    const read = (options: Parameters<typeof timeline.refetch>[0]) => within(timeline.refetch(options), started + MAX_READ_MS - clock());
    let page = await read({ direction: "tail", limit: PAGE_ENTRIES, projection: "canonical" });
    const { epoch } = page;
    const known = before?.epoch === epoch ? before : null;
    const through = known?.through ?? -1;
    const newest = Math.max(through, page.entries.at(-1)?.seqEnd ?? -1);
    const keep = (taken: Taken | null) => { searched.set(agentId, { message: key, epoch, through: newest, notBefore: 0, taken }); return null; };
    /** Turns in which the session said or did something after the row now looked at. */
    const answered = new Set<string>();
    for (let pages = 1; ; pages++) {
      if (page.agentId !== agentId || page.error || page.gap || page.staleCursor || page.epoch !== epoch) return postpone();
      for (const entry of [...page.entries].reverse()) {
        if (entry.seqEnd <= through) break;
        const item = entry.item as Item;
        const match = compare(item, message);
        if (!match) {
          if (entry.turnId && isOwnOutput(item)) answered.add(entry.turnId);
          continue;
        }
        if (!recent(entry.timestamp)) return keep(null);
        if (match === "different") return settled("refused");
        if (match === "unclear" || !entry.turnId) return keep(null);
        return answered.has(entry.turnId) ? settled("delivered") : keep({ turnId: entry.turnId, timestamp: entry.timestamp });
      }
      if (!page.hasOlder || pages >= MAX_PAGES || (page.entries[0]?.seqStart ?? 0) <= through) {
        const taken = known?.taken ?? null;
        return taken && answered.has(taken.turnId) && recent(taken.timestamp) ? settled("delivered") : keep(taken);
      }
      if (!page.startCursor || clock() - started >= MAX_READ_MS) return postpone();
      page = await read({ direction: "before", cursor: page.startCursor, limit: PAGE_ENTRIES, projection: "canonical" });
    }
  } catch { return postpone(); }
}

/** A daemon that does not answer must not hold the team's lock any longer than a slow one. */
async function within<T>(reading: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([reading, new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error("timeout")), Math.max(0, ms)); })]);
  } finally { clearTimeout(timer); }
}
