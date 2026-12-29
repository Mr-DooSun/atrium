// What the Agent Teams list says about build output (shared/team/disk-rpc.ts). Pure.
import { KEPT_REASONS, LARGE_OUTPUT_BYTES, readTeamDiskUsage, type KeptReason, type TeamDiskFolder, type TeamDiskUsage } from "../../shared/team/disk-rpc";

/** Paseo has no error code for this, only text: a host whose Atrium predates the RPC answers so. */
export function isDiskUnsupported(error: unknown): boolean {
  const message = (error as { message?: unknown } | null | undefined)?.message;
  return typeof message === "string" && ["does not contribute RPC ", "Unknown RPC method: "].some(text => message.includes(text + readTeamDiskUsage.name));
}

export const isMeasuring = (folder: TeamDiskFolder) => folder.state === "measuring";

/** Build output of one folder, without installed dependencies. Null until it was measured. */
export const outputBytes = (folder: TeamDiskFolder): number | null =>
  folder.directories && folder.directories.reduce((sum, item) => sum + (item.kind === "dependencies" ? 0 : item.bytes), 0);
export const isLarge = (folder: TeamDiskFolder) => (outputBytes(folder) ?? 0) >= LARGE_OUTPUT_BYTES;

/** What to say about the room a deletion makes, beside a size already shown. Null: nothing to add. */
export function freesText(item: { reclaimableBytes?: number | null; reclaimableEstimated?: boolean }, shown: string, size: (bytes: number) => string): { key: "diskFrees" | "diskFreesAbout" | "diskFreesUnknown"; size: string } | null {
  if (item.reclaimableBytes === undefined) return null;
  if (item.reclaimableBytes === null) return { key: "diskFreesUnknown", size: "" };
  const text = size(item.reclaimableBytes);
  return text === shown ? null : { key: item.reclaimableEstimated ? "diskFreesAbout" : "diskFrees", size: text };
}
/** A later Atrium may send a reason this one does not know. */
export const keptReason = (kept: string): KeptReason => KEPT_REASONS.find(reason => reason === kept) ?? "unknown";

/** All folders together, and the folders with the largest build output first. */
export function summarizeDisk(usage: TeamDiskUsage) {
  const sizes = usage.folders.map(outputBytes).filter(size => size !== null);
  return {
    total: sizes.length ? sizes.reduce((sum, size) => sum + size, 0) : null,
    large: usage.folders.filter(isLarge).length,
    folders: [...usage.folders].sort((a, b) => (outputBytes(b) ?? -1) - (outputBytes(a) ?? -1)),
  };
}
