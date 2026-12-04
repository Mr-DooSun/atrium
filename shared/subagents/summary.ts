// What the sidebar shows under a parent agent for its built-in subagents: a store fed by provider
// subagent events (authoritative) and by the parent's timeline tail (seed), and the per-parent
// summary with the retention rules from docs/design/subagent-rows.md. Pure logic, no Paseo runtime.
import {
  SUBAGENT_DONE_LINE_MS,
  SUBAGENT_DONE_MAX,
  SUBAGENT_FAILED_ROW_MS,
  SUBAGENT_RUNNING_VISIBLE,
  type SubagentRow,
  type SubagentSummary,
} from "./rpc";

/** Longest row label sent to clients. */
export const SUBAGENT_LABEL_MAX = 120;
/** Most failed rows drawn per parent; older ones fold into the done line early. */
export const SUBAGENT_FAILED_VISIBLE = 20;

export type SubagentStatus = "running" | "completed" | "failed" | "canceled";

/** The fields of a provider subagent descriptor (`agent.provider_subagents.update` upsert) used here. */
export type ProviderSubagent = {
  id: string;
  parentAgentId: string;
  provider: string;
  title?: string | null;
  description?: string | null;
  status: SubagentStatus;
  createdAt?: string | null;
  updatedAt?: string | null;
  toolCallId?: string | null;
  parentSubagentId?: string | null;
};

/** One projected timeline entry of the parent, as `timeline.refetch` returns it. */
export type TimelineSeedEntry = { item: unknown; timestamp?: string };

type Entry = {
  /** The tool callId: the provider's toolCallId, or its id when it has none. */
  key: string;
  /** The provider descriptor id, which differs from the callId for Codex. */
  providerId?: string;
  provider?: string;
  title?: string;
  description?: string;
  status: SubagentStatus;
  /** Who set the status last: provider events win over the timeline. */
  source: "provider" | "timeline";
  /**
   * A provider `running` from before the event stream was re-established: its finish may have
   * been missed, so the next timeline seed may finish it. A new provider event clears it.
   */
  stale?: boolean;
  /** Launch time, ms. */
  createdAt?: number;
  /** Finish time, ms; set whenever status is not running. */
  finishedAt?: number;
};

type Parent = Map<string, Entry>;

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function text(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const line = value.replace(/\s+/g, " ").trim();
  return line || undefined;
}

function time(value: unknown): number | undefined {
  if (typeof value !== "string") return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : undefined;
}

function isStatus(value: unknown): value is SubagentStatus {
  return value === "running" || value === "completed" || value === "failed" || value === "canceled";
}

function clip(line: string): string {
  return line.length > SUBAGENT_LABEL_MAX ? `${line.slice(0, SUBAGENT_LABEL_MAX - 1)}…` : line;
}

/** Codex's generic name for its wait and close calls, which carry no task. */
const CODEX_GENERIC_TITLE = "Sub-agent";

/**
 * The row text: Claude shows `title · description`, Codex its title only (its description is an
 * id such as `sleep_one`). Undefined when nothing usable is left, so the row is not shown.
 */
export function subagentLabel(provider: string | undefined, title?: string, description?: string): string | undefined {
  if (provider === "codex") {
    if (!title || (title === CODEX_GENERIC_TITLE && !description)) return undefined;
    return clip(title);
  }
  const parts = [title, description].filter((part): part is string => !!part);
  return parts.length ? clip(parts.join(" · ")) : undefined;
}

function label(entry: Entry): string | undefined {
  return subagentLabel(entry.provider, entry.title, entry.description);
}

function iso(ms: number | undefined): string | undefined {
  return ms === undefined ? undefined : new Date(ms).toISOString();
}

/**
 * Reads a timeline tool call as a subagent launch. Accepts `detail.type: "sub_agent"`, and the
 * transient first emission (`detail.type: "unknown"`) only when its input names the task. The
 * `name: "tool"` failed duplicate that follows a cancel has no input, so it is never read.
 */
export function timelineSubagent(item: unknown): {
  callId: string;
  status: SubagentStatus;
  title?: string;
  description?: string;
} | undefined {
  const row = record(item);
  if (row?.type !== "tool_call") return undefined;
  const callId = text(row.callId);
  if (!callId || !isStatus(row.status)) return undefined;
  const detail = record(row.detail);
  if (detail?.type === "sub_agent") {
    return { callId, status: row.status, title: text(detail.subAgentType), description: text(detail.description) };
  }
  if (detail?.type === "unknown") {
    const input = record(detail.input);
    const title = text(input?.subagent_type);
    const description = text(input?.description);
    if (!title && !description) return undefined;
    return { callId, status: row.status, title, description };
  }
  return undefined;
}

export class SubagentStore {
  private readonly parents = new Map<string, Parent>();

  private parent(parentId: string): Parent {
    let parent = this.parents.get(parentId);
    if (!parent) {
      parent = new Map();
      this.parents.set(parentId, parent);
    }
    return parent;
  }

  private setStatus(entry: Entry, status: SubagentStatus, finishedAt: number) {
    if (status === "running") {
      entry.finishedAt = undefined;
    } else if (entry.status !== status || entry.finishedAt === undefined) {
      entry.finishedAt = finishedAt;
    }
    entry.status = status;
  }

  /** Applies a provider descriptor. Returns the parent id it changed, if any. */
  upsertProvider(subagent: ProviderSubagent, now: number): string | undefined {
    const key = text(subagent.toolCallId) ?? text(subagent.id);
    const parentId = subagent.parentAgentId;
    if (!key || !parentId || !isStatus(subagent.status)) return undefined;
    if (subagent.parentSubagentId) {
      // Nested subagents are not shown in v1.
      const parent = this.parents.get(parentId);
      if (!parent?.delete(key)) return undefined;
      if (parent.size === 0) this.parents.delete(parentId);
      return parentId;
    }
    const parent = this.parent(parentId);
    const entry: Entry = parent.get(key) ?? { key, status: subagent.status, source: "provider" };
    entry.providerId = subagent.id;
    entry.provider = subagent.provider || entry.provider;
    entry.title = text(subagent.title) ?? entry.title;
    entry.description = text(subagent.description) ?? entry.description;
    entry.createdAt = time(subagent.createdAt) ?? entry.createdAt ?? now;
    entry.source = "provider";
    entry.stale = undefined;
    this.setStatus(entry, subagent.status, time(subagent.updatedAt) ?? now);
    parent.set(key, entry);
    return parentId;
  }

  /**
   * Call when the provider event stream is (re-)established: every running subagent may have
   * finished unseen, so the next timeline seed of its parent may finish it. Returns the parents
   * with a running subagent, the ones worth seeding again.
   */
  markStale(): string[] {
    const out: string[] = [];
    for (const [parentId, parent] of this.parents) {
      let running = false;
      for (const entry of parent.values()) {
        if (entry.status !== "running") continue;
        entry.stale = true;
        running = true;
      }
      if (running) out.push(parentId);
    }
    return out;
  }

  /**
   * The provider dropped a subagent. A running one is treated as completed now, so its row can't
   * stay stuck; a finished one keeps counting in the done line.
   */
  removeProvider(parentId: string, subagentId: string, now: number): string | undefined {
    const parent = this.parents.get(parentId);
    if (!parent) return undefined;
    for (const entry of parent.values()) {
      if (entry.providerId !== subagentId && entry.key !== subagentId) continue;
      if (entry.status !== "running") return undefined;
      entry.source = "provider";
      this.setStatus(entry, "completed", now);
      return parentId;
    }
    return undefined;
  }

  /**
   * Seeds a parent from its timeline tail. An item runs only when the timeline says so; any other
   * status is a finish at the entry timestamp. Provider status wins over the timeline, except a
   * stale `running` (see `markStale`). Returns whether anything was read.
   */
  seedTimeline(
    parentId: string,
    provider: string | undefined,
    entries: readonly TimelineSeedEntry[],
    now: number,
  ): boolean {
    let changed = false;
    for (const { item, timestamp } of entries) {
      const call = timelineSubagent(item);
      if (!call) continue;
      const at = time(timestamp) ?? now;
      const parent = this.parent(parentId);
      const existing = parent.get(call.callId);
      const entry: Entry = existing ?? { key: call.callId, status: call.status, source: "timeline", createdAt: at };
      entry.provider ??= provider;
      // The provider's label fields are the same task text; the timeline only fills gaps.
      entry.title ??= call.title;
      entry.description ??= call.description;
      const timelineWins = entry.source === "timeline" || (entry.stale === true && call.status !== "running");
      if (!existing || timelineWins) {
        entry.source = "timeline";
        entry.stale = undefined;
        this.setStatus(entry, call.status, at);
      }
      parent.set(call.callId, entry);
      changed = true;
    }
    return changed;
  }

  /** The sidebar summary for one parent, or null when nothing is left to show. */
  summarize(parentId: string, now: number): SubagentSummary | null {
    const parent = this.parents.get(parentId);
    if (!parent) return null;
    const running: (SubagentRow & { sort: number })[] = [];
    const failed: (SubagentRow & { sort: number })[] = [];
    let completed = 0;
    let foldedFailed = 0;
    // The done line, and every finish counted in it, lives until 30 min after the last finish.
    let lastFinish: number | undefined;
    for (const entry of parent.values()) {
      if (entry.status !== "running" && label(entry)) lastFinish = Math.max(lastFinish ?? -Infinity, entry.finishedAt ?? now);
    }
    const doneLive = lastFinish !== undefined && now - lastFinish < SUBAGENT_DONE_LINE_MS;
    for (const entry of parent.values()) {
      const text = label(entry);
      if (!text) continue;
      const base = { id: entry.key, label: text, ...(entry.title ? { type: entry.title } : {}) };
      if (entry.status === "running") {
        running.push({ ...base, status: "running", at: iso(entry.createdAt), sort: entry.createdAt ?? 0 });
        continue;
      }
      if (!doneLive) continue;
      const finishedAt = entry.finishedAt ?? now;
      if (entry.status === "failed") {
        if (now - finishedAt < SUBAGENT_FAILED_ROW_MS) {
          failed.push({ ...base, status: "failed", at: iso(finishedAt), sort: finishedAt });
        } else {
          foldedFailed++;
        }
      } else {
        completed++;
      }
    }
    const byTime = (a: { sort: number; id: string }, b: { sort: number; id: string }) =>
      a.sort - b.sort || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    running.sort(byTime);
    failed.sort(byTime);
    // Newest failures stay rows; any beyond the cap fold into the done line early.
    const overflow = Math.max(0, failed.length - SUBAGENT_FAILED_VISIBLE);
    foldedFailed += overflow;
    const failedRows = failed.slice(overflow);
    const strip = ({ sort: _sort, at, ...row }: SubagentRow & { sort: number }): SubagentRow =>
      at === undefined ? row : { ...row, at };
    const done = completed + foldedFailed > 0 && doneLive && lastFinish !== undefined
      ? {
          completed: Math.min(completed, SUBAGENT_DONE_MAX),
          failed: Math.min(foldedFailed, SUBAGENT_DONE_MAX),
          lastAt: new Date(lastFinish).toISOString(),
        }
      : null;
    if (running.length === 0 && failedRows.length === 0 && !done) return null;
    return {
      parentId,
      // The oldest stay put while newer ones queue behind "외 N개 실행 중"; newest last.
      running: running.slice(0, SUBAGENT_RUNNING_VISIBLE).map(strip),
      runningTotal: running.length,
      failed: failedRows.map(strip),
      done,
    };
  }

  /** Every parent with something to show. */
  summaries(now: number): SubagentSummary[] {
    const out: SubagentSummary[] = [];
    for (const parentId of this.parents.keys()) {
      const summary = this.summarize(parentId, now);
      if (summary) out.push(summary);
    }
    return out;
  }

  /**
   * Drops finished entries whose done line has expired (30 min after the parent's last finish),
   * trims finished entries to the count cap, and forgets empty parents. Returns the parent ids it
   * touched.
   */
  expire(now: number): string[] {
    const touched: string[] = [];
    for (const [parentId, parent] of this.parents) {
      let lastFinish: number | undefined;
      for (const entry of parent.values()) {
        if (entry.status !== "running") lastFinish = Math.max(lastFinish ?? -Infinity, entry.finishedAt ?? now);
      }
      let changed = false;
      if (lastFinish !== undefined && now - lastFinish >= SUBAGENT_DONE_LINE_MS) {
        for (const [key, entry] of parent) {
          if (entry.status !== "running") {
            parent.delete(key);
            changed = true;
          }
        }
      } else {
        changed = this.trim(parent) || changed;
      }
      if (parent.size === 0) this.parents.delete(parentId);
      if (changed) touched.push(parentId);
    }
    return touched;
  }

  /** Keeps the newest SUBAGENT_DONE_MAX completed and failed entries; the counts stop there anyway. */
  private trim(parent: Parent): boolean {
    const completed: Entry[] = [];
    const failed: Entry[] = [];
    for (const entry of parent.values()) {
      if (entry.status === "failed") failed.push(entry);
      else if (entry.status !== "running") completed.push(entry);
    }
    let changed = false;
    for (const list of [completed, failed]) {
      if (list.length <= SUBAGENT_DONE_MAX) continue;
      list.sort((a, b) => (a.finishedAt ?? 0) - (b.finishedAt ?? 0));
      for (const entry of list.slice(0, list.length - SUBAGENT_DONE_MAX)) parent.delete(entry.key);
      changed = true;
    }
    return changed;
  }

  forgetParent(parentId: string): boolean {
    return this.parents.delete(parentId);
  }

  parentIds(): string[] {
    return [...this.parents.keys()];
  }

  /** Parents with at least one running subagent, labelled or not. */
  runningParentIds(): string[] {
    const out: string[] = [];
    for (const [parentId, parent] of this.parents) {
      for (const entry of parent.values()) {
        if (entry.status === "running") {
          out.push(parentId);
          break;
        }
      }
    }
    return out;
  }

  clear(): void {
    this.parents.clear();
  }
}

/** Deep equality for two summaries (plain JSON data). */
export function sameSummary(a: SubagentSummary | null | undefined, b: SubagentSummary | null | undefined): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}
