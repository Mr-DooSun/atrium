// Run manually against a committed local Atrium ref; never pointed at an existing daemon.
// Usage: node scripts/team-isolated-smoke.mjs <git-ref>
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { createPaseoClient } from "@getpaseo/client";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";

const ref = process.argv[2];
if (process.argv.length !== 3 || !ref || !/^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/.test(ref)) {
  console.error("Usage: node scripts/team-isolated-smoke.mjs <local-git-ref>");
  process.exit(2);
}
const paseo = process.env.PASEO_BIN || "/Applications/Paseo.app/Contents/Resources/bin/paseo";
const pluginId = "atrium-team-test";
const fixture = resolve(dirname(fileURLToPath(import.meta.url)), "../tests/fixtures/team-echo-agent.cjs");
const ids = ["fixture-clean", "fixture-dirty"];
let step = "temporary environment";
let home, port, host, sdk, client, hostId, started = false, success = false, cleanupFailed = false;

// Do not pass account credentials, a real agent ID, or inherited provider/config overrides.
function isolatedEnv(root) {
  const env = Object.fromEntries(["PATH", "TMPDIR", "LANG", "LC_ALL", "USER", "LOGNAME", "SHELL"]
    .filter(key => process.env[key] != null).map(key => [key, process.env[key]]));
  return { ...env, HOME: root, PASEO_HOME: root, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_COUNT: "0", XDG_CONFIG_HOME: join(root, "xdg-config") };
}
function run(binary, args, label, env) {
  // Commands and their logs can contain sensitive data; only report the fixed step name.
  const result = spawnSync(binary, args, { env, stdio: "ignore", timeout: 180_000 });
  if (result.status !== 0) throw new SmokeFailure(label);
}
function cli(args, label, daemonCommand = false) {
  if (!home || !port || port === 6767 || !host?.startsWith("127.0.0.1:")) throw new Error("Invalid isolated target");
  // daemon start/stop are scoped by their home, not a remote host.
  run(paseo, [...args, ...(daemonCommand ? ["--home", home] : ["--host", host])], label, isolatedEnv(home));
}
async function freePort() {
  const server = createServer();
  await new Promise((accept, reject) => server.once("error", reject).listen(0, "127.0.0.1", accept));
  const value = server.address().port;
  await new Promise((accept, reject) => server.close(error => error ? reject(error) : accept()));
  if (value === 6767) return freePort();
  return value;
}
class SmokeFailure extends Error {}
function requireFact(value, description) {
  if (!value) throw new SmokeFailure(description);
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
async function closeClients() {
  await Promise.allSettled([sdk?.close(), client?.close()]);
  sdk = undefined;
  client = undefined;
}
async function connect() {
  hostId = undefined;
  const url = `ws://${host}/ws`;
  sdk = createPaseoClient({ url, reconnect: { enabled: false } });
  client = new DaemonClient({ url, clientId: randomUUID(), clientType: "cli", reconnect: { enabled: false } });
  await Promise.all([sdk.connect(), client.connect()]);
  const expected = (await readFile(join(home, "server-id"), "utf8")).trim();
  requireFact(expected && (await client.listHosts()).self.serverId === expected, "Daemon identity mismatch");
  requireFact((await sdk.hosts.list()).self.serverId === expected, "SDK daemon identity mismatch");
  hostId = expected;
}
async function rpc(method, input, status) {
  const result = await client.invokePluginRpc(pluginId, method, { hostId, ...input });
  requireFact(result?.status === status, method + (result?.status === "error" && /^[a-z-]+$/.test(result.code ?? "") ? ": " + result.code : ""));
  return result;
}
async function team(id) {
  return (await rpc("team.get", { id }, "ready")).team;
}
async function refreshed(id) {
  return (await rpc("team.refresh", { id }, "saved")).team;
}
async function waitTeam(id, label, predicate) {
  return waitFor(label, () => refreshed(id), predicate);
}
const idle = session => session?.status === "idle" && session.agentId && !session.pendingMessage;
const ai = providerId => ({ providerId, modelId: "echo", thinkingOptionId: null, modeId: null });
async function send(id, session, message) {
  await rpc("team.message.send", { id, sessionId: session.id, message, messageId: randomUUID() }, "saved");
}
async function assertAgent(session, profile, archived = false) {
  const agent = sdk.agents.ref(session.agentId);
  await agent.refresh();
  requireFact(agent.current()?.provider === profile && agent.workspaceId === session.workspaceId, "Actual agent profile/workspace mismatch");
  requireFact(Boolean(agent.archivedAt) === archived, "Actual agent archival mismatch");
}
function sessions(record) {
  return [record.planner, record.leader, ...record.previousLeaders, ...record.members].filter(Boolean);
}
async function containedExistingPath(path) {
  const actual = await realpath(path);
  const rel = relative(await realpath(home), actual);
  requireFact(rel && !rel.startsWith("..") && !isAbsolute(rel), "Workspace outside isolated home");
  return actual;
}
async function makeTeam(id, workspace) {
  const draft = (await rpc("team.create", {
    id, projectId: workspace.projectId,
    composition: {
      name: id, goal: "Review fixture source", plannerAi: ai("fixture-a"), leaderAi: ai("fixture-a"),
      leaderInstructions: "", roles: [], limits: { concurrentMembers: 1, totalMembers: 1, delegationDepth: 1 },
    },
  }, "saved")).team;
  requireFact(draft.workspaceId === null, "Draft prematurely provisioned workspace");
  await rpc("team.planner.start", { id, expectedRevision: draft.revision }, "saved");
  const planned = await waitTeam(id, "Planner idle", record => idle(record.planner));
  await assertAgent(planned.planner, "fixture-a");
  await send(id, planned.planner, "fixture propose");
  const proposed = await waitTeam(id, "Planner proposal", record =>
    idle(record.planner) && record.composition.leaderInstructions === "Coordinate fixture review" &&
    record.composition.roles.length === 1 && record.composition.roles[0].ai.providerId === "fixture-b");
  await rpc("team.approve", { id, expectedRevision: proposed.revision }, "saved");
  const active = await waitTeam(id, "Approved leader idle", record => record.status === "active" && idle(record.leader));
  requireFact(active.planner.status === "archived", "Planner was not archived on approval");
  await assertAgent(active.planner, "fixture-a", true);
  await assertAgent(active.leader, "fixture-a");
  requireFact(active.workspaceOwnership === "dedicated" && active.workspaceId !== workspace.id && active.planner.workspaceId === active.leader.workspaceId, "Team workspace ownership/placement mismatch");
  return active;
}
async function requestMember(record, command) {
  await send(record.id, record.leader, command);
  const settled = await waitTeam(record.id, "Member and worktree created", current =>
    idle(current.leader) && current.members.length === 1 && idle(current.members[0]) &&
    current.worktrees.length === 1 && current.worktrees[0].status === "created");
  const member = settled.members[0];
  const worktree = settled.worktrees[0];
  requireFact(member.ai.providerId === "fixture-b" && member.workspaceId === worktree.workspaceId &&
    member.workspaceId !== settled.workspaceId && worktree.path, "Member placement mismatch");
  await assertAgent(member, "fixture-b");
  await containedExistingPath(worktree.path);
  return settled;
}
async function finish(record, expectedWorktreeStatus) {
  await send(record.id, record.leader, "fixture complete");
  const reported = await waitTeam(record.id, "Completion report", current =>
    current.status === "completion-pending" && current.completionReport === "Fixture team completed." && idle(current.leader));
  await rpc("team.command", { id: record.id, expectedRevision: reported.revision, command: "close" }, "saved");
  const closed = await waitFor("Team closed", async () => {
    const current = await team(record.id);
    if (current.status !== "closing") return current;
    return (await rpc("team.command", { id: current.id, expectedRevision: current.revision, command: "close" }, "saved")).team;
  }, current => current.status === "closed");
  requireFact(closed.worktrees[0].status === expectedWorktreeStatus, "Worktree cleanup result mismatch");
  for (const session of sessions(closed)) {
    requireFact(session.status === "archived", "Team session was not archived");
    await assertAgent(session, session.ai.providerId, true);
  }
  return closed;
}
async function archiveRemaining() {
  if (!hostId || !client || !sdk) return;
  let result;
  try { result = await rpc("team.list", {}, "ready"); } catch { /* plugin may not be installed yet */ }
  for (const record of result?.collection.teams ?? []) {
    if (!ids.includes(record.id)) continue;
    let current = await team(record.id);
    if (!["closed", "cancelled"].includes(current.status)) {
      try {
        await rpc("team.command", { id: current.id, expectedRevision: current.revision,
          command: current.status === "draft" ? "cancel" : "close" }, "saved");
        current = await team(current.id);
      } catch { /* fall back to archiving known fixture agents below */ }
    }
    // The isolated daemon contains only fixtures; never archive an unrelated provider.
    for (const session of sessions(current).reverse()) {
      if (!session.agentId) continue;
      const agent = sdk.agents.ref(session.agentId);
      await agent.refresh();
      const profile = agent.current()?.provider;
      if (["fixture-a", "fixture-b"].includes(profile) && !agent.archivedAt) await agent.archive();
    }
  }
  // Reconcile actual fixture agents even if an SDK create succeeded before its id was persisted.
  const cursors = new Set();
  const fixtureAgents = [];
  let cursor;
  do {
    const page = await sdk.agents.list({
      filter: { includeArchived: false, includeBackground: true, includeInternal: true },
      includeBackground: true, page: { limit: 200, cursor },
    });
    for (const { agent } of page.entries) {
      if (!["fixture-a", "fixture-b"].includes(agent.provider)) continue;
      fixtureAgents.push(agent.id);
    }
    cursor = page.pageInfo.nextCursor ?? undefined;
    requireFact(!page.pageInfo.hasMore || cursor, "Incomplete fixture agent listing");
    requireFact(!cursor || !cursors.has(cursor), "Repeated fixture agent cursor");
    if (cursor) cursors.add(cursor);
  } while (cursor);
  for (const id of fixtureAgents) {
    const handle = sdk.agents.ref(id);
    await handle.refresh();
    if (!handle.archivedAt) await handle.archive();
  }
}

try {
  home = await realpath(await mkdtemp(join(tmpdir(), "atrium-team-smoke-")));
  port = await freePort();
  host = `127.0.0.1:${port}`;
  const env = isolatedEnv(home);
  const providers = Object.fromEntries(["claude", "codex", "copilot", "pi", "opencode", "cursor", "muse"]
    .map(provider => [provider, { enabled: false }]));
  for (const profile of ["fixture-a", "fixture-b"]) {
    providers[profile] = { extends: "acp", label: profile, command: [process.execPath, fixture, String(port)],
      models: [{ id: "echo", label: "Fixture echo", isDefault: true }] };
  }
  await writeFile(join(home, "config.json"), JSON.stringify({
    version: 1, daemon: { listen: host, cors: { allowedOrigins: [`http://${host}`] },
      mcp: { injectIntoAgents: true }, relay: { enabled: false } },
    pluginsEnabled: true, features: { webUi: { enabled: true } }, agents: { providers },
  }), { mode: 0o600 });
  const repo = join(home, "fixture-repo");
  await mkdir(repo);
  run("git", ["-C", repo, "init", "-q", "-b", "main"], "git init", env);
  await writeFile(join(repo, "sample.txt"), "Fixture source\n");
  run("git", ["-C", repo, "add", "sample.txt"], "git add", env);
  run("git", ["-C", repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@invalid",
    "commit", "-qm", "Fixture source"], "git commit", env);

  step = "start isolated daemon";
  started = true;
  cli(["daemon", "start"], step, true);
  await connect();
  step = "install supplied Atrium ref";
  const bare = join(home, "atrium.git");
  run("git", ["clone", "--bare", "--branch", ref, resolve(dirname(fileURLToPath(import.meta.url)), ".."), bare], "local bare clone", env);
  cli(["plugin", "install", `git:file://${bare}`, "--ref", ref, "--id", pluginId], step);
  await rpc("team.list", {}, "ready");
  step = "create fixture workspace";
  const handle = await sdk.workspaces.create({ source: { kind: "directory", path: repo } });
  const workspace = await handle.refresh();
  requireFact(workspace?.id && workspace.projectId, "Workspace unavailable");
  step = "planner proposals and user approvals";
  const clean = await makeTeam(ids[0], workspace);
  const dirty = await makeTeam(ids[1], workspace);
  requireFact(clean.workspaceId !== dirty.workspaceId && clean.leader.agentId !== dirty.leader.agentId, "Teams not independent");
  const cleanPrimary = await sdk.workspaces.ref(clean.workspaceId).refresh();
  const dirtyPrimary = await sdk.workspaces.ref(dirty.workspaceId).refresh();
  requireFact(cleanPrimary?.workspaceKind === "worktree" && dirtyPrimary?.workspaceKind === "worktree" &&
    (cleanPrimary.gitRuntime ?? cleanPrimary.project?.checkout)?.isPaseoOwnedWorktree &&
    (dirtyPrimary.gitRuntime ?? dirtyPrimary.project?.checkout)?.isPaseoOwnedWorktree &&
    (cleanPrimary.gitRuntime ?? cleanPrimary.project?.checkout)?.currentBranch !== (dirtyPrimary.gitRuntime ?? dirtyPrimary.project?.checkout)?.currentBranch &&
    cleanPrimary.workspaceDirectory !== dirtyPrimary.workspaceDirectory &&
    cleanPrimary.workspaceDirectory !== workspace.workspaceDirectory && dirtyPrimary.workspaceDirectory !== workspace.workspaceDirectory,
    "Team primary worktrees are not isolated");
  const cleanPrimaryPath = await containedExistingPath(cleanPrimary.workspaceDirectory);
  const dirtyPrimaryPath = await containedExistingPath(dirtyPrimary.workspaceDirectory);
  await writeFile(join(cleanPrimaryPath, "primary-only.txt"), "Isolated change\n");
  for (const folder of [dirtyPrimaryPath, repo]) {
    requireFact(await stat(join(folder, "primary-only.txt")).catch(error => error.code === "ENOENT" ? null : Promise.reject(error)) === null,
      "Primary team changes leaked into another checkout");
  }
  console.log("PASS: two planned and approved teams have separate Git branches, worktrees and files");

  step = "separate member profiles and owned worktrees";
  const cleanWithMember = await requestMember(await team(clean.id), "fixture request member");
  const dirtyWithMember = await requestMember(await team(dirty.id), "fixture request member b");
  const cleanWorktree = cleanWithMember.worktrees[0];
  const dirtyWorktree = dirtyWithMember.worktrees[0];
  requireFact(cleanWorktree.workspaceId !== dirtyWorktree.workspaceId && cleanWorktree.path !== dirtyWorktree.path, "Worktrees not independent");
  console.log("PASS: each team created a separate worktree and a fixture-b member");

  step = "recover team state after isolated plugin reload";
  await closeClients();
  cli(["plugin", "reload", pluginId], step);
  await connect();
  const recovered = (await rpc("team.list", {}, "ready")).collection.teams;
  for (const before of [cleanWithMember, dirtyWithMember]) {
    const after = recovered.find(item => item.id === before.id);
    requireFact(after?.status === "active" && after.workspaceId === before.workspaceId &&
      after.leader.agentId === before.leader.agentId && after.members.length === 1 &&
      after.members[0].agentId === before.members[0].agentId &&
      after.worktrees[0].workspaceId === before.worktrees[0].workspaceId, "Recovered state mismatch");
  }
  console.log("PASS: plugin reload preserves both team records and actual session identities");

  step = "completion approval, archival and worktree safety";
  await writeFile(join(await containedExistingPath(dirtyWorktree.path), "fixture-dirty.txt"), "Retain me\n");
  await finish(await team(clean.id), "deleted");
  await finish(await team(dirty.id), "retained");
  const cleanStat = await stat(cleanWorktree.path).catch(error => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  requireFact(cleanStat === null, "Clean worktree still exists");
  requireFact(await readFile(join(dirtyWorktree.path, "fixture-dirty.txt"), "utf8") === "Retain me\n", "Dirty data not retained");
  requireFact(await readFile(join(cleanPrimaryPath, "primary-only.txt"), "utf8") === "Isolated change\n" &&
    (await stat(dirtyPrimaryPath)).isDirectory(), "Primary worktree work was not retained");
  console.log("PASS: fixture sessions archived; primary worktrees retained; clean member worktree deleted; dirty member worktree retained");
  success = true;
} catch (error) {
  // Never print raw daemon, SDK, provider or filesystem errors.
  const detail = error instanceof SmokeFailure ? `: ${error.message}` : "";
  console.error(`FAIL: ${step}${detail}`);
} finally {
  if (started) {
    if (!success) {
      try {
        if (!hostId) { await closeClients(); await connect(); }
        await archiveRemaining();
      } catch { cleanupFailed = true; }
    }
    await closeClients();
    try {
      cli(["daemon", "stop"], "stop isolated daemon", true);
      console.log("PASS: isolated daemon stopped");
    } catch {
      cleanupFailed = true;
      console.error("FAIL: isolated daemon stop");
    }
  }
  if (home && !cleanupFailed) await rm(home, { recursive: true, force: true });
  if (cleanupFailed) console.error("Cleanup incomplete; temporary home was retained.");
  process.exitCode = success && !cleanupFailed ? 0 : 1;
}
