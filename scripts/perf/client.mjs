// Client-side measurement: Paseo's own web client on an isolated daemon, with counters added to the
// page before the app loads. See scripts/perf/README.md.
import { mkdir } from "node:fs/promises";
import { createWriteStream } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { startDaemon, within } from "./lib/daemon.mjs";
import { SCALES, addArchived, seed, seedTasks } from "./lib/seed.mjs";
import { componentNames, launch, openApp } from "./lib/browser.mjs";
import { growth, median, parseArgs, publish, row, runJobs } from "./lib/report.mjs";

const STACK = ["hidden"], BACKGROUND = 20, ARCHIVED = [0, 1000, 5000], EVENTS = ["quiet", "terminal", "running", "team-turn", "task-update", "sidebar", "updated", "select", "drag", "reorder", "stream", "map", "divider", "restart"], CYCLES = ["open-directory", "open-team", "open-panes", "close-directory", "close-panes", "reconnect"];
const options = parseArgs(process.argv.slice(2), { scales: ["few"], rounds: 6, port: 6814, out: "/private/tmp/atrium-perf-results", trips: [15, 50], exchanges: 20, scenarios: [...EVENTS, ...STACK, "reconnect"] });
const wanted = name => options.scenarios.includes(name);

/** Rows for one kind of event; `per` divides a batch into single events. */
function costRows(scenario, costs, per, names = []) {
  const each = pick => costs.map(c => pick(c) / per);
  const rows = [row(scenario, "Atrium renders", "per event", each(c => c.ownTotal)), row(scenario, "all renders", "per event", each(c => c.all)), row(scenario, "commits", "per event", each(c => c.commits))];
  const top = Object.entries(costs[0].own).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([n]) => n);
  for (const name of new Set([...names, ...top])) rows.push(row(scenario, `renders of ${name}`, "per event", each(c => c.own[name] ?? 0)));
  rows.push(row(scenario, "script time", "ms per event", each(c => c.scriptMs), "time"), row(scenario, "main thread busy", "ms per event", each(c => c.taskMs), "time"));
  rows.push(row(scenario, "tasks over 50 ms", "per batch", costs.map(c => c.longTasks), "time"));
  const ticks = costs.flatMap(c => c.ticks);
  if (ticks.length) { const s = [...ticks].sort((a, b) => a - b); rows.push(row(scenario, "frame time", "ms", median(s), "time"), row(scenario, "frame time p95", "ms", s[Math.floor(s.length * .95)], "time")); }
  return rows;
}
const repeat = async (n, task) => { const out = []; for (let i = 0; i < n; i++) out.push(await task(i)); return out; };

async function setPanes(d, agents) {
  const key = a => JSON.stringify([d.hostId, a.id]);
  const { revision } = await d.rpc("panes.layout.get");
  const layout = { version: 1, panes: JSON.stringify(agents.map(a => [d.hostId, a.id, key(a)])),
    tiles: JSON.stringify(agents.length === 1 ? key(agents[0]) : ["row", agents.map(key), agents.map(() => 1 / agents.length)]), focusedKey: key(agents[0]) };
  const result = await d.rpc("panes.layout.set", { expectedRevision: revision, layout });
  if (result.status !== "saved") throw new Error("Pane layout was not saved");
}

async function eventScenarios(d, scale, data, browser, names, log) {
  const rows = [], notes = [];
  const app = await openApp(browser, d, names);
  const { page } = app;
  const away = () => app.click("새 워크스페이스");
  // The X of a plugin screen. Leaving through the sidebar keeps the old screen mounted behind.
  const closeScreen = async () => { if (page.url().includes("/surface/")) { await page.mouse.click(1415, 18); await app.pause(300); } };
  try {
    if (wanted("quiet")) {
      // Nothing happens at all. Long enough for two rounds of the 20 s worktree refresh.
      await away(); await app.settle(8000);
      const cost = await app.cost(() => app.pause(45_000), { settle: false });
      const label = "45 s with nothing happening";
      for (const name of ["NestedSidebar", "Node"]) rows.push(row(label, `renders of ${name}`, "per 45 s", cost.own[name] ?? 0));
      rows.push(row(label, "Atrium renders", "per 45 s", cost.ownTotal), row(label, "script time", "ms per 45 s", cost.scriptMs, "time"));
      notes.push(`quiet: components drawn ${JSON.stringify(cost.own)}`);
      log("quiet done");
    }
    if (wanted("terminal")) {
      // The first terminal of a folder opens, then closes: the only moments the list of folders changes.
      await away(); await app.settle(8000);
      const { project } = data.sessions[1], opened = [], closed = [];
      for (let i = 0; i < 5; i++) {
        let id;
        opened.push(await app.cost(async () => { const made = await d.client.createTerminal(project.workspaceDirectory ?? project.snapshot?.workspaceDirectory, "perf", undefined, { workspaceId: project.id }); if (made.error || !made.terminal) throw new Error("terminal: " + made.error); id = made.terminal.id; await app.pause(1200); }));
        closed.push(await app.cost(async () => { await d.client.killTerminal(id); await app.pause(1200); }));
      }
      rows.push(...costRows("terminal opens", opened, 1, ["NestedSidebar", "Node"]), ...costRows("terminal closes", closed, 1, ["NestedSidebar", "Node"]));
      log("terminal done");
    }
    if (wanted("running")) {
      // Nothing happens except that N sessions work: spinners only.
      const idle = data.sessions.filter(s => !data.parents.includes(s));
      let running = 0;
      // The seeded subagents work forever; end them so that 0 really is 0, and start them again after.
      const { subagents, parents } = SCALES[scale];
      for (const parent of data.parents) await d.fixture({ title: parent.title, kind: "child-finish", count: subagents / parents });
      for (const n of [0, 1, 3, 10, 40]) {
        if (n > idle.length) { notes.push(`running: only ${idle.length} sessions at this scale, ${n} not measured`); continue; }
        for (; running < n; running++) await idle[running].agent.send("perf:hold 240000", { messageId: randomUUID() });
        for (const [view, prepare] of [["sidebar only", away], ["team map open", () => app.click(/^에이전트 팀/)]]) {
          await prepare(); await app.pause(1500);
          const costs = await repeat(3, () => app.cost(() => app.pause(2000), { settle: false }));
          const label = `${n} working sessions, ${view}`;
          rows.push(row(label, "commits", "per second", costs.map(c => c.commits / 2)), row(label, "Atrium renders", "per second", costs.map(c => c.ownTotal / 2)), row(label, "main thread busy", "ms per second", costs.map(c => c.taskMs / 2), "time"));
          await closeScreen();
        }
      }
      for (const s of idle.slice(0, running)) await s.agent.cancel?.().catch(() => {});
      for (const parent of data.parents) await d.fixture({ title: parent.title, kind: "open-children", count: subagents / parents });
      log("running done");
    }
    if (wanted("team-turn")) {
      await away(); await app.settle();
      const leader = d.sdk.agents.ref(data.teams[0].leader.agentId), turn = async () => { await leader.send("perf:reply", { messageId: randomUUID() }); await app.pause(1500); };
      await turn();
      rows.push(...costRows("one turn of a team leader", await repeat(6, () => app.cost(turn)), 1, ["NestedSidebar", "Node"]));
      log("team-turn done");
    }
    if (wanted("task-update")) {
      const update = await seedTasks(d, data.teams);
      for (const [view, prepare] of [["sidebar only", away], ["team directory open", () => app.click(/^에이전트 팀/)]]) {
        await prepare(); await app.settle(8000);
        const pushes = [], sizes = [], times = [], costs = [];
        for (let i = 0; i < 6; i++) {
          await d.rpc("perf.probe", { op: "reset" });
          let ms = 0;
          costs.push(await app.cost(async () => { ({ ms } = await update(i % 2 ? "in_progress" : "review")); await app.pause(500); }));
          const s = await d.rpc("perf.probe", { op: "snapshot" });
          const sum = map => Object.entries(map).filter(([k]) => k.startsWith("push ")).reduce((n, [, v]) => n + v, 0);
          pushes.push(sum(s.counts)); sizes.push(sum(s.bytes) / 1024); times.push(ms);
          if (!i) for (const name of ["team.snapshots", "team.planning.snapshots"]) rows.push(row(`team_task_update, ${view}`, `${name} subscriptions`, "open", s.subscriptionNames[name] ?? 0));
          if (!i) notes.push(`task update, ${view}: subscriptions ${JSON.stringify(s.subscriptionNames)}; pushes ${JSON.stringify(Object.fromEntries(Object.entries(s.counts).filter(([k]) => k.startsWith("push "))))}`);
        }
        const label = `team_task_update, ${view}`;
        rows.push(row(label, "pushes", "per update", pushes), row(label, "pushed", "KB per update", sizes), row(label, "tool call", "ms", times, "time"), ...costRows(label, costs, 1, ["NestedSidebar"]));
        await closeScreen();
      }
      log("task-update done");
    }
    if (wanted("sidebar")) {
      const quiet = data.sessions.at(-1);
      const turn = async () => { await quiet.agent.send("perf:reply", { messageId: randomUUID() }); await app.pause(600); };
      await turn();
      rows.push(...costRows("sidebar: one turn of one session", await repeat(5, () => app.cost(turn)), 1, ["NestedSidebar", "Node", "Row"]));
      const child = () => d.fixture({ title: data.parents[0].title, kind: "child-update", count: 20, gapMs: 30 });
      rows.push(...costRows("sidebar: subagent update, nothing visible changes", await repeat(3, () => app.cost(child)), 20, ["NestedSidebar"]));
      log("sidebar done");
    }
    if (wanted("updated")) {
      // A label nobody shows: the session's updatedAt moves and the daemon sends the session again.
      let tick = 0;
      const quiet = data.sessions.at(-1);
      const touch = async () => { for (let i = 0; i < 10; i++) { await d.client.updateAgent(quiet.id, { labels: { "perf.tick": String(++tick) } }); await app.pause(200); } };
      for (const [name, prepare] of [["directory closed", away], ["directory open", () => app.click(/^에이전트 팀/)]]) {
        await prepare(); await app.settle();
        const costs = await repeat(3, () => app.cost(touch));
        if (!costs[0].frames.agent_update) throw new Error("The app was not told about the change");
        rows.push(...costRows(`updatedAt only, ${name}`, costs, 10, ["TeamDirectorySidebarItem", "Directory", "NestedSidebar"]));
        notes.push(`updatedAt, ${name}: frames from the daemon per 10 changes ${JSON.stringify(costs[0].frames)}`);
        await closeScreen();
      }
      log("updated done");
    }
    if (wanted("select")) {
      const [one, two] = data.sessions.filter(s => !data.parents.includes(s)), open = s => app.click(new RegExp(s.title + " 열기$"));
      for (const s of [one, two, one]) { await open(s); await app.pause(700); }
      await app.settle();
      rows.push(...costRows("another session is selected", await repeat(8, i => app.cost(async () => { await open(i % 2 ? one : two); await app.pause(600); })), 1, ["NestedSidebar", "Node", "Row"]));
      log("select done");
    }
    if (wanted("drag")) {
      await away(); await app.settle();
      const box = await page.getByRole("button", { name: new RegExp(data.sessions.find(s => !data.parents.includes(s)).title + " 열기$") }).first().boundingBox();
      const x = box.x + 60, y = box.y + box.height / 2, order = () => page.getByRole("button", { name: /열기$/ }).evaluateAll(list => list.map(e => e.getAttribute("aria-label")).join());
      const timers = () => page.evaluate(() => { const r = window.__perf.read(); return r.timers + r.intervals; });
      const before = await order(), costs = [], timersBefore = await timers();
      let dragged = 0;
      for (let i = 0; i < 3; i++) {
        await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x, y + 12, { steps: 3 }); await app.pause(200);
        costs.push(await app.cost(async () => { for (let k = 1; k <= 20; k++) { await page.mouse.move(x, y + 12 + Math.round(Math.sin(k / 20 * Math.PI) * 60)); await app.pause(30); } }, { frames: true }));
        dragged = Math.max(dragged, costs.at(-1).own.DragItem ?? 0);
        await page.mouse.move(x, y, { steps: 2 }); await page.mouse.up(); await app.pause(400);
      }
      if (!dragged) throw new Error("The row was not dragged");
      await app.pause(1500);
      rows.push(row("a row is dragged, then dropped", "timers left over", "timers", await timers() - timersBefore));
      if (await order() !== before) notes.push("drag: the order changed");
      rows.push(...costRows("a row is dragged: one move", costs, 20, ["NestedSidebar", "Node", "Row", "DragItem"]));
      log("drag done");
    }
    if (wanted("reorder")) {
      // A session is dropped below the next one of its project; the new order must outlive a reload.
      await away(); await app.settle();
      const order = () => page.getByRole("button", { name: /Session \d+ 열기$/ }).evaluateAll(list => list.map(e => e.getAttribute("aria-label").match(/Session \d+/)[0]).filter((t, i, all) => all.indexOf(t) === i).join());
      const at = async title => { const b = await page.getByRole("button", { name: new RegExp(title + " 열기$") }).first().boundingBox(); return { x: b.x + 60, y: b.y + b.height / 2, bottom: b.y + b.height }; };
      const before = await order(), plain = data.sessions.filter(s => !data.parents.includes(s));
      // The first project that has two: its rows are on the screen, a row below the fold cannot be dragged.
      const shown = before.split(",").map(t => plain.find(s => s.title === t)).filter(Boolean), top = shown.find((s, i) => shown.some((o, j) => j > i && o.project.id === s.project.id)).project.id;
      const own = shown.filter(s => s.project.id === top).map(s => s.title);
      const from = await at(own[0]), to = await at(own[1]);
      await page.mouse.move(from.x, from.y); await page.mouse.down();
      for (let k = 1; k <= 20; k++) { await page.mouse.move(from.x, from.y + (to.bottom + 8 - from.y) * k / 20); await app.pause(30); }
      await page.mouse.up(); await app.pause(1500);
      const dropped = await order();
      await page.reload(); await page.getByRole("button", { name: /^에이전트 팀/ }).first().waitFor({ timeout: 30_000 }); await app.settle(8000);
      const reloaded = await order(), moved = dropped !== before && dropped.indexOf(own[1]) < dropped.indexOf(own[0]);
      rows.push(row("a row is dropped below the next", "order changed", "1 = yes", moved ? 1 : 0), row("a row is dropped below the next", "same order after a reload", "1 = yes", reloaded === dropped ? 1 : 0));
      if (!moved || reloaded !== dropped) { notes.push(`reorder: ${own[0]} below ${own[1]}; before ${before}; dropped ${dropped}; reloaded ${reloaded}`); await page.screenshot({ path: join(options.out, `reorder-${d.measured.commit}.png`) }); }
      log("reorder done");
    }
    if (wanted("map")) {
      await app.click(/^에이전트 팀/); await app.settle();
      const map = page.getByTestId("team-node-graph-frame").filter({ visible: true }).first();
      await map.scrollIntoViewIfNeeded(); await app.settle();
      const box = await map.boundingBox();
      const x = box.x + 12, y = Math.min(box.y + 60, 900);
      const pan = async () => { await page.mouse.move(x, y); await page.mouse.down(); for (let i = 1; i <= 100; i++) { await page.mouse.move(x + (i % 50) * 3, y + (i % 25) * 2); await app.pause(8); } await page.mouse.up(); };
      const zoom = async () => { await page.mouse.move(x + 200, y + 100); for (let i = 0; i < 50; i++) { await page.mouse.wheel(0, i < 25 ? -40 : 40); await app.pause(16); } };
      const pills = (await app.memory()).live.GraphPill ?? 0;
      notes.push(`map: ${pills} nodes mounted`);
      rows.push(...costRows("map: one pointer move", await repeat(3, () => app.cost(pan, { frames: true })), 100, ["NodeGraph", "GraphPill"]));
      rows.push(...costRows("map: one wheel step", await repeat(3, () => app.cost(zoom, { frames: true })), 50, ["NodeGraph", "GraphPill"]));
      await closeScreen();
      log("map done");
    }
    if (wanted("stream") || wanted("divider")) {
      // Replies and tool runs arrive live, after the pane is open, as in real use.
      const panes = data.sessions.filter(s => !data.parents.includes(s)).slice(0, 4);
      for (const count of wanted("divider") ? [2, 4] : [1]) {
        await closeScreen(); await away(); await setPanes(d, panes.slice(0, count));
        await app.click(/^패널/); await app.settle();
        const missing = count - ((await app.memory()).live.PaneBody ?? 0);
        if (missing) throw new Error(`${missing} panes did not open`);
        if (count !== 4) for (const pane of panes.slice(0, count)) await d.fixture({ title: pane.title, kind: "exchange", count: options.exchanges, gapMs: options.exchanges > 50 ? 2 : 20 });
        else for (const pane of panes.slice(2)) await d.fixture({ title: pane.title, kind: "exchange", count: options.exchanges, gapMs: options.exchanges > 50 ? 2 : 20 });
        await app.pause(1500); await app.settle(8000);
        if (count !== 4 && wanted("stream")) {
          notes.push(`stream: ${options.exchanges * 4} lines in the chat, ${(await app.memory()).live.ChatRow ?? 0} drawn`);
          const stream = () => d.fixture({ title: panes[0].title, kind: "stream", count: 100, gapMs: 40 });
          rows.push(...costRows("chat pane: one streamed piece", await repeat(2, () => app.cost(stream)), 100, ["LiveBody", "ChatRow", "Markdown"]));
          log("stream done");
        }
        if (!wanted("divider")) continue;
        const at = await page.evaluate(() => { for (const e of document.querySelectorAll("div")) if (getComputedStyle(e).cursor === "col-resize") { const r = e.getBoundingClientRect(); if (r.height > 300 && r.left > 400) return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; } return null; });
        if (!at) throw new Error("No divider found");
        const drag = async () => { await page.mouse.move(at.x, at.y); await page.mouse.down(); for (let i = 1; i <= 100; i++) { await page.mouse.move(at.x + Math.round(Math.sin(i / 100 * 2 * Math.PI) * 60), at.y); await app.pause(8); } await page.mouse.up(); };
        rows.push(...costRows(`divider, ${count} panes: one pointer move`, await repeat(3, () => app.cost(drag, { frames: true })), 100, ["PaneBody", "LiveBody", "ChatRow"]));
        log(`divider ${count} done`);
      }
    }
    if (wanted("restart")) {
      // The daemon goes away and comes back. A row nobody saw before is a team session shown as a plain one.
      await closeScreen(); await away(); await app.settle();
      const labels = () => page.getByRole("button", { name: /열기$/ }).evaluateAll(list => list.map(e => e.getAttribute("aria-label")));
      const before = await labels(), known = new Set(before), strange = new Set();
      // A team session drawn as a plain row can keep its name, but not its place under the team.
      const inPlace = list => { let i = 0; for (const l of list) { while (i < before.length && before[i] !== l) i++; if (i++ >= before.length) return false; } return true; };
      let over = false, samples = 0, moved = 0, fewest = before.length;
      const watching = (async () => { while (!over) { const list = await labels().catch(() => []); for (const l of list) if (!known.has(l)) strange.add(l); if (!inPlace(list)) moved++; fewest = Math.min(fewest, list.length); samples++; await app.pause(60); } })();
      await d.restart(() => app.pause(1500));
      await page.waitForFunction(() => [...window.__perf.sockets].some(s => s.readyState === 1), null, { timeout: 60_000 });
      await app.pause(8000); over = true; await watching;
      const after = await labels();
      rows.push(row("daemon restarts", "rows that were never there before", "rows", strange.size), row("daemon restarts", "looks with a row out of its place", "times", moved), row("daemon restarts", "same rows afterwards", "1 = yes", [...after].sort().join() === [...before].sort().join() ? 1 : 0));
      notes.push(`restart: looked ${samples} times, ${fewest} to ${before.length} rows${strange.size ? "; new rows " + [...strange].join(" | ") : ""}`);
      log("restart done");
    }
  } catch (error) { await page.screenshot({ path: join(options.out, `failed-${d.port}.png`) }).catch(() => {}); throw error; }
  finally { if (app.errors.length) notes.push("page errors: " + [...new Set(app.errors)].slice(0, 3).join(" | ")); await within("closing a window", 15_000, app.context.close()); }
  return { rows, notes };
}

/**
 * Leaving a plugin screen through the sidebar keeps it mounted behind the next one (Paseo pushes
 * every plugin screen). One window per screen kind makes round trips; all windows then see the
 * same single turn of one session, so what the hidden screens cost shows next to a window without.
 */
async function hiddenScenario(d, data, browser, names, log) {
  const rows = [], notes = [];
  const visible = (page, id) => page.getByTestId(id).filter({ visible: true }).first();
  const kinds = {
    "no trips (control)": null,
    "Paseo sessions (control)": { trip: async a => { await a.click(new RegExp(data.sessions[0].title + " 열기")); await a.pause(250); await a.click(new RegExp(data.sessions[2].title + " 열기")); await a.pause(250); }, component: null },
    "Paseo schedules (control)": { trip: async a => { await a.click("예약"); await a.pause(250); await a.click("새 워크스페이스"); await a.pause(250); }, component: null },
    "team directory": { open: a => a.click(/^에이전트 팀/), ready: a => visible(a.page, "team-directory-view"), component: "Directory" },
    "team screen": { open: a => a.click("팀 관리"), ready: a => visible(a.page, "team-node-graph"), component: "TeamScreen" },
    panes: { open: a => a.click(/^패널/), ready: a => visible(a.page, "atrium-pane-composer"), component: "PanesScreen" },
  };
  if (options.toolbox) {
    // Toolbox screens open from a slash command: the first Enter completes it, the second runs it.
    const open = command => async a => {
      await a.click(new RegExp(data.sessions[0].title + " 열기$"));
      const input = a.page.locator("textarea[data-composer-input]").filter({ visible: true }).first();
      await input.fill("/" + command);
      for (let i = 0; i < 3 && !a.page.url().includes("/surface/"); i++) { await a.pause(400); await a.page.keyboard.press("Enter"); }
      await a.page.waitForURL(/\/surface\//, { timeout: 10_000 });
    };
    for (const [name, command, component] of [["toolbox MCP", "mcp", "McpScreen"], ["toolbox plugins", "plugins", "PluginsScreen"]])
      kinds[name] = { open: open(command), ready: a => ({ waitFor: () => a.page.waitForURL(new RegExp("/surface/" + command), { timeout: 8_000 }) }), component };
  }
  await setPanes(d, data.sessions.filter(s => !data.parents.includes(s)).slice(0, 2));
  const windows = await Promise.all(Object.entries(kinds).map(async ([name, kind]) => ({ name, kind, app: await openApp(browser, d, names) })));
  const trip = async ({ app, kind }) => {
    if (kind.trip) return kind.trip(app);
    await kind.open(app); await kind.ready(app).waitFor({ timeout: 15_000 });
    await app.click("새 워크스페이스"); await app.pause(200);
  };
  const quiet = data.sessions.at(-1).agent;
  const turn = async () => {
    let waiting = windows.length, go;
    const all = new Promise(done => { go = done; });
    return Promise.all(windows.map(w => w.app.cost(async () => { if (!--waiting) { await quiet.send("perf:reply", { messageId: randomUUID() }); go(); } await all; await w.app.pause(900); })));
  };
  try {
    await Promise.all(windows.filter(w => w.kind).map(trip)); // warm-up
    await turn();
    let made = 0;
    for (const trips of [0, ...options.trips]) {
      await Promise.all(windows.filter(w => w.kind).map(async w => { for (let i = made; i < trips; i++) await trip(w); }));
      made = trips;
      const costs = await repeat(3, turn), memory = await Promise.all(windows.map(w => w.app.memory()));
      for (const [i, w] of windows.entries()) {
        const label = `${w.name}, after ${trips} trips`, m = memory[i], own = costs.map(c => c[i]);
        if (w.kind?.component) rows.push(row(label, `${w.kind.component} mounted`, "screens", m.live[w.kind.component] ?? 0));
        rows.push(row(label, "Atrium renders", "per turn", own.map(c => c.ownTotal)), row(label, "DOM nodes", "nodes", m.nodes), row(label, "listeners", "listeners", m.listeners),
          row(label, "timers", "timers", m.timers), row(label, "heap after GC", "MB", m.heap, "heap"), row(label, "script time", "ms per turn", own.map(c => c.scriptMs), "time"));
      }
      log(`hidden: ${trips} trips done`);
    }
    // Going back must show the screen again, drawn and up to date.
    for (const w of windows.filter(w => w.kind?.open)) {
      await w.app.page.goBack();
      const shown = await w.kind.ready(w.app).waitFor({ timeout: 8_000 }).then(() => true, () => false);
      rows.push(row(`${w.name}, browser back`, "screen is drawn again", "1 = yes", shown ? 1 : 0));
      if (!shown) await w.app.page.screenshot({ path: join(options.out, `back-${w.name.replaceAll(" ", "-")}-${d.measured.commit}.png`) });
    }
  } finally {
    for (const w of windows) { if (w.app.errors.length) notes.push(`${w.name}: page errors: ` + [...new Set(w.app.errors)].slice(0, 3).join(" | ")); await within("closing a window", 15_000, w.app.context.close()); }
  }
  return { rows, notes };
}

/** Sessions that left a shell running, and one more that comes and goes. Uses Paseo's mock AI. */
async function backgroundScenario(d, data, browser, names, log) {
  const rows = [], notes = [], projects = data.projects;
  const make = async i => { const title = `Background ${String(i + 1).padStart(2, "0")}`; return { title, agent: await d.sdk.workspaces.ref(projects[i % projects.length].id).agents.create({ config: { provider: "mock/ten-second-stream" }, title }) }; };
  const shell = (s, ms) => s.agent.send(`start a background shell command for ${ms}ms`, { messageId: randomUUID() });
  const sessions = [];
  for (let i = 0; i < BACKGROUND + 1; i++) sessions.push(await make(i));
  const guest = sessions.pop();
  for (const s of sessions) await shell(s, 1_200_000);
  const app = await openApp(browser, d, names);
  try {
    await app.click(/^에이전트 팀/); await app.pause(3000); await app.settle();
    // The cards of what is working: not the sidebar, and not the map, which also shows idle sessions.
    const shown = () => app.page.evaluate(() => { const found = new Set(), walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let n; (n = walk.nextNode());) if (/^Background \d\d$/.test(n.data) && !n.parentElement.closest('[data-testid^="team-node-graph"]')) { const box = n.parentElement.getBoundingClientRect(); if (box.width && box.left > 330) found.add(n.data); } return [...found].sort(); });
    const asked = c => Object.entries(c.sent).filter(([k]) => /background_work\.list/.test(k)).reduce((n, [, v]) => n + v, 0);
    rows.push(row(`${BACKGROUND} sessions with a shell`, "listed as working", "sessions", (await shown()).length));
    const visits = await repeat(5, () => app.cost(async () => { await shell(guest, 1200); await app.pause(3000); }));
    const label = "one more session's shell starts and ends";
    rows.push(row(label, "background lists asked for", "per visit", visits.map(asked)), row(label, "Atrium renders", "per visit", visits.map(c => c.ownTotal)), row(label, "script time", "ms per visit", visits.map(c => c.scriptMs), "time"));
    notes.push(`background: requests sent in one visit ${JSON.stringify(visits.at(-1).sent)}`);
    // While the app is cut off, five shells end and the guest's starts.
    const back = await app.cost(async () => {
      await app.page.evaluate(() => { window.__perf.offline = true; window.__perf.dropSockets(); }); await app.pause(500);
      for (const s of sessions.slice(0, 5)) await shell(s, 1);
      await shell(guest, 1_200_000); await app.pause(1500);
      await app.page.evaluate(() => { window.__perf.offline = false; });
      await app.page.waitForFunction(() => [...window.__perf.sockets].some(s => s.readyState === 1), null, { timeout: 40_000 }); await app.pause(5000);
    });
    const now = await shown(), want = [...sessions.slice(5), guest].map(s => s.title).sort();
    rows.push(row("connection lost and back", "list is right afterwards", "1 = yes", now.join() === want.join() ? 1 : 0), row("connection lost and back", "background lists asked for", "per reconnect", asked(back)));
    if (now.join() !== want.join()) { notes.push(`background: after the reconnect shown ${now.join(", ")}; expected ${want.join(", ")}`); await app.page.screenshot({ path: join(options.out, `background-${d.measured.commit}.png`) }); }
    log("background done");
  } catch (error) { await app.page.screenshot({ path: join(options.out, `failed-background-${d.port}.png`) }).catch(() => {}); throw error; }
  finally { await within("closing a window", 15_000, app.context.close()); }
  return { rows, notes };
}

/** What archived sessions cost an open app: on every reconnect, and when one session changes. */
async function archivedScenario(d, data, browser, names, log) {
  const rows = [], notes = [];
  let made = 0;
  for (const [level, total] of ARCHIVED.entries()) {
    await d.restart(() => addArchived(d, data.sessions[0], total - made));
    made = total;
    const app = await openApp(browser, d, names);
    const drop = () => app.page.evaluate(() => window.__perf.dropSockets());
    try {
      const reconnects = await repeat(4, () => app.cost(async () => { await drop(); await app.pause(3500); }));
      reconnects.shift();
      const spare = data.sessions.at(-1 - level).agent, renamed = data.sessions[1];
      const steps = [["reconnect", reconnects], ["archive one session", [await app.cost(async () => { await d.client.archiveAgent(spare.id); await app.pause(1500); })]],
        ["rename one session", await repeat(3, i => app.cost(async () => { await d.client.updateAgent(renamed.id, { name: `Renamed ${level}-${i}` }); await app.pause(1000); }))]];
      for (const [what, costs] of steps) {
        const label = `${total} archived, ${what}`, each = pick => costs.map(pick);
        rows.push(row(label, "history pages", "per event", each(c => c.history.pages)), row(label, "history received", "KB per event", each(c => c.history.bytes / 1024)), row(label, "all received", "KB per event", each(c => c.received / 1024)),
          row(label, "last history page after", "ms", each(c => c.history.ms), "time"), row(label, "script time", "ms per event", each(c => c.scriptMs), "time"), row(label, "tasks over 50 ms", "per event", each(c => c.longTasks), "time"));
        notes.push(`${label}: frames ${JSON.stringify(costs.at(-1).frames)}`);
      }
      rows.push(row(`${total} archived`, "heap after GC", "MB", (await app.memory()).heap, "heap"));
    } finally { await within("closing a window", 15_000, app.context.close()); }
    log(`archived: ${total} done`);
  }
  return { rows, notes };
}

async function cycleScenario(d, data, browser, names, name) {
  const rows = [], notes = [];
  const app = await openApp(browser, d, names);
  const { page } = app;
  const away = async () => { await app.click("새 워크스페이스"); await page.getByText("새 워크스페이스", { exact: true }).last().waitFor(); };
  const cycle = {
    "open-directory": async () => { await app.click(/^에이전트 팀/); await page.getByTestId("team-node-graph").filter({ visible: true }).first().waitFor({ timeout: 10_000 }); await away(); },
    "open-team": async () => { await app.click("팀 관리"); await page.getByTestId("team-node-graph").filter({ visible: true }).first().waitFor({ timeout: 10_000 }); await away(); },
    "open-panes": async () => { await app.click(/^패널/); await page.getByTestId("atrium-pane-composer").filter({ visible: true }).first().waitFor({ timeout: 10_000 }); await away(); },
    "close-directory": async () => { await app.click(/^에이전트 팀/); await page.getByTestId("team-node-graph").filter({ visible: true }).first().waitFor({ timeout: 10_000 }); await page.mouse.click(1415, 18); await app.pause(250); },
    "close-panes": async () => { await app.click(/^패널/); await page.getByTestId("atrium-pane-composer").filter({ visible: true }).first().waitFor({ timeout: 10_000 }); await page.mouse.click(1415, 18); await app.pause(250); },
    reconnect: async () => { await page.evaluate(() => window.__perf.dropSockets()); await app.pause(100); await page.waitForFunction(() => [...window.__perf.sockets].some(s => s.readyState === 1), null, { timeout: 15_000 }); await app.settle(2500); },
  }[name];
  const each = name === "reconnect" ? 3 : 10;
  try {
    for (let i = 0; i < each; i++) await cycle();
    const memory = [];
    for (let r = 0; r < options.rounds; r++) { for (let i = 0; i < each; i++) await cycle(); await app.settle(1500); memory.push(await app.memory()); }
    const label = `${name} x${each} per round`, heap = memory.map(m => m.heap), g = growth(heap, 0.15);
    rows.push({ ...row(label, "heap after GC", "MB", heap, "heap"), note: g.verdict }, row(label, "heap growth, late rounds", "KB/round", g.slope * 1024, "heap"));
    for (const [key, unit] of [["nodes", "DOM nodes"], ["listeners", "listeners"], ["timers", "timers"], ["sockets", "sockets"]]) {
      const values = memory.map(m => m[key]);
      rows.push({ ...row(label, unit + " left", unit, values), note: growth(values, key === "nodes" ? 5 : .5).verdict });
    }
    notes.push(`${name}: heap by round ${heap.map(v => v.toFixed(2)).join(" ")}; nodes ${memory.map(m => m.nodes).join(" ")}; listeners ${memory.map(m => m.listeners).join(" ")}`);
    const grown = Object.entries(memory.at(-1).live).filter(([n, v]) => v > (memory[0].live[n] ?? 0)).map(([n, v]) => `${n} ${memory[0].live[n] ?? 0}->${v}`);
    if (grown.length) notes.push(`${name}: components still mounted grew: ${grown.slice(0, 8).join(", ")}`);
    if (options.heapSnapshot) {
      const path = join(options.out, `client-${name}-${d.measured.commit}.heapsnapshot`), file = createWriteStream(path);
      app.cdp.on("HeapProfiler.addHeapSnapshotChunk", ({ chunk }) => file.write(chunk));
      await app.cdp.send("HeapProfiler.takeHeapSnapshot"); await new Promise(done => file.end(done));
      notes.push("heap snapshot: " + path);
    }
  } catch (error) { await page.screenshot({ path: join(options.out, `failed-${name}-${d.port}.png`) }).catch(() => {}); notes.push(`${name} FAILED: ${error.message.slice(0, 300)}`); }
  finally { if (app.errors.length) notes.push(`${name}: page errors: ` + [...new Set(app.errors)].slice(0, 3).join(" | ")); await within("closing a window", 15_000, app.context.close()); }
  return { rows, notes };
}

async function measure(target, scale, port) {
  const log = message => console.error(`[${scale} ${target}]`, message);
  const d = await startDaemon({ target, port, webUi: true, toolbox: options.toolbox, mock: wanted("background"), log });
  let browser;
  try {
    const data = await seed(d, scale, log);
    const names = componentNames(join(d.home, "plugin-source"), options.toolbox);
    browser = await launch(options.headed);
    const parts = [];
    if (EVENTS.some(wanted)) parts.push(await eventScenarios(d, scale, data, browser, names, log));
    if (wanted("hidden")) parts.push(await hiddenScenario(d, data, browser, names, log));
    if (wanted("background")) parts.push(await backgroundScenario(d, data, browser, names, log));
    if (wanted("archived")) parts.push(await archivedScenario(d, data, browser, names, log));
    const cycles = CYCLES.filter(wanted);
    if (cycles.some(c => c.endsWith("panes"))) await setPanes(d, data.sessions.filter(s => !data.parents.includes(s)).slice(0, 2));
    // Windows of their own and no events meanwhile, so these can share the time.
    parts.push(...await Promise.all(cycles.map(name => cycleScenario(d, data, browser, names, name))));
    return { scale, commit: d.measured.commit, rows: parts.flatMap(p => p.rows), notes: parts.flatMap(p => p.notes) };
  } finally { if (browser) await within("closing the browser", 15_000, browser.close()); await d.stop(); }
}

await mkdir(options.out, { recursive: true });
const jobs = [];
for (const scale of options.scales) for (const target of options.targets) { const port = options.port + jobs.length; jobs.push(() => measure(target, scale, port)); }
await publish("client", options, await runJobs(jobs));
process.exit(process.exitCode ?? 0); // a socket or timer left open must not keep the run alive
