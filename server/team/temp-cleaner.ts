// Deletes the temporary folder of an ended team once nothing uses it and nothing in it would be
// lost. The folder is checked, moved aside inside the same parent, checked again and only then
// deleted; whatever cannot be shown to be safe stays, with every reason for the team directory.
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, readdir, realpath, rename, rm } from "node:fs/promises";
import { join, relative } from "node:path";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type { TeamRecord } from "../../shared/team/model";
import type { TeamTempFolder, TeamTempOutcome, TeamTempReason } from "../../shared/team/temp-rpc";
import { agentFamily } from "../../shared/agent-family";
import { allAgents, recordedSessionsSettled, type TeamClosureOptions } from "./cleanup";
import { sessionEntries } from "./operations";
import { plannedAgentId } from "./sessions";
import { directoryState, NOTHING_FOUND, type TempFolders, type TempOwner, type TempPaths, type TempRunner } from "./temp-folder";
import { checkFailure, findProcesses, inside, inspectDependencies, inspectRepositories, noRemoteToken, shownRepositories, TempCheckError, TempReasons, walkFolder, type TempInspectDependencies, type TempWalk } from "./temp-inspect";

type Paseo = PluginHandlerContext["paseo"];
export type TempCleanOptions = Pick<TeamClosureOptions, "store" | "adapter" | "hostId" | "teamId"> & { paseo: Paseo };
/** At most one of them, straight from a user's request. They are arguments only: no saved state can
 * supply one, so automatic cleanup has no way to delete what needs a confirmation. */
export interface TempConfirmation { confirmNoRemote?: string; resumeInterrupted?: string }

export interface TempCleanerDependencies extends TempInspectDependencies {
  /** Waits before each automatic attempt after a team ends: its processes may still be exiting. */
  retryDelaysMs: readonly number[];
  /** For all checks of one cleanup together. The host's other cleanups wait behind it. */
  checkTimeoutMs: number;
  remove(path: string): Promise<void>;
  /** Called between the steps of a cleanup, for tests that change something in between. */
  step?(name: "checked" | "renamed" | "committed"): Promise<void>;
}
export const cleanerDependencies: TempCleanerDependencies = {
  ...inspectDependencies,
  retryDelaysMs: [3_000, 30_000, 120_000, 600_000],
  checkTimeoutMs: 15 * 60_000,
  remove: path => rm(path, { recursive: true, force: true }),
};

const ended = (team: TeamRecord) => team.status === "closed" || team.status === "cancelled";
/** Reasons that may pass by themselves. The others wait for the user, so they are looked at rarely. */
const PASSING: ReadonlySet<string> = new Set<TeamTempReason>(["process", "terminal", "session", "check-failed", "check-timeout", "changed", "delete-failed"]);
const PASSING_INTERVAL_MS = 10 * 60_000;
const LASTING_INTERVAL_MS = 6 * 60 * 60_000;

// Runs of this process, by nonce. A reloaded plugin can share the process with its old copy, whose
// deletion may still be going on, so the set outlives the module.
const registry = globalThis as { [key: symbol]: unknown };
const RUNS = Symbol.for("atrium.team-temp.runs");
const runs = (registry[RUNS] ??= new Set<string>()) as Set<string>;

const interruptedToken = (owner: TempOwner) => owner.trash?.manualOnly
  ? createHash("sha256").update(JSON.stringify(["atrium-team-tmp-interrupted", 1, owner.hostId, owner.teamId, owner.trash.dev, owner.trash.ino, owner.trash.at, owner.trash.nonce])).digest("hex")
  : null;

export function createTempCleaner(folders: TempFolders, overrides: Partial<TempCleanerDependencies> = {}) {
  const dep = { ...cleanerDependencies, ...overrides };
  const { base } = folders;
  const stamp = () => new Date(dep.now()).toISOString();
  let stopped = false;
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  /** One cleanup at a time per host; a request equal to a waiting or running one joins it. */
  const chains = new Map<string, Promise<unknown>>();
  const queued = new Map<string, Promise<void>>();
  const busy = new Map<string, number>();
  const teamKey = (hostId: string, teamId: string) => JSON.stringify([hostId, teamId]);

  let startedAt = "";
  async function processStart(pid: number): Promise<string> {
    const result = await dep.runCommand(process.platform === "darwin" ? "/bin/ps" : "ps", ["-o", "lstart=", "-p", String(pid)], { timeoutMs: 10_000, env: { LC_ALL: "C" } });
    return result.code === 0 ? result.stdout.trim() : "";
  }
  /** Always with a start time: without one, a later process with the same number would look like
   * this run and the folder would seem to be in cleanup for good. */
  async function newRunner(): Promise<TempRunner> {
    startedAt ||= await processStart(process.pid);
    if (!startedAt) throw new TempCheckError("check-failed");
    return { pid: process.pid, startedAt, nonce: randomUUID() };
  }
  /** Another plugin process, or this one's earlier copy, is in the middle of a cleanup. */
  async function running(runner: TempRunner | null): Promise<boolean> {
    if (!runner) return false;
    if (runner.pid === process.pid) return runs.has(runner.nonce);
    try { process.kill(runner.pid, 0); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ESRCH") return false; }
    const now = await processStart(runner.pid).catch(() => "");
    // Not being able to ask just now is not proof that the number was reused.
    return !now || now === runner.startedAt;
  }

  const spellings = (path: string) => [path, ...base.aliases.map(alias => join(alias, relative(base.path, path)))];

  /** Sessions first: an idle one holds nothing in the folder, so the process list cannot show it. */
  async function findSessions(options: TempCleanOptions, team: TeamRecord, names: readonly string[]): Promise<TempReasons> {
    const reasons = new TempReasons();
    const within = async (path: unknown) => {
      if (typeof path !== "string" || !path) return false;
      const actual = await realpath(path).catch(() => path);
      return names.some(name => inside(path, name) || inside(actual, name));
    };
    const agents = await allAgents(options.paseo);
    if (!await recordedSessionsSettled(options, team, agents)) reasons.add("session");
    const family = agentFamily(sessionEntries(team).map(({ session }) => plannedAgentId(team.hostId, team.id, session.id)), agents, team.hostId);
    const related = new Set(family.members.map(agent => agent.id));
    if (family.collision) reasons.add("session");
    for (const agent of agents) if (!agent.archivedAt && (related.has(agent.id) || await within(agent.cwd))) reasons.add("session", agent.title ?? "");
    const terminals = await options.paseo.terminals.list();
    if (!Array.isArray(terminals.entries)) throw new TempCheckError("check-failed");
    for (const terminal of terminals.entries) {
      if (!terminal.id?.trim() || typeof terminal.cwd !== "string") throw new TempCheckError("check-failed");
      if (await within(terminal.cwd)) reasons.add("terminal", terminal.name ?? "");
    }
    return reasons;
  }

  /**
   * The checks of one cleanup, under one time limit. Every check only reads and hands back what it
   * found; moving and deleting happen in the cleanup itself. So one that is still going when the time
   * is up is left behind without a say, and its commands stop as well.
   */
  function timedChecks() {
    const deadline = dep.now() + dep.checkTimeoutMs;
    const left = () => deadline - dep.now();
    const timed: TempInspectDependencies = {
      ...dep,
      get walkTimeoutMs() { return Math.min(dep.walkTimeoutMs, left()); },
      runCommand: async (command, args, options) => {
        if (left() <= 0) throw new TempCheckError("check-timeout");
        return dep.runCommand(command, args, { ...options, timeoutMs: Math.min(options?.timeoutMs ?? 30_000, left()) });
      },
    };
    /** Collects into `reasons`; a check that could not finish is a reason as well. */
    async function check<T>(reasons: TempReasons, run: () => Promise<T>): Promise<T | null> {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        if (left() <= 0) throw new TempCheckError("check-timeout");
        const result = await Promise.race([run(), new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new TempCheckError("check-timeout")), left()); })]);
        if (result instanceof TempReasons) reasons.merge(result);
        return result;
      } catch (error) { reasons.add(checkFailure(error)); return null; }
      finally { clearTimeout(timer); }
    }
    return { timed, check };
  }

  async function identity(path: string) {
    const stat = await lstat(path, { bigint: true });
    return { dev: String(stat.dev), ino: String(stat.ino) };
  }

  /** Read-only directories stop a deletion. Only our own real directories on the same volume are
   * opened up. Everything goes through one handle that refuses a link: chmod by path would change
   * what a swapped-in link points to, and Node's lchmod does not work on directories. */
  async function openDirectories(root: string): Promise<void> {
    const { dev } = await identity(root);
    const pending = [root];
    while (pending.length) {
      const path = pending.pop()!;
      const handle = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
      try {
        const stat = await handle.stat({ bigint: true });
        if (!stat.isDirectory() || stat.uid !== BigInt(base.uid) || String(stat.dev) !== dev) continue;
        if ((stat.mode & 0o700n) !== 0o700n) await handle.chmod(Number(stat.mode & 0o7777n) | 0o700);
      } finally { await handle.close(); }
      for (const entry of await readdir(path, { withFileTypes: true })) if (entry.isDirectory()) pending.push(join(path, entry.name));
    }
  }
  async function removeTrash(path: string): Promise<boolean> {
    try { await dep.remove(path); }
    catch (error) {
      if (!["EACCES", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? "")) return false;
      try { await openDirectories(path); await dep.remove(path); } catch { return false; }
    }
    return true;
  }

  async function clean(options: TempCleanOptions, confirmation: TempConfirmation): Promise<void> {
    const { hostId, teamId, store } = options;
    const at = folders.paths(hostId, teamId);
    const readTeam = async () => { const team = await store.get(teamId); return team && team.hostId === hostId && ended(team) ? team : null; };
    const team = await readTeam();
    if (!team) return;
    const found = await folders.read(hostId, teamId);
    if (found.status !== "ours") return;
    let owner = found.owner;
    if (await running(owner.runner)) return;

    const runner = await newRunner();
    const { timed, check } = timedChecks();
    async function save(change: Partial<TempOwner>): Promise<void> {
      // Another process may have taken over after this one was thought dead: leave its state alone.
      const current = await folders.read(hostId, teamId);
      if (current.status !== "ours") throw new Error("owner-changed");
      if (current.owner.runner && current.owner.runner.nonce !== runner.nonce && await running(current.owner.runner)) throw new Error("owner-changed");
      owner = { ...current.owner, ...change };
      await folders.write(owner);
    }
    const finish = (outcome: TeamTempOutcome, change: Partial<TempOwner>) =>
      save({ runner: null, checkedAt: stamp(), lastAttempt: { at: stamp(), outcome }, ...change });
    /** Every path to "deleted" looks at the disk itself. Nothing found before is carried over. */
    async function finishDeleted(): Promise<boolean> {
      if (!await folders.gone(hostId, teamId)) return false;
      await finish("deleted", { ...structuredClone(NOTHING_FOUND), state: "deleted", bytes: null, sizeAt: null, trash: null });
      return true;
    }
    const hold = (reasons: TempReasons, change: Partial<TempOwner> = {}, outcome: TeamTempOutcome = "held") =>
      finish(outcome, { state: "held", reasons: reasons.list(), noRemoteToken: null, noRemoteRepositories: { total: 0, items: [] }, ...change });

    runs.add(runner.nonce);
    try {
      if (owner.state === "deleting") return await resume();
      if (["checking", "held", "pending"].includes(owner.state) && await directoryState(at.trash, base.uid) === "directory" &&
          await directoryState(at.folder, base.uid) === "missing") await rename(at.trash, at.folder); // Moved aside, but its deletion was never committed.
      if (await finishDeleted()) return;
      await save({ state: "checking", runner, trash: null });

      const reasons = new TempReasons();
      const place = await directoryState(at.folder, base.uid);
      if (place === "link" || place === "owner") { reasons.add(place); return await hold(reasons); }
      // Renaming onto an empty directory would silently replace it.
      if (place === "missing" || await directoryState(at.trash, base.uid) !== "missing") { reasons.add("changed"); return await hold(reasons); }
      const before = await identity(at.folder);
      const names = [...spellings(at.folder), ...spellings(at.trash)];

      const first = await inspect(names, team, reasons);
      const { walk, token, shown } = first;
      const confirmed = token !== null && confirmation.confirmNoRemote === token;
      if (!walk || (reasons.codes.length && !confirmed))
        return await hold(reasons, shown, token !== null && confirmation.confirmNoRemote ? "confirmation-changed" : "held");

      await dep.step?.("checked");
      if (stopped) return await hold(reasons, { ...shown, state: "pending" });
      await rename(at.folder, at.trash);
      const problems = new TempReasons();
      await dep.step?.("renamed");
      // Before the last look, so that a restart takes whatever that look could have missed as new.
      const since = stamp();
      const same = (after: Awaited<ReturnType<typeof identity>>) => after.dev === before.dev && after.ino === before.ino;
      if (await directoryState(at.trash, base.uid) !== "directory" || !same(await identity(at.trash))) problems.add("changed");
      else {
        const latest = await check(problems, readTeam);
        if (latest) await check(problems, () => findSessions(options, latest, names)); else problems.add("session");
        const after = await check(problems, () => walkFolder(timed, at.trash, base.uid));
        if (after && after.digest !== walk.digest) problems.add("changed");
        await check(problems, () => findProcesses(timed, at.trash, names, new Set([...walk.sockets, ...after?.sockets ?? []])));
        if (confirmed && await check(problems, () => first.tokenOf(at.trash)) !== token) problems.add("changed");
      }
      if (stopped) problems.add("changed");
      if (problems.codes.length) {
        // Put it back under its name. If something is there now, it stays aside and is kept.
        if (await directoryState(at.folder, base.uid) === "missing") await rename(at.trash, at.folder).catch(() => {});
        if (confirmed && !stopped && problems.codes.every(code => code === "changed")) {
          // The user agreed to something that is no longer there. Look again, so that they are asked
          // about what is there now.
          const again = new TempReasons();
          const latest = await inspect(names, team, again);
          return await hold(again.codes.length ? again : problems, latest.shown, latest.token !== null && latest.token !== token ? "confirmation-changed" : "held");
        }
        problems.merge(reasons);
        return await hold(problems, { ...shown, noRemoteToken: null });
      }

      // From here a restart finishes the deletion instead of starting over. One write says all of it:
      // that it began, on which directory, and that only the user may continue a confirmed one.
      await save({ ...shown, state: "deleting", reasons: [], noRemoteToken: null, trash: { ...before, at: since, nonce: randomUUID(), manualOnly: confirmed } });
      await dep.step?.("committed");
      await remove();
    } finally {
      runs.delete(runner.nonce);
    }

    /** Every check of the folder in its place. Collects all reasons, not only the first. */
    async function inspect(names: readonly string[], record: TeamRecord, reasons: TempReasons) {
      await check(reasons, () => findSessions(options, record, names));
      await check(reasons, () => findProcesses(timed, at.folder, names, new Set()));
      const walk = await check(reasons, () => walkFolder(timed, at.folder, base.uid));
      if (walk) reasons.merge(walk.reasons);
      const git = walk && await check(reasons, () => inspectRepositories(timed, at.folder, walk));
      if (git) reasons.merge(git.reasons);
      if (walk) await check(reasons, () => findProcesses(timed, at.folder, names, walk.sockets));
      const noRemote = git?.noRemote ?? [];
      const tokenOf = (folder: string) => noRemoteToken(timed, folder, [hostId, teamId], noRemote.map(item => relative(at.folder, item.directory)));
      // Offered only when a confirmation is all that is missing.
      const token = reasons.codes.length === 1 && reasons.has("git-no-remote") ? await check(reasons, () => tokenOf(at.folder)) : null;
      return { walk, token, tokenOf, shown: { ...(walk ? { bytes: walk.bytes, sizeAt: stamp() } : {}), noRemoteToken: token, noRemoteRepositories: shownRepositories(noRemote) } };
    }

    async function remove(): Promise<void> {
      const removed = await removeTrash(at.trash);
      if (removed && await directoryState(at.trash, base.uid) === "missing") {
        if (await finishDeleted()) return;
        // The folder's own name exists again. It was never checked, so it starts from the beginning.
        return finish("held", { ...structuredClone(NOTHING_FOUND), state: "pending", trash: null });
      }
      const reasons = new TempReasons();
      reasons.add("delete-failed");
      await finish("failed", { reasons: reasons.list() });
    }

    /** Continues a deletion. Its repositories are half gone and cannot be judged any more, so this
     * relies on the checks before it: the same directory, unused, with nothing new inside. */
    async function resume(): Promise<void> {
      const trash = owner.trash;
      const place = await directoryState(at.trash, base.uid);
      if (place === "missing") {
        if (await finishDeleted()) return;
        return save({ ...structuredClone(NOTHING_FOUND), state: "pending", trash: null, runner: null });
      }
      await save({ runner });
      const reasons = new TempReasons();
      const now = place === "directory" ? await identity(at.trash) : null;
      if (place !== "directory") reasons.add(place);
      else if (!trash || now?.dev !== trash.dev || now.ino !== trash.ino) reasons.add("changed");
      else {
        const names = [...spellings(at.folder), ...spellings(at.trash)];
        await check(reasons, () => findSessions(options, team!, names));
        const walk: TempWalk | null = await check(reasons, () => walkFolder(timed, at.trash, base.uid));
        if (walk) {
          reasons.merge(walk.reasons);
          // Something new inside since then was never checked. Without creation times, no telling.
          if (walk.newest === null) reasons.add("check-failed");
          else if (walk.newest >= Date.parse(trash.at)) reasons.add("changed");
          await check(reasons, () => findProcesses(timed, at.trash, names, walk.sockets));
        }
      }
      if (reasons.codes.length) return finish("held", { reasons: reasons.list() });
      if (trash!.manualOnly && confirmation.resumeInterrupted !== interruptedToken(owner)) return finish("interrupted", { reasons: [] });
      await save({ reasons: [] });
      await remove();
    }
  }

  function enqueue(options: TempCleanOptions, confirmation: TempConfirmation): Promise<void> {
    const key = teamKey(options.hostId, options.teamId);
    const request = JSON.stringify([key, confirmation.confirmNoRemote ?? null, confirmation.resumeInterrupted ?? null]);
    const same = queued.get(request);
    if (same) return same;
    busy.set(key, (busy.get(key) ?? 0) + 1);
    const work = (chains.get(options.hostId) ?? Promise.resolve()).then(async () => {
      try { if (!stopped) await clean(options, confirmation); }
      catch (error) {
        console.warn("[atrium] team: temporary folder cleanup failed:", error instanceof Error ? error.message : String(error));
        await failed(options).catch(() => {});
      } finally {
        queued.delete(request);
        const left = (busy.get(key) ?? 1) - 1;
        if (left) busy.set(key, left); else busy.delete(key);
      }
    });
    queued.set(request, work);
    chains.set(options.hostId, work);
    return work;
  }
  /** An unexpected error must not leave a run that looks alive. A started deletion keeps its state. */
  async function failed({ hostId, teamId }: TempCleanOptions): Promise<void> {
    const found = await folders.read(hostId, teamId);
    if (found.status !== "ours" || !found.owner.runner || await running(found.owner.runner)) return;
    const reasons = new TempReasons();
    reasons.add(found.owner.state === "deleting" ? "delete-failed" : "check-failed");
    await folders.write({ ...found.owner, runner: null, reasons: reasons.list(), noRemoteToken: null, checkedAt: stamp(), lastAttempt: { at: stamp(), outcome: "failed" } });
  }

  /** What is left to do for one team, from its owner file and the disk. Null: nothing. */
  async function due(hostId: string, teamId: string): Promise<{ passing: boolean; checkedAt: string | null } | null> {
    const found = await folders.read(hostId, teamId);
    if (found.status !== "ours") return null;
    if (found.owner.state === "deleted" && await folders.gone(hostId, teamId)) return null;
    return { passing: !found.owner.trash?.manualOnly && found.owner.reasons.every(reason => PASSING.has(reason.code)), checkedAt: found.owner.checkedAt };
  }

  /** After a team ends. Returns at once; the attempts run later and stop once one settles it. */
  function schedule(options: TempCleanOptions, attempt = 0): void {
    const key = teamKey(options.hostId, options.teamId);
    if (stopped || attempt >= dep.retryDelaysMs.length || (attempt === 0 && timers.has(key))) return;
    const timer = setTimeout(() => {
      void (async () => {
        await enqueue(options, {});
        const left = await due(options.hostId, options.teamId);
        timers.delete(key);
        if (left?.passing) schedule(options, attempt + 1);
      })().catch(() => { timers.delete(key); });
    }, dep.retryDelaysMs[attempt]);
    timer.unref?.();
    timers.set(key, timer);
  }

  /** At a quiet moment (the list was read, a sweep ran): ended teams whose folder is still there and
   * was not looked at lately. Also finds folders left by a restart or by an older version. */
  async function kick(teams: readonly TeamRecord[], optionsFor: (teamId: string) => TempCleanOptions): Promise<void> {
    for (const team of teams) {
      if (stopped) return;
      if (!ended(team) || timers.has(teamKey(team.hostId, team.id))) continue;
      const left = await due(team.hostId, team.id).catch(() => null);
      if (!left) continue;
      const interval = left.passing ? PASSING_INTERVAL_MS : LASTING_INTERVAL_MS;
      if (left.checkedAt && dep.now() - Date.parse(left.checkedAt) < interval) continue;
      void enqueue(optionsFor(team.id), {});
    }
  }

  /** What the team directory shows, from saved values and the disk entry itself; never a new check. */
  async function describe(team: TeamRecord): Promise<TeamTempFolder | null> {
    const { hostId, id: teamId } = team;
    const at: TempPaths = folders.paths(hostId, teamId);
    const found = await folders.read(hostId, teamId);
    const empty = { teamId, path: at.folder, bytes: null, sizeAt: null, checkedAt: null, ...structuredClone(NOTHING_FOUND), interruptedToken: null, lastAttempt: null };
    if (found.status === "not-ours") {
      return await folders.gone(hostId, teamId) ? null : { ...empty, state: "held", reasons: [{ code: "not-ours", count: 1, examples: [] }] };
    }
    if (found.status !== "ours") return null;
    const { owner } = found;
    const cleaning = busy.has(teamKey(hostId, teamId)) || ((owner.state === "checking" || owner.state === "deleting") && await running(owner.runner));
    const unfinished = owner.state === "deleting";
    const changed = owner.reasons.some(reason => reason.code === "changed");
    const state = !ended(team) ? "active" as const : cleaning ? "cleaning" as const
      : owner.state === "deleted" ? await folders.gone(hostId, teamId) ? "deleted" as const : "pending" as const
      : owner.state === "held" || (unfinished && (owner.trash?.manualOnly || owner.reasons.length)) ? "held" as const : "pending" as const;
    return { teamId, state, path: await directoryState(at.trash, base.uid) === "missing" ? at.folder : at.trash,
      reasons: owner.reasons, bytes: owner.bytes, sizeAt: owner.sizeAt, checkedAt: owner.checkedAt,
      noRemoteToken: state === "held" ? owner.noRemoteToken : null, noRemoteRepositories: owner.noRemoteRepositories,
      // New content since the deletion stopped was never checked, so there is nothing to confirm.
      interruptedToken: state === "held" && unfinished && !changed ? interruptedToken(owner) : null, lastAttempt: owner.lastAttempt };
  }

  function stop(): void {
    stopped = true;
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
  }

  return { clean: enqueue, schedule, kick, describe, stop };
}
export type TempCleaner = ReturnType<typeof createTempCleaner>;
