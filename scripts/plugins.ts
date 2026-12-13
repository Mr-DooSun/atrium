// The plugins in this repository and the files they share: the one place both lists live.
//
// Paseo's plugin compiler only bundles modules inside a plugin's own root, under client/, server/,
// shared/ or an index.* entry, so plugins cannot import from a shared package. Instead each common
// file has its original in Atrium (the repository root) and a byte-for-byte copy at the same path
// inside every other plugin. `npm run sync:common` writes the copies; tests/common-files.test.ts
// fails when a copy is missing or differs from its original.
import { readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";

export const repoRoot = resolve(import.meta.dirname, "..");

/** Plugin id → its root, relative to the repository. Atrium stays at the root so marketplace updates keep working. */
export const PLUGIN_ROOTS = {
  atrium: ".",
  "atrium-toolbox": "plugins/atrium-toolbox",
} as const;

export type PluginId = keyof typeof PLUGIN_ROOTS;

/** The plugin whose files are the originals of the common files. */
export const ORIGIN: PluginId = "atrium";

/** Files every plugin carries, relative to a plugin root. */
export const COMMON_FILES = [
  "server/core/exec.ts",
  "server/core/cwd.ts",
  "client/provider-icons.ts",
  "client/theme.ts",
  "client/keyboard.tsx",
] as const;

/** First line of every common file, original and copy alike; how a leftover copy is found. */
export const COMMON_MARKER = "// Common file (scripts/plugins.ts).";

export function pluginRootPath(id: PluginId): string {
  return join(repoRoot, PLUGIN_ROOTS[id]);
}

/** Plugins that hold copies of the common files. */
export function copyTargets(): PluginId[] {
  return (Object.keys(PLUGIN_ROOTS) as PluginId[]).filter((id) => id !== ORIGIN);
}

/**
 * Files under a copy target that start with COMMON_MARKER but are not in COMMON_FILES: copies of a
 * file since dropped from the list (or renamed), which nothing would update any more. Paths are
 * relative to the repository.
 */
export function strayCopies(): string[] {
  const listed = new Set<string>(COMMON_FILES);
  const stray: string[] = [];
  for (const target of copyTargets()) {
    const root = pluginRootPath(target);
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name !== "node_modules" && entry.name !== ".git") walk(path);
        } else if (entry.isFile() && /\.(?:[cm]?[jt]sx?)$/.test(entry.name)) {
          const file = relative(root, path).split(sep).join("/");
          if (!listed.has(file) && readFileSync(path, "utf8").startsWith(COMMON_MARKER)) stray.push(relative(repoRoot, path).split(sep).join("/"));
        }
      }
    };
    walk(root);
  }
  return stray.sort();
}
