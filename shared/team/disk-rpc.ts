import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { TeamIdSchema } from "./model";

// How much disk the teams' build output takes on this daemon's machine. Read-only: nothing here
// deletes. It travels in this RPC only, never in the strict team records.

const hostId = z.string().min(1).max(256).regex(/^\S+$/);
const bytes = z.number().int().nonnegative();

/** One working folder's build output from this size on is pointed out. */
export const LARGE_OUTPUT_BYTES = 5e9;
/** Free space below this, or below a tenth of a smaller disk, is low. */
export const LOW_FREE_BYTES = 20e9;
export const lowFreeLimit = (total: number): number => Math.min(LOW_FREE_BYTES, total / 10);

/** output: made by a build. deliverable: may hold what the user asked for (dist, out).
 * dependencies: installed packages, not counted as build output. */
export const DISK_KINDS = ["output", "deliverable", "dependencies"] as const;
export type DiskKind = (typeof DISK_KINDS)[number];

// Outputs are not strict, so an older client drops a later field. Add fields as optional only.
export const TeamDiskFolderSchema = z.object({
  /** For display only. No RPC takes a path. */
  path: z.string().min(1),
  branch: z.string().nullable(),
  /** The current teams that work here; a folder several of them share is listed once. */
  teamIds: z.array(TeamIdSchema).min(1),
  /** measuring: a first or newer measurement is under way. failed: it could not be measured. */
  state: z.string().min(1),
  /** From the last measurement; null until there is one. */
  directories: z.array(z.object({ path: z.string().min(1), kind: z.string().min(1), bytes })).nullable(),
  measuredAt: z.iso.datetime().nullable(),
});
export type TeamDiskFolder = z.infer<typeof TeamDiskFolderSchema>;

export const TeamDiskUsageSchema = z.object({
  /** The fullest disk the teams work on. Null when it cannot be read. */
  disk: z.object({ free: bytes, total: bytes, low: z.boolean() }).nullable(),
  folders: z.array(TeamDiskFolderSchema),
});
export type TeamDiskUsage = z.infer<typeof TeamDiskUsageSchema>;

/** Answers at once with what is known, and measures folders whose size is missing or old. */
export const readTeamDiskUsage = defineRpc({
  name: "team.disk.read",
  input: z.strictObject({ hostId }),
  output: z.discriminatedUnion("status", [
    z.object({ status: z.literal("ready"), usage: TeamDiskUsageSchema }),
    /** The team runs on a host this daemon only drives; its files are out of reach. */
    z.object({ status: z.literal("remote") }),
    z.object({ status: z.literal("error"), code: z.string().min(1) }),
  ]),
});
