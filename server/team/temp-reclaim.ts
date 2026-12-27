// Removes installed packages and caches nobody uses from the temporary folders of teams that are
// still working. Whatever is not shown to be unused and exactly restorable stays.
//
// A check every 30 minutes only looks for signs of use. Comparing contents, which takes seconds, is
// done once, after two quiet hours and right before the removal. Then, as with the folder of an ended
// team: move aside, look again, and only then delete.
import { randomUUID } from "node:crypto";
import { homedir, userInfo } from "node:os";
import { lstat, mkdir, realpath, rename, rm, rmdir } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { performance } from "node:perf_hooks";
import { directoryState, REMOVED_NOTE, type TempFolders } from "./temp-folder";
import { inside, inspectDependencies, TempCheckError, walkFolder, type TempInspectDependencies, type TempWalk } from "./temp-inspect";
import { provePythonCache, proveToolCache, readFile, sha256, unproved, Unproved, type PackageCaches } from "./temp-proof";
import { proveNpmModules } from "./temp-proof-npm";
import { proveUvEnvironment, uvPlaces } from "./temp-proof-uv";
import { asidePath, missingEnvironments, noticeWritable, openAside, readRecord, writeList, writeNotice, writeRecord, type Moving, type ReclaimRecord, type Removal } from "./temp-reclaim-record";
import { createTracking, isEnvironment, linksBelow, scanFolder, type Candidate, type Group, type Scan } from "./temp-reclaim-scan";
import { markedFiles, marksUntouched, marksWork, readUnseen, setMarks, takeProcesses, type Target } from "./temp-reclaim-use";
import { createRunners, runs } from "./temp-runner";

export const CHECK_INTERVAL_MS = 30 * 60_000;
export const IDLE_MS = 2 * 60 * 60_000;
/** What could not be proved is compared again after this much more quiet time. */
const RETRY_MS = 24 * 60 * 60_000;
/** Caches moved and deleted in one go. */
const BATCH = 500;

export interface ReclaimPlaces {
  /** Where this host's open sessions and terminals stand. */
  used: string[];
  /** Working folders of this team. */
  team: string[];
}
export interface ReclaimOptions {
  hostId: string; teamId: string;
  /** The team is still working; asked again before every removal. */
  active(): Promise<boolean>;
  places(): Promise<ReclaimPlaces>;
}
type Step = "read" | "proved" | "journaled" | "moved" | "checked" | "committed" | "noted" | "deleted";
export interface ReclaimDependencies extends TempInspectDependencies {
  caches: PackageCaches;
  /** Where uv may be, and where it keeps its interpreters. */
  programs: readonly string[];
  pythons: string;
  /** Milliseconds that only ever grow, whatever the clock is set to. */
  uptime(): number;
  remove(path: string): Promise<void>;
  /** No new removal starts after this long; the host's other cleanups wait behind a check. */
  budgetMs: number;
  /** Called between the steps of a removal, for tests that change something in between. */
  step?(name: Step): Promise<void>;
}
export const reclaimDependencies: ReclaimDependencies = {
  ...inspectDependencies,
  walkTimeoutMs: 2 * 60_000,
  caches: { uv: join(userInfo().homedir, ".cache", "uv"), npm: join(userInfo().homedir, ".npm") },
  programs: uvPlaces(),
  pythons: join(userInfo().homedir, ".local", "share", "uv", "python"),
  uptime: () => performance.now(),
  remove: path => rm(path, { recursive: true, force: true }),
  budgetMs: 5 * 60_000,
};

const identity = async (path: string) => {
  const stat = await lstat(path, { bigint: true }).catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT" || error.code === "ENOTDIR") return null; throw error; });
  return stat && { dev: String(stat.dev), ino: String(stat.ino) };
};
const same = (one: { dev: string; ino: string } | null, other: { dev: string; ino: string }) => one?.dev === other.dev && one.ino === other.ino;

/** `exclusive` puts the work in line with the cleanup of ended teams (temp-cleaner.ts). */
export function createTempReclaimer(folders: TempFolders, exclusive: <T>(hostId: string, work: () => Promise<T>) => Promise<T>, overrides: Partial<ReclaimDependencies> = {}) {
  const dep = { ...reclaimDependencies, ...overrides };
  const { base } = folders;
  const { newRunner, running } = createRunners(dep.runCommand);
  const stamp = () => new Date(dep.now()).toISOString();
  /** When each team was last checked by this run of the plugin. Time before that is not counted: it
   * may have been spent switched off. */
  const lastCheck = new Map<string, number>();
  let stopped = false;

  async function check(options: ReclaimOptions): Promise<void> {
    const { hostId, teamId } = options;
    const key = JSON.stringify([hostId, teamId]);
    const folder = await folders.live(hostId, teamId);
    if (stopped || !folder || !await options.active()) { lastCheck.delete(key); return; }
    const paths = folders.paths(hostId, teamId);
    const record = await readRecord(paths, base.uid);
    if (await running(record.runner)) return;
    const runner = await newRunner();
    const started = dep.uptime();
    const elapsed = Math.min(CHECK_INTERVAL_MS, Math.max(0, started - (lastCheck.get(key) ?? started)));
    const spellings = (path: string) => [path, ...base.aliases.map(alias => join(alias, relative(base.path, path)))];

    /** Fails when another run took over after this one was thought dead. */
    async function save(): Promise<void> {
      const other = (await readRecord(paths, base.uid)).runner;
      if (other && other.nonce !== runner.nonce && await running(other)) throw new Error("another cleanup took over");
      await writeRecord(paths, { ...record, runner });
    }
    const processes = () => takeProcesses(dep, folder, spellings(folder));
    /** Folders sessions and terminals stand in, resolved. */
    async function standing(): Promise<string[]> {
      const { used } = await options.places();
      return [...used, ...await Promise.all(used.map(path => realpath(path).catch(() => path)))];
    }
    const occupied = (at: readonly string[], places: readonly string[]) => at.some(path => spellings(join(folder, path)).some(name => places.some(place => inside(place, name))));

    /** Puts what was moved back where it was. True when nothing is left to decide: each item is back,
     * or stays aside because its place is taken or gone. */
    async function restore(moving: Moving): Promise<boolean> {
      let settled = true;
      for (const [index, item] of moving.items.entries()) {
        const aside = asidePath(folder!, moving, index), place = join(folder!, item.path);
        if (!same(await identity(aside), item)) continue;
        // An empty folder is somebody's too, and rename() would silently replace it.
        if (await identity(place) || await directoryState(dirname(place), base.uid).catch(() => "missing") !== "directory" || !await parentInside(place)) continue;
        await rename(aside, place).catch(() => { settled = false; });
      }
      await rmdir(dirname(asidePath(folder!, moving, 0))).catch(() => {});
      return settled;
    }
    async function parentInside(place: string): Promise<boolean> {
      const parent = await realpath(dirname(place)).catch(() => null);
      return parent === dirname(place) && inside(parent, folder!);
    }
    async function putBack(moving: Moving): Promise<void> {
      if (!await restore(moving)) return;
      record.moving = null;
      await save();
    }

    function done(moving: Moving, aside: string | null): void {
      if (moving.removal) record.removals.push({ ...moving.removal, aside });
      else record.caches.push({ at: moving.at, count: moving.items.length, bytes: moving.items.reduce((sum, item) => sum + item.bytes, 0), examples: moving.items.slice(0, 5).map(item => item.path) });
      record.moving = null;
    }

    /** Settles what an earlier run was interrupted in. */
    async function recover(): Promise<void> {
      const moving = record.moving;
      if (!moving) return;
      if (moving.state === "moving") await putBack(moving);
      else {
        let kept = false, returned = false;
        for (const [index, item] of moving.items.entries()) {
          const aside = asidePath(folder!, moving, index), there = await identity(aside);
          if (!there) { returned ||= same(await identity(join(folder!, item.path)), item); continue; }
          // Half of it is gone, so it cannot be judged again. It is the same folder, nobody uses it
          // and nothing in it is newer than the decision, or it stays.
          if (!same(there, item) || await directoryState(aside, base.uid) !== "directory") { kept = true; continue; }
          const walk = await walkFolder(dep, aside, base.uid);
          const target: Target = { environment: spellings(aside), around: [], interpreter: null };
          if (walk.reasons.codes.length || walk.newest === null || walk.newest >= Date.parse(moving.at) || await (await processes())(target)) { kept = true; continue; }
          await dep.remove(aside);
        }
        if (returned) record.moving = null;
        else done(moving, kept ? relative(folder!, dirname(asidePath(folder!, moving, 0))) : null);
        await rmdir(dirname(asidePath(folder!, moving, 0))).catch(() => {});
        await save();
      }
      // From the record as it is now, whatever the notice said when it was interrupted.
      if (await noticeWritable(folder!, base.uid) && (record.removals.length || record.caches.length || await identity(join(folder!, REMOVED_NOTE)))) await writeNotice(folder!, base.uid, record);
    }

    /**
     * Moves items aside, looks at them again and deletes them, or puts them back. `look` answers
     * whether everything is still as it was when they were judged.
     */
    async function remove(items: Moving["items"], detail: { requirements: string | null; removal: Omit<Removal, "at" | "list" | "aside" | "path" | "bytes"> } | null, look: (at: (index: number) => string) => Promise<boolean>): Promise<boolean> {
      if (stopped || !await options.active()) return false;
      if (!await openAside(folder!, base.uid) || !await noticeWritable(folder!, base.uid)) return false;
      const nonce = randomUUID();
      const list = detail?.requirements ? await writeList(folder!, base.uid, nonce, detail.requirements) : null;
      const moving: Moving = { nonce, at: stamp(), state: "moving", items,
        removal: detail && { ...detail.removal, path: items[0].path, bytes: items[0].bytes, at: stamp(), list, aside: null } };
      record.moving = moving;
      // Before anything moves. If this cannot be written, nothing does.
      try { await save(); } catch (error) { record.moving = null; throw error; }
      try {
        await dep.step?.("journaled");
        if (!await openAside(folder!, base.uid)) unproved("no place to move to");
        await mkdir(dirname(asidePath(folder!, moving, 0)), { mode: 0o700 });
        for (const [index, item] of items.entries()) {
          const place = join(folder!, item.path);
          if (!await parentInside(place) || await directoryState(place, base.uid) !== "directory" || !same(await identity(place), item)) unproved("changed");
          await rename(place, asidePath(folder!, moving, index));
        }
        await dep.step?.("moved");
        // Taken before the last look, so that a later run takes what that look may have missed as new.
        moving.at = stamp();
        for (const [index, item] of items.entries()) if (!same(await identity(asidePath(folder!, moving, index)), item)) unproved("changed");
        if (!await look(index => asidePath(folder!, moving, index))) unproved("used or changed");
        await dep.step?.("checked");
        if (stopped || !await options.active() || await folders.live(hostId, teamId) !== folder) unproved("the team ended");
        if (!await noticeWritable(folder!, base.uid)) unproved("no notice possible");
        moving.state = "deleting";
        await save();
        await dep.step?.("committed");
        await writeNotice(folder!, base.uid, record);
        await dep.step?.("noted");
      } catch (error) {
        moving.state = "moving";
        await save().catch(() => {});
        await putBack(moving);
        // The notice may already name it.
        if (await noticeWritable(folder!, base.uid) && await identity(join(folder!, REMOVED_NOTE))) await writeNotice(folder!, base.uid, record).catch(() => {});
        if (!(error instanceof Unproved)) throw error;
        return false;
      }
      for (const index of items.keys()) await dep.remove(asidePath(folder!, moving, index));
      await dep.step?.("deleted");
      await rmdir(dirname(asidePath(folder!, moving, 0))).catch(() => {});
      done(moving, null);
      await save();
      await writeNotice(folder!, base.uid, record);
      return true;
    }

    runs.add(runner.nonce);
    try {
      await save();
      await recover();
      const scan = await scanFolder(dep, folder, base.uid);
      const candidates = scan.groups.flatMap(group => group.candidates.map(candidate => ({ group, candidate })));
      const environments = candidates.filter(({ candidate }) => isEnvironment(candidate.kind));
      const usedNow = candidates.length ? await processes() : null;
      const places = candidates.length ? await standing() : [];

      const groups: ReclaimRecord["groups"] = {};
      for (const group of scan.groups) {
        if (!group.candidates.length && !scan.links.some(link => inside(link.path, group.path))) continue;
        const before = record.groups[group.path];
        const busy = before?.digest !== group.digest || occupied([group.path], places) || await usedNow?.({ environment: [], around: spellings(join(folder, group.path)), interpreter: null });
        groups[group.path] = { digest: group.digest, names: group.names, quiet: before && !busy ? before.quiet + elapsed : 0 };
      }
      record.groups = groups;
      const aside = environments.length ? await openAside(folder, base.uid) : null;
      const marks = !!aside && await marksWork(dep, aside, base.uid);
      const watched: ReclaimRecord["environments"] = {};
      for (const { candidate } of marks ? environments : []) {
        try {
          const files = await markedFiles(folder, candidate);
          const look = await outside(candidate);
          const before = record.environments[candidate.path];
          const left = before?.look === look && await marksUntouched(files) && !await usedNow!(await target(candidate, []));
          if (!left) await setMarks(dep, files, base.uid);
          watched[candidate.path] = { look, quiet: left ? before.quiet + elapsed : 0, refused: left ? before.refused : null };
        } catch (error) { if (!(error instanceof Unproved) && (error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
      }
      record.environments = watched;
      lastCheck.set(key, started);
      await save();

      const untracked = createTracking(dep, folder, scan.groups);
      // The record holds one move. While something could not be put back, nothing else is moved, or the
      // next check would no longer know where it belongs.
      const goOn = () => !stopped && !record.moving && dep.uptime() - started < dep.budgetMs;
      let removed = false, others: Scan["links"] | null | undefined;
      for (const { group, candidate } of environments) {
        const state = watched[candidate.path];
        if (!state || !goOn() || Math.min(state.quiet, groups[group.path].quiet) < IDLE_MS) continue;
        if (state.refused !== null && state.quiet < state.refused + RETRY_MS) continue;
        others ??= others === undefined ? await linksElsewhere(options) : null;
        try { if (await removeEnvironment(group, candidate, scan, others)) removed = true; }
        catch (error) {
          if (!(error instanceof Unproved) && !(error instanceof TempCheckError)) console.warn("[atrium] team: an unused environment stays:", error instanceof Error ? (error as NodeJS.ErrnoException).code ?? error.name : "error");
          state.refused = state.quiet;
          await save();
        }
      }
      const caches: { group: Group; candidate: Candidate }[] = candidates.filter(({ group, candidate }) => !isEnvironment(candidate.kind) && groups[group.path].quiet >= IDLE_MS);
      for (let at = 0; at < caches.length && goOn(); at += BATCH) if (await removeCaches(caches.slice(at, at + BATCH), untracked)) removed = true;
      if (removed) {
        // Removing something changes the times of the folder it was in. That is no use of it.
        const after = await scanFolder(dep, folder, base.uid);
        for (const group of after.groups) if (groups[group.path]?.names === group.names) groups[group.path].digest = group.digest;
        await save();
      }

      async function removeEnvironment(group: Group, candidate: Candidate, scan: Scan, others: Scan["links"] | null): Promise<boolean> {
        const root = join(folder!, candidate.path);
        // Other checkouts may use it through a link; then they have to be left alone as long.
        const real = await realpath(root);
        const users = scan.links.filter(link => inside(link.target, real)).map(link => scan.groups.filter(item => inside(link.path, item.path)).sort((a, b) => b.path.length - a.path.length)[0]);
        if (users.some(user => !user || (groups[user.path]?.quiet ?? 0) < IDLE_MS)) return false;
        if (!others || others.some(link => inside(link.target, real))) return false;
        const around = [...new Set([group.path, ...users.map(user => user!.path)])];
        await untracked(candidate);
        const files = await markedFiles(folder!, candidate);
        const marked = new Set(files.map(file => relative(root, file)));
        const before = await walkFolder(dep, root, base.uid, marked);
        whole(before);
        const { used, team } = await options.places();
        const untrusted = [folders.paths(hostId, teamId).root, ...used, ...team].filter(path => !homeItself(path));
        const contents = await readUnseen(dep, files, aside!);
        await dep.step?.("read");
        const read = async (path: string, limit?: number) => contents.get(path) ?? readFile(path, limit);
        const proof = candidate.kind === "uv-environment"
          ? { ...await proveUvEnvironment({ runCommand: dep.runCommand, cache: dep.caches.uv, programs: dep.programs, pythons: dep.pythons, untrusted, read }, root), cache: dep.caches.uv }
          : { ...await proveNpmModules(dep.caches.npm, root, read), cache: dep.caches.npm, python: null, requirements: null, editable: false };
        // The marks stood all the while: whoever read one since the start of this check used it.
        if (!await marksUntouched(files)) return false;
        const lock = join(dirname(root), candidate.kind === "uv-environment" ? "uv.lock" : "package-lock.json");
        await dep.step?.("proved");
        const interpreter = candidate.kind === "uv-environment" ? await realpath(join(root, "bin", "python")) : null;
        const free = async (at: string) => !occupied([...around, candidate.path], await standing()) &&
          !await (await processes())({ environment: [...new Set([...spellings(root), ...spellings(at)])], around: around.flatMap(path => spellings(join(folder!, path))), interpreter });
        if (!await free(root)) return false;
        return remove([{ path: candidate.path, dev: candidate.dev, ino: candidate.ino, bytes: before.bytes }],
          { requirements: proof.requirements, removal: { kind: candidate.kind, cache: proof.cache, python: proof.python, editable: proof.editable } },
          async at => (await walkFolder(dep, at(0), base.uid, marked)).digest === before.digest && await free(at(0)) &&
            await marksUntouched(files.map(file => join(at(0), relative(root, file)))) && sha256(await readFile(lock)) === proof.lock);
      }
    } finally {
      runs.delete(runner.nonce);
      const current = await readRecord(paths, base.uid).catch(() => null);
      if (current?.runner?.nonce === runner.nonce) await writeRecord(paths, { ...current, runner: null }).catch(() => {});
    }

    /** What the environment looks like from outside: enough to notice an installation. */
    async function outside(candidate: Candidate): Promise<string> {
      const root = join(folder!, candidate.path);
      const parts = [root, ...candidate.kind === "uv-environment" ? [join(root, "pyvenv.cfg"), join(root, "bin"), join(root, "lib")] : [join(root, ".package-lock.json"), join(root, ".bin")]];
      return sha256(JSON.stringify(await Promise.all(parts.map(async path => {
        const stat = await lstat(path, { bigint: true }).catch(() => null);
        return stat && [stat.dev, stat.ino, stat.size, stat.mtimeNs].map(String);
      }))));
    }
    async function target(candidate: Candidate, around: string[]): Promise<Target> {
      const root = join(folder!, candidate.path);
      return { environment: spellings(root), around, interpreter: candidate.kind === "uv-environment" ? await realpath(join(root, "bin", "python")).catch(() => null) : null };
    }
    async function removeCaches(batch: { group: Group; candidate: Candidate }[], untracked: (candidate: Candidate) => Promise<void>): Promise<boolean> {
      const items: Moving["items"] = [], walks: TempWalk[] = [], around = new Set<string>();
      for (const { group, candidate } of batch) {
        const root = join(folder!, candidate.path);
        try {
          await untracked(candidate);
          const walk = await walkFolder(dep, root, base.uid);
          whole(walk);
          await (candidate.kind === "python-cache" ? provePythonCache(root) : proveToolCache(root));
          items.push({ path: candidate.path, dev: candidate.dev, ino: candidate.ino, bytes: walk.bytes });
          walks.push(walk);
          around.add(group.path);
        } catch { /* It stays. */ }
      }
      if (!items.length) return false;
      await dep.step?.("proved");
      const target: Target = { environment: [], around: [...around].flatMap(path => spellings(join(folder!, path))), interpreter: null };
      const free = async () => !occupied([...around], await standing()) && !await (await processes())(target);
      if (!await free()) return false;
      return remove(items, null, async at => {
        for (const [index, walk] of walks.entries()) if ((await walkFolder(dep, at(index), base.uid)).digest !== walk.digest) return false;
        return free();
      });
    }
  }

  /** Links in the team's working folders, which are not in its temporary folder. */
  async function linksElsewhere(options: ReclaimOptions): Promise<Scan["links"] | null> {
    const links: Scan["links"] = [];
    for (const place of new Set((await options.places()).team)) {
      const found = await linksBelow(place).catch(() => null);
      if (!found) return null;
      links.push(...found);
    }
    return links;
  }

  return {
    /** One check of one team. Never throws: what cannot be checked stays. */
    check: (options: ReclaimOptions): Promise<void> => exclusive(options.hostId, async () => {
      try { if (!stopped) await check(options); }
      catch (error) {
        lastCheck.delete(JSON.stringify([options.hostId, options.teamId]));
        if (!(error instanceof Unproved)) console.warn("[atrium] team: checking for unused environments failed:", error instanceof Error ? (error as NodeJS.ErrnoException).code ?? error.name : "error");
      }
    }),
    /** How many removed environments the team has not made again. */
    async missing(hostId: string, teamId: string): Promise<number> {
      return await folders.live(hostId, teamId) ? missingEnvironments(folders.paths(hostId, teamId), base.uid) : 0;
    },
    stop(): void { stopped = true; },
  };
}
export type TempReclaimer = ReturnType<typeof createTempReclaimer>;

function whole(walk: TempWalk): void {
  if (walk.reasons.codes.length || walk.dotGit.length || walk.gitDirectories.length || walk.special.length || walk.sockets.length) unproved("holds more than packages");
}
/** A session may stand in the home folder itself. Then "outside every working folder" cannot be meant:
 * uv and its interpreters are installed below it. */
const homeItself = (path: string) => inside(homedir(), path);
