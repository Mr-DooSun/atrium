// Marks a directory a test or a smoke run made as holding nothing but test data, so that the
// repositories in it do not keep a team's temporary folder when the run is killed before it cleans up
// (server/team/temp-disposable.ts). Mark only a directory you have just made, never one anybody works in.
import { lstatSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Names this very directory: a copy of it, or a clone of a repository in it, is not marked. */
export function markDisposable(directory) {
  const stat = lstatSync(directory, { bigint: true });
  if (!stat.isDirectory()) throw new Error("Not a directory: " + directory);
  writeFileSync(join(directory, ".atrium-disposable"), JSON.stringify({ v: 1, ino: String(stat.ino), born: String(stat.birthtimeNs) }) + "\n", { flag: "wx" });
  return directory;
}
