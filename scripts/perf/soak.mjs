// Memory of an open app over a long time of work: one isolated daemon, several windows (each a
// browser of its own), all under the same load. A window is <on|off>-<what it does>:
//   on/off  the plugins may run in this window or not (then none of their code is loaded)
//   stay    looks at one working session;  move  goes to another place every 5 s
//   tabs    opens every working session as a tab once, then rests on the last: the others stay open unseen
//   panes, directory, team  keeps that screen open (on only);  teampanel  the team panel as a tab behind a chat (on only)
//   idle    the start screen, with no chat open
// node scripts/perf/soak.mjs --target 22ce38f --scale mid --archived 1100 --minutes 30 --windows on-stay,on-move,off-stay,off-move --port 6810 [--heap-snapshot]
//   --teams-mb 6.2 --team-changes 20  a large team record file (76 teams), changed so often per minute
//   --restart-at 15 or 3,6,9            restarts the daemon then, with the windows open; the team lists are compared with team.list every 5 minutes
//   --workers 8                         sessions that work all the time (0: none)
import { appendFileSync, createWriteStream } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { startDaemon, within } from "./lib/daemon.mjs";
import { addArchived, addEndedTeams, seed, seedTasks } from "./lib/seed.mjs";
import { componentNames, launch, openApp } from "./lib/browser.mjs";
import { parseArgs } from "./lib/report.mjs";

const options = parseArgs(process.argv.slice(2), { scales: ["mid"], port: 6810, minutes: 30, workers: 8, archived: 1100, windows: ["on-stay", "on-move", "off-stay", "off-move"], out: "/private/tmp/atrium-perf-results", toolbox: true });
await mkdir(options.out, { recursive: true });
const file = join(options.out, `soak-${new Date().toISOString().replace(/[:.]/g, "-")}.jsonl`);
const log = m => console.log(new Date().toTimeString().slice(0, 8), m);
const d = await startDaemon({ target: options.targets[0], port: options.port, webUi: true, toolbox: options.toolbox, log });
/** The tab of a chat in the strip above it. A click that lands on something else (a hover card) must not count as a visit. */
async function openTab(page, id) {
  const tab = page.getByTestId("workspace-tab-agent_" + id).filter({ visible: true }).last();
  const active = () => tab.evaluate(e => (e.matches('[aria-selected="true"]') ? e : e.querySelector('[aria-selected="true"]')) !== null);
  for (let i = 0; i < 4; i++) { await page.mouse.move(900, 500); await page.waitForTimeout(200); await tab.click(); await page.waitForTimeout(300); if (await active()) return; }
  throw new Error("The tab did not open");
}
/** Every whole team list a component of the window holds, against the daemon's own answer. */
async function compareTeams(d, windows) {
  const canon = v => Array.isArray(v) ? v.map(canon) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).filter(k => k !== "planning" && k !== "planningUnknown" && v[k] !== undefined).sort().map(k => [k, canon(v[k])])) : v;
  const key = teams => Object.fromEntries(teams.map(t => [t.id, createHash("sha256").update(JSON.stringify(canon(t))).digest("hex")]));
  const ownTeams = (await d.team("team.list")).collection.teams, own = key(ownTeams), result = {};
  for (const w of windows.filter(w => w.name.startsWith("on"))) {
    const lists = await w.app.page.evaluate(() => {
      const found = new Map(), seen = new Set();
      const isTeam = t => t && typeof t === "object" && t.composition && t.leader !== undefined && Array.isArray(t.members);
      const look = (v, name, depth) => {
        if (!v || typeof v !== "object" || depth > 5 || seen.has(v) || v.nodeType || v.stateNode !== undefined) return;
        seen.add(v);
        if (Array.isArray(v)) { if (v.length > 5 && v.every(isTeam)) { found.set(v, name); return; } if (v.length > 200) return; for (const e of v) look(e, name, depth + 1); return; }
        if (v instanceof Map) { for (const e of v.values()) look(e, name, depth + 1); return; }
        const proto = Object.getPrototypeOf(v); if (proto && Object.getPrototypeOf(proto)) return;
        for (const k of Object.keys(v)) { let e; try { e = v[k]; } catch { continue; } look(e, name, depth + 1); }
      };
      for (const root of window.__perf.roots()) { const stack = [root.current]; while (stack.length) { const f = stack.pop(); if (!f) continue; if (f.sibling) stack.push(f.sibling); if (f.child) stack.push(f.child);
        if (typeof f.type === "function" || f.type?.render || f.type?.type) for (let h = f.memoizedState, i = 0; h && typeof h === "object" && "next" in h && i < 200; h = h.next, i++) {
          const name = f.type?.displayName ?? f.type?.name ?? "?", s = h.memoizedState;
          // useMemo and useCallback keep [value, dependencies]: a dependency may be the list of the draw before.
          if (Array.isArray(s) && s.length === 2 && Array.isArray(s[1]) && !s.every(isTeam)) { look(s[0], name, 0); look(s[1], name + " (only a dependency)", 0); } else look(s, name, 0);
        } } }
      return [...found].map(([teams, name]) => ({ name, teams: JSON.stringify(teams) }));
    });
    result[w.name] = lists.map(l => { const theirs = key(JSON.parse(l.teams)), ids = new Set([...Object.keys(own), ...Object.keys(theirs)]); return { in: l.name, teams: Object.keys(theirs).length, of: Object.keys(own).length, different: [...ids].filter(id => own[id] !== theirs[id]).length, revisions: ownTeams.map(t => [t.revision, JSON.parse(l.teams).find(x => x.id === t.id)?.revision]).filter(([a, b]) => a !== b) }; });
  }
  return result;
}
const windows = [];
let over = false, paused = false;
try {
  const data = await seed(d, options.scales[0], log);
  if (options.teamChanges) await seedTasks(d, data.teams);
  await d.restart(async () => {
    if (options.archived) await addArchived(d, data.sessions[0], options.archived);
    if (options.teamsMb) { const r = await addEndedTeams(d, 76 - data.teams.length, options.teamsMb); log(`team records: ${r.teams} teams, ${r.megabytes.toFixed(1)} MB, of it prompts ${r.prompts.toFixed(1)} MB`); }
  });
  log(`${options.archived} archived sessions added`);
  if (options.teamsMb) { const list = await d.team("team.list"); log("team.list gives " + JSON.stringify(list, (k, v) => k === "teams" ? v.length : v).slice(0, 200)); }
  const plain = data.sessions.filter(s => !data.parents.includes(s)), workers = plain.slice(0, options.workers);
  const names = componentNames(join(d.home, "plugin-source"), options.toolbox);
  if (options.windows.includes("on-panes")) {
    const key = a => JSON.stringify([d.hostId, a.id]), agents = plain.slice(0, 4), { revision } = await d.rpc("panes.layout.get");
    await d.rpc("panes.layout.set", { expectedRevision: revision, layout: { version: 1, panes: JSON.stringify(agents.map(a => [d.hostId, a.id, key(a)])), tiles: JSON.stringify(["row", agents.map(key), agents.map(() => 1 / agents.length)]), focusedKey: key(agents[0]) } });
  }
  // Windows with and without the plugin open the same chats, the working ones first.
  const where = new Map((await d.sdk.agents.list({ scope: "active", page: { limit: 200 } })).entries.map(e => [e.agent.id, e.agent.workspaceId]));
  const chats = plain.slice(0, 10);
  for (const name of options.windows) {
    const [allowed, act] = name.split("-"), on = allowed === "on";
    const browser = await launch(options.headed), app = await openApp(browser, d, names, { allow: on });
    app.page.setDefaultTimeout(20_000);
    const rows = on ? [] : await app.page.locator('[data-testid^="sidebar-workspace-row-"]').evaluateAll(l => l.map(e => e.dataset.testid));
    const places = chats.map(s => on ? () => app.click(new RegExp(s.title + " 열기$")) : async () => { const row = rows.find(id => id.endsWith(where.get(s.id))); if (!row) throw new Error("No row for " + s.title); await app.page.getByTestId(row).click(); await app.pause(700); await openTab(app.page, s.id); }); // one row holds several chats
    if (act === "directory") await app.click(/^에이전트 팀/); else if (act === "panes") await app.click(/^패널/); else if (act === "team") await app.click("팀 관리"); else if (act !== "idle" && act !== "teampanel") await places[0]();
    if (act === "tabs") for (const a of workers) { await (on ? app.click(new RegExp(a.title + " 열기$")) : openTab(app.page, a.id)); await app.pause(1500); }
    // The team panel as a tab beside the leader's chat, then the chat in front again: Paseo keeps the panel but stops drawing it.
    if (act === "teampanel") {
      const team = data.teams[1], live = async () => (await app.memory()).live.TeamScreen ?? 0, shown = id => app.page.getByTestId(id).filter({ visible: true }).last();
      await app.click(new RegExp(team.composition.name + " 열기$")); await app.pause(1500);
      await shown("workspace-new-tab-button").click(); await shown("workspace-new-tab-menu-plugin:atrium-perf:agent-team").click(); await app.pause(3000);
      const before = await live();
      await shown("workspace-tab-agent_" + team.leader.agentId).click(); await app.pause(1500);
      log(`team panel: ${before} open, ${await live()} still there behind the chat`);
      if (!before || !await live()) throw new Error("The team panel is not behind the chat");
    }
    await app.page.screenshot({ path: join(options.out, `soak-${options.port}-${name}.png`) });
    windows.push({ name, act, browser, app, places, peak: 0, moves: 0, failed: 0, frames: {} });
    log(`${name} is open`);
  }
  // --- load: every worker takes the next turn as soon as the last one ends -------------------------
  let turns = 0;
  const work = workers.map(async (s, i) => {
    for (let n = 0; !over; n++) {
      const agent = d.sdk.agents.ref(s.id); // a restart makes a new connection
      const ms = 4000 + ((i * 7 + n * 5) % 9) * 1000;
      try { await agent.send(`perf:work ${ms}`, { messageId: randomUUID() }); turns++; } catch { await delay(1000); }
      await delay(ms + 900);
    }
  });
  let changes = 0;
  const changing = (async () => {
    if (!options.teamChanges) return;
    // As the leader's AI would, in a turn: the restart closed the session, and a turn opens it again.
    for (let i = 0; !over; i++) {
      while (paused && !over) await delay(200);
      const leader = d.sdk.agents.ref(data.teams[0].leader.agentId);
      const from = Date.now();
      try { await leader.send("perf:tool " + JSON.stringify({ name: "team_task_update", args: { taskId: "task-1", status: i % 2 ? "in_progress" : "review" } }), { messageId: randomUUID() }); changes++; } catch (e) { if (!over) log("change failed " + String(e).slice(0, 150)); }
      await delay(Math.max(0, 60_000 / options.teamChanges - (Date.now() - from)));
    }
  })();
  const moving = windows.filter(w => w.act === "move").map(async w => { for (let i = 1; !over; i++) { await delay(5000); try { await w.places[i % w.places.length](); w.moves++; } catch { w.failed++; } } });
  const peaks = windows.map(async w => { while (!over) { await delay(5000); try { const { metrics } = await w.app.cdp.send("Performance.getMetrics"); w.peak = Math.max(w.peak, metrics.find(m => m.name === "JSHeapUsedSize").value / 1048576); } catch { /* the next look */ } } });
  // --- once a minute ---------------------------------------------------------------------------------
  const snapshot = async (w, label) => { const path = join(options.out, `soak-${options.port}-${w.name}-${label}.heapsnapshot`), out = createWriteStream(path), chunk = ({ chunk }) => out.write(chunk);
    w.app.cdp.on("HeapProfiler.addHeapSnapshotChunk", chunk); await w.app.cdp.send("HeapProfiler.takeHeapSnapshot"); w.app.cdp.off("HeapProfiler.addHeapSnapshotChunk", chunk); await new Promise(done => out.end(done)); log("snapshot " + path); };
  const started = Date.now(), shots = options.heapSnapshot ? new Set([3, Math.round(options.minutes / 2), options.minutes]) : new Set();
  for (let minute = 0; minute <= options.minutes; minute++) {
    await delay(Math.max(0, started + minute * 60_000 - Date.now()));
    const line = [];
    for (const w of windows) {
      try {
        await w.app.cdp.send("Runtime.discardConsoleEntries"); // kept only because a debugger is attached
        const seen = await w.app.page.evaluate(() => { const r = window.__perf.read(); window.__perf.reset(); return { chats: document.querySelectorAll('[data-testid="agent-chat-scroll"]').length, frames: r.frames, big: r.big, team: r.team, binary: r.binary, commits: r.commits, received: r.received, seconds: performance.now() / 1000 }; });
        const m = await w.app.memory(), updates = seen.frames.agent_update ?? 0;
        const screens = Object.fromEntries(["NestedSidebar", "Directory", "TeamScreen", "PanesScreen", "PaneBody", "McpScreen", "PluginsScreen"].filter(n => m.live[n]).map(n => [n, m.live[n]]));
        appendFileSync(file, JSON.stringify({ minute, window: w.name, heap: m.heap, peak: w.peak, nodes: m.nodes, listeners: m.listeners, timers: m.timers, screens, chats: seen.chats, updates, frames: seen.frames, big: seen.big, team: seen.team, binary: seen.binary, changes, commits: seen.commits, receivedMB: seen.received / 1048576, moves: w.moves, failed: w.failed, turns, errors: w.app.errors.length }) + "\n");
        line.push(`${w.name} ${m.heap.toFixed(1)} (peak ${w.peak.toFixed(0)}) nodes ${m.nodes} chats ${seen.chats} upd ${updates} team ${((seen.team.bytes + seen.binary) / 1e6).toFixed(1)}MB`);
        w.peak = 0;
        if (shots.has(minute)) await snapshot(w, `${minute}min`);
      } catch (error) { line.push(`${w.name} FAILED ${String(error).slice(0, 120)}`); appendFileSync(file, JSON.stringify({ minute, window: w.name, error: String(error).slice(0, 300) }) + "\n"); }
    }
    log(`${minute} min | ${line.join(" | ")} | turns ${turns} changes ${changes}`);
    if (options.teamsMb && (minute % (options.compareEvery ?? 5) === 0 || minute === options.minutes || options.restartAt?.includes(minute))) {
      const compare = async when => { paused = true; 
        // A list in use that differs is looked at again, with nothing changing: late is not the same as lost.
        for (let waited = 5; ; waited += 5) {
          await delay(5000);
          const r = await compareTeams(d, windows).catch(e => String(e)); appendFileSync(file, JSON.stringify({ minute, when, waited, lists: r }) + "\n");
          const wrong = typeof r === "string" ? [r] : Object.entries(r).flatMap(([w, lists]) => lists.length ? lists.filter(l => l.different && !l.in.includes("dependency")).map(l => `${w} ${l.in} ${JSON.stringify(l.revisions)}`) : [w + " has no list"]);
          log(`team lists ${when}, ${waited} s after the last change: ${wrong.length ? "DIFFERENT " + wrong.join("; ") : "same"}`);
          if (!wrong.length || waited >= 40) break;
        }
        paused = false; };
      await compare("in use");
      if (options.restartAt?.includes(minute)) { paused = true; await d.restart(); log("the daemon was restarted"); await delay(15_000); await compare("after the restart"); await delay(12_000); await compare("after more changes"); }
    }
  }
  over = true;
  await within("the load", 20_000, Promise.all([changing, ...work, ...moving, ...peaks]));
  log("JSONL " + file);
} catch (error) { log("Error " + (error.stack ?? error)); process.exitCode = 1; }
finally { over = true; for (const w of windows) await within("closing the browser", 10_000, w.browser.close()); await d.stop(); log("stopped"); }
process.exit(process.exitCode ?? 0);
