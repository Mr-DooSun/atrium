// Backs up a folder a development build of the plugin runs from, before a new build overwrites it, and
// keeps the newest three backups of that folder.
//
//   node scripts/dev-backup.mjs <folder> [--before <tag>] [--dry-run]
//
// A backup is <folder>.bak-YYYYMMDD-HHMMSS[-before-<tag>] next to the folder. Only real directories
// with exactly such a name are ever deleted: not the folder itself, another folder's backups or a link.
// A copy that was killed halfway stays as <folder>.partial-<time>-<process>, for you to delete.
// --dry-run says what it would do and changes nothing.
import { constants } from "node:fs";
import { cp, lstat, readdir, realpath, rename, rm } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const KEEP = 3;
const TAG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** YYYYMMDD-HHMMSS in local time, as the names always had it. */
function stampOf(date) {
  const two = value => String(value).padStart(2, "0");
  return `${date.getFullYear()}${two(date.getMonth() + 1)}${two(date.getDate())}-${two(date.getHours())}${two(date.getMinutes())}${two(date.getSeconds())}`;
}
/** The time in a backup's name; null for every other name, also for a date that does not exist. */
export function backupStamp(folderName, name) {
  if (!name.startsWith(folderName + ".bak-")) return null;
  const match = /^((\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d))(?:-before-(.+))?$/.exec(name.slice(folderName.length + 5));
  if (!match || (match[8] !== undefined && !TAG.test(match[8]))) return null;
  const [year, month, day, hour, minute, second] = match.slice(2, 8).map(Number);
  return stampOf(new Date(year, month - 1, day, hour, minute, second)) === match[1] ? match[1] : null;
}

const missing = path => lstat(path).then(() => false, error => { if (error.code === "ENOENT") return true; throw error; });

/** Newest first. */
async function backups(folder) {
  const found = [];
  for (const entry of await readdir(dirname(folder), { withFileTypes: true })) {
    const stamp = entry.isDirectory() ? backupStamp(basename(folder), entry.name) : null;
    if (stamp) found.push({ stamp, path: join(dirname(folder), entry.name) });
  }
  return found.sort((a, b) => a.stamp < b.stamp ? 1 : a.stamp > b.stamp ? -1 : a.path < b.path ? 1 : -1);
}

export async function backup(input, { before, dryRun = false, now = new Date(), copy = cp } = {}) {
  if (before !== undefined && !TAG.test(before)) throw new Error("--before takes letters, digits, dots, dashes and underscores");
  // Not through a link: the backup belongs beside the real folder.
  const given = resolve(input), folder = join(await realpath(dirname(given)), basename(given));
  if (!(await lstat(folder)).isDirectory()) throw new Error("Not a folder: " + folder);
  if (/\.bak-\d{8}-\d{6}/.test(basename(folder))) throw new Error("That is a backup itself: " + folder);
  const target = `${folder}.bak-${stampOf(now)}${before === undefined ? "" : "-before-" + before}`;
  if (!await missing(target)) throw new Error("There is one already: " + target);
  if (!dryRun) {
    // Under a name no backup can have until it is complete, so that one killed halfway never counts.
    const partial = `${folder}.partial-${stampOf(now)}-${process.pid}`;
    try {
      await copy(folder, partial, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true, errorOnExist: true, force: false, mode: constants.COPYFILE_FICLONE });
      await rename(partial, target);
    } catch (error) { await rm(partial, { recursive: true, force: true }); throw error; }
  }
  const all = await backups(folder);
  const known = dryRun ? [{ stamp: stampOf(now), path: target }, ...all].sort((a, b) => a.stamp < b.stamp ? 1 : a.stamp > b.stamp ? -1 : 0) : all;
  // The one just made stays, whatever the clock says.
  const kept = new Set([target, ...known.filter(item => item.path !== target).slice(0, KEEP - 1).map(item => item.path)]);
  const removed = all.map(item => item.path).filter(path => !kept.has(path));
  if (!dryRun) for (const path of removed) if ((await lstat(path)).isDirectory()) await rm(path, { recursive: true });
  return { target, kept: [...kept], removed };
}

if (process.argv[1] && await realpath(process.argv[1]).catch(() => null) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), options = {}, folders = [];
  let wrong = false;
  while (args.length) {
    const arg = args.shift();
    if (arg === "--dry-run") options.dryRun = true;
    else if (arg === "--before" && args.length) options.before = args.shift();
    else if (arg.startsWith("-")) wrong = true;
    else folders.push(arg);
  }
  if (wrong || folders.length !== 1) { console.error("Usage: node scripts/dev-backup.mjs <folder> [--before <tag>] [--dry-run]"); process.exit(2); }
  try {
    const { target, kept, removed } = await backup(folders[0], options);
    const would = options.dryRun ? "Would " : "";
    console.log(`${would ? would + "make" : "Made"} ${target}`);
    for (const path of kept) if (path !== target) console.log(`${would ? would + "keep" : "Kept"} ${path}`);
    for (const path of removed) console.log(`${would ? would + "delete" : "Deleted"} ${path}`);
  } catch (error) { console.error(error.message); process.exit(1); }
}
