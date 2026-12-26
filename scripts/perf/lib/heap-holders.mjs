// Without a property: scopes (the variables of one run of a function) that hold older ones of the same function in a row.
// node --max-old-space-size=8000 scripts/perf/lib/heap-holders.mjs <file.heapsnapshot> [property]
// Who holds the objects that have this property (e.g. "teams"): the shortest way from the root, objects on the same way counted together.
import { readFileSync } from "node:fs";
// Read as bytes: a string cannot hold a file over 512 MB. V8 writes one field per part, numbers only in "nodes" and "edges".
function load(path) {
  const b = readFileSync(path), at = b.indexOf('"nodes":['), snapshot = JSON.parse(b.subarray(b.indexOf("{", 1), b.lastIndexOf(",", at)).toString());
  const numbers = (key, size) => { const out = new Uint32Array(size); let i = b.indexOf(key) + key.length, n = 0, v = 0, digit = false; for (; ; i++) { const c = b[i]; if (c >= 48 && c < 58) { v = v * 10 + c - 48; digit = true; } else { if (digit) { out[n++] = v; v = 0; digit = false; } if (c === 93) return out; } } };
  const strings = JSON.parse(b.subarray(b.lastIndexOf('"strings":[') + 10, b.lastIndexOf("}")).toString());
  return { snapshot, strings, nodes: numbers('"nodes":[', snapshot.node_count * snapshot.meta.node_fields.length), edges: numbers('"edges":[', snapshot.edge_count * snapshot.meta.edge_fields.length) };
}
const s = load(process.argv[2]), wanted = process.argv[3], m = s.snapshot.meta;
const F = m.node_fields.length, E = m.edge_fields.length, count = s.nodes.length / F, edgesAt = m.node_fields.indexOf("edge_count"), nameAt = m.node_fields.indexOf("name"), typeAt = m.node_fields.indexOf("type");
const first = new Uint32Array(count + 1); for (let i = 0; i < count; i++) first[i + 1] = first[i] + s.nodes[i * F + edgesAt];
const edgeTypes = m.edge_types[0], property = edgeTypes.indexOf("property"), weak = edgeTypes.indexOf("weak");
const from = new Int32Array(count).fill(-1), by = new Uint32Array(count), queue = new Uint32Array(count); let end = 1; from[0] = 0;
for (let q = 0; q < end; q++) { const n = queue[q]; for (let e = first[n]; e < first[n + 1]; e++) { const type = s.edges[e * E]; if (type === weak) continue; const to = s.edges[e * E + 2] / F; if (from[to] === -1) { from[to] = n; by[to] = e; queue[end++] = to; } } }
const label = e => { const t = edgeTypes[s.edges[e * E]], v = s.edges[e * E + 1]; return t === "element" || t === "hidden" ? "[n]" : s.strings[v]; };
const name = n => (m.node_types[0][s.nodes[n * F + typeAt]] === "closure" ? "fn " : "") + s.strings[s.nodes[n * F + nameAt]].slice(0, 30);
if (!wanted) {
  // Each scope of a function against the nearest scope of the same function on its way from the root.
  const scopes = new Map(), depth = new Uint32Array(count);
  for (let q = 1; q < end; q++) {
    const n = queue[q], at = name(n).startsWith("system / Context") && s.strings[s.nodes[n * F + nameAt]]; if (!at) continue;
    let up = from[n], steps = 0; while (up !== 0 && steps++ < 12 && s.strings[s.nodes[up * F + nameAt]] !== at) up = from[up];
    depth[n] = up !== 0 && steps <= 12 ? depth[up] + 1 : 1;
    const g = scopes.get(at) ?? { n: 0, deepest: 0, sample: n }; g.n++; if (depth[n] > g.deepest) { g.deepest = depth[n]; g.sample = n; } scopes.set(at, g);
  }
  const vars = n => { const out = []; for (let e = first[n]; e < first[n + 1]; e++) if (edgeTypes[s.edges[e * E]] === "context") out.push(label(e)); return out.join(" ").slice(0, 260); };
  console.table([...scopes].filter(([, g]) => g.deepest > 3).sort((a, b) => b[1].deepest - a[1].deepest).slice(0, 15).map(([scope, g]) => ({ scope: scope.replace("system / Context / ", ""), "in a row": g.deepest, all: g.n, variables: vars(g.sample).slice(0, 150) })));
  process.exit();
}
const groups = new Map();
for (let n = 0; n < count; n++) {
  if (from[n] === -1 || m.node_types[0][s.nodes[n * F + typeAt]] !== "object") continue;
  let has = false; for (let e = first[n]; e < first[n + 1] && !has; e++) has = s.edges[e * E] === property && s.strings[s.edges[e * E + 1]] === wanted;
  if (!has) continue;
  const way = []; let holder = -1; for (let i = n; i !== 0 && way.length < 12; i = from[i]) { if (holder < 0 && label(by[i]) === "[n]") holder = from[i]; way.push(`.${label(by[i])} of ${name(from[i])}`); }
  const key = way.join(" <- "), g = groups.get(key) ?? { n: 0, holders: new Map() }; g.n++; g.holders.set(holder, (g.holders.get(holder) ?? 0) + 1); groups.set(key, g);
}
for (const [way, g] of [...groups].sort((a, b) => b[1].n - a[1].n).slice(0, 8)) console.log(`${g.n} objects in ${g.holders.size} lists (${[...g.holders.values()].sort((a, b) => b - a).slice(0, 8).join(", ")}): ${way}\n`);
