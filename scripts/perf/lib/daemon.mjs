// Isolated Paseo daemon for scripts/perf: own home under /private/tmp, own port, no real account.
import { spawnSync } from "node:child_process";
import { cp, mkdtemp, mkdir, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { existsSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { createConnection } from "node:net";
import { createPaseoClient } from "@getpaseo/client";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { markDisposable } from "../../lib/disposable.mjs";
import { removeTeamTempLeftovers } from "../../lib/team-temp-leftovers.mjs";

export const PLUGIN = "atrium-perf";
export const TOOLBOX = "atrium-toolbox";
export const FIXTURE = "atrium-perf-fixture";
const here = dirname(fileURLToPath(import.meta.url));
export const repoRoot = resolve(here, "../../..");
const paseo = process.env.PASEO_BIN || "/Applications/Paseo.app/Contents/Resources/bin/paseo";

export async function waitFor(label, observe, predicate = Boolean, timeout = 90_000, every = 200) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    last = await observe();
    if (predicate(last)) return last;
    await delay(every);
  }
  throw new Error("Timed out: " + label);
}
/** A step of cleaning up that does not end is named and left, so the next steps still run. */
export async function within(label, ms, task) {
  let timer;
  const late = new Promise(done => { timer = setTimeout(() => { console.error(`${label} did not end in ${ms / 1000} s; going on`); done(); }, ms); });
  try { return await Promise.race([task, late]); } finally { clearTimeout(timer); }
}
function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: "utf8", timeout: 180_000, maxBuffer: 256 * 1024 * 1024, ...options });
  if (result.status !== 0) throw new Error(`${command} ${args.slice(0, 3).join(" ")} failed: ${String(result.stderr || result.stdout || result.error).slice(0, 500)}`);
  return result.stdout;
}
const portBusy = port => new Promise(done => {
  const socket = createConnection({ port, host: "127.0.0.1" });
  socket.once("connect", () => { socket.destroy(); done(true); }).once("error", () => done(false));
});

/** What is measured: a commit/branch of this repository, or a folder including uncommitted work. */
export async function checkoutTarget(target, destination) {
  await mkdir(destination, { recursive: true });
  const folder = existsSync(target) && statSync(target).isDirectory() ? resolve(target) : null;
  if (folder) {
    const files = run("git", ["-C", folder, "ls-files", "-co", "--exclude-standard", "-z"]).split("\0").filter(Boolean);
    for (const file of files) {
      if (/^(node_modules|scripts|tests|docs)(\/|$)/.test(file) || !existsSync(join(folder, file))) continue;
      await cp(join(folder, file), join(destination, file), { recursive: true });
    }
    const dirty = run("git", ["-C", folder, "status", "--porcelain", "-uno"]).trim() ? "+dirty" : "";
    return { commit: run("git", ["-C", folder, "rev-parse", "--short", "HEAD"]).trim() + dirty, target };
  }
  const commit = run("git", ["-C", repoRoot, "rev-parse", "--short", target + "^{commit}"]).trim();
  const tar = join(destination, "..", "target.tar");
  run("git", ["-C", repoRoot, "archive", "--format=tar", "-o", tar, commit]);
  run("tar", ["-xf", tar, "-C", destination]);
  return { commit, target };
}

/**
 * The build drops the name in memo(function Row() {}), and such a component could not be counted.
 * The disposable copy names them after the constant that holds them.
 */
async function nameMemos(folder) {
  for (const entry of await readdir(folder, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".tsx")) continue;
    const path = join(entry.parentPath, entry.name), text = await readFile(path, "utf8");
    const names = [...text.matchAll(/^(?:export )?const ([A-Z]\w*)(?:: [^=\n]+)? = (?:React\.)?memo\b/gm)].map(m => m[1]);
    if (names.length) await writeFile(path, text + "\n" + names.map(n => `(${n} as unknown as { displayName: string }).displayName = "${n}";`).join("\n") + "\n");
  }
}

async function addProbe(source) {
  await nameMemos(join(source, "client"));
  await nameMemos(join(source, "plugins/atrium-toolbox/client"));
  const manifestPath = join(source, "paseo-plugin.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  await writeFile(manifestPath, JSON.stringify({ ...manifest, id: PLUGIN, translations: undefined, build: undefined }));
  const entryPath = join(source, "index.server.ts");
  const entry = await readFile(entryPath, "utf8");
  const changed = entry.replace(/export default function (\w+)/, "function $1");
  const name = /export default function (\w+)/.exec(entry)?.[1];
  if (!name) throw new Error("index.server.ts has no default function to measure");
  await writeFile(entryPath, `import { withPerfProbe } from "./server/perf-probe";\n${changed}\nexport default withPerfProbe(${name});\n`);
  await cp(join(here, "../inject/perf-probe.ts"), join(source, "server/perf-probe.ts"));
}

/**
 * Stops the daemon and removes its home. A version from before ATRIUM_TEAM_TEMP_BASE keeps its teams'
 * folders in ~/.atrium/t, where only the home tells them from everyone else's: those go first, and if
 * the daemon does not stop or they cannot be removed, the home stays and is named.
 */
export async function endHome(home, { stop, keep = false, leftovers = removeTeamTempLeftovers }) {
  try {
    stop();
    if (keep) return;
    await leftovers(home);
  } catch (error) {
    console.error(`Cleanup incomplete; the measured daemon's home stays: ${home}`);
    throw error;
  }
  await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

/** A busy Mac can drop the connection while the plugin builds; that one start is tried again. */
export async function startDaemon(input) {
  try { return await startOnce(input); }
  catch (error) {
    if (error?.code !== "DAEMON_CONNECTION_LOST" && !/connection|closed/i.test(String(error?.message))) throw error;
    input.log?.("connection lost while starting; trying once more");
    return startOnce(input);
  }
}
/** Stopped half-way (Ctrl-C, a time limit): no daemon and no temporary home stays behind. */
const running = new Set();
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.once(signal, () => {
  // hold.mjs stops its own daemon on these signals.
  if (process.listenerCount(signal)) return;
  void Promise.allSettled([...running].map(d => d.stop())).then(() => process.exit(130));
});
async function startOnce({ target, port, webUi = false, probe = true, toolbox = false, atrium = true, mock = false, log = () => {} }) {
  if (!Number.isInteger(port) || port < 1024 || port === 6767) throw new Error("Use a free port other than 6767");
  if (await portBusy(port)) throw new Error(`Port ${port} is in use; pass another --port`);
  const home = markDisposable(await realpath(await mkdtemp("/private/tmp/atrium-perf-home-")));
  const host = `127.0.0.1:${port}`;
  const env = { ...Object.fromEntries(["PATH", "TMPDIR", "LANG", "USER", "LOGNAME", "SHELL"].filter(k => process.env[k]).map(k => [k, process.env[k]])),
    // Team folders go with the home, also when this process is killed.
    HOME: home, PASEO_HOME: home, ATRIUM_TEAM_TEMP_BASE: home, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0" };
  // Toolbox looks for the real AI CLIs; with only the system folders it finds none and starts none.
  if (toolbox) Object.assign(env, { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", SHELL: "/bin/sh" });
  // Paseo's own synthetic AI (development only): it can leave background shells, the fixture cannot.
  // The app's launcher always says production, so that daemon is started past it.
  const launchDaemon = () => {
    if (!mock) return d.cli(["daemon", "start"], true);
    const resources = resolve(dirname(paseo), "..");
    return run(join(resources, "../Frameworks/Paseo Helper (Plugin).app/Contents/MacOS/Paseo Helper (Plugin)"), ["--disable-warning=DEP0040", join(resources, "app.asar.unpacked/dist/daemon/node-entrypoint-runner.js"), "node-script",
      join(resources, "app.asar/node_modules/@getpaseo/cli/dist/index.js"), "daemon", "start", "--home", home], { env: { ...env, ELECTRON_RUN_AS_NODE: "1", PASEO_NODE_ENV: "development", PASEO_CLI: paseo }, stdio: ["ignore", "pipe", "pipe"] });
  };
  const d = { home, port, host, env, toolbox };
  d.cli = (args, daemon = false) => run(paseo, [...args, ...(daemon ? ["--home", home] : ["--host", host])], { env, stdio: ["ignore", "pipe", "pipe"] });
  d.git = (cwd, ...args) => run("git", ["-C", cwd, "-c", "user.name=Fixture", "-c", "user.email=fixture@invalid", "-c", "commit.gpgsign=false", ...args], { env });
  d.connect = async () => {
    const url = `ws://${host}/ws`;
    d.sdk = createPaseoClient({ url, reconnect: { enabled: false } });
    d.client = new DaemonClient({ url, clientId: randomUUID(), clientType: "cli", reconnect: { enabled: false } });
    await Promise.all([d.sdk.connect(), d.client.connect()]);
    d.hostId = (await readFile(join(home, "server-id"), "utf8")).trim();
  };
  d.disconnect = () => Promise.allSettled([d.sdk?.close(), d.client?.close()]);
  d.newClient = async () => {
    const client = new DaemonClient({ url: `ws://${host}/ws`, clientId: randomUUID(), clientType: "cli", reconnect: { enabled: false } });
    await client.connect();
    return client;
  };
  d.rpc = (method, input = {}) => d.client.invokePluginRpc(PLUGIN, method, input);
  d.team = (method, input = {}) => d.rpc(method, { hostId: d.hostId, ...input });
  d.fixture = input => d.client.invokePluginRpc(FIXTURE, "perf.emit", input);
  const plugins = () => [FIXTURE, ...(atrium ? [PLUGIN] : []), ...(toolbox ? [TOOLBOX] : [])];
  /** Stops the daemon, lets `change` edit its files, and starts it again on the same home. */
  d.restart = async change => {
    await d.disconnect();
    d.cli(["daemon", "stop"], true); d.started = false;
    await change?.();
    launchDaemon(); d.started = true;
    await d.connect();
    await waitFor("plugins after restart", () => d.client.listPlugins(), list => plugins().every(id => list.find(p => p.id === id)?.status === "running"), 120_000);
  };
  d.stop = async ({ keep = false } = {}) => {
    if (!running.delete(d)) return;
    await within("disconnecting", 5_000, d.disconnect());
    await endHome(home, { keep, stop: () => d.cli(["daemon", "stop"], true) });
  };
  running.add(d);
  try {
    await writeFile(join(home, "config.json"), JSON.stringify({
      version: 1, daemon: { listen: host, cors: { allowedOrigins: [`http://${host}`] }, mcp: { injectIntoAgents: true }, relay: { enabled: false } },
      pluginsEnabled: true, features: { webUi: { enabled: webUi } },
      agents: { providers: Object.fromEntries(["claude", "codex", "copilot", "pi", "opencode", "cursor", "muse"].map(p => [p, { enabled: false }])) },
    }), { mode: 0o600 });
    const source = join(home, "plugin-source");
    d.measured = await checkoutTarget(target, source);
    log(`target ${d.measured.commit}`);
    if (probe) await addProbe(source);
    await cp(join(here, "../fixture-plugin"), join(home, "fixture-plugin"), { recursive: true });
    launchDaemon();
    d.started = true;
    await d.connect();
    for (const [id, path] of [[FIXTURE, join(home, "fixture-plugin")], ...(atrium ? [[PLUGIN, source]] : []), ...(toolbox ? [[TOOLBOX, join(source, "plugins/atrium-toolbox")]] : [])]) {
      d.cli(["plugin", "install", path]);
      await waitFor(id + " running", async () => {
        const plugin = (await d.client.listPlugins()).find(p => p.id === id);
        if (plugin?.status === "failed") throw new Error(id + " failed: " + JSON.stringify(plugin).slice(0, 600));
        return plugin;
      }, p => p?.status === "running", 120_000);
      log(`${id} running`);
    }
    return d;
  } catch (error) {
    if (d.started) await d.stop({ keep: !!process.env.PERF_KEEP }).catch(() => {});
    else { running.delete(d); await rm(home, { recursive: true, force: true }); }
    throw error;
  }
}
