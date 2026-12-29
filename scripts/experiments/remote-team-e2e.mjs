// End-to-end check for docs/atrium-less-hosts-plan.md stage 2. Starts two isolated daemons: A runs
// this checkout's Atrium server (client folder taken from HEAD so an unfinished edit cannot break
// the bundle), B has no plugins. B is registered on A (`paseo host add`), then a team for B is
// planned, approved and reported entirely through A's plugin RPCs, with B's deterministic agent
// calling team tools in its replies. Never touches an existing daemon.
// Usage: node scripts/experiments/remote-team-e2e.mjs
import { execFileSync, spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { createPaseoClient } from "@getpaseo/client";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { markDisposable } from "../lib/disposable.mjs";

const paseo = process.env.PASEO_BIN || "/Applications/Paseo.app/Contents/Resources/bin/paseo";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const agentScript = join(root, "tests/fixtures/remote-team-agent.cjs");
const pluginId = "atrium-remote-test";
const freePort = () => new Promise((ok, fail) => { const s = createServer(); s.once("error", fail).listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => ok(p)); }); });
const envFor = home => ({ ...Object.fromEntries(["PATH", "TMPDIR", "LANG", "USER", "LOGNAME", "SHELL"].filter(k => process.env[k]).map(k => [k, process.env[k]])),
  HOME: home, PASEO_HOME: home, ATRIUM_TEAM_TEMP_BASE: home, XDG_CONFIG_HOME: join(home, "xdg"), GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" });
const cli = (d, args) => spawnSync(paseo, [...args, "--host", d.host], { env: envFor(d.home), encoding: "utf8", timeout: 180_000 });
const daemon = (d, verb) => spawnSync(paseo, ["daemon", verb, "--home", d.home], { env: envFor(d.home), stdio: "ignore", timeout: 120_000 });
const fail = message => { throw new Error(message); };
async function waitFor(label, observe, ok, timeout = 120_000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    last = await observe();
    if (ok(last)) return last;
    await delay(750);
  }
  fail(label + " (last: " + JSON.stringify(last)?.slice(0, 400) + ")");
}

async function makeDaemon(name, plugins) {
  const home = markDisposable(await realpath(await mkdtemp(join(tmpdir(), `atrium-remote-${name}-`))));
  const host = `127.0.0.1:${await freePort()}`;
  const providers = Object.fromEntries(["claude", "codex", "copilot", "pi", "opencode", "cursor", "muse"].map(p => [p, { enabled: false }]));
  providers["remote-echo"] = { extends: "acp", label: "remote-echo", command: [process.execPath, agentScript, join(home, "prompts.jsonl")],
    models: [{ id: "echo", label: "Echo", isDefault: true }] };
  await writeFile(join(home, "config.json"), JSON.stringify({ version: 1,
    daemon: { listen: host, cors: { allowedOrigins: [`http://${host}`] }, relay: { enabled: false }, mcp: { injectIntoAgents: false } },
    pluginsEnabled: !!plugins, ...(plugins ? { plugins } : {}), agents: { providers } }), { mode: 0o600 });
  return { name, home, host };
}

const daemons = [];
const clients = [];
let source;
let ok = false;
try {
  // A copy of this checkout: server and shared as they are now, client as committed.
  source = markDisposable(await realpath(await mkdtemp(join(tmpdir(), "atrium-remote-src-"))));
  for (const entry of ["server", "shared", "index.server.ts", "index.client.tsx", "paseo-plugin.json", "package.json", "tsconfig.json", "assets"])
    await cp(join(root, entry), join(source, entry), { recursive: true }).catch(() => {});
  await rm(join(source, "client"), { recursive: true, force: true });
  execFileSync("sh", ["-c", `git -C "${root}" archive HEAD client index.client.tsx | tar -x -C "${source}"`]);
  await symlink(join(root, "node_modules"), join(source, "node_modules"));
  const manifest = JSON.parse(await readFile(join(source, "paseo-plugin.json"), "utf8"));
  await writeFile(join(source, "paseo-plugin.json"), JSON.stringify({ ...manifest, id: pluginId }, null, 2));

  const A = await makeDaemon("a", { [pluginId]: { source: "directory", path: source } });
  const B = await makeDaemon("b", null);
  daemons.push(A, B);
  for (const d of daemons) daemon(d, "start");
  const bId = (await readFile(join(B.home, "server-id"), "utf8")).trim();
  const aClient = new DaemonClient({ url: `ws://${A.host}/ws`, clientId: randomUUID(), clientType: "cli", reconnect: { enabled: false } });
  const bSdk = createPaseoClient({ url: `ws://${B.host}/ws`, reconnect: { enabled: false } });
  clients.push(aClient, bSdk);
  await Promise.all([aClient.connect(), bSdk.connect()]);
  await waitFor("Atrium running on A", async () => (await aClient.listPlugins()).find(p => p.id === pluginId)?.status, s => s === "running" || s === "failed", 180_000)
    .then(status => status === "running" || fail("Atrium failed to load on A"));
  console.log("PASS: Atrium running on A; B has no plugins");

  const rpc = (method, input) => aClient.invokePluginRpc(pluginId, method, { hostId: bId, ...input });
  const before = await rpc("team.list", {});
  if (before.status !== "error" || before.code !== "host-mismatch") fail("Unregistered B was not refused: " + JSON.stringify(before));
  console.log("PASS: before registration, a team for B is refused (host-mismatch)");

  const add = cli(A, ["host", "add", B.host, "--label", "remote-b", "--json"]);
  if (add.status !== 0) fail("host add failed");
  await waitFor("B online on A", async () => (await aClient.listHosts()).hosts?.find(h => h.serverId === bId)?.status, s => s === "online");
  const listed = await waitFor("team list for B", () => rpc("team.list", {}), r => r.status === "ready");
  if (listed.collection.hostId !== bId) fail("Collection names the wrong host");
  console.log("PASS: after `paseo host add`, A lists teams for B");

  const repo = join(B.home, "repo");
  await mkdir(repo);
  execFileSync("git", ["-C", repo, "init", "-q", "-b", "main"], { env: envFor(B.home) });
  await writeFile(join(repo, "a.txt"), "x\n");
  execFileSync("git", ["-C", repo, "add", "."], { env: envFor(B.home) });
  execFileSync("git", ["-C", repo, "-c", "user.name=F", "-c", "user.email=f@invalid", "commit", "-qm", "init"], { env: envFor(B.home) });
  const workspace = await (await bSdk.workspaces.create({ source: { kind: "directory", path: repo } })).refresh();
  const ai = { providerId: "remote-echo", modelId: "echo", thinkingOptionId: null, modeId: null };
  const id = "remote-team-1";
  const created = await rpc("team.create", { id, projectId: workspace.projectId, plannerQuestions: "off", composition: {
    name: "Remote", goal: "Remote fixture goal", plannerAi: ai, leaderAi: ai, leaderInstructions: "", roles: [],
    limits: { concurrentMembers: 1, totalMembers: 1, delegationDepth: 1 } } });
  if (created.status !== "saved") fail("create: " + JSON.stringify(created));
  const stored = (await import("node:fs")).readdirSync(join(A.home, "atrium", "team")).filter(name => name.endsWith(".json"));
  if (!stored.length) fail("No team store on A");
  console.log("PASS: B's team record is stored on A");

  const started = await rpc("team.planner.start", { id, expectedRevision: created.team.revision });
  if (started.status !== "saved") fail("planner start: " + JSON.stringify(started));
  const proposed = await waitFor("planner proposal through reply calls", async () => (await rpc("team.refresh", { id })).team,
    team => team?.composition?.leaderInstructions === "Coordinate the fixture work." && team.planner?.status === "idle");
  const plannerAgent = (await bSdk.agents.ref(proposed.planner.agentId).refresh())?.agent;
  if (!plannerAgent || plannerAgent.workspaceId !== proposed.workspaceId) fail("Planner is not on B");
  const teamWorkspace = await bSdk.workspaces.ref(proposed.workspaceId).refresh();
  if (teamWorkspace?.workspaceKind === "worktree") fail("A remote team made a worktree");
  console.log("PASS: planner ran on B, its team_roster + team_propose calls in its reply saved the draft; team works in the project folder");

  const approved = await rpc("team.approve", { id, expectedRevision: proposed.revision });
  if (approved.status !== "saved") fail("approve: " + JSON.stringify(approved));
  const reported = await waitFor("lead completion report", async () => (await rpc("team.refresh", { id })).team,
    team => team?.status === "completion-pending");
  if (!(await bSdk.agents.ref(reported.leader.agentId).refresh())?.agent) fail("Lead is not on B");
  console.log("PASS: lead ran on B and its team_report_completion call moved the team to completion-pending");

  const prompts = (await readFile(join(B.home, "prompts.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line));
  if (!prompts.some(p => p.head.startsWith("[Atrium team tool results]"))) fail("No results message reached B");
  console.log("PASS: call results came back as messages: " + prompts.map(p => p.head.slice(0, 30)).join(" | "));
  ok = true;
} catch (error) {
  console.error("FAIL:", error instanceof Error ? error.message : String(error));
} finally {
  await Promise.allSettled(clients.map(c => c.close()));
  for (const d of daemons) daemon(d, "stop");
  if (process.env.KEEP !== "1") {
    for (const d of daemons) await rm(d.home, { recursive: true, force: true }).catch(() => {});
    if (source) await rm(source, { recursive: true, force: true }).catch(() => {});
  }
  else console.log("Kept:", daemons.map(d => d.home).join(" "));
  process.exit(ok ? 0 : 1);
}
