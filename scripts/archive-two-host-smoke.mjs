// Run manually against a committed local Atrium ref; never pointed at an existing daemon.
// Two isolated daemons, A with B added as a host, both running the given ref. Covers archive
// across hosts: the workspace sweep after a session archive, worktrees (merged go, unmerged
// stay), a team closure, a session the team record ended but Paseo has open again, the archive
// audit and its repair, restoring an archived workspace, and per-host isolation of the audit.
// Usage: node scripts/archive-two-host-smoke.mjs <git-ref> [--hold-ui]
// --hold-ui keeps both daemons (synthetic data only) for up to 15 minutes after the checks and
// prints host A's built-in web UI address, for checking Check archive state in a browser.
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { createPaseoClient } from "@getpaseo/client";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { pluginSource } from "./lib/plugin-source.mjs";
import { requireTeamTempBase, teamFolderInside } from "./lib/team-temp-base.mjs";
import { markDisposable } from "./lib/disposable.mjs";
import { removeTeamTempLeftovers } from "./lib/team-temp-leftovers.mjs";

const ref = process.argv[2];
const holdUi = process.argv[3] === "--hold-ui";
if (process.argv.length > (holdUi ? 4 : 3) || !ref || !/^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/.test(ref)) {
  console.error("Usage: node scripts/archive-two-host-smoke.mjs <local-git-ref> [--hold-ui]");
  process.exit(2);
}
const paseo = process.env.PASEO_BIN || "/Applications/Paseo.app/Contents/Resources/bin/paseo";
const pluginId = "atrium-archive-test";
const sourceRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const fixture = join(sourceRoot, "tests/fixtures/team-echo-agent.cjs");
try { requireTeamTempBase(sourceRoot, ref); }
catch (error) { console.error(error.message); process.exit(2); }
class SmokeFailure extends Error {}
const requireFact = (value, description) => { if (!value) throw new SmokeFailure(description); };
let step = "temporary environment";
let success = false;
let cleanupFailed = false;
const daemons = [];

function isolatedEnv(root) {
  const env = Object.fromEntries(["PATH", "TMPDIR", "LANG", "LC_ALL", "USER", "LOGNAME", "SHELL"]
    .filter(key => process.env[key] != null).map(key => [key, process.env[key]]));
  return { ...env, HOME: root, PASEO_HOME: root, ATRIUM_TEAM_TEMP_BASE: root, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_COUNT: "0", XDG_CONFIG_HOME: join(root, "xdg-config") };
}
function run(binary, args, label, env) {
  // Commands and their logs can contain sensitive data; only report the fixed step name.
  const result = spawnSync(binary, args, { env, stdio: "ignore", timeout: 180_000 });
  if (result.status !== 0) throw new SmokeFailure(label);
}
async function freePort() {
  const server = createServer();
  await new Promise((accept, reject) => server.once("error", reject).listen(0, "127.0.0.1", accept));
  const value = server.address().port;
  await new Promise((accept, reject) => server.close(error => error ? reject(error) : accept()));
  return value === 6767 ? freePort() : value;
}
async function waitFor(label, observe, predicate, timeout = 90_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const result = await observe();
    if (predicate(result)) return result;
    await delay(500);
  }
  throw new SmokeFailure(label);
}
const exists = path => stat(path).then(() => true, error => error.code === "ENOENT" ? false : Promise.reject(error));
const git = (d, args, label) => run("git", ["-C", d.repo, ...args], label, d.env);

async function makeDaemon(name) {
  const home = markDisposable(await realpath(await mkdtemp(join(tmpdir(), `atrium-archive-${name}-`))));
  const port = await freePort();
  const d = { name, home, port, host: `127.0.0.1:${port}`, env: isolatedEnv(home), repo: join(home, "fixture-repo"), started: false };
  const providers = Object.fromEntries(["claude", "codex", "copilot", "pi", "opencode", "cursor", "muse"]
    .map(provider => [provider, { enabled: false }]));
  for (const profile of ["fixture-a", "fixture-b"]) {
    providers[profile] = { extends: "acp", label: profile, command: [process.execPath, fixture, String(port)],
      models: [{ id: "echo", label: "Fixture echo", isDefault: true }] };
  }
  await writeFile(join(home, "config.json"), JSON.stringify({
    version: 1, daemon: { listen: d.host, cors: { allowedOrigins: [`http://${d.host}`] },
      mcp: { injectIntoAgents: true }, relay: { enabled: false } },
    pluginsEnabled: true, features: { webUi: { enabled: holdUi } }, agents: { providers },
  }), { mode: 0o600 });
  await mkdir(d.repo);
  git(d, ["init", "-q", "-b", "main"], "git init");
  git(d, ["config", "user.name", "Fixture"], "git config");
  git(d, ["config", "user.email", "fixture@invalid"], "git config");
  git(d, ["config", "commit.gpgsign", "false"], "git config");
  await writeFile(join(d.repo, "sample.txt"), "Fixture source\n");
  git(d, ["add", "sample.txt"], "git add");
  git(d, ["commit", "-qm", "Fixture source"], "git commit");
  daemons.push(d);
  return d;
}
/** Not spawnSync: that stops this process too, and the open connections to both daemons drop meanwhile. */
async function cli(d, args, label, daemonCommand = false) {
  if (!d.home || d.port === 6767 || !d.host.startsWith("127.0.0.1:")) throw new Error("Invalid isolated target");
  const child = spawn(paseo, [...args, ...(daemonCommand ? ["--home", d.home] : ["--host", d.host])], { env: d.env, stdio: "ignore", timeout: 180_000 });
  const code = await new Promise((accept, reject) => child.once("error", reject).once("exit", accept));
  if (code !== 0) throw new SmokeFailure(label);
}
async function connect(d) {
  const url = `ws://${d.host}/ws`;
  d.sdk = createPaseoClient({ url, reconnect: { enabled: false } });
  d.client = new DaemonClient({ url, clientId: randomUUID(), clientType: "cli", reconnect: { enabled: false } });
  await Promise.all([d.sdk.connect(), d.client.connect()]);
  const expected = (await readFile(join(d.home, "server-id"), "utf8")).trim();
  requireFact(expected && (await d.client.listHosts()).self.serverId === expected, `${d.name}: daemon identity mismatch`);
  d.hostId = expected;
}
async function rpc(d, method, input, status) {
  const result = await d.client.invokePluginRpc(pluginId, method, { hostId: d.hostId, ...input });
  requireFact(result?.status === status, `${d.name} ${method}` + (result?.status === "error" && /^[a-z-]+$/.test(result.code ?? "") ? ": " + result.code : ""));
  return result;
}
async function agentArchived(d, id) { return !!(await d.sdk.agents.ref(id).refresh())?.agent?.archivedAt; }
async function workspaceGone(d, id) {
  const current = await d.sdk.workspaces.ref(id).refresh().catch(() => null);
  return !current || !!current.archivedAt;
}
async function newAgent(d, workspaceId, title) {
  const agent = await d.sdk.workspaces.ref(workspaceId).agents.create({ config: { provider: "fixture-a/echo" }, title });
  await agent.send("fixture hello", { messageId: randomUUID() });
  await waitFor(`${title} idle`, async () => (await agent.refresh())?.agent, a => !!a?.lastUserMessageAt && a.status === "idle");
  return agent;
}
async function worktree(d, project, branch) {
  const handle = await d.sdk.workspaces.create({ source: { kind: "worktree", action: "branch-off", projectId: project.projectId,
    cwd: project.workspaceDirectory, refName: "main", baseBranch: "main", branchName: branch, worktreeSlug: branch } });
  const created = await waitFor(`${branch} worktree`, () => handle.refresh(), w => !!w?.workspaceDirectory);
  requireFact(created.workspaceKind === "worktree" && await exists(created.workspaceDirectory), `${branch} worktree missing`);
  return created;
}
async function commitIn(d, folder, file, label) {
  await writeFile(join(folder, file), `${label}\n`);
  run("git", ["-C", folder, "add", file], label, d.env);
  run("git", ["-C", folder, "-c", "user.name=Fixture", "-c", "user.email=fixture@invalid", "-c", "commit.gpgsign=false",
    "commit", "-qm", label], label, d.env);
}
const ai = providerId => ({ providerId, modelId: "echo", thinkingOptionId: null, modeId: null });
const idle = session => session?.status === "idle" && session.agentId && !session.pendingMessage;
async function refreshed(d, id) { return (await rpc(d, "team.refresh", { id }, "saved")).team; }
async function closedTeam(d, workspace) {
  const id = "fixture-archive-team";
  const draft = (await rpc(d, "team.create", { id, projectId: workspace.projectId, composition: {
    name: "Archive fixture team", goal: "Review fixture source", plannerAi: ai("fixture-a"), leaderAi: ai("fixture-a"),
    leaderInstructions: "", roles: [], limits: { concurrentMembers: 1, totalMembers: 1, delegationDepth: 1 } } }, "saved")).team;
  await rpc(d, "team.planner.start", { id, expectedRevision: draft.revision }, "saved");
  const planned = await waitFor("Planner idle", () => refreshed(d, id), r => idle(r.planner));
  await rpc(d, "team.message.send", { id, sessionId: planned.planner.id, message: "fixture propose", messageId: randomUUID() }, "saved");
  const proposed = await waitFor("Planner proposal", () => refreshed(d, id), r => idle(r.planner) && r.composition.roles.length === 1);
  await rpc(d, "team.approve", { id, expectedRevision: proposed.revision }, "saved");
  const active = await waitFor("Leader idle", () => refreshed(d, id), r => r.status === "active" && idle(r.leader));
  requireFact(await teamFolderInside(d.home), `${d.name}: team temporary folder is not in the isolated home`);
  await rpc(d, "team.message.send", { id, sessionId: active.leader.id, message: "fixture complete", messageId: randomUUID() }, "saved");
  const pending = await waitFor("Completion", () => refreshed(d, id), r => r.status === "completion-pending" && idle(r.leader));
  await rpc(d, "team.command", { id, expectedRevision: pending.revision, command: "close" }, "saved");
  return waitFor("Team closed", async () => (await rpc(d, "team.list", {}, "ready")).collection.teams.find(t => t.id === id),
    t => t?.status === "closed");
}
async function archiveAllFixtures(d) {
  if (!d.sdk) return;
  const page = await d.sdk.agents.list({ filter: { includeArchived: false, includeBackground: true, includeInternal: true },
    includeBackground: true, page: { limit: 200 } });
  for (const { agent } of page.entries) {
    if (!["fixture-a", "fixture-b"].includes(agent.provider)) continue;
    const handle = d.sdk.agents.ref(agent.id);
    await handle.refresh();
    if (!handle.archivedAt) await handle.archive().catch(() => {});
  }
}

try {
  const a = await makeDaemon("a");
  const b = await makeDaemon("b");
  step = "start two isolated daemons";
  for (const d of [a, b]) { d.started = true; await cli(d, ["daemon", "start"], `${d.name}: ${step}`, true); await connect(d); }
  requireFact(a.hostId !== b.hostId, "Daemons share a host identity");
  step = "install the supplied ref on both hosts";
  for (const d of [a, b]) {
    const source = await pluginSource(sourceRoot, ref, d.home, (args, label) => run("git", args, label, d.env));
    await cli(d, ["plugin", "install", ...source, "--id", pluginId], `${d.name}: ${step}`);
    await waitFor(`${d.name}: Atrium ready`, async () => {
      const plugin = (await d.client.listPlugins()).find(entry => entry.id === pluginId);
      if (plugin?.status === "failed") throw new SmokeFailure(`${d.name}: Atrium failed to load`);
      return plugin;
    }, plugin => plugin?.status === "running", 180_000);
  }
  step = "add host B to host A";
  await cli(a, ["host", "add", b.host, "--label", "test-host-b"], step);
  await waitFor("A lists B", () => a.client.listHosts(), hosts => JSON.stringify(hosts).includes(b.hostId), 30_000);
  console.log("PASS: two isolated hosts run Atrium; A lists B");

  step = "plain workspace sweep on host B";
  const project = await (await b.sdk.workspaces.create({ source: { kind: "directory", path: b.repo } })).refresh();
  const plainAgent = await newAgent(b, project.id, "Plain fixture session");
  const before = await rpc(b, "archive.audit", {}, "ready");
  requireFact(!before.archivable.some(w => w.id === project.id), "Workspace with a live session reported as left over");
  await plainAgent.archive();
  await waitFor("Plain workspace swept after its session was archived", () => workspaceGone(b, project.id), Boolean, 30_000);
  requireFact(await exists(join(b.repo, "sample.txt")), "Plain workspace archive removed files");
  console.log("PASS: archiving B's last session archives its plain workspace; files stay");

  step = "restore an archived workspace";
  await b.client.restoreWorkspace(project.id);
  await waitFor("Workspace restored", () => workspaceGone(b, project.id), gone => !gone, 30_000);
  await delay(8_000);
  requireFact(!await workspaceGone(b, project.id), "A restored workspace was archived again without a new archive");
  console.log("PASS: a restored workspace stays restored");

  step = "worktrees: merged goes, unmerged stays";
  const merged = await worktree(b, project, "fixture-merged");
  const open = await worktree(b, project, "fixture-unmerged");
  await commitIn(b, merged.workspaceDirectory, "merged.txt", "Merged fixture work");
  git(b, ["merge", "-q", "--no-edit", "fixture-merged"], "merge fixture branch");
  await commitIn(b, open.workspaceDirectory, "open.txt", "Unmerged fixture work");
  const mergedAgent = await newAgent(b, merged.id, "Merged worktree session");
  const openAgent = await newAgent(b, open.id, "Unmerged worktree session");
  await Promise.all([mergedAgent.archive(), openAgent.archive()]);
  await waitFor("Merged worktree swept", () => workspaceGone(b, merged.id), Boolean, 45_000);
  requireFact(!await exists(merged.workspaceDirectory), "Merged worktree folder remained");
  await delay(6_000);
  requireFact(!await workspaceGone(b, open.id) && await exists(join(open.workspaceDirectory, "open.txt")), "Unmerged worktree was removed");
  for (const branch of ["fixture-merged", "fixture-unmerged"]) git(b, ["rev-parse", "--verify", "-q", `refs/heads/${branch}`], `${branch} branch kept`);
  const kept = await rpc(b, "archive.audit", {}, "ready");
  requireFact(kept.kept.some(w => w.id === open.id && w.reason === "unmerged" && w.worktree), "Audit does not report the unmerged worktree");
  console.log("PASS: merged clean worktree archived (branch kept); unmerged one kept and reported by the audit");

  step = "team closure on host B";
  const team = await closedTeam(b, project);
  const teamAgents = [team.planner, team.leader, ...team.members].filter(s => s?.agentId).map(s => s.agentId);
  for (const id of teamAgents) requireFact(await agentArchived(b, id), "Closed team left a session open");
  console.log("PASS: closing B's team archives every team session");

  step = "a session the closed team ended is open again";
  // The app's restore path: refreshing an archived session reopens it on hosts without a
  // dedicated unarchive request. This is how a restore on one device left a closed team's
  // sessions open while its record said archived.
  await b.client.refreshAgent(team.leader.agentId).catch(() => {});
  const reopened = await waitFor("Reopened leader", () => agentArchived(b, team.leader.agentId), archived => !archived, 20_000).then(() => true, () => false);
  if (reopened) {
    await waitFor("Leader idle again", async () => (await b.sdk.agents.ref(team.leader.agentId).refresh())?.agent, x => ["idle", "closed", "error"].includes(x?.status));
    const audit = await rpc(b, "archive.audit", {}, "ready");
    requireFact(audit.sessions.some(s => s.agentId === team.leader.agentId && s.reason === "team-ended"), "Audit misses the reopened team session");
    const repair = await rpc(b, "archive.repair", {}, "ready");
    requireFact(repair.archivedSessions.includes(team.leader.agentId) && await agentArchived(b, team.leader.agentId), "Repair did not archive the session");
    requireFact((await rpc(b, "archive.audit", {}, "ready")).sessions.length === 0, "Audit still reports sessions after repair");
    console.log("PASS: the audit finds a closed team's reopened session and the repair archives it");
  } else console.log("SKIP: this Paseo does not reopen an archived session on refresh; audit mismatch covered by unit tests");

  step = "audit repair and per-host isolation";
  const final = await rpc(b, "archive.repair", {}, "ready");
  requireFact(!final.archived.includes(open.id) && !await workspaceGone(b, open.id), "Repair archived the unmerged worktree");
  const audits = { a: await rpc(a, "archive.audit", {}, "ready"), b: await rpc(b, "archive.audit", {}, "ready") };
  const bIds = new Set([project.id, merged.id, open.id, ...teamAgents]);
  requireFact(![...audits.a.sessions.map(s => s.agentId), ...audits.a.archivable.map(w => w.id), ...audits.a.kept.map(w => w.id)].some(id => bIds.has(id)),
    "Host A's audit reports host B's sessions or workspaces");
  requireFact(audits.b.archivable.length === 0 && audits.b.sessions.length === 0, "Host B still has repairable items after repair");
  requireFact(await rpc(a, "archive.audit", { hostId: b.hostId }, "error"), "Host A answered for host B");
  console.log("PASS: repair leaves the unmerged worktree; each host's audit covers only its own sessions; A refuses B's host id");
  if (holdUi) {
    step = "bounded web UI hold";
    console.log(`UI READY: http://${a.host}/`);
    console.log(`UI HOSTS: A ${a.hostId}, B ${b.hostId}`);
    console.log(`UI HOLD: synthetic data only; PID ${process.pid}; stop with Ctrl-C or SIGTERM; automatic cleanup after 15 minutes`);
    const stop = new AbortController();
    process.once("SIGINT", () => stop.abort());
    process.once("SIGTERM", () => stop.abort());
    await delay(15 * 60 * 1000, undefined, { signal: stop.signal }).catch(() => {});
  }
  success = true;
} catch (error) {
  // Never print raw daemon, SDK, provider or filesystem errors.
  console.error(`FAIL: ${step}${error instanceof SmokeFailure ? `: ${error.message}` : ""}`);
  if (process.env.ATRIUM_SMOKE_DEBUG) console.error(error);
} finally {
  for (const d of daemons) {
    if (!d.started) continue;
    try { if (!success) await archiveAllFixtures(d); } catch { /* best effort */ }
    await Promise.allSettled([d.sdk?.close(), d.client?.close()]);
    try { await cli(d, ["daemon", "stop"], `${d.name}: stop`, true); } catch { cleanupFailed = true; console.error(`FAIL: ${d.name}: isolated daemon stop`); }
  }
  for (const d of daemons) {
    if (!cleanupFailed) {
      // The daemons are stopped, and the home still tells its entries from everyone else's.
      try { await removeTeamTempLeftovers(d.home); }
      catch { cleanupFailed = true; console.error(`FAIL: ${d.name}: team temporary folders in ~/.atrium/t`); }
    }
    if (cleanupFailed) { console.error(`Cleanup incomplete; isolated fixture home retained: ${d.home}`); continue; }
    await rm(d.home, { recursive: true, force: true });
  }
  if (!cleanupFailed && daemons.length) console.log("PASS: isolated daemons stopped and temporary homes removed");
  process.exitCode = success && !cleanupFailed ? 0 : 1;
}
