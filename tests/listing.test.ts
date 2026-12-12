// Marketplace listing rules (https://paseo.sh/docs/plugins/publishing.md) checked before a release:
// manifest icon/media point at real package files, translations are well formed, and the overviews
// contain no install commands (the registry validator rejects them anywhere in an overview).
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import { test } from "node:test";
import { pluginRoot } from "./helpers/plugin-root.ts";

// The plugin under test (ATRIUM_PLUGIN); Atrium is the repository root.
const root = pluginRoot;
const manifest = JSON.parse(readFileSync(join(root, "paseo-plugin.json"), "utf8")) as {
  name?: string;
  description?: string;
  icon?: string;
  media?: string[];
  translations?: Record<string, Record<string, unknown>>;
};
// Only a plugin with its own package.json has an npm `files` list; git installs ignore it anyway.
const packageJson = join(root, "package.json");
const files = existsSync(packageJson) ? (JSON.parse(readFileSync(packageJson, "utf8")) as { files: string[] }).files : null;

const IMAGES = [".png", ".jpg", ".jpeg", ".webp", ".gif"];
const VIDEOS = [".mp4", ".webm"];

/** A canonical language tag with a 2-3 letter language code, other than en. */
function isTranslationTag(tag: string): boolean {
  let canonical: string | undefined;
  try {
    canonical = Intl.getCanonicalLocales(tag)[0];
  } catch {
    return false;
  }
  return canonical === tag && /^[a-z]{2,3}(?:-|$)/.test(tag) && tag !== "en";
}

/** Package-relative, forward slashes, inside the plugin directory, existing, and shipped. */
function checkPackagePath(path: string, allowed: string[]): string[] {
  const problems: string[] = [];
  if (isAbsolute(path) || /^[a-z][a-z0-9+.-]*:/i.test(path)) problems.push(`${path}: not package-relative`);
  if (path.includes("\\")) problems.push(`${path}: backslash`);
  const rel = relative(root, resolve(root, path));
  if (rel.startsWith("..") || isAbsolute(rel)) problems.push(`${path}: outside the plugin directory`);
  if (!allowed.includes(extname(path).toLowerCase())) problems.push(`${path}: extension not allowed`);
  if (!existsSync(join(root, path))) problems.push(`${path}: missing`);
  if (files && !files.some((entry) => entry === path || (entry.endsWith("/") && path.startsWith(entry)))) problems.push(`${path}: not in package.json files`);
  return problems;
}

test("icon is a shipped PNG inside the package", () => {
  assert.ok(manifest.icon, "icon is set");
  assert.deepEqual(checkPackagePath(manifest.icon, [".png"]), []);
  const magic = readFileSync(join(root, manifest.icon)).subarray(0, 8).toString("hex");
  assert.equal(magic, "89504e470d0a1a0a", "icon file is really a PNG");
});

test("media entries are shipped images or videos, the first one an image", () => {
  const media = manifest.media ?? [];
  assert.ok(media.length > 0, "a visual plugin needs at least one interface image");
  assert.deepEqual(media.flatMap((path) => checkPackagePath(path, [...IMAGES, ...VIDEOS])), []);
  assert.ok(IMAGES.includes(extname(media[0]).toLowerCase()), "the first media item is the card thumbnail and must be an image");
});

test("translations: canonical non-en tags, only non-empty name/description", () => {
  const problems: string[] = [];
  for (const [tag, value] of Object.entries(manifest.translations ?? {})) {
    if (!isTranslationTag(tag)) problems.push(`${tag}: not a canonical non-en language tag`);
    for (const [field, text] of Object.entries(value)) {
      if (field !== "name" && field !== "description") problems.push(`${tag}.${field}: only name and description are allowed`);
      else if (typeof text !== "string" || !text.trim()) problems.push(`${tag}.${field}: must be a non-empty string`);
    }
  }
  assert.deepEqual(problems, []);
});

const SEARCH_TERMS = ["sidebar", "tree", "subagent", "sub-agent", "worktree", "Claude Code", "Codex", "split-view", "panes"];
const LOCALES = ["ar", "es", "fr", "ja", "ko", "pt-BR", "ru", "zh-CN"];

// The registry search indexes name, description and translations, so the words people search for
// stay in the English sentence and, in Latin script, in every translation.
if (process.env.ATRIUM_PLUGIN !== "atrium-toolbox") {
  test("Atrium marketplace description is one English sentence with the search terms", () => {
    const description = manifest.description ?? "";
    assert.match(description, /^Agent tree sidebar for Paseo:/);
    assert.equal((description.match(/[.!?](?:\s|$)/g) ?? []).length, 1, "one sentence");
    for (const term of SEARCH_TERMS) assert.ok(description.toLowerCase().includes(term.toLowerCase()), `description contains ${term}`);
  });

  test("Atrium marketplace description is translated for all 8 locales and keeps the search terms", () => {
    const translations = manifest.translations ?? {};
    assert.deepEqual(Object.keys(translations).sort(), [...LOCALES].sort());
    const problems: string[] = [];
    for (const [tag, entry] of Object.entries(translations)) {
      const description = typeof entry.description === "string" ? entry.description : "";
      if (!description) problems.push(`${tag}: description missing`);
      for (const term of SEARCH_TERMS) if (!description.toLowerCase().includes(term.toLowerCase())) problems.push(`${tag}: ${term} missing`);
      if ("name" in entry && entry.name !== manifest.name) problems.push(`${tag}: name differs from the English name`);
    }
    assert.deepEqual(problems, []);
  });
}

const overviews = readdirSync(root).filter((name) => /^OVERVIEW(?:\.[^.]+)?\.md$/.test(name));

test("localized overview files use canonical language tags", () => {
  assert.ok(overviews.includes("OVERVIEW.md"));
  const bad = overviews.filter((name) => name !== "OVERVIEW.md" && !isTranslationTag(name.slice("OVERVIEW.".length, -".md".length)));
  assert.deepEqual(bad, [], "the registry ignores (or misreads) these names");
});

test("overviews contain no install commands, even inside code or emphasis", () => {
  const problems: string[] = [];
  for (const name of overviews) {
    const text = readFileSync(join(root, name), "utf8").replace(/[`*_]/g, "");
    for (const [i, line] of text.split("\n").entries()) {
      if (/paseo\s+plugin\s+add|npm\s+install\b|npm\s+i\b/i.test(line)) problems.push(`${name}:${i + 1}: ${line.trim()}`);
    }
  }
  assert.deepEqual(problems, []);
});

test("relative links and images in the docs point at existing files", () => {
  const problems: string[] = [];
  for (const name of ["README.md", ...overviews]) {
    const text = readFileSync(join(root, name), "utf8");
    const targets = [...text.matchAll(/!?\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g), ...text.matchAll(/(?:src|href)="([^"]+)"/g)]
      .map((m) => m[1])
      .filter((target) => !/^(?:[a-z][a-z0-9+.-]*:|#)/i.test(target));
    for (const target of targets) {
      const path = decodeURI(target.split("#")[0]);
      if (!existsSync(join(root, path))) problems.push(`${name}: ${target}`);
    }
  }
  assert.deepEqual(problems, []);
});

/** GitHub-style heading anchors of a markdown file (duplicates get -1, -2, ...; code fences skipped). */
function anchorsOf(file: string): Set<string> {
  const anchors = new Set<string>();
  const seen = new Map<string, number>();
  let fence = false;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    const heading = !fence && /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(line);
    if (!heading) continue;
    const text = heading[1].replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/<[^>]+>/g, "").replace(/[`*]/g, "");
    const base = text.trim().toLowerCase().replace(/[^\p{L}\p{N}\p{M}_\- ]/gu, "").replace(/ /g, "-");
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    anchors.add(n ? `${base}-${n}` : base);
  }
  return anchors;
}

test("heading anchor slugs follow GitHub's rules", () => {
  const anchors = anchorsOf(join(root, "OVERVIEW.md"));
  assert.ok(anchors.size > 0, "OVERVIEW.md has headings");
  for (const anchor of anchors) assert.match(anchor, /^[\p{L}\p{N}\p{M}_-]+$/u, anchor);
});

test("#anchor links into markdown files point at an existing heading", () => {
  const problems: string[] = [];
  for (const name of ["README.md", ...overviews]) {
    const text = readFileSync(join(root, name), "utf8");
    const targets = [...text.matchAll(/!?\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g), ...text.matchAll(/href="([^"]+)"/g)]
      .map((m) => m[1])
      .filter((target) => target.includes("#") && !/^[a-z][a-z0-9+.-]*:/i.test(target));
    for (const target of targets) {
      const [path, anchor] = target.split("#");
      const file = path ? join(dirname(join(root, name)), decodeURI(path)) : join(root, name);
      if (!file.endsWith(".md") || !existsSync(file)) continue;
      if (!anchorsOf(file).has(decodeURIComponent(anchor).toLowerCase())) problems.push(`${name}: ${target}`);
    }
  }
  assert.deepEqual(problems, []);
});
