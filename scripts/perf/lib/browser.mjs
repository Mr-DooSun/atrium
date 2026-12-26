import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const here = dirname(fileURLToPath(import.meta.url));

/** playwright-core lives outside the repository; fetched once when ATRIUM_PLAYWRIGHT_DIR is not set. */
export async function launch(headed) {
  const dir = process.env.ATRIUM_PLAYWRIGHT_DIR || "/private/tmp/atrium-perf-playwright";
  if (!existsSync(join(dir, "node_modules/playwright-core"))) {
    if (process.env.ATRIUM_PLAYWRIGHT_DIR) throw new Error("ATRIUM_PLAYWRIGHT_DIR has no playwright-core");
    mkdirSync(dir, { recursive: true });
    const done = spawnSync("npm", ["install", "--prefix", dir, "--no-audit", "--no-fund", "playwright-core@1.60.0"], { encoding: "utf8" });
    if (done.status !== 0) throw new Error("Could not install playwright-core: " + done.stderr.slice(0, 300));
  }
  const { chromium } = createRequire(join(dir, "package.json"))("playwright-core");
  return chromium.launch({ executablePath: process.env.ATRIUM_CHROME_BIN || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: !headed, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false, // daemon.mjs stops the daemon and exits, and the browser goes with it
    args: ["--enable-precise-memory-info", "--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows"] });
}

/** Names of the plugin's own components, read from the measured source. */
export function componentNames(source, toolbox = false) {
  const names = new Set();
  const walk = dir => { for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) walk(join(dir, entry.name));
    else if (entry.name.endsWith(".tsx")) for (const m of readFileSync(join(dir, entry.name), "utf8").matchAll(/(?:function|const)\s+([A-Z]\w*[a-z]\w*)\b\s*(?:=\s*(?:memo|forwardRef|\()|[(<])/g)) names.add(m[1]);
  } };
  walk(join(source, "client"));
  if (toolbox) walk(join(source, "plugins/atrium-toolbox/client"));
  return names;
}

/** One app window of its own (storage, renderer process), with counters on and the plugin allowed. */
export async function openApp(browser, d, names, { allow = true } = {}) {
  const answer = allow ? "허용" : "허용 안 함"; // not allowed: the app runs without a line of the plugin's code
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, colorScheme: "dark", locale: "ko-KR" });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(readFileSync(join(here, "../inject/page.js"), "utf8"));
  const cdp = await context.newCDPSession(page);
  await cdp.send("Performance.enable");
  await page.goto(`http://${d.host}/`);
  await page.getByRole("button", { name: answer, exact: true }).click({ timeout: 30_000 });
  // Toolbox asks for its own permission in a second dialog.
  if (d.toolbox) await page.getByTestId("plugin-execution-approval-plugin").filter({ hasText: "atrium-toolbox" }).waitFor({ timeout: 15_000 }).then(() => page.getByRole("button", { name: answer, exact: true }).click({ timeout: 10_000 }));
  const app = { page, cdp, errors, context };
  app.click = (name, options = {}) => page.getByRole("button", { name, exact: typeof name === "string" }).first().click({ timeout: 10_000, ...options });
  app.pause = ms => page.waitForTimeout(ms);
  /** Until no commit for 300 ms (at most `limit`: an animation may keep committing). */
  app.settle = async (limit = 4000) => { let last = -1; for (const end = Date.now() + limit; Date.now() < end;) { const n = await page.evaluate(() => window.__perf.commits); if (n === last) return; last = n; await app.pause(300); } };
  const cpu = async () => Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map(m => [m.name, m.value]));
  /** Runs `action` and returns what it cost. Only the plugin's own components are listed by name. */
  app.cost = async (action, { frames = false, settle = true } = {}) => {
    await page.evaluate(() => window.__perf.reset());
    const before = await cpu();
    if (frames) await page.evaluate(() => window.__perf.startFrames());
    await action();
    const ticks = frames ? await page.evaluate(() => window.__perf.stopFrames()) : [];
    if (settle) await app.settle();
    const after = await cpu(), read = await page.evaluate(() => window.__perf.read());
    const own = Object.fromEntries(Object.entries(read.renders).filter(([n]) => names.has(n)));
    return { own, ownTotal: Object.values(own).reduce((a, b) => a + b, 0), all: Object.values(read.renders).reduce((a, b) => a + b, 0), mounts: read.mounts, commits: read.commits, longTasks: read.longTasks.length, frames: read.frames, sent: read.sent, received: read.received, history: read.history, ticks,
      scriptMs: (after.ScriptDuration - before.ScriptDuration) * 1000, taskMs: (after.TaskDuration - before.TaskDuration) * 1000 };
  };
  app.memory = async () => {
    for (let i = 0; i < 3; i++) await cdp.send("HeapProfiler.collectGarbage");
    const m = await cpu(), read = await page.evaluate(() => ({ ...window.__perf.read(), live: window.__perf.live() }));
    return { heap: m.JSHeapUsedSize / 1024 / 1024, nodes: m.Nodes, listeners: m.JSEventListeners, timers: read.timers + read.intervals, sockets: read.sockets,
      live: Object.fromEntries(Object.entries(read.live).filter(([n]) => names.has(n))) };
  };
  if (!allow) { await app.settle(8000); return app; }
  await page.getByRole("button", { name: "에이전트 팀", exact: true }).first().waitFor({ timeout: 20_000 }).catch(() => page.getByRole("button", { name: /^에이전트 팀/ }).first().waitFor({ timeout: 10_000 }));
  await app.settle(8000);
  return app;
}
