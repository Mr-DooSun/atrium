// Removes Cargo target folders over a size limit that nobody uses, from the worktrees Atrium made for
// teams and from the temporary folders of teams at work. Whatever is in doubt stays, with the reason
// for the disk display.
//
// A target can always be built again, so nothing is lost with it but time. What must not happen is
// that somebody's own file goes with it, that a build breaks under way, or that the user's own checkout
// is touched. Hence: only folders Paseo's metadata and Git show to be a team's worktree, only what
// cargo-target.ts knows, and only after two hours in which every look found it unchanged and unread.
// Then, as with every deletion here: move aside, look again, and only then delete.
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, realpath, rename, rm, rmdir, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";
import { performance } from "node:perf_hooks";
import { z } from "zod";
import type { KeptReason, TeamDiskUsage } from "../../shared/team/disk-rpc";
import { failure } from "../core/exec";
import { findTargets, isCargoTarget, proveCargoTarget, readInUse, type FoundTargets } from "./cargo-target";
import { ignoredStatus } from "./disk-usage";
import { measureGroups } from "./reclaimable";
import { directoryState, TempRunnerSchema } from "./temp-folder";
import { inside, inspectDependencies, kindOf, walkFolder, type TempInspectDependencies, type TempWalk } from "./temp-inspect";
import { Unproved, unproved } from "./temp-proof";
import { CHECK_INTERVAL_MS, IDLE_MS } from "./temp-reclaim";
import { createTracking, leadsTo } from "./temp-reclaim-scan";
import { marksUntouched, marksWork, setMarks, takeProcesses } from "./temp-reclaim-use";
import { createRunners, runs } from "./temp-runner";

export const DEFAULT_LIMIT_BYTES = 10e9;
/** A deletion that makes less room than this is not worth the next build. */
export const MIN_FREED_BYTES = 1e9;
export const LIMIT_VARIABLE = "ATRIUM_CARGO_TARGET_LIMIT_GB";
const MAX_REMOVALS = 50;
/** Weighed against each other in one check; each one costs a measurement of all the others. */
const MAX_READY = 8;
const ASIDE_PREFIX = ".atrium-reclaim-";

/** The limit in bytes; null when the user switched the cleanup off, or wrote what cannot be read. */
export function cargoLimit(env: NodeJS.ProcessEnv = process.env): number | null {
  const text = env[LIMIT_VARIABLE]?.trim();
  if (!text) return DEFAULT_LIMIT_BYTES;
  if (text.toLowerCase() === "off") return null;
  if (/^\d+(?:\.\d+)?$/.test(text) && Number(text) > 0) return Number(text) * 1e9;
  console.warn(`[atrium] team: ${LIMIT_VARIABLE} is neither a number of GB nor "off"; no Cargo target is removed`);
  return null;
}

/** A folder to look for targets in: a worktree Atrium made, or a team's temporary folder. */
export interface CargoPlace { path: string; kind: "worktree" | "temporary"; teamId: string }
export interface CargoOptions {
  places(): Promise<CargoPlace[]>;
  /** The team still has this place; asked again around a removal. */
  still(place: CargoPlace): Promise<boolean>;
  /** Other folders the teams work in, such as the user's own checkout. Never cleaned. */
  others(): Promise<string[]>;
  /** Where sessions in the middle of a turn stand. */
  working(): Promise<string[]>;
}
type Step = "journaled" | "free" | "moved" | "checked" | "committed" | "deleted";
export interface CargoDependencies extends TempInspectDependencies {
  uid: number;
  limit: number | null;
  minFreed: number;
  uptime(): number;
  measure: typeof measureGroups;
  /** Whether a read leaves a trace on the disk below this folder. */
  traces(folder: string): Promise<boolean>;
  remove(path: string): Promise<void>;
  /** No new removal starts after this long. */
  budgetMs: number;
  step?(name: Step): Promise<void>;
}

const time = z.iso.datetime(), count = z.number().int().nonnegative(), id = z.string().regex(/^\d+$/);
const MovingSchema = z.object({
  nonce: z.uuid(), at: time, state: z.enum(["moving", "deleting"]),
  path: z.string().min(1), dev: id, ino: id, bytes: count,
  freed: count.nullable(), place: z.string().min(1), teamId: z.string().min(1),
});
type Moving = z.infer<typeof MovingSchema>;
const RecordSchema = z.object({
  v: z.literal(1),
  runner: TempRunnerSchema.nullable(),
  /** One at a time. Where it is aside follows from path and nonce. */
  moving: MovingSchema.nullable(),
  /** For how long each target over the limit was found unchanged and unread. */
  targets: z.record(z.string(), z.object({ look: z.string(), quiet: z.number().nonnegative() })),
  removals: z.array(z.object({ path: z.string().min(1), place: z.string().min(1), teamId: z.string().min(1), at: time, bytes: count, freed: count.nullable() })),
});
export type CargoRecord = z.infer<typeof RecordSchema>;
export type CargoRemoval = CargoRecord["removals"][number];

export async function readCargoRecord(file: string, uid: number): Promise<CargoRecord> {
  let handle;
  try { handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return { v: 1, runner: null, moving: null, targets: {}, removals: [] }; throw error; }
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.uid !== uid) throw new Error("not ours");
    return RecordSchema.parse(JSON.parse(await handle.readFile("utf8")));
  } finally { await handle.close(); }
}
async function writeCargoRecord(file: string, record: CargoRecord): Promise<void> {
  const text = JSON.stringify(RecordSchema.parse({ ...record, removals: record.removals.slice(-MAX_REMOVALS) }));
  const temp = `${file}.${randomUUID()}.tmp`;
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  try {
    const handle = await open(temp, "wx", 0o600);
    try { await handle.writeFile(text, "utf8"); await handle.sync(); } finally { await handle.close(); }
    await rename(temp, file);
  } finally { await unlink(temp).catch(() => {}); }
}

/** Beside the target, so that moving there is a rename on the same disk. */
export const cargoAside = (moving: Pick<Moving, "path" | "nonce">) => join(dirname(moving.path), ASIDE_PREFIX + moving.nonce, basename(moving.path));

const identity = async (path: string) => {
  const stat = await lstat(path, { bigint: true }).catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT" || error.code === "ENOTDIR") return null; throw error; });
  return stat && { dev: String(stat.dev), ino: String(stat.ino) };
};
const same = (one: { dev: string; ino: string } | null, other: { dev: string; ino: string }) => one?.dev === other.dev && one.ino === other.ino;

/** A target over the limit that nothing has used for long enough. */
interface Ready { path: string; place: CargoPlace; checkouts: string[]; bytes: number; digest: string; /** Files with a read mark, relative to it. */ marks: string[] }

/** Thrown for a target that stays, with what to tell the user. */
class Kept extends Error { constructor(readonly reason: KeptReason) { super(reason); } }
const keep = (reason: KeptReason): never => { throw new Kept(reason); };

export type CargoCleaner = ReturnType<typeof createCargoCleaner>;
export function createCargoCleaner(file: string, overrides: Partial<CargoDependencies> = {}) {
  const dep: CargoDependencies = { ...inspectDependencies, walkTimeoutMs: 2 * 60_000, uid: process.getuid?.() ?? -1, limit: cargoLimit(), minFreed: MIN_FREED_BYTES,
    uptime: () => performance.now(), measure: measureGroups, traces: folder => marksWork(dep, folder, dep.uid), remove: path => rm(path, { recursive: true, force: true }), budgetMs: 5 * 60_000, ...overrides };
  const { newRunner, running } = createRunners(dep.runCommand);
  const stamp = () => new Date(dep.now()).toISOString();
  /** Why each target over the limit stayed at the last check. */
  let reasons = new Map<string, KeptReason>();
  /** Places of the last check that are nobody's to clean. */
  let originals: string[] = [];
  /** Places the last check could not look through. */
  let unread = new Set<string>();
  /** Our own folder around a target that could neither be put back nor deleted yet. */
  let unsettled: string | null = null;
  let removals: CargoRemoval[] | null = null;
  let lastCheck: number | null = null;
  let stopped = false;

  /** Targets of one place, with every checkout around them and what links lead to. */
  async function search(place: CargoPlace, deadline: () => boolean): Promise<FoundTargets> {
    if (place.kind === "temporary") return findTargets(place.path, deadline);
    // Paseo's metadata said so; the files have to agree. A linked worktree has a .git file and its
    // own directory in the repository, the main checkout has neither.
    const git = await dep.runCommand("git", ["-C", place.path, "rev-parse", "--path-format=absolute", "--show-toplevel", "--git-dir", "--git-common-dir"], { timeoutMs: 30_000, env: gitEnv() });
    const [top, own, common] = git.stdout.split("\n");
    if (failure(git) !== null || !top || !own || !common || await realpath(top) !== place.path || await realpath(own) === await realpath(common) ||
        await kindOf(join(place.path, ".git")) !== "file") unproved("not a linked worktree");
    return ignored(place.path);
  }
  /** What Git ignores as a whole in a checkout: it tracks nothing in there. */
  async function ignored(path: string): Promise<FoundTargets> {
    const found: FoundTargets = { targets: [], checkouts: [""], links: [] };
    for (const entry of (await ignoredStatus(dep.runCommand, path)).split("\0")) {
      const at = join(path, entry.slice(3));
      if (entry.startsWith("!! ") && entry.endsWith("/")) { if (await isCargoTarget(at.slice(0, -1))) found.targets.push(at.slice(0, -1)); }
      else if (/^(?:!!|\?\?) /.test(entry) && await kindOf(at) === "link") found.links.push(...await leadsTo(at));
    }
    return found;
  }

  async function check(options: CargoOptions): Promise<void> {
    const { limit } = dep;
    if (stopped || dep.uid < 0) return;
    const record = await readCargoRecord(file, dep.uid);
    removals = record.removals;
    if (await running(record.runner)) return;
    // Switched off: only what an earlier run was interrupted in is still settled.
    if (limit === null && !record.moving) { reasons = new Map(); return; }
    const runner = await newRunner();
    const started = dep.uptime();
    const elapsed = lastCheck === null ? 0 : Math.min(CHECK_INTERVAL_MS, Math.max(0, started - lastCheck));
    const late = () => stopped || dep.uptime() - started > dep.budgetMs;

    /** Fails when another run took over after this one was thought dead. */
    async function save(): Promise<void> {
      const other = (await readCargoRecord(file, dep.uid)).runner;
      if (other && other.nonce !== runner.nonce && await running(other)) throw new Error("another cleanup took over");
      await writeCargoRecord(file, { ...record, runner });
    }
    /** Whether a process uses the target, wherever it is now: anything in or on it, or one of Rust's
     * tools at work in its workspace. */
    async function used(target: string, place: string, at = target): Promise<boolean> {
      const workspace = dirname(target);
      const processes = await takeProcesses(dep, place, [place]);
      return processes({ environment: [...new Set([target, at])], around: [], interpreter: null, workspaces: [workspace] });
    }

    /** Takes away our own folder around what was moved. It holds nothing but the ignore file. */
    async function dropAside(moving: Moving): Promise<void> {
      const wrapper = dirname(cargoAside(moving));
      await unlink(join(wrapper, ".gitignore")).catch(() => {});
      await rmdir(wrapper).catch(() => {});
    }
    /** What an interruption or a late change left in doubt stays where it is for good, and the disk
     * display shows it: outputDirectories knows the name. */
    async function leave(moving: Moving): Promise<boolean> {
      console.warn("[atrium] team: part of a Cargo target could not be checked and stays in", dirname(cargoAside(moving)));
      record.moving = null;
      await save();
      return true;
    }
    /** Puts the target back, or deletes it when a new one has taken its place and nothing is using
     * the old. False: it is still aside, and the next check tries again. */
    async function putBack(moving: Moving): Promise<boolean> {
      const aside = cargoAside(moving);
      if (same(await identity(aside), moving)) {
        const parent = await realpath(dirname(moving.path)).catch(() => null);
        if (!await identity(moving.path)) {
          if (parent !== dirname(moving.path)) return false;
          await rename(aside, moving.path);
        } else {
          if (await used(moving.path, dirname(moving.path), aside)) return false;
          try {
            await proveCargoTarget(aside);
            whole(await walkFolder(dep, aside, dep.uid));
          } catch (error) { if (error instanceof Unproved) return leave(moving); throw error; }
          await dep.remove(aside);
        }
      }
      await dropAside(moving);
      record.moving = null;
      await save();
      return true;
    }
    /** Settles what an earlier run was interrupted in. */
    async function recover(): Promise<boolean> {
      const { moving } = record;
      if (!moving) return true;
      if (moving.state === "moving") return putBack(moving);
      const aside = cargoAside(moving), there = await identity(aside);
      if (there) {
        // Half of it is gone, so it cannot be judged again. It is the same folder, nobody uses it and
        // nothing in it is newer than the decision, or it stays.
        if (!same(there, moving) || await directoryState(aside, dep.uid) !== "directory") return leave(moving);
        if (await used(moving.path, dirname(moving.path), aside)) return false;
        const walk = await walkFolder(dep, aside, dep.uid);
        if (walk.reasons.codes.length || walk.newest === null || walk.newest >= Date.parse(moving.at)) return leave(moving);
        await dep.remove(aside);
      }
      if (!same(await identity(moving.path), moving)) done(moving);
      await dropAside(moving);
      record.moving = null;
      await save();
      return true;
    }
    function done({ path, place, teamId, bytes, freed }: Moving): void {
      record.removals.push({ path, place, teamId, at: stamp(), bytes, freed });
      removals = record.removals = record.removals.slice(-MAX_REMOVALS);
    }

    runs.add(runner.nonce);
    try {
      await save();
      const settled = await recover().catch(() => false);
      if (limit === null) return;
      const places = await options.places();
      const others = await Promise.all((await options.others()).map(path => realpath(path).catch(() => path)));
      const next = new Map<string, KeptReason>();
      const links: string[] = [], failed = new Set<string>();
      const found: { path: string; place: CargoPlace; checkouts: string[] }[] = [];
      for (const place of places) {
        // Two ways to say the same folder must not make a user's checkout look like a team's.
        if (await realpath(place.path).catch(() => null) !== place.path || others.some(other => inside(other, place.path) && place.kind === "worktree" || other === place.path)) continue;
        try {
          const { targets, checkouts, links: more } = await search(place, late);
          links.push(...more);
          for (const path of targets) if (!found.some(item => item.path === path) && !others.some(other => other !== place.path && inside(path, other) && inside(other, place.path))) found.push({ path, place, checkouts });
        } catch { failed.add(place.path); }
      }
      originals = others;
      unread = failed;

      const sizes = found.length ? await dep.measure(found.map(({ path }) => [path]), { runCommand: dep.runCommand }) : [];
      const large = found.flatMap((item, index) => (sizes[index]?.bytes ?? 0) > limit ? [{ ...item, bytes: sizes[index]!.bytes }] : []);
      const targets: CargoRecord["targets"] = {}, ready: Ready[] = [];
      const disks = new Map<number, Promise<boolean>>();
      /** Without traces, two quiet hours would say nothing. */
      const traced = async (path: string) => {
        const { dev } = await lstat(path);
        if (!disks.has(dev)) disks.set(dev, dep.traces(path));
        return disks.get(dev)!;
      };
      for (const item of large) {
        const { path, place, checkouts } = item;
        try {
          let { digest, marks } = await judge(path, place, links);
          if (!await traced(path)) keep("unknown");
          const own = await identity(path), files = marks.map(name => join(path, name));
          const seen = () => JSON.stringify([own?.dev, own?.ino, digest]);
          const before = record.targets[path];
          const left = before?.look === seen() && await marksUntouched(files);
          if (!left) {
            await setMarks(dep, files, dep.uid, true);
            // Where Cargo hands out a program as a hard link, its other name in deps changed as well.
            ({ digest, marks } = await judge(path, place, links));
          }
          const look = seen();
          targets[path] = { look, quiet: left ? before.quiet + elapsed : 0 };
          if (await used(path, place.path)) { targets[path].quiet = 0; keep("busy"); }
          if (targets[path].quiet < IDLE_MS) keep("recent");
          ready.push({ ...item, digest, marks });
        } catch (error) { next.set(path, reasonOf(error)); }
      }
      record.targets = targets;
      lastCheck = started;
      // A link from the user's own checkouts counts too. Git is asked in all of them only when something
      // is about to go. A folder that is no repository cannot be asked.
      if (ready.length) for (const other of others) links.push(...(await ignored(other).catch(() => null))?.links ?? []);
      const shared = new Set([...reasons].flatMap(([path, reason]) => reason === "shared" ? [path] : []));
      reasons = next;
      await save();

      // What each one adds to the room made when all that are ready go: copies that only share with each
      // other free nothing one by one, and one that shares with a folder that stays frees nothing at all.
      const weighed = ready.sort((a, b) => Number(shared.has(a.path)) - Number(shared.has(b.path))).slice(0, MAX_READY);
      for (const { path } of ready.slice(MAX_READY)) reasons.set(path, "recent");
      const all = weighed.map(({ path }) => path);
      const freed = all.length ? await dep.measure([all, ...all.map(path => all.filter(other => other !== path))].filter(group => group.length), { runCommand: dep.runCommand }) : [];
      for (const [index, item] of weighed.entries()) {
        try {
          const total = freed[0]?.reclaimableBytes, without = all.length > 1 ? freed[index + 1]?.reclaimableBytes : 0;
          if (total == null || without == null) keep("unknown");
          if (total! - without! < dep.minFreed) keep("shared");
          // The record holds one move. While something could not be put back, nothing else is moved.
          if (!settled || record.moving) keep("unsettled");
          if (late()) keep("recent");
          await remove(item, links);
          reasons.delete(item.path);
        } catch (error) {
          if (!(error instanceof Kept) && !(error instanceof Unproved)) console.warn("[atrium] team: an unused Cargo target stays:", error instanceof Error ? (error as NodeJS.ErrnoException).code ?? error.name : "error");
          reasons.set(item.path, reasonOf(error));
        }
      }
    } finally {
      unsettled = record.moving && dirname(cargoAside(record.moving));
      runs.delete(runner.nonce);
      const current = await readCargoRecord(file, dep.uid).catch(() => null);
      if (current?.runner?.nonce === runner.nonce) await writeCargoRecord(file, { ...current, runner: null }).catch(() => {});
    }

    /** Throws for a target that may not go whatever its age; answers what is in it now. */
    async function judge(path: string, place: CargoPlace, links: readonly string[]): Promise<Pick<Ready, "digest" | "marks">> {
      if (links.some(link => inside(link, path))) keep("linked");
      if (await directoryState(path, dep.uid) !== "directory" || await realpath(path) !== path || !inside(path, place.path) || (await lstat(path)).dev !== (await lstat(place.path)).dev) keep("unknown");
      await proveCargoTarget(path);
      const marks = await readInUse(path);
      const walk = await walkFolder(dep, path, dep.uid, new Set(marks));
      whole(walk);
      return { digest: walk.digest, marks };
    }
    async function remove(item: Ready, links: readonly string[]): Promise<void> {
      const { path, place, checkouts, bytes, digest, marks } = item;
      const untouched = (at: string) => marksUntouched(marks.map(name => join(at, name)));
      /** Nobody is about to use it, and it is still ours to clean. */
      const free = async (at: string) => {
        if (stopped || !await options.still(place)) keep("unknown");
        const working = await Promise.all((await options.working()).map(cwd => realpath(cwd).catch(() => cwd)));
        const around = place.kind === "worktree" ? place.path : dirname(path);
        if (working.some(cwd => inside(cwd, around)) || await used(path, place.path, at)) keep("busy");
      };
      const own = await identity(path) ?? keep("recent");
      if ((await judge(path, place, links)).digest !== digest) keep("recent");
      // Git was asked what it ignores. This asks the index, also of every checkout around a target in a
      // temporary folder, where being ignored is not required.
      if (checkouts.length) await createTracking(dep, place.path, checkouts.map(checkout => ({ path: checkout, checkout: true }))).tracksNone(relative(place.path, path)).catch(() => keep("content"));
      // For the record, by itself: of two copies that share, the second one makes the room.
      const [alone] = await dep.measure([[path]], { runCommand: dep.runCommand });

      const moving: Moving = { nonce: randomUUID(), at: stamp(), state: "moving", path, ...own!, bytes, freed: alone?.reclaimableBytes ?? null, place: place.path, teamId: place.teamId };
      const aside = cargoAside(moving);
      record.moving = moving;
      // Before anything moves. If this cannot be written, nothing does.
      try { await save(); } catch (error) { record.moving = null; throw error; }
      try {
        await dep.step?.("journaled");
        await mkdir(dirname(aside), { mode: 0o700 });
        // Git would list it as new in a checkout that ignores the target only by its exact place.
        await writeFile(join(dirname(aside), ".gitignore"), "*\n", { flag: "wx" });
        // Everything slow is done. A build that starts from here on loses its target until the look after
        // the move, so only the list of processes and a few times are read before it.
        await free(path);
        await dep.step?.("free");
        if (!await untouched(path)) keep("recent");
        if (await realpath(dirname(path)) !== dirname(path) || await directoryState(path, dep.uid) !== "directory" || !same(await identity(path), moving)) keep("recent");
        await rename(path, aside);
        await dep.step?.("moved");
        // Taken before the last look, so that a later run takes what that look may have missed as new.
        moving.at = stamp();
        if (!same(await identity(aside), moving)) keep("recent");
        if ((await walkFolder(dep, aside, dep.uid, new Set(marks))).digest !== digest || !await untouched(aside)) keep("recent");
        await free(aside);
        await dep.step?.("checked");
        if (stopped) keep("recent");
        moving.state = "deleting";
        await save();
        await dep.step?.("committed");
      } catch (error) {
        moving.state = "moving";
        await save().catch(() => {});
        await putBack(moving).catch(() => false);
        throw error;
      }
      await dep.remove(aside);
      await dep.step?.("deleted");
      done(moving);
      await dropAside(moving);
      record.moving = null;
      delete record.targets[path];
      await save();
    }
  }

  return {
    /** One look at everything. Never throws: what cannot be checked stays. */
    async check(options: CargoOptions): Promise<void> {
      try { await check(options); }
      catch (error) {
        lastCheck = null;
        console.warn("[atrium] team: checking for unused Cargo targets failed:", error instanceof Error ? (error as NodeJS.ErrnoException).code ?? error.name : "error");
      }
    },
    /** For the disk display: why a folder's target over the limit is still there. */
    kept(place: string, path: string, bytes: number): KeptReason | undefined {
      if (path.split("/").some(name => name.startsWith(ASIDE_PREFIX))) return join(place, path) === unsettled ? "unsettled" : "unknown";
      if (dep.limit === null || bytes <= dep.limit) return undefined;
      return reasons.get(join(place, path)) ?? (basename(path) !== "target" ? undefined : originals.includes(place) ? "original" : unread.has(place) ? "unknown" : undefined);
    },
    /** What was removed from a place, or a team's places, and has not been built again. */
    async removed(match: { place?: string; teamId?: string }): Promise<CargoRemoval[]> {
      removals ??= (await readCargoRecord(file, dep.uid)).removals;
      const last = new Map(removals.filter(item => match.place ? item.place === match.place : item.teamId === match.teamId).map(item => [item.path, item]));
      const gone: CargoRemoval[] = [];
      for (const item of last.values()) if (await identity(item.path).then(there => !there, () => false) && await identity(item.place).catch(() => null)) gone.push(item);
      return gone;
    },
    stop(): void { stopped = true; },
  };
}

/** Adds to the disk display why a target over the limit is still there, and what was removed. */
export async function withCargoTargets(usage: TeamDiskUsage, cargo: Pick<CargoCleaner, "kept" | "removed">): Promise<TeamDiskUsage> {
  return { ...usage, folders: await Promise.all(usage.folders.map(async folder => {
    const removed = (await cargo.removed({ place: folder.path }).catch(() => [])).map(item => ({ path: relative(folder.path, item.path), at: item.at, bytes: item.bytes }));
    // The size may be from before the removal.
    const stale = (path: string) => removed.some(item => item.path === path && (folder.measuredAt ?? "") < item.at);
    return { ...folder, ...removed.length && { removed },
      directories: folder.directories && folder.directories.filter(item => !stale(item.path)).map(item => { const kept = cargo.kept(folder.path, item.path, item.bytes); return kept ? { ...item, kept } : item; }) };
  })) };
}
function reasonOf(error: unknown): KeptReason {
  return error instanceof Kept ? error.reason : error instanceof Unproved ? "content" : "unknown";
}
function whole(walk: TempWalk): void {
  if (walk.reasons.codes.length || walk.dotGit.length || walk.gitDirectories.length || walk.special.length || walk.sockets.length) unproved("holds more than build output");
}
/** Without the caller's own choice of repository. */
const gitEnv = () => ({ ...Object.fromEntries(Object.keys(process.env).filter(key => key.startsWith("GIT_")).map(key => [key, undefined])), LC_ALL: "C" });
