import { projectOrderKey } from "../shared/project-order";
import type { WorktreeInfo } from "../shared/project-rpc";
import { ROW, isDark, type Palette } from "./theme";

// The colors and row rhythm Atrium Toolbox shares live in theme.ts; they are re-exported here so
// Atrium's own files keep importing them from look.ts.
export { ROW, isDark, palette, type Palette } from "./theme";

// Geometry taken from Paseo's own sidebar (packages/app, sidebar-workspace-list,
// sidebar-workspace-row-content) so the plugin view reads as the same sidebar.

export type Bucket = "needs_input" | "failed" | "running" | "waiting" | "attention" | "done";

/** Title line box; the status slot shares it so marks centre on the first line. */
export const TITLE_LINE = 20;
/** Project header: gap before its first session, and between project blocks. */
export const PROJECT = { gapBelow: 4, blockGap: 12 } as const;
/** Each session level takes one regular nesting step. */
export const INDENT = { step: 24 } as const;
/**
 * Tree connectors. Column 0 runs down from the project chevron's centre (x 16); column c+1 from the
 * status mark of the row at depth c. The elbow meets a row at its title line's centre.
 */
export const CONNECT = { x0: 16, elbowY: ROW.paddingVertical + TITLE_LINE / 2 } as const;

/** x of connector column c: 0 is the project chevron's centre, c >= 1 the status-slot centre
 *  of the row at depth c-1. All columns are evenly spaced. */
export function connectorX(column: number): number {
  return CONNECT.x0 + column * INDENT.step;
}

/** Left edge of the leading slot of a row at this depth. */
export function slotX(depth: number): number {
  // The slot is 16 wide, so its centre lands on the next connector column.
  return connectorX(depth + 1) - 8;
}

/** What a session row shows for its git worktree; see `worktreeBadge`. */
export interface WorktreeBadgeSpec {
  /** "linked": a linked worktree, told apart by color. "quiet": the main checkout, off its default branch. */
  tone: "quiet" | "linked";
  /** The branch, or the short commit when detached (never empty). */
  label: string;
  /** The worktree's folder name for a linked worktree; null for the main checkout. */
  folder: string | null;
  detached: boolean;
}

const lastSegment = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

/**
 * Describe a checkout. Paseo's own workspace badge only highlights linked worktrees, detached
 * HEAD, and changes from the default branch. Atrium's session rows show the default branch too.
 */
export function worktreeBadge(
  info: WorktreeInfo | null | undefined,
  { includeDefault = false } = {},
): WorktreeBadgeSpec | null {
  if (!info || info.kind !== "git") return null;
  const label = info.detached ? (info.head ?? "HEAD") : (info.branch ?? info.head ?? "HEAD");
  if (!info.isMain) {
    return { tone: "linked", label, folder: lastSegment(info.worktreePath), detached: info.detached };
  }
  if (!includeDefault && !info.detached && (info.defaultBranch === null || info.branch === info.defaultBranch)) return null;
  return { tone: "quiet", label, folder: null, detached: info.detached };
}

/**
 * Whether the badge draws its folder chip. Paseo names a worktree's folder after its branch
 * (`feat/x` in `x`), so a chip that only repeats the branch's last part is dropped and the branch
 * gets the room. Also skip directories derived by replacing the slashes with hyphens.
 * The folder stays in the accessibility label. Paseo-generated folders (`wks-<hex>`) stay hidden.
 */
export function showsFolderChip(spec: WorktreeBadgeSpec): boolean {
  if (!spec.folder || isGeneratedFolder(spec.folder)) return false;
  if (spec.detached) return true;
  return spec.folder !== lastSegment(spec.label) && spec.folder !== spec.label.replaceAll("/", "-");
}

/** Paseo names the worktrees it creates `wks-<hex>`: an id, not a name anyone chose, so it stays
 * out of sight (standards §1.4) and only the accessibility label carries it. */
export function isGeneratedFolder(folder: string): boolean {
  return /^wks-[0-9a-f]{6,}$/i.test(folder);
}

/** Shared FNV-1a keeps existing worktree slots unchanged. */
function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** Work left behind after a turn: magenta, which no session state uses. Violet sat too close to the
 * running blue at this size. */
export function backgroundColor(p: Palette): string {
  return isDark(p.background) ? "#e58bd8" : "#b8359f";
}

/** The same worktree always gets the same color: a hash of its path picks from the palette. */
export function worktreeColor(p: Palette, worktreePath: string): string {
  return p.worktrees[hash(worktreePath) % p.worktrees.length];
}

/** Valid overrides preserve the user's slot across themes; otherwise hash the host and root. */
export function projectColorIndex(p: Palette, hostId: string, rootPath: string, override?: number | null): number {
  if (typeof override === "number" && Number.isInteger(override) && override >= 0 && override < p.projects.length) {
    return override;
  }
  return hash(projectOrderKey(hostId, rootPath)) % p.projects.length;
}

/** The project color uses the current theme's value for its stable slot. */
export function projectColor(p: Palette, hostId: string, rootPath: string, override?: number | null): string {
  return p.projects[projectColorIndex(p, hostId, rootPath, override)];
}
