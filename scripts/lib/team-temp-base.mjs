// Keeps the teams of a disposable daemon out of the user's real ~/.atrium/t, for the scripts that
// start one with ATRIUM_TEAM_TEMP_BASE set to its home. Atrium up to 0.52.0 does not know the
// variable, and one that ignored it by mistake would look the same from outside.
import { spawnSync } from "node:child_process";
import { lstat, readdir, realpath } from "node:fs/promises";
import { join } from "node:path";

/** Before anything starts: the version under test follows the variable. */
export function requireTeamTempBase(sourceRoot, ref) {
  const file = spawnSync("git", ["-C", sourceRoot, "show", `${ref}:server/team/temp-folder.ts`], { encoding: "utf8" });
  if (file.status !== 0 || !file.stdout.includes('"ATRIUM_TEAM_TEMP_BASE"'))
    throw new Error("This version would put team folders into your own ~/.atrium/t (Atrium up to 0.52.0 does), or is not here");
}

/** Once the first team works, and before there is a second: its folder is in the disposable home. */
export async function teamFolderInside(home) {
  const root = join(await realpath(home), ".atrium", "t");
  if (await realpath(root).catch(() => null) !== root) return false;
  for (const name of await readdir(root)) if (/^[0-9a-f]{12}$/.test(name) && (await lstat(join(root, name))).isDirectory()) return true;
  return false;
}
