import { createHash } from "node:crypto";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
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

/** delivered: the history has this message. refused: it has another message under the same ID. Paseo
 * compares a message with the earlier one of its ID before taking it, so this one never arrives. */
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

type Item = { type: string; text?: string; messageId?: string; clientMessageId?: string; callId?: string;
  agentMessage?: { event?: string; text?: string } };

/** What was read without an answer, per session, so the next look reads only what is new. */
type Searched = { message: string; epoch: string; through: number; notBefore: number };
const searched = new Map<string, Searched>();

const sameText = (text: string, digest: string) => createHash("sha256").update(text).digest("hex") === digest;

/** Whether this row is the message of that ID, and if so whether its text is the one looked for.
 * Paseo keeps another session's message apart from what it adds, so a different text there is a
 * different message. A user's row may carry additions (the notes under a launch prompt) or lose
 * outer spaces, so there a mismatch says nothing. */
function compare(item: Item, message: { id: string; digest: string }): "same" | "different" | "unclear" | null {
  if (item.type === "tool_call") {
    if (item.callId !== AGENT_MESSAGE_CALL + message.id) return null;
    if (item.agentMessage?.event !== "message" || typeof item.agentMessage.text !== "string") return "unclear";
    return sameText(item.agentMessage.text, message.digest) ? "same" : "different";
  }
  if (item.type !== "user_message" || (item.messageId !== message.id && item.clientMessageId !== message.id)) return null;
  const text = item.text ?? "";
  return sameText(text, message.digest) || sameText(text.trim(), message.digest) ? "same" : "unclear";
}

/** Output of the session itself, unlike the messages and notices Paseo puts into its history. */
const isOwnOutput = (item: Item) => item.type !== "user_message" && !(item.type === "tool_call" && (!!item.agentMessage || !!item.callId?.startsWith("paseo-")));

/**
 * What the session's history shows about a message, or null while it shows nothing certain. An ID
 * that is not there proves nothing: Paseo may still hold the message in the session's queue. Only a
 * row that is there counts, so a history read in part can miss an answer but never give a wrong one.
 * The caller has seen the session at rest. No text is kept or sent elsewhere.
 */
export async function findTeamMessage(paseo: Paseo, agentId: string, message: { id: string; digest: string }, clock: () => number = Date.now): Promise<MessageFate | null> {
  const key = message.id + " " + message.digest;
  const kept = searched.get(agentId);
  const before = kept?.message === key ? kept : null;
  const started = clock();
  if (before && started < before.notBefore) return null;
  const postpone = () => { searched.set(agentId, { message: key, epoch: before?.epoch ?? "", through: before?.through ?? -1, notBefore: clock() + RETRY_AFTER_MS }); return null; };
  try {
    const timeline = paseo.agents.ref(agentId).timeline;
    const read = (options: Parameters<typeof timeline.refetch>[0]) => within(timeline.refetch(options), started + MAX_READ_MS - clock());
    let page = await read({ direction: "tail", limit: PAGE_ENTRIES, projection: "canonical" });
    const { epoch } = page;
    const through = before?.epoch === epoch ? before.through : -1;
    const newest = page.entries.at(-1)?.seqEnd ?? -1;
    let answered = false;
    for (let pages = 1; ; pages++) {
      if (page.agentId !== agentId || page.error || page.gap || page.staleCursor || page.epoch !== epoch) return postpone();
      for (const entry of [...page.entries].reverse()) {
        if (entry.seqEnd <= through) break;
        const item = entry.item as Item;
        const match = compare(item, message);
        if (!match) { answered ||= isOwnOutput(item); continue; }
        const recent = clock() - Date.parse(entry.timestamp) < ID_REMEMBERED_MS;
        if (recent && match === "different") { searched.delete(agentId); return "refused"; }
        // Without any output after it, its turn may be about to start: look again next time.
        if (recent && match === "same") { if (answered) searched.delete(agentId); return answered ? "delivered" : null; }
        searched.set(agentId, { message: key, epoch, through: newest, notBefore: 0 });
        return null;
      }
      if (!page.hasOlder || pages >= MAX_PAGES || (page.entries[0]?.seqStart ?? 0) <= through) {
        searched.set(agentId, { message: key, epoch, through: newest, notBefore: 0 });
        return null;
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
