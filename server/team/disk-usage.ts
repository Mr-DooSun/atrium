// How much disk the current teams' build output takes, and a notice when the disk runs low.
// Only reads: Git names the ignored folders, reclaimable.ts measures them, statfs gives the free space.
import { statfs } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { TeamRecord } from "../../shared/team/model";
import { lowFreeLimit, type DiskKind, type TeamDiskFolder, type TeamDiskUsage } from "../../shared/team/disk-rpc";
import { failure, run } from "../core/exec";
import { measureGroups, type Reclaimable } from "./reclaimable";

/** A size stays good for this long. Asking again sooner measures nothing. */
export const MEASURE_INTERVAL_MS = 10 * 60_000;
export const FREE_CHECK_INTERVAL_MS = 60_000;
/** Free space must rise this far above the limit before a new notice can follow. */
const RECOVERED = 1.25;

const KINDS: Record<string, DiskKind> = Object.fromEntries([
  ...["target", ".next", ".nuxt", ".svelte-kit", ".turbo", ".parcel-cache", ".cache", ".expo", ".gradle", "coverage", "__pycache__",
    ".pytest_cache", ".mypy_cache", ".ruff_cache", ".tox"].map(name => [name, "output"]),
  ...["dist", "build", "out", "test-results", "playwright-report", "blob-report"].map(name => [name, "deliverable"]),
  ...["node_modules", ".pnpm-store", ".yarn-cache", "bower_components", ".venv", "venv"].map(name => [name, "dependencies"]),
]);

/** The folders Git ignores as a whole and whose name says what they are. Any other ignored entry,
 * such as `.env`, a single file or a link, is not looked at. */
export function outputDirectories(status: string): { path: string; kind: DiskKind }[] {
  return status.split("\0").flatMap(entry => {
    if (!entry.startsWith("!! ") || !entry.endsWith("/")) return [];
    const path = entry.slice(3, -1);
    const name = path.split("/").at(-1)!;
    // What cargo-cleaner.ts moved aside and could neither put back nor delete.
    if (name.startsWith(".atrium-reclaim-")) return [{ path, kind: "output" as const }];
    return Object.hasOwn(KINDS, name) ? [{ path, kind: KINDS[name] }] : [];
  });
}

export interface DiskPlace { path: string; branch: string | null; teamIds: string[] }

const ended = (team: TeamRecord) => team.status === "closed" || team.status === "cancelled";
/** Each folder the current teams work in, once. `primary` finds the folder of a team's own workspace. */
export async function teamPlaces(teams: readonly TeamRecord[], primary: (team: TeamRecord) => Promise<{ path: string; branch: string | null } | null>): Promise<DiskPlace[]> {
  const places = new Map<string, DiskPlace>();
  const add = (teamId: string, path: string, branch: string | null) => {
    const place = places.get(path);
    if (!place) places.set(path, { path, branch, teamIds: [teamId] });
    else if (!place.teamIds.includes(teamId)) place.teamIds.push(teamId);
  };
  for (const team of teams) {
    if (ended(team)) continue;
    const own = team.workspaceId ? await primary(team).catch(() => null) : null;
    if (own) add(team.id, own.path, own.branch);
    for (const tree of team.worktrees) if (tree.path && (tree.status === "created" || tree.status === "retained")) add(team.id, tree.path, tree.branch);
  }
  return [...places.values()];
}

interface Dependencies {
  runCommand: typeof run;
  space(path: string): Promise<{ free: number; total: number }>;
  now(): number;
}
const dependencies: Dependencies = {
  runCommand: run,
  async space(path) { const stat = await statfs(path); return { free: stat.bavail * stat.bsize, total: stat.blocks * stat.bsize }; },
  now: Date.now,
};
type Measured = { directories: TeamDiskFolder["directories"]; at: number; failed: boolean };

/** What Git says about the ignored and untracked entries of a checkout. Throws for any other folder. */
export async function ignoredStatus(runCommand: typeof run, path: string): Promise<string> {
  const env = { ...Object.fromEntries(Object.keys(process.env).filter(key => key.startsWith("GIT_")).map(key => [key, undefined])), LC_ALL: "C" };
  // Inside a larger repository Git would list that whole repository, by paths that start at its root.
  const root = await runCommand("git", ["-C", path, "rev-parse", "--show-prefix"], { timeoutMs: 30_000, env });
  if (failure(root) !== null || root.stdout.trim()) throw new Error("not-a-repository-root");
  const status = await runCommand("git", ["-C", path, "--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain", "-z",
    "--ignored=matching", "--untracked-files=all"], { timeoutMs: 30_000, maxOutputBytes: 16 * 1024 * 1024, env });
  if (failure(status) !== null) throw new Error("git-unavailable");
  return status.stdout;
}

export function createDiskUsage(options: {
  /** Tells the user that the disk ran low, and answers whether the notice went out. */
  notify(disk: { free: number; total: number }): Promise<boolean>;
  overrides?: Partial<Dependencies>;
}) {
  const dep = { ...dependencies, ...options.overrides };
  const measured = new Map<string, Measured>();
  /** One folder at a time, whoever asks: measuring reads the disk that builds are using. */
  const waiting = new Set<string>();
  let chain: Promise<void> = Promise.resolve();
  let together: Reclaimable | null = null;
  let stopped = false;
  let warned = false;

  async function measure(path: string): Promise<TeamDiskFolder["directories"]> {
    const found = outputDirectories(await ignoredStatus(dep.runCommand, path));
    if (!found.length) return [];
    const sizes = await measureGroups(found.map(item => [join(path, item.path)]), { runCommand: dep.runCommand });
    if (sizes.every(size => !size)) throw new Error("size-unavailable");
    return found.flatMap((item, index) => {
      const size = sizes[index];
      return size ? [{ ...item, bytes: size.bytes, reclaimableBytes: size.reclaimableBytes, reclaimableEstimated: size.estimated }] : [];
    }).sort((a, b) => b.bytes - a.bytes);
  }
  /** What deleting the build output of every folder together frees: clones in different worktrees
   * share blocks that no folder frees alone. */
  async function measureTogether(): Promise<void> {
    const paths = [...measured].flatMap(([path, { directories }]) => (directories ?? []).flatMap(item => item.kind === "dependencies" ? [] : [join(path, item.path)]));
    const [size] = paths.length ? await measureGroups([paths], { runCommand: dep.runCommand }).catch(() => [null]) : [null];
    together = size;
  }
  function enqueue(path: string): void {
    if (stopped || waiting.has(path)) return;
    const known = measured.get(path);
    if (known && dep.now() - known.at < MEASURE_INTERVAL_MS) return;
    waiting.add(path);
    chain = chain.then(async () => {
      if (stopped) return;
      try { measured.set(path, { directories: await measure(path), at: dep.now(), failed: false }); }
      // The last size stays: an old number says more than none.
      catch { measured.set(path, { directories: measured.get(path)?.directories ?? null, at: dep.now(), failed: true }); }
      finally {
        // While the last one still counts as being measured, so that the client asks again.
        if (waiting.size === 1 && !stopped) await measureTogether();
        waiting.delete(path);
      }
    });
  }

  /** Among the disks the folders are on, the one with the least room for its own limit: when it
   * is not low, or has recovered, so have all the others. */
  async function disk(paths: readonly string[]): Promise<TeamDiskUsage["disk"]> {
    const read = await Promise.all((paths.length ? paths : [homedir()]).map(path => dep.space(path).catch(() => null)));
    return read.flatMap(item => item && item.total > 0 ? [{ ...item, low: item.free < lowFreeLimit(item.total) }] : [])
      .sort((a, b) => a.free / lowFreeLimit(a.total) - b.free / lowFreeLimit(b.total))[0] ?? null;
  }

  return {
    async read(places: readonly DiskPlace[]): Promise<TeamDiskUsage> {
      const current = new Set(places.map(place => place.path));
      for (const path of measured.keys()) if (!current.has(path)) { measured.delete(path); together = null; }
      for (const { path } of places) enqueue(path);
      return {
        ...together && { reclaimableBytes: together.reclaimableBytes, reclaimableEstimated: together.estimated },
        disk: await disk([...current]),
        folders: places.map(({ path, branch, teamIds }) => {
          const known = measured.get(path);
          return { path, branch, teamIds, state: waiting.has(path) ? "measuring" : known?.failed ? "failed" : "ready",
            directories: known?.directories ?? null, measuredAt: known?.directories ? new Date(known.at).toISOString() : null };
        }),
      };
    },
    /** Says so once when the disk runs low, and again only after it had recovered. */
    async check(paths: readonly string[]): Promise<void> {
      if (stopped || !paths.length) return;
      const now = await disk(paths);
      if (!now) return;
      if (now.low && !warned) {
        warned = true;
        // Not shown, for instance because the user is in the app: the next check tries again.
        warned = await options.notify(now).catch(() => false);
      } else if (now.free >= lowFreeLimit(now.total) * RECOVERED) warned = false;
    },
    /** For tests: when every queued measurement is done. */
    settled: () => chain,
    stop() { stopped = true; },
  };
}
