// Subagent rows under each parent agent in the sidebar: what runs now, what failed lately, and a
// short "done" line for what finished in the last half hour.
import { defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";
import { ChatItem } from "../chat/rpc";

/** Running rows drawn per parent; more show as "외 N개 실행 중". */
export const SUBAGENT_RUNNING_VISIBLE = 6;
/** A failed row stays this long, then folds into the done line. */
export const SUBAGENT_FAILED_ROW_MS = 10 * 60_000;
/** The done line lives this long after the last finish. */
export const SUBAGENT_DONE_LINE_MS = 30 * 60_000;
/** Done-line counts stop growing here, per parent. */
export const SUBAGENT_DONE_MAX = 50;

export const SubagentRow = z.object({
  /** The tool callId (toolu_… / call_…); the chat row id is `tool:${id}`. */
  id: z.string(),
  /** Already chosen and trimmed (<= 120 chars) by the server. */
  label: z.string(),
  /** Provider title, e.g. "general-purpose" / "Explore". */
  type: z.string().optional(),
  status: z.enum(["running", "failed"]),
  /** ISO createdAt (running) or finish time (failed). */
  at: z.string().optional(),
});

export const SubagentSummary = z.object({
  /** Paseo agent id of the parent. */
  parentId: z.string(),
  /** Newest last. */
  running: z.array(SubagentRow).max(SUBAGENT_RUNNING_VISIBLE),
  /** More than running.length means "외 N개 실행 중". */
  runningTotal: z.number().int().nonnegative(),
  /** Failures younger than SUBAGENT_FAILED_ROW_MS. */
  failed: z.array(SubagentRow).max(20),
  /** completed includes canceled; failed counts failures already folded out of `failed`. */
  done: z
    .object({
      completed: z.number().int().nonnegative(),
      failed: z.number().int().nonnegative(),
      lastAt: z.string(),
    })
    .nullable(),
});

export type SubagentRow = z.infer<typeof SubagentRow>;
export type SubagentSummary = z.infer<typeof SubagentSummary>;

/**
 * A snapshot of every parent with something to show, then one update per parent whose summary
 * changed. `summary: null` means nothing is left to show for that parent.
 */
export const sidebarSubagents = defineSubscription({
  name: "sidebar.subagents",
  input: z.object({}),
  event: z.discriminatedUnion("type", [
    z.object({ type: z.literal("snapshot"), summaries: z.array(SubagentSummary) }),
    z.object({
      type: z.literal("update"),
      parentId: z.string(),
      summary: SubagentSummary.nullable(),
    }),
  ]),
});

/** A subagent's state as the read-only panel shows it; `unknown` once the server no longer tracks it. */
export const SubagentPanelStatus = z.enum(["running", "completed", "failed", "canceled", "unknown"]);
export type SubagentPanelStatus = z.infer<typeof SubagentPanelStatus>;

/**
 * The read-only panel of one built-in subagent: what it said and did, live. A snapshot of the rows
 * the server kept (`fromStart` false when the beginning is not among them: it came before the
 * server was listening, or fell off the kept window), then appended or updated rows, and status
 * changes. A new snapshot replaces everything (the subagent's timeline started over).
 */
export const subagentTranscript = defineSubscription({
  name: "subagent.transcript",
  input: z.object({
    /** Paseo agent id of the parent. */
    parentId: z.string().min(1),
    /** The subagent row's id (its tool callId). */
    id: z.string().min(1),
  }),
  event: z.discriminatedUnion("type", [
    z.object({
      type: z.literal("snapshot"),
      items: z.array(ChatItem),
      fromStart: z.boolean(),
      status: SubagentPanelStatus,
    }),
    z.object({ type: z.literal("append"), items: z.array(ChatItem) }),
    z.object({ type: z.literal("status"), status: SubagentPanelStatus }),
  ]),
});
