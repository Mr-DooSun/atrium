// Atrium keeps every team's temporary folder in the user's real home (server/team/temp-folder.ts),
// also for a daemon with a disposable PASEO_HOME. Once such a home is gone nothing cleans up after
// it, so a script that ran teams calls this after its daemon stopped and before it deletes the home.
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, readdir, realpath, rm, unlink } from "node:fs/promises";
import { tmpdir, userInfo } from "node:os";
import { join, relative, sep } from "node:path";

const ownDirectory = stat => stat.isDirectory() && stat.uid === process.getuid();
const look = path => lstat(path).catch(error => { if (error.code === "ENOENT") return null; throw error; });

/** The owner file's content, or null for anything that is not a plain readable one. */
async function readOwner(path) {
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    return (await handle.stat()).isFile() ? JSON.parse(await handle.readFile("utf8")) : null;
  } catch { return null; } finally { await handle?.close(); }
}

/**
 * Deletes the entries whose owner file names exactly this home. Those of every other home, the
 * user's own daemon included, are only read. Returns how many teams had something left.
 */
export async function removeTeamTempLeftovers(home, userHome = userInfo().homedir) {
  // The plugin writes the resolved path: /private/var on macOS, where tmpdir() says /var.
  const actual = await realpath(home), inTemp = relative(await realpath(tmpdir()), actual);
  if (!inTemp || inTemp === ".." || inTemp.startsWith(".." + sep)) throw new Error("Not a disposable home");
  const top = join(await realpath(userHome), ".atrium"), root = join(top, "t");
  for (const path of [top, root]) {
    const stat = await look(path);
    if (!stat) return 0;
    if (!ownDirectory(stat)) throw new Error("Unexpected team temporary root");
  }
  const names = await readdir(root);
  let removed = 0;
  for (const file of names) {
    const name = /^([0-9a-f]{12})\.json$/.exec(file)?.[1];
    const owner = name && await readOwner(join(root, file));
    if (owner?.home !== actual) continue;
    const expected = createHash("sha256").update(JSON.stringify(["atrium-team-tmp", 1, owner.hostId, owner.teamId])).digest("hex").slice(0, 12);
    if (expected !== name) throw new Error("Unexpected team temporary entry");
    for (const path of [join(root, name), join(root, name + ".del")]) {
      const stat = await look(path);
      if (stat && !ownDirectory(stat)) throw new Error("Unexpected team temporary entry");
      if (stat) await rm(path, { recursive: true });
    }
    // Last, so that a deletion that failed above can still be traced to this home.
    await unlink(join(root, file));
    removed++;
  }
  return removed;
}
