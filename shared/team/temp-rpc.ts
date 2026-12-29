import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { TeamIdSchema } from "./model";

// A team's own temporary folder on this daemon's machine. Its state travels in these two RPCs only:
// team records are strict, so an older version would refuse every team of a host over one new field.

const hostId = z.string().min(1).max(256).regex(/^\S+$/);
const timestamp = z.iso.datetime();
/** Opaque to the client: send back exactly what the list returned. */
const token = z.string().regex(/^[0-9a-f]{64}$/);
const count = z.number().int().nonnegative();

export const TEAM_TEMP_STATES = ["active", "pending", "cleaning", "held", "deleted"] as const;
export type TeamTempState = (typeof TEAM_TEMP_STATES)[number];

/** Why a folder stays. "git-no-remote" is the only one the user may confirm away. "occupied": while it
 * was moved aside, something made a new folder under its name, which its example names. `path` is where
 * the folder itself is now, and it gets its name back once the new one is gone. */
export const TEAM_TEMP_REASONS = [
  "process", "terminal", "session", "check-failed", "check-timeout",
  "git-uncommitted", "git-unpushed", "git-stash", "git-no-remote", "git-linked-worktree", "git-unknown",
  "link", "owner", "not-ours", "mount", "changed", "occupied", "delete-failed",
] as const;
export type TeamTempReason = (typeof TEAM_TEMP_REASONS)[number];

/** How the last cleanup ended. "confirmation-changed": the repositories without a remote are no
 * longer the ones the user confirmed, so nothing was deleted and there is a new token to ask with.
 * "interrupted": a confirmed deletion stopped partway; only `resumeInterrupted` continues it. */
export const TEAM_TEMP_OUTCOMES = ["deleted", "held", "failed", "confirmation-changed", "interrupted"] as const;
export type TeamTempOutcome = (typeof TEAM_TEMP_OUTCOMES)[number];

const known = <T extends string>(values: readonly T[]) => (value: string): T | "unknown" =>
  (values as readonly string[]).includes(value) ? value as T : "unknown";
/** States, reasons and outcomes are plain strings on the wire: a newer host may send one this
 * client does not know. Read them through these, and show general wording for "unknown". */
export const knownTempState = known(TEAM_TEMP_STATES);
export const knownTempReason = known(TEAM_TEMP_REASONS);
export const knownTempOutcome = known(TEAM_TEMP_OUTCOMES);

export const MAX_TEMP_EXAMPLES = 3;
export const MAX_TEMP_REPOSITORIES = 20;
/** Beside the git-* reasons in `kept`: something that stays leads to it, or it leads there. */
export const TEMP_KEPT_LINKED = "linked";
export const TeamTempKeptSchema = z.object({
  total: z.number().int().nonnegative(),
  /** Relative to the folder. */
  items: z.array(z.object({ path: z.string().min(1), reasons: z.array(z.string().min(1)) })).max(MAX_TEMP_REPOSITORIES),
});

// Outputs are not strict, unlike records: a later field is dropped by an older client. Add fields
// as optional only, and never add a result status, which an older client cannot parse.
export const TeamTempFolderSchema = z.object({
  teamId: TeamIdSchema,
  /** active: the team has not ended. pending: cleanup comes soon. cleaning: checking or deleting.
   * held: still there, see `reasons`. deleted: gone. */
  state: z.string().min(1),
  /** For display only. No RPC takes a path; the server always works it out itself. */
  path: z.string(),
  /** Every reason found by the last check, not only the first. `examples` are repository paths
   * inside the folder, or a process name with its PID. */
  reasons: z.array(z.object({ code: z.string().min(1), count: z.number().int().positive(), examples: z.array(z.string()).max(MAX_TEMP_EXAMPLES) })),
  /** Space on disk, measured by the last check. Null until then. Copy-on-write files count in full. */
  bytes: count.nullable(),
  /** What deleting the folder would really free, without what files elsewhere share with it. Null when
   * it cannot be told, and absent from a version that did not measure it. */
  reclaimableBytes: count.nullable().optional(),
  /** The number above is not exact. */
  reclaimableEstimated: z.boolean().optional(),
  sizeAt: timestamp.nullable(),
  checkedAt: timestamp.nullable(),
  /** Set only when repositories without a remote are the sole reason. It stands for exactly the
   * repositories and commits found by the last check, all of them, not just the listed ones. */
  noRemoteToken: token.nullable(),
  /** What a confirmation would delete. `items` may be cut short; `total` is always exact. */
  noRemoteRepositories: z.object({
    total: count,
    items: z.array(z.object({
      /** Relative to the folder; "." is the folder itself. */
      path: z.string().min(1),
      commits: count,
      lastCommitAt: timestamp.nullable(),
    })).max(MAX_TEMP_REPOSITORIES),
  }),
  /** All that is left when only repositories keep the folder: those, and what is linked to them. The
   * rest was deleted. Absent when the whole folder stayed. `total` is always exact. */
  kept: TeamTempKeptSchema.optional(),
  /** Set while a confirmed deletion is unfinished. Part of the folder is already gone, so its
   * repositories are not checked again when it continues. */
  interruptedToken: token.nullable(),
  lastAttempt: z.object({ at: timestamp, outcome: z.string().min(1) }).nullable(),
});
export type TeamTempFolder = z.infer<typeof TeamTempFolderSchema>;

const error = z.object({ status: z.literal("error"), code: z.string().min(1) });
/** The team runs on a host this daemon only drives. It gets no folder and nothing to clean there. */
const remote = z.object({ status: z.literal("remote") });

/** Saved values only, never a new check. A team without a folder, such as one started before this
 * feature, is not listed. A host whose Atrium lacks this RPC answers with an unknown-RPC error. */
export const listTeamTempFolders = defineRpc({
  name: "team.temp.list",
  input: z.strictObject({ hostId }),
  output: z.discriminatedUnion("status", [
    z.object({ status: z.literal("ready"), folders: z.array(TeamTempFolderSchema) }),
    remote,
    error,
  ]),
});

/** Starts a cleanup of an ended team's folder and answers at once; follow it with the list. */
export const cleanTeamTempFolder = defineRpc({
  name: "team.temp.clean",
  input: z.strictObject({
    hostId, id: TeamIdSchema,
    /** `noRemoteToken` the user confirmed. Used for this run only and never kept as permission. */
    confirmNoRemote: token.optional(),
    /** `interruptedToken`: the user separately confirmed finishing an unfinished deletion. */
    resumeInterrupted: token.optional(),
  }).refine(input => !(input.confirmNoRemote && input.resumeInterrupted), { message: "one-confirmation" }),
  output: z.discriminatedUnion("status", [
    z.object({ status: z.literal("started"), folder: TeamTempFolderSchema }),
    z.object({ status: z.literal("not-ended") }),
    z.object({ status: z.literal("not-found") }),
    remote,
    error,
  ]),
});
