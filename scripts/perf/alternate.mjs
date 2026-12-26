// Times of two versions, taken in turns: both daemons and both windows stay open, and every event is
// timed in one, then in the other. What else this Mac does then hits both the same, so a smaller
// difference can be told apart than with one run after the other.
// node scripts/perf/alternate.mjs --target <before> --target <after> --scale mid --rounds 30 --port 6820
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { startDaemon, within } from "./lib/daemon.mjs";
import { seed } from "./lib/seed.mjs";
import { componentNames, launch, openApp } from "./lib/browser.mjs";
import { median, parseArgs, publish, row } from "./lib/report.mjs";

const options = parseArgs(process.argv.slice(2), { scales: ["mid"], rounds: 30, port: 6820, out: "/private/tmp/atrium-perf-results" });
if (options.targets.length !== 2) throw new Error("Give two --target");
const scale = options.scales[0], sides = [];
let results;
try {
  for (const [i, target] of options.targets.entries()) {
    const d = await startDaemon({ target, port: options.port + i, webUi: true, log: m => console.error(`[${scale} ${target}]`, m) });
    const side = { d }; sides.push(side);
    side.data = await seed(d, scale, () => {});
    side.browser = await launch(options.headed);
    side.app = await openApp(side.browser, d, componentNames(join(d.home, "plugin-source")));
    await side.app.click("새 워크스페이스");
  }
  const directory = ({ app }) => app.click(/^에이전트 팀/), away = ({ app }) => app.click("새 워크스페이스");
  let tick = 0;
  const events = {
    "one turn of one session": { act: async ({ app, data }) => { await data.sessions.at(-1).agent.send("perf:reply", { messageId: randomUUID() }); await app.pause(700); } },
    "another session is selected": { act: async ({ app, data }, i) => { const own = data.sessions.filter(s => !data.parents.includes(s)); await app.click(new RegExp(own[i % 2].title + " 열기$")); await app.pause(600); } },
    "updatedAt only, directory closed": { before: away, act: async ({ app, d, data }) => { await d.client.updateAgent(data.sessions.at(-1).id, { labels: { "perf.tick": String(++tick) } }); await app.pause(300); } },
    "updatedAt only, directory open": { before: directory, act: async ({ app, d, data }) => { await d.client.updateAgent(data.sessions.at(-1).id, { labels: { "perf.tick": String(++tick) } }); await app.pause(300); } },
  };
  results = sides.map(({ d }) => ({ scale, commit: d.measured.commit, rows: [], notes: [] }));
  for (const [name, { before, act }] of Object.entries(events)) {
    for (const side of sides) { await before?.(side); await side.app.pause(1500); for (let i = 0; i < 3; i++) await act(side, i); await side.app.settle(); }
    const costs = [[], []];
    for (let i = 0; i < options.rounds; i++) for (const k of i % 2 ? [1, 0] : [0, 1]) costs[k].push(await sides[k].app.cost(() => act(sides[k], i + 1), { settle: false }));
    for (const [k, list] of costs.entries()) results[k].rows.push(row(name, "script time", "ms", list.map(c => c.scriptMs), "time"), row(name, "main thread busy", "ms", list.map(c => c.taskMs), "time"), row(name, "all renders", "per event", list.map(c => c.all)));
    // Of equal versions each is faster in about half of the pairs; 3 of 4 in 30 pairs is no accident (p < 0.01).
    const pairs = costs[0].map((c, i) => [c.scriptMs, costs[1][i].scriptMs]), faster = pairs.filter(([a, b]) => b < a).length, share = faster / pairs.length;
    const change = (median(pairs.map(([a, b]) => b / a)) - 1) * 100;
    results[1].notes.push(`${name}: script time ${change.toFixed(0)}% (median of pairs), faster in ${faster} of ${pairs.length} pairs: ${share >= .75 ? "LOWER" : share <= .25 ? "HIGHER" : "no clear difference"}`);
    console.error(results[1].notes.at(-1));
  }
} finally {
  for (const { d, browser } of sides) { if (browser) await within("closing the browser", 15_000, browser.close()); await d.stop(); }
}
await publish("alternate", options, results);
process.exit(0);
