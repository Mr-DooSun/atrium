// What was removed from a running team's temporary folder: the record beside the folder, and the
// notice in it that tells a session why its environment is gone and how to get it back.
//
// The notice is written anew from the record each time and never edited, so it cannot keep saying
// "removed" about something that was put back.
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, lstat, mkdir, open, rename, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { directoryState, REMOVED_NOTE, TempRunnerSchema, type TempPaths } from "./temp-folder";
import { ASIDE } from "./temp-reclaim-scan";

const time = z.iso.datetime(), count = z.number().int().nonnegative(), id = z.string().regex(/^\d+$/);
const kind = z.enum(["uv-environment", "npm-modules", "python-cache", "tool-cache"]);
const RemovalSchema = z.object({
  path: z.string().min(1), kind, at: time, bytes: count,
  /** The cache every package was found in, and for Python its version and a list of the packages. */
  cache: z.string(), python: z.string().nullable(), list: z.string().nullable(), editable: z.boolean(),
  /** Not deleted after all: an interruption left doubts. It is still under this path. */
  aside: z.string().nullable(),
});
export type Removal = z.infer<typeof RemovalSchema>;
const ItemSchema = z.object({ path: z.string().min(1), dev: id, ino: id, bytes: count });
const MovingSchema = z.object({
  nonce: z.uuid(), at: time,
  /** "moving": may be put back. "deleting": decided, and named in the notice. */
  state: z.enum(["moving", "deleting"]),
  /** Moved to <aside>/<nonce>/<index>. */
  items: z.array(ItemSchema).min(1),
  /** One environment; null for a batch of caches. */
  removal: RemovalSchema.nullable(),
});
export type Moving = z.infer<typeof MovingSchema>;
const quiet = z.number().nonnegative();
export const ReclaimRecordSchema = z.object({
  v: z.literal(1),
  runner: TempRunnerSchema.nullable(),
  moving: MovingSchema.nullable(),
  /** How long each group and environment has been left alone, and what it looked like. */
  groups: z.record(z.string(), z.object({ digest: z.string(), names: z.string(), quiet })),
  environments: z.record(z.string(), z.object({ look: z.string(), quiet, /** Quiet time when it could not be proved. */ refused: quiet.nullable() })),
  removals: z.array(RemovalSchema),
  caches: z.array(z.object({ at: time, count, bytes: count, examples: z.array(z.string()).max(5) })),
});
export type ReclaimRecord = z.infer<typeof ReclaimRecordSchema>;
export const MAX_REMOVALS = 200, MAX_CACHE_BATCHES = 100;
export const emptyRecord = (): ReclaimRecord => ({ v: 1, runner: null, moving: null, groups: {}, environments: {}, removals: [], caches: [] });

async function readOwn(path: string, uid: number): Promise<string | null> {
  let handle;
  try { handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.uid !== uid) throw new Error("not ours");
    return await handle.readFile("utf8");
  } finally { await handle.close(); }
}
/** Replaces or creates a file in one step. A link under that name is replaced, never followed. */
async function commit(path: string, text: string, fresh = false): Promise<void> {
  const temp = `${path}.${randomUUID()}.tmp`;
  try {
    const handle = await open(temp, "wx", 0o600);
    try { await handle.writeFile(text, "utf8"); await handle.sync(); } finally { await handle.close(); }
    if (fresh) await link(temp, path); else await rename(temp, path);
  } finally { await unlink(temp).catch(() => {}); }
}

/** Throws for a record that cannot be read: a team whose record is damaged is left alone. */
export async function readRecord(paths: TempPaths, uid: number): Promise<ReclaimRecord> {
  const text = await readOwn(paths.reclaimed, uid);
  return text === null ? emptyRecord() : ReclaimRecordSchema.parse(JSON.parse(text));
}
export async function writeRecord(paths: TempPaths, record: ReclaimRecord): Promise<void> {
  await commit(paths.reclaimed, JSON.stringify(ReclaimRecordSchema.parse({ ...record,
    removals: record.removals.slice(-MAX_REMOVALS), caches: record.caches.slice(-MAX_CACHE_BATCHES) })));
}

/** Makes our own folder in the team's, or says that something else has its name. */
export async function openAside(folder: string, uid: number, name = ASIDE): Promise<string | null> {
  const path = join(folder, name);
  await mkdir(path, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => { if (error.code !== "EEXIST") throw error; });
  return await directoryState(path, uid) === "directory" && !((await lstat(path)).mode & 0o077) ? path : null;
}
export const asidePath = (folder: string, moving: Moving, index: number) => join(folder, ASIDE, moving.nonce, String(index));

const FIRST_LINE = "<!-- Written by Atrium. Changes to this file are lost. -->";
/** The notice may be written: nothing has its name, or only an earlier notice. An agent works in this
 * folder too, so the name can hold anything. */
export async function noticeWritable(folder: string, uid: number): Promise<boolean> {
  try {
    const text = await readOwn(join(folder, REMOVED_NOTE), uid);
    return text === null || text.split("\n", 1)[0] === FIRST_LINE;
  } catch { return false; }
}

const quoted = (text: string) => /^[\w./@%+=:,-]+$/.test(text) ? text : "'" + text.replaceAll("'", "'\\''") + "'";
const shown = (text: string) => "`" + text.replaceAll("`", "'") + "`";
const size = (bytes: number) => bytes >= 1e9 ? (bytes / 1e9).toFixed(1) + " GB" : Math.max(1, Math.round(bytes / 1e6)) + " MB";

export function noticeText(folder: string, record: Pick<ReclaimRecord, "removals" | "caches" | "moving">): string {
  const removals = [...record.removals, ...record.moving?.state === "deleting" && record.moving.removal ? [record.moving.removal] : []];
  const lines = [FIRST_LINE, "# Removed from this folder by Atrium", "",
    "Atrium removes installed packages here that nothing used for two hours, after checking every file against the project's lock file and the local package cache. No source file, commit or build output is touched. Nothing is wrong with your checkout: install again when you need the packages.", ""];
  for (const item of removals.toReversed()) {
    const project = join(folder, dirname(item.path));
    lines.push(`## ${shown(item.path)}`, "", `- Removed: ${item.at} (${size(item.bytes)} as shown by du)`, `- Packages are cached in: ${shown(item.cache)}`);
    if (item.aside) lines.push(`- An interruption stopped the deletion. What is left of it is in ${shown(item.aside)}.`);
    if (item.kind === "npm-modules") lines.push(`- Install again: ${shown(`cd ${quoted(project)} && npm ci`)}`);
    else {
      lines.push(`- Python: ${item.python ?? "unknown"}`, `- Install again: ${shown(`cd ${quoted(project)} && uv sync --frozen${item.python ? ` --python ${item.python}` : ""}`)} (with the --extra or --group options you used before)`);
      if (item.list) lines.push(`- Or exactly the packages it had: ${shown(`cd ${quoted(project)} && uv venv --managed-python --python ${item.python} .venv && uv pip install --require-hashes --no-deps -r ${quoted(join(folder, item.list))}${item.editable ? " && uv pip install --no-deps -e ." : ""}`)}`);
    }
    lines.push("");
  }
  if (record.caches.length) {
    const total = record.caches.reduce((sum, batch) => ({ count: sum.count + batch.count, bytes: sum.bytes + batch.bytes }), { count: 0, bytes: 0 });
    lines.push("## Python and tool caches", "", `${total.count} __pycache__, .mypy_cache or .ruff_cache folder${total.count === 1 ? "" : "s"}, ${size(total.bytes)}. They come back by themselves.`, "");
  }
  return lines.join("\n");
}
export async function writeNotice(folder: string, uid: number, record: ReclaimRecord): Promise<void> {
  const path = join(folder, REMOVED_NOTE);
  if (!await noticeWritable(folder, uid)) throw new Error("the notice's name is taken");
  const exists = await directoryState(path, uid) !== "missing";
  // Under a free name, link() fails if something appeared there since; rename() would replace it.
  await commit(path, noticeText(folder, record), !exists);
}
/** The package list of one environment, by its path in the team's folder. */
export async function writeList(folder: string, uid: number, nonce: string, requirements: string): Promise<string> {
  const lists = await openAside(folder, uid, join(ASIDE, "lists"));
  if (!lists) throw new Error("no place for the list");
  await commit(join(lists, nonce + ".txt"), requirements, true);
  return join(ASIDE, "lists", nonce + ".txt");
}

/** Environments removed and not made again, in projects that are still there. */
export async function missingEnvironments(paths: TempPaths, uid: number): Promise<number> {
  const record = await readRecord(paths, uid);
  let missing = 0;
  for (const path of new Set(record.removals.map(item => item.path))) {
    const there = await lstat(join(paths.folder, path)).then(() => true, () => false);
    if (!there && await directoryState(dirname(join(paths.folder, path)), uid) === "directory") missing++;
  }
  return missing;
}
