// node scripts/perf/lib/heap-diff.mjs <earlier.heapsnapshot> <later.heapsnapshot> [name to trace]
// What there is more of in the later snapshot, by constructor, and who holds one of the new ones.
import { readFileSync } from "node:fs";
function load(path) {
  const s = JSON.parse(readFileSync(path, "utf8")), m = s.snapshot.meta, F = m.node_fields.length;
  const at = Object.fromEntries(m.node_fields.map((f, i) => [f, i])), types = m.node_types[0];
  const by = new Map(), ids = new Map();
  for (let i = 0; i < s.nodes.length; i += F) {
    const type = types[s.nodes[i + at.type]];
    const name = type === "string" || type === "concatenated string" || type === "sliced string" ? "(string)" : type === "code" ? "(code)" : `${type}:${s.strings[s.nodes[i + at.name]].replace(/@\d+/g, "").slice(0, 60)}`;
    const e = by.get(name) ?? { n: 0, size: 0 }; e.n++; e.size += s.nodes[i + at.self_size]; by.set(name, e);
    ids.set(s.nodes[i + at.id], i);
  }
  return { s, m, F, at, by, ids };
}
const [before, after] = process.argv.slice(2, 4).map(load), trace = process.argv[4];
const rows = [...after.by].map(([name, e]) => { const o = before.by.get(name) ?? { n: 0, size: 0 }; return { name, count: e.n - o.n, bytes: e.size - o.size, total: e.n }; }).filter(r => r.bytes > 0 || r.count > 0).sort((a, b) => b.bytes - a.bytes);
console.log("total KB " + (rows.reduce((n, r) => n + r.bytes, 0) / 1024).toFixed(0) + " more in growing groups");
console.table(rows.slice(0, 25));
if (trace) {
  const { s, m, F, at, ids } = after, E = m.edge_fields.length, parents = new Map(); let edge = 0;
  for (let i = 0; i < s.nodes.length; i += F) for (let k = 0; k < s.nodes[i + at.edge_count]; k++, edge += E) {
    const type = m.edge_types[0][s.edges[edge]], to = s.edges[edge + 2];
    if (type !== "weak" && !parents.has(to)) parents.set(to, [i, type === "element" || type === "hidden" ? `[${s.edges[edge + 1]}]` : s.strings[s.edges[edge + 1]]]);
  }
  const fresh = [...ids].filter(([id, i]) => !before.ids.has(id) && s.strings[s.nodes[i + at.name]] === trace);
  console.log(`${fresh.length} new "${trace}"`);
  for (const [, start] of fresh.filter((_, i) => i % Math.ceil(fresh.length / 4) === 0)) {
    const path = []; let i = start; const seen = new Set();
    while (parents.has(i) && !seen.has(i) && path.length < 14) { seen.add(i); const [p, label] = parents.get(i); path.push(`.${label} <- ${s.strings[s.nodes[p + at.name]].slice(0, 40)}`); i = p; }
    console.log(path.join(" "));
  }
}
