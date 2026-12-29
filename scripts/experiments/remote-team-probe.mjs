// Probe for docs/atrium-less-hosts-plan.md stage 2. Starts two isolated daemons (A and B, no
// plugins, a recording ACP provider) and never touches an existing daemon. Checks:
//  1. A registered as a host on A's daemon: can A's API reach B (hosts.client)?
//  2. Does an agent created on B through A receive a caller-supplied http MCP server?
//  3. Does B inject its own built-in `paseo` MCP into that agent, with B's daemon default config?
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, realpath, rm, writeFile, mkdir } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { createPaseoClient } from "@getpaseo/client";
import { markDisposable } from "../lib/disposable.mjs";

const paseo = process.env.PASEO_BIN || "/Applications/Paseo.app/Contents/Resources/bin/paseo";
const probe = resolve(dirname(fileURLToPath(import.meta.url)), "probe-agent.cjs");
const freePort = () => new Promise((ok, fail) => { const s = createServer(); s.once("error", fail).listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => ok(p)); }); });
const envFor = root => ({ ...Object.fromEntries(["PATH", "TMPDIR", "LANG", "USER", "LOGNAME", "SHELL"].filter(k => process.env[k]).map(k => [k, process.env[k]])),
  HOME: root, PASEO_HOME: root, ATRIUM_TEAM_TEMP_BASE: root, XDG_CONFIG_HOME: join(root, "xdg"), GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" });
const cli = (d, args) => {
  const r = spawnSync(paseo, [...args, "--host", d.host], { env: envFor(d.home), encoding: "utf8", timeout: 120_000 });
  return { code: r.status, out: (r.stdout ?? "").trim(), err: (r.stderr ?? "").trim().split("\n").slice(-3).join(" | ") };
};
const daemonCmd = (d, verb) => spawnSync(paseo, ["daemon", verb, "--home", d.home], { env: envFor(d.home), stdio: "ignore", timeout: 120_000 });

async function makeDaemon(name, mcp) {
  const home = markDisposable(await realpath(await mkdtemp(join(tmpdir(), `atrium-probe-${name}-`))));
  const port = await freePort();
  const host = `127.0.0.1:${port}`;
  const providers = Object.fromEntries(["claude", "codex", "copilot", "pi", "opencode", "cursor", "muse"].map(p => [p, { enabled: false }]));
  providers.probe = { extends: "acp", label: "probe", command: [process.execPath, probe, join(home, "mcp-log.jsonl")],
    models: [{ id: "echo", label: "Probe", isDefault: true }] };
  const daemon = { listen: host, cors: { allowedOrigins: [`http://${host}`] }, relay: { enabled: false }, ...(mcp ? { mcp } : {}) };
  await writeFile(join(home, "config.json"), JSON.stringify({ version: 1, daemon, pluginsEnabled: false, agents: { providers } }), { mode: 0o600 });
  const repo = join(home, "repo");
  await mkdir(repo);
  return { name, home, port, host, repo };
}

const results = {};
const daemons = [];
try {
  var A = await makeDaemon("a", { injectIntoAgents: true });
  // B keeps Paseo's default MCP setting unless PROBE_B_INJECT=1.
  var B = await makeDaemon("b", process.env.PROBE_B_INJECT === "1" ? { injectIntoAgents: true } : null);
  daemons.push(A, B);
  for (const d of daemons) daemonCmd(d, "start");
  const sdkA = createPaseoClient({ url: `ws://${A.host}/ws`, reconnect: { enabled: false } });
  await sdkA.connect();
  const bId = (await readFile(join(B.home, "server-id"), "utf8")).trim();

  // 1. Register B on A's daemon and open B through A.
  const add = cli(A, ["host", "add", B.host, "--label", "probe-b", "--json"]);
  results.hostAdd = { code: add.code, err: add.code ? add.err : undefined };
  let apiB = null;
  for (let i = 0; i < 20 && !apiB; i++) {
    const dir = await sdkA.hosts.list();
    const entry = (dir.hosts ?? []).find(h => h.serverId === bId);
    results.hostEntry = entry ? { status: entry.status ?? entry.connection?.status, permissions: entry.permissions, version: entry.version } : null;
    if (entry && (entry.status === "online" || entry.status === "connected" || entry.connection?.status === "online")) {
      try { apiB = await sdkA.hosts.client(bId); } catch (e) { results.clientError = String(e?.message ?? e).slice(0, 200); }
    }
    if (!apiB) await delay(1000);
  }
  if (!apiB && !results.clientError) {
    try { apiB = await sdkA.hosts.client(bId); } catch (e) { results.clientError = String(e?.message ?? e).slice(0, 200); }
  }
  results.hostsClient = !!apiB;

  // 2 + 3. Create an agent on B through A, with an http MCP pointing "back to A".
  if (apiB) {
    try {
      const agent = await apiB.agents.create({
        cwd: B.repo, title: "probe", prompt: "hello",
        config: { provider: "probe/echo", mcpServers: { "atrium-team": { type: "http", url: `http://${A.host}/probe-mcp`, headers: { Authorization: "Bearer probe" } } } },
        labels: { "atrium.probe": "1" },
      });
      results.createdOnB = !!agent;
      await delay(3000);
      const log = (await readFile(join(B.home, "mcp-log.jsonl"), "utf8").catch(() => "")).trim().split("\n").filter(Boolean).map(l => JSON.parse(l));
      results.allSessions = log.map(l => ({ method: l.method, servers: l.mcpServers.map(s => s.name + ":" + s.type) }));
      const servers = log.flatMap(l => l.mcpServers);
      results.sessions = log.length;
      results.mcpSeenByAgent = servers.map(s => ({ name: s.name, type: s.type, url: s.url && s.url.replace(`:${A.port}`, ":<A>").replace(`:${B.port}`, ":<B>"), headerNames: s.headerNames }));
      results.callerMcpPassed = servers.some(s => s.name === "atrium-team" && s.type === "http");
      results.builtinPaseoMcpOnB = servers.some(s => s.name === "paseo");
      const listed = await apiB.agents.list({ filter: { includeArchived: false } });
      results.labelsKept = listed.entries.some(e => e.agent.labels?.["atrium.probe"] === "1");
    } catch (e) { results.createError = String(e?.message ?? e).slice(0, 300); }
  }
  await sdkA.close?.();
} catch (e) {
  results.fatal = String(e?.message ?? e).slice(0, 300);
} finally {
  for (const d of daemons) daemonCmd(d, "stop");
  for (const d of daemons) await rm(d.home, { recursive: true, force: true }).catch(() => {});
  console.log(JSON.stringify(results, null, 2));
}
