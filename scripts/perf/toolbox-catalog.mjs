// Toolbox's Codex plugin catalog, called directly (no daemon): heap kept after looking up many
// folders, and how often the CLI runs. The CLI is a fake that prints a list of about 6 MB.
// node scripts/perf/toolbox-catalog.mjs --target 22ce38f --target <branch or folder>
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const MB = 1024 * 1024;
if (process.argv[2] === "--worker") {
  const [, , , source, work] = process.argv;
  const { codexPlugins } = await import(join(source, "plugins/atrium-toolbox/server/adapters/codex/plugins.ts"));
  const profile = { id: "codex", command: join(work, "codex"), args: [], env: {}, configHome: null };
  const log = join(work, "runs.log"), runs = () => readFileSync(log, "utf8").split("\n").length - 1;
  const heap = () => { for (let i = 0; i < 3; i++) globalThis.gc(); return process.memoryUsage().heapUsed / MB; };
  const folder = i => { const path = join(work, "w" + i); mkdirSync(path, { recursive: true }); return path; };
  const out = {}, start = heap();
  await Promise.all([codexPlugins.listCatalog(profile, "", folder(0)), codexPlugins.listCatalog(profile, "", folder(0))]);
  out["CLI runs, two first lookups at once"] = runs();
  for (let i = 1; i < 20; i++) { await codexPlugins.listCatalog(profile, "", folder(i)); if (i === 4 || i === 9) out[`heap after ${i + 1} folders, MB`] = heap() - start; }
  out["heap after 20 folders, MB"] = heap() - start;
  let before = runs(); await codexPlugins.listCatalog(profile, "p1", folder(19)); out["CLI runs, search in a cached folder"] = runs() - before;
  const now = Date.now; Date.now = () => now() + 3600_000;
  before = runs(); await codexPlugins.listCatalog(profile, "", folder(1)); out["CLI runs, lookup after 1 hour"] = runs() - before;
  out["heap 1 hour later, one lookup, MB"] = heap() - start;
  console.log(JSON.stringify(out));
  process.exit(0);
}
const { parseArgs, publish, row } = await import("./lib/report.mjs");
const { checkoutTarget, repoRoot } = await import("./lib/daemon.mjs");
const options = parseArgs(process.argv.slice(2), { scales: ["20 folders"], rounds: 3, out: "/private/tmp/atrium-perf-results" });
const base = mkdtempSync("/private/tmp/atrium-perf-catalog-");
try {
  const sources = [];
  for (const [i, target] of options.targets.entries()) {
    const source = join(base, String(i), "source");
    sources.push({ source, runs: [], ...await checkoutTarget(target, source) });
    symlinkSync(join(repoRoot, "node_modules"), join(source, "node_modules"));
  }
  // Alternate the targets so a busy moment on this Mac does not land on one of them only.
  for (let r = 0; r < options.rounds; r++) for (const s of sources) {
    const work = mkdtempSync(join(base, "work-"));
    const plugin = i => ({ pluginId: `p${i}@m`, name: "p" + i, marketplaceName: "m", version: "1.0.0", description: "d".repeat(400) + i, source: { url: "https://example.com/r/" + i, path: "plugins/p" + i }, marketplaceSource: { source: "https://example.com/m" }, extra: "z".repeat(1300) });
    writeFileSync(join(work, "list.json"), JSON.stringify({ installed: [], available: [...Array(3000).keys()].map(plugin) }));
    writeFileSync(join(work, "market.json"), JSON.stringify({ marketplaces: [{ name: "m" }] }));
    writeFileSync(join(work, "codex"), `#!/bin/sh\necho run >> "${work}/runs.log"\ncase "$*" in *marketplace*) cat "${work}/market.json";; *) cat "${work}/list.json";; esac\n`);
    chmodSync(join(work, "codex"), 0o755);
    const result = spawnSync(process.execPath, ["--expose-gc", "--import", "tsx", fileURLToPath(import.meta.url), "--worker", s.source, work], { encoding: "utf8", cwd: repoRoot, timeout: 120_000 });
    if (result.status !== 0) throw new Error(result.stderr.slice(-1500));
    s.runs.push(JSON.parse(result.stdout.trim().split("\n").at(-1)));
  }
  await publish("toolbox-catalog", options, sources.map(s => ({ scale: options.scales[0], commit: s.commit, notes: [],
    rows: Object.keys(s.runs[0]).map(key => row("codex catalog", key, key.endsWith("MB") ? "MB" : "runs", s.runs.map(r => r[key]), key.endsWith("MB") ? "heap" : "count")) })));
} finally { rmSync(base, { recursive: true, force: true }); }
