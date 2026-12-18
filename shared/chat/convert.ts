import { hasLocalParentHost } from "../agent-family";
import type { ChatItem } from "./rpc";

type TimelineEntry = {
  item: {
    type?: string;
    text?: unknown;
    callId?: unknown;
    name?: unknown;
    status?: unknown;
    items?: unknown;
    message?: unknown;
    pluginId?: unknown;
    id?: unknown;
    kind?: unknown;
    messageId?: unknown;
    detail?: unknown;
    agentMessage?: unknown;
  } | null | undefined;
  seqStart: number;
  timestamp: string;
  /** Present on projected history entries, absent on live updates. */
  seqEnd?: number;
};
type AgentWithLabels = {
  id: string;
  labels?: Readonly<Record<string, string>>;
};
type ChatLink = {
  agentId: string;
  parentAgentId: string | null;
  rootAgentId: string;
  childAgentIds: string[];
};

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function stringOrEmpty(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** Longest tool summary sent to clients; a pane shows one line of it. */
export const TOOL_SUMMARY_MAX = 300;

function clip(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > TOOL_SUMMARY_MAX ? `${line.slice(0, TOOL_SUMMARY_MAX - 1)}…` : line;
}

function lineCount(text: unknown): number {
  return typeof text === "string" && text.length > 0 ? text.split("\n").length : 0;
}

/** Lines a unified diff adds and removes, file headers aside. */
export function diffCounts(diff: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++") || line.startsWith("---")) continue;
    if (line.startsWith("+")) added++;
    else if (line.startsWith("-")) removed++;
  }
  return { added, removed };
}

/** A tool call's detail, cut down to what a pane shows: its type, one line, and edit counts. */
export function toolSummary(detail: unknown): ChatItem["tool"] {
  const d = record(detail);
  const type = stringOrEmpty(d?.type);
  if (!d || !type) return undefined;
  const pick = (...keys: string[]) => {
    for (const key of keys) {
      const value = d[key];
      if (typeof value === "string" && value.trim()) return clip(value);
    }
    return undefined;
  };
  const out: NonNullable<ChatItem["tool"]> = { type };
  let summary: string | undefined;
  switch (type) {
    case "shell":
      summary = pick("command");
      break;
    case "read":
    case "write":
      summary = pick("filePath");
      break;
    case "edit": {
      summary = pick("filePath");
      const counts = typeof d.unifiedDiff === "string" && d.unifiedDiff
        ? diffCounts(d.unifiedDiff)
        : { added: lineCount(d.newString), removed: lineCount(d.oldString) };
      if (counts.added || counts.removed) Object.assign(out, counts);
      break;
    }
    case "search":
      summary = pick("query");
      break;
    case "fetch":
      summary = pick("url");
      break;
    case "sub_agent":
      summary = pick("description", "subAgentType");
      break;
    case "plain_text":
      summary = pick("label", "text");
      break;
    case "worktree_setup":
      summary = pick("branchName", "worktreePath");
      break;
    default:
      // plan, unknown and types added later: the name is enough.
      break;
  }
  return summary ? { ...out, summary } : out;
}

/** `text` of a plugin row without pluginId/kind, and of an unknown item without a type. */
export const PLUGIN_FALLBACK_TEXT = "Plugin";
export const UNKNOWN_FALLBACK_TEXT = "Unknown timeline item";
/** `text` of a compaction row; servers before `code` existed sent only this. */
export const COMPACTED_FALLBACK_TEXT = "Context compacted";
export const COMPACTING_FALLBACK_TEXT = "Compacting context";

/**
 * Converts a projected history entry or a live timeline event to a display row. Tool, compaction,
 * plugin and unknown rows carry structured fields (`toolName`/`status`, `code`) that current
 * clients word in the user's language. `text` keeps the English line older clients show: the
 * client bundle comes from the daemon's plugin catalog, so after a plugin update an app still
 * running the previous bundle can talk to this server until it reloads.
 */
export function toChatItem({ item, seqStart, timestamp, seqEnd }: TimelineEntry): ChatItem {
  const base: Pick<ChatItem, "id" | "seq" | "at" | "projected"> = {
    id: String(seqStart),
    seq: seqStart,
    at: timestamp,
    ...(typeof seqEnd === "number" ? { projected: true } : {}),
  };
  switch (item?.type) {
    case "user_message":
      return { ...base, kind: "user", text: stringOrEmpty(item.text) };
    case "assistant_message": {
      const messageId = stringOrEmpty(item.messageId);
      return { ...base, kind: "assistant", text: stringOrEmpty(item.text), ...(messageId ? { messageId } : {}) };
    }
    case "reasoning":
      return { ...base, kind: "reasoning", text: stringOrEmpty(item.text) };
    case "tool_call": {
      const callId = stringOrEmpty(item.callId);
      const toolName = stringOrEmpty(item.name) || undefined;
      const status = stringOrEmpty(item.status) || undefined;
      if (toolName === "agent_message") {
        const message = record(item.agentMessage);
        const detail = record(item.detail);
        const sender = record(message?.sender) ?? record(detail?.sender);
        const text = typeof message?.text === "string" ? message.text : stringOrEmpty(detail?.text);
        const senderName = stringOrEmpty(sender?.title) || stringOrEmpty(sender?.id) || stringOrEmpty(detail?.senderName);
        if (text) return {
          ...base, id: callId ? `tool:${callId}` : base.id, kind: "user", text,
          ...(senderName ? { senderName } : {}),
        };
      }
      const label = toolName ?? "Tool";
      return {
        ...base,
        id: callId ? `tool:${callId}` : base.id,
        kind: "tool",
        text: status ? `${label} (${status})` : label,
        toolName,
        status,
        ...((tool) => (tool ? { tool } : {}))(toolSummary(item.detail)),
      };
    }
    case "todo": {
      const tasks = (Array.isArray(item.items) ? item.items : []).slice(0, 200)
        .map((task) => ({ text: stringOrEmpty(record(task)?.text), done: record(task)?.completed === true }));
      return {
        ...base,
        kind: "status",
        text: tasks.map((task) => `- [${task.done ? "x" : " "}] ${task.text}`).join("\n"),
        todos: tasks,
      };
    }
    case "error":
      return { ...base, kind: "status", text: stringOrEmpty(item.message), error: true };
    case "notification":
      return { ...base, kind: "status", text: stringOrEmpty(item.message) };
    case "compaction":
      return item.status === "completed"
        ? { ...base, kind: "status", text: COMPACTED_FALLBACK_TEXT, code: "compacted" }
        : { ...base, kind: "status", text: COMPACTING_FALLBACK_TEXT, code: "compacting" };
    case "plugin": {
      const pluginId = stringOrEmpty(item.pluginId);
      const id = stringOrEmpty(item.id);
      return {
        ...base,
        id: pluginId && id ? JSON.stringify([pluginId, id]) : base.id,
        kind: "other",
        text: [pluginId, stringOrEmpty(item.kind)].filter(Boolean).join(": ") || PLUGIN_FALLBACK_TEXT,
        code: "plugin",
      };
    }
    default:
      // The raw type name is data, shown under a translated "unknown item" label.
      return { ...base, kind: "other", text: stringOrEmpty(item?.type) || UNKNOWN_FALLBACK_TEXT, code: "unknown" };
  }
}

/**
 * Computes links from this daemon's directory, including relatives outside the requested set.
 * `hostId` is the daemon's own host id (null when it could not be determined).
 */
export function computeChatLinks(
  agentIds: readonly string[],
  agents: readonly AgentWithLabels[],
  hostId: string | null = null,
): ChatLink[] {
  const parents = new Map<string, string>();
  const children = new Map<string, string[]>();
  for (const agent of agents) {
    if (!hasLocalParentHost(agent, hostId ?? undefined)) continue;
    const { id, labels } = agent;
    const parent = labels?.["paseo.parent-agent-id"]?.trim();
    if (!parent || parent === id) continue;
    parents.set(id, parent);
    const siblings = children.get(parent) ?? [];
    siblings.push(id);
    children.set(parent, siblings);
  }

  function findRoot(agentId: string): string {
    const visited = new Map<string, number>();
    let current = agentId;
    while (true) {
      const cycleStart = visited.get(current);
      if (cycleStart !== undefined) {
        // Give every agent reaching the same malformed cycle a consistent group.
        return [...visited.keys()].slice(cycleStart).sort()[0];
      }
      visited.set(current, visited.size);
      const parent = parents.get(current);
      if (!parent) return current;
      current = parent;
    }
  }

  return [...new Set(agentIds)].map((agentId) => ({
    agentId,
    parentAgentId: parents.get(agentId) ?? null,
    rootAgentId: findRoot(agentId),
    childAgentIds: children.get(agentId)?.sort() ?? [],
  }));
}
