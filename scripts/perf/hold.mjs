// Keeps one seeded, isolated daemon with the web UI up for hands-on checks (default 20 minutes).
// node scripts/perf/hold.mjs --target <ref|folder> --scale few|many --port 6829 [--toolbox]
import { setTimeout as delay } from "node:timers/promises";
import { startDaemon } from "./lib/daemon.mjs";
import { seed } from "./lib/seed.mjs";
import { parseArgs } from "./lib/report.mjs";
const options = parseArgs(process.argv.slice(2), { scales: ["few"], port: 6829 });
const stop = new AbortController();
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => stop.abort());
const d = await startDaemon({ target: options.targets[0], port: options.port, webUi: true, toolbox: options.toolbox, log: console.log });
try {
  await seed(d, options.scales[0], console.log);
  console.log(`READY http://${d.host}/ host ${d.hostId} home ${d.home} (Ctrl-C to stop)`);
  await delay(20 * 60_000, undefined, { signal: stop.signal }).catch(() => {});
} finally { await d.stop(); console.log("stopped, home removed"); }
