// Where a team's temporary folder is, and the file beside it that says it is ours.
//
// The path always comes from the host and team IDs; nothing recorded or sent by a client or an agent
// is ever used as one. The owner file, not the team record, marks a team made with this feature:
// records are strict, so an older version would refuse every team of the host over a new field.
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, lstat, mkdir, open, readdir, realpath, rename, rmdir, unlink } from "node:fs/promises";
import { userInfo } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { TeamIdSchema } from "../../shared/team/model";
import { MAX_TEMP_EXAMPLES, MAX_TEMP_REPOSITORIES, TeamTempKeptSchema } from "../../shared/team/temp-rpc";

const timestamp = z.iso.datetime();
const digits = z.string().regex(/^\d+$/);
const hex = z.string().regex(/^[0-9a-f]{64}$/);

export const TempRunnerSchema = z.object({ pid: z.number().int().positive(), startedAt: z.string(), nonce: z.string() });
export type TempRunner = z.infer<typeof TempRunnerSchema>;

export const TempOwnerSchema = z.object({
  v: z.literal(1),
  hostId: z.string().min(1).max(256),
  teamId: TeamIdSchema,
  /** The daemon's own home: a copied home has the same host and team IDs but owns nothing here. */
  home: z.string().min(1),
  state: z.enum(["creating", "active", "pending", "checking", "deleting", "held", "deleted"]),
  reasons: z.array(z.object({ code: z.string().min(1), count: z.number().int().positive(), examples: z.array(z.string()).max(MAX_TEMP_EXAMPLES) })),
  bytes: z.number().int().nonnegative().nullable(),
  sizeAt: timestamp.nullable(),
  checkedAt: timestamp.nullable(),
  /** What the user was shown, never a permission: a request must bring the same value. */
  noRemoteToken: hex.nullable(),
  noRemoteRepositories: z.object({
    total: z.number().int().nonnegative(),
    items: z.array(z.object({ path: z.string().min(1), commits: z.number().int().nonnegative(), lastCommitAt: timestamp.nullable() })).max(MAX_TEMP_REPOSITORIES),
  }),
  lastAttempt: z.object({ at: timestamp, outcome: z.string().min(1) }).nullable(),
  /** Who is checking or deleting right now. */
  runner: TempRunnerSchema.nullable(),
  /** The renamed folder a deletion was committed to. manualOnly restricts: automatic cleanup must
   * never finish a deletion that only went ahead because the user confirmed it. */
  trash: z.object({ dev: digits, ino: digits, at: timestamp, nonce: z.string(), manualOnly: z.boolean() }).nullable(),
  // Optional, all of them: an owner file from before them is still ours, and an older version, which
  // drops them, then takes everything in the folder for what it looks like and keeps more.
  reclaimableBytes: z.number().int().nonnegative().nullable().optional(),
  reclaimableEstimated: z.boolean().optional(),
  kept: TeamTempKeptSchema.optional(),
  /** The folder that was last moved aside, so that nothing else under that name is taken for it. */
  aside: z.object({ dev: digits, ino: digits }).optional(),
  /** A directory in the folder that holds what was found to be safe to delete while the rest stays. */
  staging: z.object({ name: z.string().regex(/^\.atrium-removing-[0-9a-f]{8}$/), dev: digits, ino: digits, at: timestamp }).optional(),
});
export type TempOwner = z.infer<typeof TempOwnerSchema>;

export interface TempPaths { root: string; folder: string; trash: string; owner: string; /** What was removed from it while the team works (temp-reclaim-record.ts). */ reclaimed: string }

/** The part of the path that is trusted to exist: the user's home. Only tests pass another. */
export interface TempBase { path: string; /** Other spellings of the same directory. */ aliases: string[]; uid: number }

let testBase: string | null = null;
/** For tests: every folder is made under this directory. Without it, tests get no folders at all. */
export function setTeamTempBase(path: string | null): void { testBase = path; }

/** Lets a disposable daemon keep its teams' folders inside its own home instead of the user's. */
export const TEMP_BASE_VARIABLE = "ATRIUM_TEAM_TEMP_BASE";
/**
 * The directory that variable gives this daemon: undefined to go by the user's home as always, null
 * to have no folders at all. The daemon in the user's own ~/.paseo never listens to it, so one left
 * in a shell cannot hide the folders of real teams. Any other daemon gets the directory it names or
 * nothing: falling back to the user's home is what the variable is there to prevent.
 */
export async function chosenBase(env: NodeJS.ProcessEnv, userHome: string, uid: number): Promise<string | null | undefined> {
  const value = env[TEMP_BASE_VARIABLE];
  if (value === undefined) return undefined;
  const real = (path: string) => realpath(path).catch(() => null);
  const own = env.PASEO_HOME ? await real(env.PASEO_HOME) : null;
  const standard = join(userHome, ".paseo");
  if (!own || own === (await real(standard) ?? standard)) return undefined;
  const chosen = isAbsolute(value) ? await real(value) : null;
  const suffix = chosen === null ? ".." : relative(own, chosen);
  if (chosen === null || suffix === ".." || suffix.startsWith(".." + sep) || isAbsolute(suffix) || await directoryState(chosen, uid) !== "directory") {
    console.warn(`[atrium] team: ${TEMP_BASE_VARIABLE} is not a directory of this daemon's home; teams get no temporary folder`);
    return null;
  }
  return chosen;
}

/** Null where the feature is off: Windows, or a test that did not choose a directory. */
export async function teamTempBase(): Promise<TempBase | null> {
  const uid = process.getuid?.();
  if (uid === undefined) return null;
  // The second one is set by the tests' own helper: Node sets the first only in its test runner.
  if (testBase === null && (process.env.NODE_TEST_CONTEXT || process.env.ATRIUM_TEST)) return null;
  // Not $HOME: a changed HOME would lose the folders made before.
  const userHome = userInfo().homedir;
  const chosen = testBase === null ? await chosenBase(process.env, userHome, uid) : undefined;
  if (chosen === null) return null;
  const home = testBase ?? chosen ?? userHome;
  const path = await realpath(home);
  return { path, aliases: resolve(home) === path ? [] : [resolve(home)], uid };
}

export function teamTempPaths(base: string, hostId: string, teamId: string): TempPaths {
  const root = join(base, ".atrium", "t");
  // Short on purpose: a Unix socket path holds about 104 bytes. IDs never become a path component.
  const name = createHash("sha256").update(JSON.stringify(["atrium-team-tmp", 1, hostId, teamId])).digest("hex").slice(0, 12);
  return { root, folder: join(root, name), trash: join(root, name + ".del"), owner: join(root, name + ".json"), reclaimed: join(root, name + ".reclaim.json") };
}

export type PathState = "missing" | "link" | "owner" | "directory";
export async function directoryState(path: string, uid: number): Promise<PathState> {
  let stat;
  try { stat = await lstat(path); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return "missing"; throw error; }
  if (!stat.isDirectory()) return "link";
  return stat.uid === uid ? "directory" : "owner";
}

/** Both of our own levels must be real directories only this user can write to. */
export async function rootState(base: TempBase): Promise<PathState> {
  for (const [path, loose] of [[join(base.path, ".atrium"), 0o022], [join(base.path, ".atrium", "t"), 0o077]] as const) {
    const state = await directoryState(path, base.uid);
    if (state !== "directory") return state;
    if ((await lstat(path)).mode & loose) return "owner";
  }
  return "directory";
}

async function syncDirectory(path: string): Promise<void> {
  try {
    const directory = await open(path, "r");
    try { await directory.sync(); } finally { await directory.close(); }
  } catch (error) {
    if (!["EINVAL", "ENOTSUP", "EOPNOTSUPP", "EBADF"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
  }
}

/** Replaces the owner file in one step; with `fresh`, fails if there is one already. */
async function commitOwner(paths: TempPaths, owner: TempOwner, fresh: boolean): Promise<void> {
  const temp = paths.owner + "." + randomUUID() + ".tmp";
  try {
    const handle = await open(temp, "wx", 0o600);
    try { await handle.writeFile(JSON.stringify(TempOwnerSchema.parse(owner)), "utf8"); await handle.sync(); }
    finally { await handle.close(); }
    if (fresh) await link(temp, paths.owner);
    else await rename(temp, paths.owner);
    await syncDirectory(paths.root);
  } finally {
    await unlink(temp).catch(() => {});
  }
}

export const NOTHING_FOUND = {
  reasons: [], noRemoteToken: null, noRemoteRepositories: { total: 0, items: [] }, kept: undefined,
} satisfies Partial<TempOwner>;

export type OwnerRead = { status: "ours"; owner: TempOwner } | { status: "missing" | "not-ours" | "link" | "owner" };

/** The owner files of one daemon. `home` is its PASEO_HOME. */
export function createTempFolders(base: TempBase, home: string) {
  const paths = (hostId: string, teamId: string) => teamTempPaths(base.path, hostId, teamId);

  async function read(hostId: string, teamId: string): Promise<OwnerRead> {
    const root = await rootState(base);
    if (root !== "directory") return { status: root };
    const file = paths(hostId, teamId).owner;
    let text: string;
    try {
      const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      // Opening a session waits for this, and a pipe in its place would never finish being read.
      try { if (!(await handle.stat()).isFile()) return { status: "not-ours" }; text = await handle.readFile("utf8"); } finally { await handle.close(); }
    } catch (error) { return { status: (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "not-ours" }; }
    try {
      const owner = TempOwnerSchema.parse(JSON.parse(text));
      return owner.hostId === hostId && owner.teamId === teamId && owner.home === home ? { status: "ours", owner } : { status: "not-ours" };
    } catch { return { status: "not-ours" }; }
  }

  async function write(owner: TempOwner): Promise<void> {
    if (await rootState(base) !== "directory") throw new Error("unsafe-root");
    await commitOwner(paths(owner.hostId, owner.teamId), owner, false);
  }

  async function makeFolder(path: string): Promise<boolean> {
    // Not recursive: an existing entry is somebody else's and must fail.
    await mkdir(path, { mode: 0o700 });
    if (((await lstat(path)).mode & 0o777) === 0o700) return true;
    await rmdir(path).catch(() => {});
    return false;
  }

  /** The folder of a team about to launch a session, made if this is the team's first one.
   * `first` is false for a team that already ran sessions: one from before this feature gets none. */
  async function ensure(hostId: string, teamId: string, first: boolean): Promise<string | null> {
    const at = paths(hostId, teamId);
    let found = await read(hostId, teamId);
    if (found.status === "missing") {
      if (!first) return null;
      for (const path of [join(base.path, ".atrium"), at.root]) {
        await mkdir(path, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => { if (error.code !== "EEXIST") throw error; });
      }
      if (await rootState(base) !== "directory") return null;
      if (await directoryState(at.folder, base.uid) !== "missing" || await directoryState(at.trash, base.uid) !== "missing") return null;
      const owner: TempOwner = { v: 1, hostId, teamId, home, state: "creating", bytes: null, sizeAt: null, checkedAt: null,
        ...structuredClone(NOTHING_FOUND), lastAttempt: null, runner: null, trash: null };
      await commitOwner(at, owner, true);
      try {
        if (!await makeFolder(at.folder)) { await unlink(at.owner); return null; }
      } catch (error) {
        // Never adopt an entry that appeared meanwhile; drop only the claim just written.
        await unlink(at.owner).catch(() => {});
        if ((error as NodeJS.ErrnoException).code === "EEXIST") return null;
        throw error;
      }
      await write({ ...owner, state: "active" });
      return at.folder;
    }
    if (found.status !== "ours") return null;
    const { owner } = found;
    if (owner.state !== "active" && owner.state !== "creating") return null;
    let state = await directoryState(at.folder, base.uid);
    if (state === "missing") {
      if (!await makeFolder(at.folder)) return null;
      state = "directory";
    } else if (owner.state === "creating" && state === "directory" && (await readdir(at.folder)).length) return null;
    if (state !== "directory" || (await lstat(at.folder)).mode & 0o077) return null;
    if (owner.state === "creating") await write({ ...owner, state: "active" });
    return at.folder;
  }

  /** The folder while the team may use it, and null as soon as it is about to go or already gone. */
  async function live(hostId: string, teamId: string): Promise<string | null> {
    const found = await read(hostId, teamId);
    if (found.status !== "ours" || found.owner.state !== "active") return null;
    const path = paths(hostId, teamId).folder;
    return await directoryState(path, base.uid) === "directory" ? path : null;
  }

  /** Whether anything is left on disk, by looking rather than by trusting the owner file. */
  async function gone(hostId: string, teamId: string): Promise<boolean> {
    const at = paths(hostId, teamId);
    return await directoryState(at.folder, base.uid) === "missing" && await directoryState(at.trash, base.uid) === "missing";
  }

  /** After the team's record is deleted. Kept while a folder is left. */
  async function forget(hostId: string, teamId: string): Promise<void> {
    if ((await read(hostId, teamId)).status !== "ours" || !await gone(hostId, teamId)) return;
    const at = paths(hostId, teamId);
    // First, so that a failure leaves the owner file that says whose this one is.
    await unlink(at.reclaimed).catch((error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error; });
    await unlink(at.owner);
  }

  return { base, home, paths, read, write, ensure, live, gone, forget };
}
export type TempFolders = ReturnType<typeof createTempFolders>;

/** The variables a session gets. Chrome on macOS ignores TMPDIR and reads its own, and puts a
 * socket about 41 bytes deeper, so a long path leaves only that one out. */
export function teamTempEnv(path: string, platform: NodeJS.Platform = process.platform): Record<string, string> {
  return { TMPDIR: path, TMP: path, TEMP: path,
    ...(platform === "darwin" && Buffer.byteLength(path) <= 62 ? { MAC_CHROMIUM_TMPDIR: path } : {}) };
}

/** Written into the folder by temp-reclaim-record.ts. */
export const REMOVED_NOTE = "ATRIUM-REMOVED.md";

export const teamTempNote = (path: string) =>
  `Temporary files: this team's own temporary folder is ${path} (also TMPDIR, TMP and TEMP). Put temporary files, test homes, repository copies and screenshots there, never directly in /tmp. On macOS plain mktemp ignores TMPDIR: use mktemp "$TMPDIR/x.XXXXXX" or mktemp -d "$TMPDIR/x.XXXXXX". Atrium deletes the folder after the team ends, so keep nothing there that must survive. While the team works, Atrium may remove a uv .venv or npm node_modules there that nobody used for two hours and that its lockfile can restore: if one is missing, ${REMOVED_NOTE} in that folder says when it went and how to get it back. Leave the uv, pnpm and npm caches where they are, not in this folder: from a shared cache another copy of the same packages costs seconds and, with uv and pnpm, almost no disk space.`;
