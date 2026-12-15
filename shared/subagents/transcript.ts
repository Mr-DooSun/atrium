// What a built-in subagent said and did, for the read-only subagent panel. The daemon streams a
// subagent's inner timeline on the same `agent.provider_subagents.update` events the sidebar
// already listens to (`kind: "timeline"`), but plugins have no way to read that history back
// later, so the server keeps what it sees here: per subagent, the latest rows as chat rows.
// Pure logic, no Paseo runtime.
import { toChatItem } from "../chat/convert";
import type { ChatItem } from "../chat/rpc";

/** Rows kept per subagent; older ones fall off the top (the panel says so). With the limits below,
 *  a busy plugin server keeps a few MB at most. */
export const TRANSCRIPT_MAX_ROWS = 200;
/** Subagents kept at once; the least recently heard from goes first. */
export const TRANSCRIPT_MAX_SUBAGENTS = 20;
/** A finished subagent's rows stay this long after its last news (its panel may still be open). */
export const TRANSCRIPT_KEEP_MS = 30 * 60_000;
/** Longest text kept in one row; a longer one keeps its end. */
export const TRANSCRIPT_MAX_TEXT = 4_000;

/** One `kind: "timeline"` event of the provider subagent stream. */
export type TranscriptEvent = { item: unknown; seq: number; epoch?: string | null; timestamp?: string | null };

export type Transcript = {
  epoch: string | null;
  /** Ascending by seq, unique by id. Streamed chunks of one reply are joined into one row. */
  items: ChatItem[];
  /** Whether the first row of the subagent's timeline was seen and is still kept. */
  fromStart: boolean;
  /** Local time of the last event, ms. */
  touchedAt: number;
};

const JOINED: ReadonlySet<ChatItem["kind"]> = new Set(["assistant", "reasoning"]);

/** A streamed chunk that continues the row before it (same kind, same message). */
function continues(last: ChatItem | undefined, item: ChatItem): last is ChatItem {
  if (!last || !JOINED.has(item.kind) || last.kind !== item.kind) return false;
  return !(last.messageId && item.messageId && last.messageId !== item.messageId);
}

function clipText(text: string): string {
  return text.length > TRANSCRIPT_MAX_TEXT ? `…${text.slice(text.length - TRANSCRIPT_MAX_TEXT + 1)}` : text;
}

const keyOf = (parentId: string, subagentId: string) => `${parentId}\n${subagentId}`;

export class TranscriptBuffer {
  private readonly transcripts = new Map<string, Transcript>();

  /**
   * Adds one timeline event. Returns the rows it changed (new, or updated in place), or `reset`
   * when the subagent's timeline started over (a new epoch): the caller re-sends the whole thing.
   */
  append(parentId: string, subagentId: string, event: TranscriptEvent, now: number): { reset: boolean; rows: ChatItem[] } {
    if (!parentId || !subagentId || !Number.isFinite(event.seq)) return { reset: false, rows: [] };
    const key = keyOf(parentId, subagentId);
    const epoch = event.epoch ?? null;
    let transcript = this.transcripts.get(key);
    let reset = false;
    if (transcript && epoch !== null && transcript.epoch !== null && transcript.epoch !== epoch) {
      this.transcripts.delete(key);
      transcript = undefined;
      reset = true;
    }
    if (!transcript) {
      transcript = { epoch, items: [], fromStart: event.seq <= 1, touchedAt: now };
    } else {
      // Re-inserted so the map's order is least recently heard from first.
      this.transcripts.delete(key);
    }
    transcript.epoch ??= epoch;
    transcript.touchedAt = now;
    this.transcripts.set(key, transcript);
    const at = event.timestamp ?? new Date(now).toISOString();
    const row = toChatItem({ item: event.item as Parameters<typeof toChatItem>[0]["item"], seqStart: event.seq, timestamp: at });
    row.text = clipText(row.text);
    const items = transcript.items;
    let changed: ChatItem;
    const same = items.findIndex((existing) => existing.id === row.id);
    if (same >= 0) {
      // A tool call's status update: in place, at the seq it first had.
      changed = { ...row, seq: items[same].seq };
      items[same] = changed;
    } else if (items.length > 0 && row.seq < items[items.length - 1].seq) {
      // Out of order (rare): insert where it belongs.
      const at = items.findIndex((existing) => existing.seq > row.seq);
      items.splice(at, 0, row);
      changed = row;
    } else {
      const last = items[items.length - 1];
      if (continues(last, row)) {
        changed = { ...last, text: clipText(last.text + row.text), ...(row.messageId ? { messageId: row.messageId } : {}) };
        items[items.length - 1] = changed;
      } else {
        items.push(row);
        changed = row;
      }
    }
    if (items.length > TRANSCRIPT_MAX_ROWS) {
      items.splice(0, items.length - TRANSCRIPT_MAX_ROWS);
      transcript.fromStart = false;
    }
    while (this.transcripts.size > TRANSCRIPT_MAX_SUBAGENTS) {
      const oldest = this.transcripts.keys().next().value;
      if (oldest === undefined) break;
      this.transcripts.delete(oldest);
    }
    return { reset, rows: [changed] };
  }

  get(parentId: string, subagentId: string): Transcript | undefined {
    return this.transcripts.get(keyOf(parentId, subagentId));
  }

  /** Drops what a parent's subagents said (the parent was archived or deleted). */
  forgetParent(parentId: string): void {
    for (const key of [...this.transcripts.keys()]) if (key.startsWith(`${parentId}\n`)) this.transcripts.delete(key);
  }

  /** Drops transcripts quiet for TRANSCRIPT_KEEP_MS, unless `keep` says one is still wanted. */
  expire(now: number, keep: (parentId: string, subagentId: string) => boolean): void {
    for (const [key, transcript] of [...this.transcripts]) {
      if (now - transcript.touchedAt < TRANSCRIPT_KEEP_MS) continue;
      const [parentId, subagentId] = key.split("\n");
      if (!keep(parentId, subagentId)) this.transcripts.delete(key);
    }
  }

  clear(): void {
    this.transcripts.clear();
  }

  get size(): number {
    return this.transcripts.size;
  }
}
