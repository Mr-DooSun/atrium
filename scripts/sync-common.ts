// Copies the common files (scripts/plugins.ts) from Atrium to every other plugin.
//   npm run sync:common            write the copies
//   npm run sync:common -- --check list missing or stale copies and exit 1, writing nothing
// Either way, a copy whose file is no longer in COMMON_FILES is reported (exit 1), never deleted.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { COMMON_FILES, ORIGIN, copyTargets, pluginRootPath, repoRoot, strayCopies } from "./plugins.ts";

const check = process.argv.includes("--check");
const stale: string[] = [];

for (const file of COMMON_FILES) {
  const original = readFileSync(join(pluginRootPath(ORIGIN), file));
  for (const target of copyTargets()) {
    const path = join(pluginRootPath(target), file);
    if (existsSync(path) && readFileSync(path).equals(original)) continue;
    stale.push(relative(repoRoot, path));
    if (!check) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, original);
    }
  }
}

const stray = strayCopies();
let failed = false;
if (check && stale.length) {
  console.error(`Common file copies differ from their originals; run npm run sync:common:\n  ${stale.join("\n  ")}`);
  failed = true;
} else {
  console.log(stale.length ? `Updated: ${stale.join(", ")}` : "Common file copies are up to date.");
}
if (stray.length) {
  console.error(`Common file copies no longer in COMMON_FILES (scripts/plugins.ts); delete them or list them again:\n  ${stray.join("\n  ")}`);
  failed = true;
}
if (failed) process.exit(1);
