// Copies the common files (scripts/plugins.ts) from Atrium to every other plugin.
//   npm run sync:common            write the copies
//   npm run sync:common -- --check list missing or stale copies and exit 1, writing nothing
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { COMMON_FILES, ORIGIN, copyTargets, pluginRootPath, repoRoot } from "./plugins.ts";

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

if (check && stale.length) {
  console.error(`Common file copies differ from their originals; run npm run sync:common:\n  ${stale.join("\n  ")}`);
  process.exit(1);
}
console.log(stale.length ? `${check ? "Stale" : "Updated"}: ${stale.join(", ")}` : "Common file copies are up to date.");
