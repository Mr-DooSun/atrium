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

/** Longest row label (and type) sent to clients. */
export const SUBAGENT_LABEL_MAX = 120;
/** Most failed rows drawn per parent; older ones fold into the done line early. */
export const SUBAGENT_FAILED_VISIBLE = 20;
/**
 * A running subagent with no provider or timeline news for this long is taken as finished
 * (completed, now). Claude and Codex report token use while a subagent works, so two quiet hours
 * mean a lost finish; a later provider event brings the row back.
 */
export const SUBAGENT_RUNNING_TTL_MS = 2 * 60 * 60_000;
/**
 * How long the provider must have been silent on a subagent it last reported running before a
 * timeline read may finish it. The timeline marks a background Claude subagent `completed` about
 * a second after launch, so its finish is no evidence while the provider still had news lately.
 * Providers send news on status and token changes, not as a heartbeat: a subagent waiting on a
 * long command is quiet that long, so this is a judgment, not proof.
 */
export const SUBAGENT_PROVIDER_QUIET_MS = 10 * 60_000;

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
  /** The tool callId: the provider's toolCallId, or its id until it has one. */
  key: string;
  /** The provider descriptor id, which differs from the callId for Codex. */
  providerId?: string;
  provider?: string;
  title?: string;
  description?: string;
  /** The row text; every stored entry has one (label-less calls are never stored). */
  label: string;
  status: SubagentStatus;
  /** Who set the status last: provider events win over the timeline. */
  source: "provider" | "timeline";
  /**
   * A provider `running` from before the event stream was re-established: its finish may have
   * been missed, so the next timeline seed may finish it. A new provider event clears it.
   */
  stale?: boolean;
  /** Store tick of the latest `markStale`; only a timeline read issued after it confirms the entry. */
  staleTick?: number;
  /** Launch time, ms. */
  createdAt?: number;
  /** Finish time, ms; set whenever status is not running. */
  finishedAt?: number;
  /** Local time of the last provider or timeline news, ms; drives SUBAGENT_RUNNING_TTL_MS. */
  seenAt: number;
  /** Store tick of the last provider news (see `SubagentStore.tick`). */
  providerTick?: number;
  /** Local time of the last provider news, ms; see SUBAGENT_PROVIDER_QUIET_MS. */
  providerAt?: number;
  /** Store tick of the timeline read that last set the status. */
  timelineTick?: number;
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
/** Tool names Claude's subagent launcher appears under. */
const SUBAGENT_TOOL_NAMES = new Set(["Agent", "Task"]);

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

/**
 * Reads a timeline tool call as a subagent launch. Accepts `detail.type: "sub_agent"`, and the
 * transient first emission (`detail.type: "unknown"`) only when it is plainly a subagent launch:
 * its input names a `subagent_type`, or the tool is `Agent`/`Task` with a description. Other
 * tools (a shell call with a `description`) and the `name: "tool"` failed duplicate that follows
 * a cancel are never read.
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
    const launcher = typeof row.name === "string" && SUBAGENT_TOOL_NAMES.has(row.name);
    if (!title && !(launcher && description)) return undefined;
    return { callId, status: row.status, title, description };
  }
  return undefined;
}

/** The raw callId of any timeline tool call, subagent or not. */
function toolCallId(item: unknown): string | undefined {
  const row = record(item);
  return row?.type === "tool_call" ? text(row.callId) : undefined;
}

export class SubagentStore {
  private readonly parents = new Map<string, Parent>();
  private clock = 0;

  /**
   * A point in the store's order of news. Take one right before issuing a timeline read and pass
   * it to `seedTimeline`: the read then can't undo provider news, or a later read's result, that
   * the store took in after that point.
   */
  tick(): number {
    return ++this.clock;
  }

  /**
   * The subagent a row id (its callId) or a provider id names under a parent: its callId, the
   * provider's id (which differs for Codex) and its status. Undefined once it is no longer tracked.
   */
  find(parentId: string, id: string): { key: string; providerId?: string; status: SubagentStatus } | undefined {
    const parent = this.parents.get(parentId);
    if (!parent) return undefined;
    let entry = parent.get(id);
    if (!entry) for (const candidate of parent.values()) if (candidate.providerId === id) entry = candidate;
    return entry ? { key: entry.key, providerId: entry.providerId, status: entry.status } : undefined;
  }

  private parent(parentId: string): Parent {
    let parent = this.parents.get(parentId);
    if (!parent) {
      parent = new Map();
      this.parents.set(parentId, parent);
    }
    return parent;
  }

  private dropEmpty(parentId: string) {
    if (this.parents.get(parentId)?.size === 0) this.parents.delete(parentId);
  }

  /** Applies a provider descriptor. Returns the parent id it changed, if any. */
  upsertProvider(subagent: ProviderSubagent, now: number): string | undefined {
    const providerId = text(subagent.id);
    const parentId = subagent.parentAgentId;
    const parent = this.parents.get(parentId);
    // A descriptor that drops its toolCallId again stays on the callId it had.
    let known: string | undefined;
    if (providerId && parent) for (const entry of parent.values()) if (entry.providerId === providerId) known = entry.key;
    const key = text(subagent.toolCallId) ?? known ?? providerId;
    if (!key || !parentId || !isStatus(subagent.status)) return undefined;
    // A descriptor first seen without its toolCallId was stored under its own id; move it over.
    let previous = parent?.get(key);
    if (parent && providerId && providerId !== key) {
      const early = parent.get(providerId);
      if (early) {
        parent.delete(providerId);
        previous = previous ? { ...early, ...previous, createdAt: early.createdAt ?? previous.createdAt } : early;
      }
    }
    if (subagent.parentSubagentId) {
      // Nested subagents are not shown in v1.
      if (!parent || !(previous || parent.has(key))) return undefined;
      parent.delete(key);
      this.dropEmpty(parentId);
      return parentId;
    }
    const provider = subagent.provider || previous?.provider;
    const title = text(subagent.title) ?? previous?.title;
    const description = text(subagent.description) ?? previous?.description;
    const label = subagentLabel(provider, title, description);
    if (!label) {
      if (previous && parent) {
        parent.delete(key);
        this.dropEmpty(parentId);
        return parentId;
      }
      return undefined;
    }
    const status = subagent.status;
    let finishedAt: number | undefined;
    if (status !== "running") {
      // An unchanged provider finish keeps its time; a finish only the timeline knew (stamped
      // with the launch time) or a new status takes the provider's.
      const kept = previous?.source === "provider" && previous.status === status ? previous.finishedAt : undefined;
      finishedAt = kept ?? time(subagent.updatedAt) ?? now;
    }
    const entry: Entry = {
      key,
      providerId,
      provider,
      title,
      description,
      label,
      status,
      source: "provider",
      createdAt: time(subagent.createdAt) ?? previous?.createdAt ?? now,
      finishedAt,
      seenAt: now,
      providerTick: this.tick(),
      providerAt: now,
      timelineTick: previous?.timelineTick,
    };
    this.parent(parentId).set(key, entry);
    return parentId;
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
      Object.assign(entry, { source: "provider", status: "completed", finishedAt: now, stale: undefined, seenAt: now, providerTick: this.tick(), providerAt: now });
      return parentId;
    }
    return undefined;
  }

  /**
   * Call when the provider event stream is (re-)established: every running subagent may have
   * finished unseen, so the next timeline seed of its parent may finish it. Returns the parents
   * with a running subagent, the ones worth seeding again.
   */
  markStale(): string[] {
    const out: string[] = [];
    const staleTick = this.tick();
    for (const [parentId, parent] of this.parents) {
      let running = false;
      for (const entry of parent.values()) {
        if (entry.status !== "running") continue;
        entry.stale = true;
        entry.staleTick = staleTick;
        running = true;
      }
      if (running) out.push(parentId);
    }
    return out;
  }

  /**
   * Seeds a parent from its timeline tail. An item runs only when the timeline says so; any other
   * status is a finish at the entry timestamp, and finishes older than the done line are not
   * brought back. Provider status wins over the timeline, except a stale `running` (see
   * `markStale`) the provider has been quiet on for SUBAGENT_PROVIDER_QUIET_MS: the timeline's
   * finish wins over it, and one missing from the tail entirely is finished now. A timeline
   * `running` read after the stale mark confirms the entry. A read never changes a status the store learned after `readTick`
   * (provider news, or a later read). Missing title or description fields are filled in either
   * way. Returns whether anything changed.
   */
  seedTimeline(
    parentId: string,
    provider: string | undefined,
    entries: readonly TimelineSeedEntry[],
    now: number,
    readTick: number = this.tick(),
  ): boolean {
    let changed = false;
    // Later items of this same read apply in order (a call re-emitted running, then completed).
    const current = (entry: Entry) => (entry.providerTick ?? 0) < readTick && (entry.timelineTick ?? 0) <= readTick;
    // A read issued before the latest reconnect can't confirm what that reconnect put in doubt.
    const confirms = (entry: Entry) => (entry.staleTick ?? 0) < readTick;
    // A provider `running` gives way to the timeline only after the provider went quiet on it.
    const finishable = (entry: Entry) =>
      entry.source !== "provider" || now - (entry.providerAt ?? -Infinity) >= SUBAGENT_PROVIDER_QUIET_MS;
    const inTail = new Set<string>();
    /** The last status this read gives each call; items apply in order, doubts clear at the end. */
    const lastStatus = new Map<string, SubagentStatus>();
    for (const { item, timestamp } of entries) {
      const rawId = toolCallId(item);
      if (rawId) inTail.add(rawId);
      const call = timelineSubagent(item);
      if (!call) continue;
      const at = time(timestamp) ?? now;
      const ancient = call.status !== "running" && now - at >= SUBAGENT_DONE_LINE_MS;
      const parent = this.parents.get(parentId);
      const existing = parent?.get(call.callId);
      if (!existing) {
        if (ancient) continue;
        const label = subagentLabel(provider, call.title, call.description);
        if (!label) continue;
        this.parent(parentId).set(call.callId, {
          key: call.callId,
          provider,
          title: call.title,
          description: call.description,
          label,
          status: call.status,
          source: "timeline",
          createdAt: at,
          finishedAt: call.status === "running" ? undefined : at,
          seenAt: now,
          timelineTick: readTick,
        });
        changed = true;
        continue;
      }
      changed = this.enrich(existing, provider, call) || changed;
      lastStatus.set(call.callId, call.status);
      const timelineWins = existing.source === "timeline"
        || (existing.stale === true && call.status !== "running" && finishable(existing));
      if (!timelineWins || !current(existing)) continue;
      if (ancient) {
        parent!.delete(call.callId);
      } else {
        const keepTime = existing.status === call.status && existing.finishedAt !== undefined;
        Object.assign(existing, {
          source: "timeline",
          // A confirming `running` clears the doubt only once the whole read is applied (below).
          stale: call.status === "running" ? existing.stale : undefined,
          status: call.status,
          finishedAt: call.status === "running" ? undefined : keepTime ? existing.finishedAt : at,
          seenAt: now,
          timelineTick: readTick,
        });
      }
      changed = true;
    }
    for (const entry of this.parents.get(parentId)?.values() ?? []) {
      // The read's last word on a call is `running`, issued after the doubt: confirmed.
      if (entry.stale && entry.status === "running" && lastStatus.get(entry.key) === "running" && confirms(entry) && current(entry)) {
        entry.stale = undefined;
        continue;
      }
      if (entry.stale && entry.status === "running" && !inTail.has(entry.key) && current(entry) && finishable(entry)) {
        // Out of the tail and unconfirmed since the stream came back: its finish was missed.
        Object.assign(entry, { status: "completed", finishedAt: now, stale: undefined, source: "timeline", seenAt: now, timelineTick: readTick });
        changed = true;
      }
    }
    this.dropEmpty(parentId);
    return changed;
  }

  /** Fills a seeded entry's missing provider, title and description from a timeline read. */
  private enrich(entry: Entry, provider: string | undefined, call: { title?: string; description?: string }): boolean {
    const before = entry.label;
    entry.provider ??= provider;
    entry.title ??= call.title;
    entry.description ??= call.description;
    entry.label = subagentLabel(entry.provider, entry.title, entry.description) ?? entry.label;
    return entry.label !== before;
  }

  /** The sidebar summary for one parent, or null when nothing is left to show. */
  summarize(parentId: string, now: number): SubagentSummary | null {
    const parent = this.parents.get(parentId);
    if (!parent) return null;
    const running: Entry[] = [];
    const failedRows: Entry[] = [];
    const finished: Entry[] = [];
    // The done line, and every finish counted in it, lives until 30 min after the last finish.
    let lastFinish: number | undefined;
    for (const entry of parent.values()) {
      if (entry.status === "running") running.push(entry);
      else {
        finished.push(entry);
        lastFinish = Math.max(lastFinish ?? -Infinity, entry.finishedAt ?? now);
      }
    }
    const doneLive = lastFinish !== undefined && now - lastFinish < SUBAGENT_DONE_LINE_MS;
    const newestFirst = (a: Entry, b: Entry) => (b.finishedAt ?? now) - (a.finishedAt ?? now) || compareKeys(a, b);
    finished.sort(newestFirst);
    const done: Entry[] = [];
    if (doneLive) {
      for (const entry of finished) {
        const young = now - (entry.finishedAt ?? now) < SUBAGENT_FAILED_ROW_MS;
        if (entry.status === "failed" && young && failedRows.length < SUBAGENT_FAILED_VISIBLE) failedRows.push(entry);
        else done.push(entry);
      }
    }
    // One cap for the whole done line: the newest finishes count.
    const counted = done.slice(0, SUBAGENT_DONE_MAX);
    const doneFailed = counted.filter((entry) => entry.status === "failed").length;
    running.sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0) || compareKeys(a, b));
    failedRows.reverse();
    if (running.length === 0 && failedRows.length === 0 && counted.length === 0) return null;
    return {
      parentId,
      // The oldest stay put while newer ones queue behind "외 N개 실행 중"; newest last.
      running: running.slice(0, SUBAGENT_RUNNING_VISIBLE).map((entry) => row(entry, "running", entry.createdAt)),
      runningTotal: running.length,
      failed: failedRows.map((entry) => row(entry, "failed", entry.finishedAt)),
      done: counted.length > 0 && lastFinish !== undefined
        ? { completed: counted.length - doneFailed, failed: doneFailed, lastAt: new Date(lastFinish).toISOString() }
        : null,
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
   * Finishes running entries quiet for SUBAGENT_RUNNING_TTL_MS, drops finished entries whose done
   * line has expired (30 min after the parent's last finish), trims finished entries to what the
   * summary can still show, and forgets empty parents. Returns the parent ids it touched.
   */
  expire(now: number): string[] {
    const touched: string[] = [];
    for (const [parentId, parent] of this.parents) {
      let changed = false;
      for (const entry of parent.values()) {
        if (entry.status === "running" && now - entry.seenAt >= SUBAGENT_RUNNING_TTL_MS) {
          Object.assign(entry, { status: "completed", finishedAt: now, stale: undefined, source: "timeline", seenAt: now });
          changed = true;
        }
      }
      let lastFinish: number | undefined;
      for (const entry of parent.values()) {
        if (entry.status !== "running") lastFinish = Math.max(lastFinish ?? -Infinity, entry.finishedAt ?? now);
      }
      if (lastFinish !== undefined && now - lastFinish >= SUBAGENT_DONE_LINE_MS) {
        for (const [key, entry] of parent) {
          if (entry.status !== "running") {
            parent.delete(key);
            changed = true;
          }
        }
      } else {
        changed = this.trim(parent, now) || changed;
      }
      if (parent.size === 0) this.parents.delete(parentId);
      if (changed) touched.push(parentId);
    }
    return touched;
  }

  /** Keeps the visible failed rows and the newest SUBAGENT_DONE_MAX other finishes; the summary shows no more. */
  private trim(parent: Parent, now: number): boolean {
    const finished = [...parent.values()]
      .filter((entry) => entry.status !== "running")
      .sort((a, b) => (b.finishedAt ?? now) - (a.finishedAt ?? now) || compareKeys(a, b));
    let rows = 0;
    let counted = 0;
    let changed = false;
    for (const entry of finished) {
      const young = now - (entry.finishedAt ?? now) < SUBAGENT_FAILED_ROW_MS;
      if (entry.status === "failed" && young && rows < SUBAGENT_FAILED_VISIBLE) rows++;
      else if (counted < SUBAGENT_DONE_MAX) counted++;
      else {
        parent.delete(entry.key);
        changed = true;
      }
    }
    return changed;
  }

  forgetParent(parentId: string): boolean {
    return this.parents.delete(parentId);
  }

  parentIds(): string[] {
    return [...this.parents.keys()];
  }

  /** The provider of a parent's subagents, when one of them told. */
  providerOf(parentId: string): string | undefined {
    for (const entry of this.parents.get(parentId)?.values() ?? []) if (entry.provider) return entry.provider;
    return undefined;
  }

  /** Parents with a running subagent still unconfirmed since the stream came back. */
  /**
   * Parents with a stale running subagent the provider has now been quiet on long enough for a
   * timeline read to settle it.
   */
  quietStaleParentIds(now: number): string[] {
    const out: string[] = [];
    for (const [parentId, parent] of this.parents) {
      for (const entry of parent.values()) {
        if (!entry.stale || entry.status !== "running" || entry.source !== "provider") continue;
        if (now - (entry.providerAt ?? -Infinity) < SUBAGENT_PROVIDER_QUIET_MS) continue;
        out.push(parentId);
        break;
      }
    }
    return out;
  }

  staleParentIds(): string[] {
    const out: string[] = [];
    for (const [parentId, parent] of this.parents) {
      for (const entry of parent.values()) {
        if (entry.stale && entry.status === "running") {
          out.push(parentId);
          break;
        }
      }
    }
    return out;
  }

  /** Parents with at least one running subagent. */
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

function compareKeys(a: Entry, b: Entry): number {
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}

function row(entry: Entry, status: SubagentRow["status"], at: number | undefined): SubagentRow {
  return {
    id: entry.key,
    label: entry.label,
    ...(entry.title ? { type: clip(entry.title) } : {}),
    status,
    ...(at !== undefined ? { at: new Date(at).toISOString() } : {}),
  };
}

/** Deep equality for two summaries (plain JSON data). */
export function sameSummary(a: SubagentSummary | null | undefined, b: SubagentSummary | null | undefined): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}
