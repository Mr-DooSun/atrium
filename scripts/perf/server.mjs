// Server-side measurement: the real plugin process of an isolated daemon, with counters added to a
// disposable copy of the plugin. See scripts/perf/README.md.
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { startDaemon, waitFor, PLUGIN } from "./lib/daemon.mjs";
import { seed } from "./lib/seed.mjs";
import { growth, parseArgs, publish, row, runJobs } from "./lib/report.mjs";

const options = parseArgs(process.argv.slice(2), { scales: ["few", "many"], rounds: 8, port: 6810, out: "/private/tmp/atrium-perf-results",
  scenarios: ["rpc", "idle", "turn", "subagents", "reconnect"] });
const MB = 1024 * 1024;
const sum = (counts, test) => Object.entries(counts).filter(([key]) => test(key)).reduce((n, [, v]) => n + v, 0);
const totals = snap => ({
  spawn: snap.counts.spawn ?? 0,
  "file reads": sum(snap.counts, k => k === "fs.readFile" || k === "fs.readFileSync"),
  "file writes": sum(snap.counts, k => k === "fs.rename" || k === "fs.writeFileSync"),
  "daemon requests": sum(snap.counts, k => k.startsWith("daemon.request ")),
  "daemon KB in": sum(snap.bytes, k => k.startsWith("daemon.receive ")) / 1024,
  pushes: sum(snap.counts, k => k.startsWith("push ")),
  "push KB": sum(snap.bytes, k => k.startsWith("push ")) / 1024,
});

/** The subscriptions one open app holds: sidebar rows, project order, team records, planning. */
function subscribeApp(d, client = d.client) {
  const events = {};
  const open = [["sidebar.subagents", {}], ["project.order.changes", {}], ["team.snapshots", { hostId: d.hostId }], ["team.planning.snapshots", { hostId: d.hostId }]].map(([method, input]) => {
    const subscription = client.observePluginRpc(PLUGIN, method, input);
    subscription.subscribe({ snapshot() {}, update() { events[method] = (events[method] ?? 0) + 1; }, error() {} });
    return subscription;
  });
  return { events, ready: Promise.all(open.map(s => s.ready)), release: () => Promise.all(open.map(s => s.release().catch(() => {}))) };
}

async function measure(target, scale, port) {
  const tag = `[${scale} ${target}]`;
  const log = message => console.error(tag, message);
  const d = await startDaemon({ target, port, log });
  const rows = [], notes = [];
  const snapshot = () => d.rpc("perf.probe", { op: "snapshot" });
  const reset = () => d.rpc("perf.probe", { op: "reset" });
  /** Counters are quiet once two reads 300 ms apart agree. */
  const settle = async () => {
    let before = -1;
    await waitFor("quiet plugin", async () => { const s = await snapshot(); const n = sum(s.counts, () => true); const same = n === before; before = n; return same; }, Boolean, 60_000, 300);
  };
  try {
    const data = await seed(d, scale, log);
    const wanted = name => options.scenarios.includes(name);
    const cwds = [...new Set(data.projects.map(p => p.workspaceDirectory))];
    const agentIds = data.sessions.map(s => s.id);
    await settle();

    if (wanted("rpc")) {
      const root = data.sessions[0];
      const calls = {
        "team.list": () => d.team("team.list"), "team.get": () => d.team("team.get", { id: data.teams[0].id }), "team.refresh": () => d.team("team.refresh", { id: data.teams[0].id }),
        "project.order.get": () => d.rpc("project.order.get"), "panes.layout.get": () => d.rpc("panes.layout.get"), "project.worktrees": () => d.rpc("project.worktrees", { cwds }),
        "chat.links": () => d.rpc("chat.links", { agentIds: agentIds.slice(0, 64) }),
        "team.archive.preview (agent)": () => d.team("team.archive.preview", { kind: "agent", id: root.id }), "team.archive.preview (team)": () => d.team("team.archive.preview", { kind: "team", id: data.teams[0].id }),
        "archive.audit": () => d.team("archive.audit"), "workspace.sweep (dry run)": () => d.team("workspace.sweep", { dryRun: true }),
      };
      for (const [name, call] of Object.entries(calls)) {
        try { await call(); } catch (error) { notes.push(`${name} could not be measured: ${String(error.message).slice(0, 160)}`); continue; }
        await settle();
        const times = [], all = [];
        let size = 0;
        for (let i = 0; i < 5; i++) {
          await reset();
          const start = performance.now();
          const result = await call();
          times.push(performance.now() - start);
          size = JSON.stringify(result).length;
          if (name === "team.list") await settle(); // its background check belongs to the call
          all.push(totals(await snapshot()));
        }
        for (const key of ["spawn", "file reads", "file writes", "daemon requests"]) if (all.some(t => t[key])) rows.push(row("rpc " + name, key, "per call", all.map(t => t[key])));
        rows.push(row("rpc " + name, "response", "KB", size / 1024));
        rows.push(row("rpc " + name, "time", "ms", times, "time"));
      }
      log("rpc done");
    }

    const app = subscribeApp(d);
    await app.ready;
    await settle();

    if (wanted("idle")) {
      await reset();
      await delay(10_000);
      const quiet = totals(await snapshot());
      for (const key of ["spawn", "file reads", "daemon requests", "pushes"]) rows.push(row("idle 10 s, app open", key, "per 10 s", quiet[key]));
    }

    if (wanted("turn")) {
      // One user message and reply, in an ordinary session and in a team lead's session.
      const plain = data.sessions.at(-1).agent, team = data.teams[0];
      const idle = async handle => waitFor("turn end", async () => (await handle.refresh())?.agent, a => ["idle", "closed"].includes(a?.status) && !a.activeTurn, 30_000, 50);
      for (const [name, handle] of [["plain session", plain], ["team lead", d.sdk.agents.ref(team.leader.agentId)]]) {
        const all = [];
        for (let i = 0; i < 6; i++) {
          await reset();
          await handle.send("perf:reply", { messageId: randomUUID() });
          await delay(100); await idle(handle); await settle();
          if (i) all.push(totals(await snapshot()));
        }
        for (const key of Object.keys(all[0])) rows.push(row("turn, " + name, key, "per turn", all.map(t => t[key])));
      }
      log("turn done");
    }

    if (wanted("subagents")) {
      // 40 provider updates with no visible change: how much of it reaches the clients.
      const parent = data.parents[0].title, all = [];
      for (let i = 0; i < 5; i++) {
        await reset();
        if (!(await d.fixture({ title: parent, kind: "child-update", count: 40, gapMs: 10 })).ok) throw new Error("fixture session is gone");
        await settle();
        all.push(totals(await snapshot()));
      }
      for (const key of ["daemon KB in", "daemon requests", "pushes"]) rows.push(row("40 subagent updates", key, "per 40", all.map(t => t[key])));
    }
    await app.release();

    if (wanted("reconnect")) {
      // An app that connects, subscribes, loads its lists and goes away, over and over.
      const heap = [], timers = [], subscriptions = [], external = [];
      const cycle = async () => {
        const client = await d.newClient();
        const own = subscribeApp(d, client);
        await own.ready;
        await Promise.all([client.invokePluginRpc(PLUGIN, "team.list", { hostId: d.hostId }), client.invokePluginRpc(PLUGIN, "project.order.get", {}), client.invokePluginRpc(PLUGIN, "project.worktrees", { cwds })]);
        await client.close();
      };
      for (let i = 0; i < 5; i++) await cycle();
      for (let r = 0; r < options.rounds; r++) {
        for (let i = 0; i < 10; i++) await cycle();
        await settle();
        await reset(); // the probe's own notes must not look like growth
        const s = await snapshot();
        heap.push(s.heapUsed / MB); external.push(s.external / MB); timers.push(s.timers); subscriptions.push(s.subscriptions);
        if (options.heapSnapshot && (r === 2 || r === options.rounds - 1)) {
          const path = join(options.out, `server-reconnect-${scale}-${d.measured.commit}-${port}-round${r + 1}.heapsnapshot`);
          await d.rpc("perf.probe", { op: "heap-snapshot", path });
          notes.push("heap snapshot: " + path);
        }
        if (r === options.rounds - 1) notes.push("timers left: " + JSON.stringify(s.timerSites));
      }
      const g = growth(heap, 0.05);
      rows.push({ ...row("reconnect x10 per round", "heap after GC", "MB", heap, "heap"), note: g.verdict });
      rows.push(row("reconnect x10 per round", "heap growth, late rounds", "KB/round", g.slope * 1024, "heap"));
      rows.push(row("reconnect x10 per round", "external memory", "MB", external, "heap"));
      rows.push(row("reconnect x10 per round", "timers left", "timers", timers), row("reconnect x10 per round", "subscriptions left", "subscriptions", subscriptions));
      notes.push("heap by round (MB): " + heap.map(v => v.toFixed(2)).join(" "));
      log("reconnect done");
    }
    rows.push(row("end", "child processes left", "processes", (await snapshot()).children));
    return { scale, commit: d.measured.commit, rows, notes };
  } finally { await d.stop(); }
}

const jobs = [];
for (const scale of options.scales) for (const target of options.targets) { const port = options.port + jobs.length; jobs.push(() => measure(target, scale, port)); }
await (await import("node:fs/promises")).mkdir(options.out, { recursive: true });
await publish("server", options, await runJobs(jobs));
