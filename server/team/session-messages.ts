// The messages a team session received, read from its own Paseo timeline when they are asked for.
// Nothing is copied into the team record: Paseo keeps the originals, also after a compaction.
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type { Activity } from "./briefing-log";
import { splitTeamLaunchPrompt } from "../../shared/team/launch-prompt";
import { CALL_RESULTS_PREFIX } from "./remote-protocol";
import { LIMIT_MESSAGE_PREFIX, REBRIEF_MESSAGE_PREFIX, STOP_MESSAGE_PREFIX } from "./sessions";

type Paseo = PluginHandlerContext["paseo"];

export interface SessionMessage {
  id: string;
  at: string;
  text: string;
  /** The agent that sent it; null for the user. */
  senderAgentId: string | null;
}

export interface SessionMessages {
  /** Newest first. */
  messages: SessionMessage[];
  /** False when the history could not be read back to its start. */
  complete: boolean;
  activity: Activity;
}

const PAGE_ENTRIES = 200;
const MAX_PAGES = 50;
const MAX_READ_MS = 5_000;

type Item = { type: string; name?: string; mcp?: { tool?: string }; text?: string; messageId?: string; clientMessageId?: string; callId?: string;
  agentMessage?: { event?: string; text?: string; sender?: { id?: string } } };

/** Atrium's own messages: they repeat what the briefing says or answer a tool call. */
function isOperational(ids: readonly (string | undefined)[], text: string, ownIds: readonly string[]): boolean {
  return splitTeamLaunchPrompt(text) !== null || text.startsWith("<paseo-system") ||
    ids.some(id => !!id && (ownIds.includes(id) || [REBRIEF_MESSAGE_PREFIX, CALL_RESULTS_PREFIX, STOP_MESSAGE_PREFIX, LIMIT_MESSAGE_PREFIX].some(prefix => id.startsWith(prefix))));
}

/** A tool call that is the session's own work: not a message, a team tool or the search for one. */
export function isWork(value: unknown): boolean {
  const item = value as Item;
  return item.type === "tool_call" && !item.agentMessage && !/(^|_)(team_[a-z_]+|ToolSearch)$/.test(item.mcp?.tool ?? item.name ?? "");
}

export function toMessage(entry: { seqStart: number; timestamp: string; item: unknown }, ownIds: readonly string[] = []): SessionMessage | null {
  const item = entry.item as Item;
  if (item.type === "user_message") {
    const text = item.text?.trim() ?? "";
    if (!text || isOperational([item.messageId, item.clientMessageId], text, ownIds)) return null;
    return { id: item.messageId ?? item.clientMessageId ?? `entry-${entry.seqStart}`, at: entry.timestamp, text, senderAgentId: null };
  }
  // Another session's message. Paseo's notices (finished, closed, errored, permission) look alike.
  const message = item.type === "tool_call" ? item.agentMessage : undefined;
  const text = message?.text?.trim() ?? "";
  if (message?.event !== "message" || !text || splitTeamLaunchPrompt(text)) return null;
  return { id: item.callId ?? `entry-${entry.seqStart}`, at: entry.timestamp, text, senderAgentId: message.sender?.id ?? "unknown" };
}

/** ownIds: message IDs of the launch prompt. Null when the timeline cannot be read at all. */
export async function readSessionMessages(paseo: Paseo, agentId: string, ownIds: readonly string[], clock: () => number = Date.now): Promise<SessionMessages | null> {
  const found = new Map<string, SessionMessage>();
  const activity: Activity = { epoch: "", messageSeq: 0, workSeq: 0 };
  const result = (complete: boolean): SessionMessages => ({ messages: [...found.values()], complete, activity });
  const deadline = clock() + MAX_READ_MS;
  try {
    const timeline = paseo.agents.ref(agentId).timeline;
    let page = await timeline.refetch({ direction: "tail", limit: PAGE_ENTRIES, projection: "canonical" });
    const epoch = activity.epoch = page.epoch;
    for (let pages = 1; ; pages++) {
      if (page.agentId !== agentId || page.error || page.gap || page.staleCursor || page.epoch !== epoch) return pages === 1 ? null : result(false);
      for (const entry of [...page.entries].reverse()) {
        const message = toMessage(entry, ownIds);
        if (message) activity.messageSeq = Math.max(activity.messageSeq, entry.seqStart);
        if (isWork(entry.item)) activity.workSeq = Math.max(activity.workSeq, entry.seqStart);
        if (message && !found.has(message.id)) found.set(message.id, message);
      }
      if (!page.hasOlder) return result(true);
      if (!page.startCursor || pages >= MAX_PAGES || clock() >= deadline) return result(false);
      page = await timeline.refetch({ direction: "before", cursor: page.startCursor, limit: PAGE_ENTRIES, projection: "canonical" });
    }
  } catch { return found.size ? result(false) : null; }
}
