// A Git source an isolated daemon can install a local ref from.
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

/**
 * The files of `ref` as the only commit of a new repository in `home`; returns the arguments of
 * `paseo plugin install` for it. The checkout itself cannot be the source: one cloned with a filter
 * lacks old file contents, and Paseo's own filtered clone never ends on a shallow copy.
 * `git(args, label)` runs Git and throws on failure.
 */
export async function pluginSource(sourceRoot, ref, home, git) {
  const source = join(home, "atrium-source");
  await mkdir(source);
  git(["init", "-q", "-b", "main", source], "plugin source init");
  git(["-C", source, "fetch", "-q", "--depth", "1", `file://${sourceRoot}`, ref], "plugin source fetch");
  git(["-C", source, "read-tree", "FETCH_HEAD"], "plugin source files");
  git(["-C", source, "-c", "user.name=Fixture", "-c", "user.email=fixture@invalid", "-c", "commit.gpgsign=false",
    "commit", "-q", "--no-verify", "-m", "Plugin under test"], "plugin source commit");
  return [`git:file://${source}`, "--ref", "main"];
}
