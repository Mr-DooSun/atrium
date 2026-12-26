import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { availableParallelism, loadavg } from "node:os";

export const median = values => { const s = [...values].sort((a, b) => a - b), m = s.length >> 1; return s.length ? s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2 : NaN; };
const quantile = (values, q) => { const s = [...values].sort((a, b) => a - b), p = (s.length - 1) * q, i = Math.floor(p); return s[i] + (s[Math.min(i + 1, s.length - 1)] - s[i]) * (p - i); };
/** Half the distance between the 10th and 90th percentile: the run-to-run wobble around the median. */
export const spread = values => values.length < 2 ? 0 : (quantile(values, .9) - quantile(values, .1)) / 2;

/** Two runs of one commit gave equal counts, heap within 1% and times up to 38% apart (busy Mac). */
const MIN_WOBBLE = { count: () => 0, heap: v => Math.abs(v) * .02, time: v => Math.max(1, Math.abs(v) * .4) };
export const row = (scenario, metric, unit, values, kind = "count") => {
  const list = Array.isArray(values) ? values : [values];
  return { scenario, metric, unit, kind, median: median(list), spread: spread(list), n: list.length, values: list };
};

/**
 * Cache filling flattens out; a leak keeps the same slope. Compares the first and second half of
 * the rounds after the first: "grows" only when the second half still climbs, every step or nearly,
 * by more than `noise` per round.
 */
export function growth(values, noise) {
  const late = values.slice(Math.floor(values.length / 2));
  const steps = late.slice(1).map((v, i) => v - late[i]);
  const slope = steps.length ? (late.at(-1) - late[0]) / steps.length : 0;
  const rising = steps.filter(s => s > 0).length >= Math.ceil(steps.length * .75);
  return { slope, verdict: slope > noise && rising ? "grows" : values.at(-1) - values[0] > noise * values.length ? "filled, then flat" : "flat" };
}

const number = value => typeof value !== "number" ? String(value) : Number.isInteger(value) ? String(value) : Math.abs(value) >= 100 ? value.toFixed(0) : value.toFixed(2);
export function table(rows) {
  const lines = ["| scenario | metric | unit | median | ± | n |", "|---|---|---|---:|---:|---:|"];
  for (const r of rows) lines.push(`| ${r.scenario} | ${r.metric} | ${r.unit} | ${number(r.median)}${r.note ? ` (${r.note})` : ""} | ${number(r.spread)} | ${r.n} |`);
  return lines.join("\n");
}
export function compareTable(before, after) {
  const lines = ["| scenario | metric | unit | before | after | change | verdict |", "|---|---|---|---:|---:|---:|---|"];
  for (const b of before) {
    const a = after.find(r => r.scenario === b.scenario && r.metric === b.metric);
    if (!a) continue;
    const delta = a.median - b.median, wobble = Math.max(a.spread + b.spread, MIN_WOBBLE[b.kind](b.median));
    const verdict = Math.abs(delta) <= wobble ? "same (within wobble)" : delta < 0 ? "lower" : "HIGHER";
    lines.push(`| ${b.scenario} | ${b.metric} | ${b.unit} | ${number(b.median)} ±${number(b.spread)} | ${number(a.median)} ±${number(a.spread)} | ${b.median ? ((delta / b.median) * 100).toFixed(0) + "%" : number(delta)} | ${verdict} |`);
  }
  return lines.join("\n");
}

export function parseArgs(argv, defaults) {
  const options = { targets: [], ...defaults };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i], value = () => argv[++i] ?? (() => { throw new Error(flag + " needs a value"); })();
    if (flag === "--target") options.targets.push(value());
    else if (flag === "--scale") options.scales = value().split(",");
    else if (flag === "--scenario") options.scenarios = value().split(",");
    else if (flag === "--rounds") options.rounds = Number(value());
    else if (flag === "--toolbox") options.toolbox = true;
    else if (flag === "--exchanges") options.exchanges = Number(value());
    else if (flag === "--workers") options.workers = Number(value());
    else if (flag === "--teams-mb") options.teamsMb = Number(value());
    else if (flag === "--compare-every") options.compareEvery = Number(value());
    else if (flag === "--restart-at") options.restartAt = value().split(",").map(Number);
    else if (flag === "--team-changes") options.teamChanges = Number(value());
    else if (flag === "--minutes") options.minutes = Number(value());
    else if (flag === "--windows") options.windows = value().split(",");
    else if (flag === "--archived") options.archived = Number(value());
    else if (flag === "--trips") options.trips = value().split(",").map(Number);
    else if (flag === "--port") options.port = Number(value());
    else if (flag === "--out") options.out = value();
    else if (flag === "--heap-snapshot") options.heapSnapshot = true;
    else if (flag === "--headed") options.headed = true;
    else throw new Error("Unknown option " + flag);
  }
  if (!options.targets.length) options.targets.push("HEAD");
  if (options.targets.length > 3) throw new Error("Give one --target, or two or three to compare (each with the first)");
  return options;
}

/** Two jobs at a time, or one while others keep this Mac busy: more only slows all of them down. */
export async function runJobs(jobs, limit = loadavg()[0] > availableParallelism() * 1.5 ? 1 : 2) {
  if (limit === 1 && jobs.length > 1) console.error(`load ${loadavg()[0].toFixed(0)}: running one at a time`);
  const results = [], queue = [...jobs.entries()];
  await Promise.all([...Array(limit)].map(async () => { for (let next; (next = queue.shift());) results[next[0]] = await next[1](); }));
  return results;
}

export async function publish(kind, options, results) {
  await mkdir(options.out, { recursive: true });
  const file = join(options.out, `${kind}-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  await writeFile(file, JSON.stringify({ kind, at: new Date().toISOString(), node: process.version, load: loadavg(), options, results }, null, 1));
  for (const scale of options.scales ?? [undefined]) {
    const own = results.filter(r => r.scale === scale);
    console.log(`\n## ${kind}${scale ? ", " + scale : ""}: ${own.map(r => r.commit).join(" -> ")}\n`);
    if (own.length === 1) console.log(table(own[0].rows));
    for (const later of own.slice(1)) console.log(`\n${own[0].commit} -> ${later.commit}\n\n${compareTable(own[0].rows, later.rows)}`);
    for (const r of own) for (const note of r.notes ?? []) console.log(`- ${r.commit}: ${note}`);
  }
  console.log(`\nJSON: ${file}`);
}
