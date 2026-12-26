// Every measurement of one comparison, one after the other, into one report.
// node scripts/perf/all.mjs --before 22ce38f --after <branch or folder> [--port 6810] [--only client-mid,server-mid] [--quick]
import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2), value = (name, fallback) => { const i = args.indexOf("--" + name); return i < 0 ? fallback : args[i + 1]; };
const before = value("before"), after = value("after"), port = value("port", "6810"), only = value("only")?.split(",");
if (!before || !after) throw new Error("Give --before and --after");
const EVENTS = "quiet,terminal,running,team-turn,task-update,sidebar,updated,select,drag,reorder,map,restart";
// mid (50 sessions) is closest to real use; many (200) shows how it scales.
const steps = {
  "server-mid": ["server.mjs", "--scale", "mid"],
  "server-many": ["server.mjs", "--scale", "many"],
  "alternate": ["alternate.mjs", "--scale", "mid", "--rounds", "30"],
  "client-mid": ["client.mjs", "--scale", "mid", "--scenario", EVENTS],
  "client-many": ["client.mjs", "--scale", "many", "--scenario", "quiet,task-update,sidebar,select,drag,map"],
  "panes": ["client.mjs", "--scale", "few", "--scenario", "stream,divider", "--exchanges", "500"],
  "hidden": ["client.mjs", "--scale", "mid", "--scenario", "hidden", "--trips", "15,50"],
  "reconnect": ["client.mjs", "--scale", "mid", "--scenario", "reconnect"],
  "background": ["client.mjs", "--scale", "few", "--scenario", "background"],
  "toolbox": ["toolbox-catalog.mjs"],
};
// --quick: the smallest data and the fewest rounds, only to see that every step ends.
if (args.includes("--quick")) for (const step of Object.values(steps)) {
  for (const [flag, small] of [["--scale", "few"], ["--trips", "2"], ["--exchanges", "20"]]) { const i = step.indexOf(flag); if (i > 0) step[i + 1] = small; }
  if (step[0] !== "toolbox-catalog.mjs") step.push("--rounds", "2");
}
const report = [`# ${before} -> ${after}`, ""], out = "/private/tmp/atrium-perf-results";
await mkdir(out, { recursive: true });
const file = join(out, `all-${port}-${new Date().toISOString().replace(/[:.]/g, "-")}.md`);
let failed = 0;
for (const [name, [script, ...rest]] of Object.entries(steps)) {
  if (only && !only.includes(name)) continue;
  const started = Date.now(), extra = script === "toolbox-catalog.mjs" ? [] : ["--port", port];
  console.error(`== ${name}`);
  let text = "";
  const code = await new Promise(done => {
    const child = spawn(process.execPath, [join(here, script), "--target", before, "--target", after, ...rest, ...extra], { stdio: ["ignore", "pipe", "inherit"] });
    child.stdout.on("data", data => { text += data; });
    child.on("close", done);
  });
  if (code) failed++;
  report.push(`# ${name} (${Math.round((Date.now() - started) / 1000)} s${code ? ", FAILED" : ""})`, text);
  await writeFile(file, report.join("\n")); // what is done so far survives a later failure
}
console.log(report.join("\n") + `\nReport: ${file}`);
process.exitCode = failed ? 1 : 0;
