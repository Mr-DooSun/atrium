// Run manually against a committed local Atrium ref; never pointed at an existing daemon.
// Usage: node scripts/team-isolated-smoke.mjs <git-ref> [--management] [--archive-rpc] [--hold-ui]
import { spawnSync } from "node:child_process";
import { cp, mkdtemp, mkdir, readFile, realpath, rm, stat, unlink, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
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
const flags = process.argv.slice(3);
const management = flags.includes("--management");
const holdUi = flags.includes("--hold-ui");
const archiveRpc = flags.includes("--archive-rpc");
if (flags.some(flag => !["--management", "--archive-rpc", "--hold-ui"].includes(flag)) ||
    new Set(flags).size !== flags.length || !ref || !/^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/.test(ref)) {
  console.error("Usage: node scripts/team-isolated-smoke.mjs <local-git-ref> [--management] [--archive-rpc] [--hold-ui]");
  process.exit(2);
}
try { requireTeamTempBase(resolve(dirname(fileURLToPath(import.meta.url)), ".."), ref); }
catch (error) { console.error(error.message); process.exit(2); }
const paseo = process.env.PASEO_BIN || "/Applications/Paseo.app/Contents/Resources/bin/paseo";
const pluginId = holdUi ? "atrium-dev" : "atrium-team-test";
const fixture = resolve(dirname(fileURLToPath(import.meta.url)), "../tests/fixtures/team-echo-agent.cjs");
const ids = ["fixture-clean", "fixture-dirty", "fixture-unmerged", "fixture-non-git", "fixture-ui-active", "fixture-ui-completion", "fixture-ui-draft"];
let step = "temporary environment";
let home, port, host, sdk, client, hostId, started = false, success = false, cleanupFailed = false;

// Do not pass account credentials, a real agent ID, or inherited provider/config overrides.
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
// Keep only a bounded, disposable UI fixture. SIGINT/SIGTERM request graceful
// cleanup rather than terminating before the isolated daemon can be stopped.
const holdAbort = new AbortController();
const stopHolding = () => holdAbort.abort();
if (holdUi) {
  process.on("SIGINT", stopHolding);
  process.on("SIGTERM", stopHolding);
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
  let proposed = await waitTeam(id, "Planner proposal", record =>
    idle(record.planner) && record.composition.leaderInstructions === "Coordinate fixture review" &&
    record.composition.roles.length === 1 && record.composition.roles[0].ai.providerId === "fixture-b");
  if (id === ids[0]) {
    const previousRevision = proposed.revision;
    await rpc("team.message.send", { id, sessionId: proposed.planner.id, message: "fixture revise", messageId: randomUUID(), expectedRevision: previousRevision }, "saved");
    proposed = await waitTeam(id, "Revised proposal", record => idle(record.planner) &&
      record.composition.roles[0]?.instructions === "Review fixture work and report test results");
    requireFact(proposed.revision > previousRevision && proposed.status === "draft" &&
      proposed.leader === null && proposed.members.length === 0 && proposed.composition.roles[0].ai.providerId === "fixture-b",
      "Refinement changed approval state, role profile or started a session");
    await rpc("team.approve", { id, expectedRevision: previousRevision }, "conflict");
    console.log("PASS: planner sees actual provider catalog; revision chat saves an unapproved draft and invalidates stale approvals");
  }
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
async function finish(record, expectedWorktreeStatus, recoverAfterRestart = false) {
  await send(record.id, record.leader, "fixture complete");
  const reported = await waitTeam(record.id, "Completion report", current =>
    current.status === "completion-pending" && current.completionReport === "Fixture team completed." && idle(current.leader));
  let foreign;
  if (recoverAfterRestart) {
    // An ordinary descendant is not owned by this team and must be preserved.
    foreign = await sdk.workspaces.ref(reported.workspaceId).agents.create({
      config: { provider: "fixture-a/echo" }, parent: reported.leader.agentId, title: "Non-team fixture descendant",
    });
    await foreign.refresh();
    requireFact(!foreign.archivedAt, "Unexpectedly archived foreign fixture");
    // A session someone used holds work: the team must ask before archiving it along.
    // (An empty one, never written to, is archived along without asking.)
    await foreign.send("fixture hello", { messageId: randomUUID() });
    await waitFor("Foreign descendant used", async () => (await foreign.refresh())?.agent,
      agent => !!agent?.lastUserMessageAt && agent.status === "idle");
  }
  let first;
  if (archiveRpc && !foreign) {
    const target = record.id === ids[0] ? { kind: "agent", id: reported.leader.agentId }
      : record.id === ids[1] ? { kind: "workspace", id: reported.workspaceId } : { kind: "team", id: record.id };
    const { plan } = await rpc("team.archive.preview", target, "ready");
    const expected = sessions(reported).filter(session => session.agentId && session.status !== "archived").map(session => session.agentId).sort();
    requireFact(plan.kind === "close" && plan.teamId === reported.id && plan.blockedReason === null &&
      JSON.stringify([...plan.agentIds].sort()) === JSON.stringify(expected), "Team archive preview mismatch");
    const result = await rpc("team.archive.execute", { ...target, plan }, "completed");
    first = result.team;
    requireFact(first.status === "closed", "Archive RPC falsely reported completed");
    const historical = await rpc("team.archive.preview", { kind: "agent", id: reported.leader.agentId }, "ready");
    requireFact(historical.plan.blockedReason === "historical-session", "Archived team session was offered as ordinary restore/archival");
    console.log(`PASS: archive RPC ${target.kind} preview counts exactly and closed authoritative team`);
  } else {
    if (archiveRpc && foreign) {
      const { plan } = await rpc("team.archive.preview", { kind: "agent", id: reported.leader.agentId }, "ready");
      requireFact(plan.blockedReason === "foreign-descendants" && plan.extraAgentIds.includes(foreign.id),
        "Archive RPC did not ask before archiving a used foreign descendant");
      await rpc("team.archive.execute", { kind: "agent", id: reported.leader.agentId, plan }, "error");
      await foreign.refresh();
      requireFact(!foreign.archivedAt && (await team(record.id)).status === "completion-pending", "Blocked archive modified another session or the team");
      console.log("PASS: archive RPC rejects foreign descendants without mutations");
    }
    first = (await rpc("team.command", { id: record.id, expectedRevision: reported.revision, command: "close" }, "saved")).team;
  }
  if (foreign) {
    requireFact(first.status === "closing", "Foreign descendant did not block closure");
    await foreign.refresh();
    requireFact(!foreign.archivedAt, "Closure archived foreign descendant");
    const diagnostic = await rpc("team.closure.inspect", { id: record.id }, "ready");
    requireFact(diagnostic.issues.some(issue => issue.sessionId === reported.leader.id && issue.reason === "descendants"),
      "Missing foreign descendant diagnostic");
    // The fixture owner ends their own non-team session. Reload/reconnect must
    // resume the user's earlier close authorization, without another close command.
    await foreign.archive();
    await closeClients();
    cli(["daemon", "stop"], "restart after partial closure", true);
    cli(["daemon", "start"], "restart after partial closure", true);
    await connect();
  }
  const closed = await waitFor("Team closed", async () => {
    const current = await team(record.id);
    if (current.status !== "closing") return current;
    return (await rpc("team.list", {}, "ready")).collection.teams.find(item => item.id === current.id);
  }, current => current.status === "closed");
  if (expectedWorktreeStatus === null) {
    requireFact(closed.worktrees.length === 0, "Non-Git team unexpectedly acquired a worktree");
  } else {
    // Closure replies first and then removes merged, clean worktrees in the background, so a
    // worktree may already be deleted here. settleClosureCleanup checks the final state.
    requireFact([expectedWorktreeStatus, "deleted"].includes(closed.worktrees[0]?.status), "Worktree cleanup result mismatch");
  }
  for (const session of sessions(closed)) {
    requireFact(session.status === "archived", "Team session was not archived");
    await assertAgent(session, session.ai.providerId, true);
  }
  if (recoverAfterRestart) console.log("PASS: partial closure survives restart and automatically completes on list refresh");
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
  home = markDisposable(await realpath(await mkdtemp(join(tmpdir(), "atrium-team-smoke-"))));
  port = await freePort();
  host = `127.0.0.1:${port}`;
  const env = isolatedEnv(home);
  const providers = Object.fromEntries(["claude", "codex", "copilot", "pi", "opencode", "cursor", "muse"]
    .map(provider => [provider, { enabled: false }]));
  for (const profile of ["fixture-a", "fixture-b"]) {
    providers[profile] = { extends: "acp", label: profile, command: [process.execPath, fixture, String(port)],
      models: [
        { id: "echo", label: "Fixture echo", isDefault: true, thinkingOptions: [{ id: "low", label: "Low" }, { id: "medium", label: "Medium" }, { id: "high", label: "High" }] },
        { id: "echo-large", label: "Fixture echo large", thinkingOptions: [{ id: "high", label: "High" }] },
      ] };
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
  const sourceRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  if (holdUi) {
    // Mirror RELEASING.md's directory installation and Dev label in a fresh
    // clone inside the disposable home. Never edit the user's atrium-live.
    const source = join(home, "atrium-live");
    run("git", ["clone", "--branch", ref, "--single-branch", sourceRoot, source], "local isolated Dev clone", env);
    const manifestPath = join(source, "paseo-plugin.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    requireFact(manifest.id === "atrium" && (manifest.name === "Atrium" || manifest.name === "Atrium: Agent Tree Sidebar"), "Unexpected distribution manifest");
    const translations = Object.fromEntries(Object.entries(manifest.translations ?? {}).map(([tag, entry]) => [
      tag,
      "name" in entry ? { ...entry, name: "Atrium Dev" } : entry,
    ]));
    await writeFile(manifestPath, JSON.stringify({ ...manifest, id: pluginId, name: "Atrium Dev", translations }, null, 2) + "\n");
    const devLabelPath = join(source, "client", "dev-label.ts");
    const devLabel = await readFile(devLabelPath, "utf8");
    requireFact(devLabel.includes('= undefined;'), "Unexpected distribution Dev label");
    await writeFile(devLabelPath, devLabel.replace('= undefined;', '= "Atrium Dev";'));
    // RELEASING.md links node_modules to its source checkout. Copy instead to
    // keep this disposable installation entirely independent of that checkout.
    await cp(join(sourceRoot, "node_modules"), join(source, "node_modules"), { recursive: true, verbatimSymlinks: true });
    cli(["plugin", "install", source], step);
    console.log("PASS: isolated folder-source Atrium Dev installed (atrium-dev)");
  } else {
    const source = await pluginSource(sourceRoot, ref, home, (args, label) => run("git", args, label, env));
    cli(["plugin", "install", ...source, "--id", pluginId], step);
  }
  const installed = await waitFor("Atrium plugin did not become ready", async () => {
    const plugin = (await client.listPlugins()).find(entry => entry.id === pluginId);
    if (plugin?.status === "failed") throw new SmokeFailure("Atrium plugin failed to load");
    return plugin;
  }, plugin => plugin?.status === "running", 180_000);
  await rpc("team.list", {}, "ready");
  console.log("PASS: daemon reports Atrium running and team RPC ready");
  if (holdUi) {
    requireFact(installed?.name === "Atrium Dev" && installed.enabled && (installed.source ?? installed.installation?.identity?.kind) === "directory" &&
      await containedExistingPath(installed.path) === join(home, "atrium-live"), "Runtime Dev name, source or path mismatch");
    console.log("PASS: daemon reports Atrium Dev and the isolated directory source");
  }
  step = "create fixture workspace";
  const handle = await sdk.workspaces.create({ source: { kind: "directory", path: repo } });
  const workspace = await handle.refresh();
  requireFact(workspace?.id && workspace.projectId, "Workspace unavailable");
  step = "planner proposals and user approvals";
  const clean = await makeTeam(ids[0], workspace);
  requireFact(await teamFolderInside(home), "Team temporary folder is not in the isolated home");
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

  step = "unmerged and non-Git fixtures";
  const unmerged = await requestMember(await makeTeam(ids[2], workspace), "fixture request member c");
  const unmergedPath = await containedExistingPath(unmerged.worktrees[0].path);
  await writeFile(join(unmergedPath, "fixture-unmerged.txt"), "Unmerged commit\n");
  run("git", ["-C", unmergedPath, "add", "fixture-unmerged.txt"], "stage fixture unmerged file", env);
  run("git", ["-C", unmergedPath, "-c", "user.name=Fixture", "-c", "user.email=fixture@invalid",
    "commit", "-qm", "Fixture unmerged commit"], "commit unique fixture change", env);
  const plain = join(home, "fixture-non-git-folder");
  await mkdir(plain);
  await writeFile(join(plain, "ordinary.txt"), "Preserved non-Git file\n");
  const plainHandle = await sdk.workspaces.create({ source: { kind: "directory", path: plain } });
  const plainWorkspace = await plainHandle.refresh();
  requireFact(plainWorkspace?.projectId && plainWorkspace.projectId !== workspace.projectId, "Non-Git project not independent");
  const nonGit = await makeTeam(ids[3], plainWorkspace);
  const nonGitPrimary = await sdk.workspaces.ref(nonGit.workspaceId).refresh();
  requireFact(nonGitPrimary?.workspaceKind !== "worktree" &&
    await containedExistingPath(nonGitPrimary.workspaceDirectory) === plain, "Non-Git execution moved away from project root");
  console.log("PASS: an unmerged commit and a separate non-Git project were created");

  step = "recover team state after isolated plugin reload";
  await closeClients();
  cli(["plugin", "reload", pluginId], step);
  await connect();
  const recovered = (await rpc("team.list", {}, "ready")).collection.teams;
  for (const before of [cleanWithMember, dirtyWithMember, unmerged]) {
    const after = recovered.find(item => item.id === before.id);
    requireFact(after?.status === "active" && after.workspaceId === before.workspaceId &&
      after.leader.agentId === before.leader.agentId && after.members.length === 1 &&
      after.members[0].agentId === before.members[0].agentId &&
      after.worktrees[0].workspaceId === before.worktrees[0].workspaceId, "Recovered state mismatch");
  }
  requireFact(recovered.find(item => item.id === nonGit.id)?.leader.agentId === nonGit.leader.agentId,
    "Non-Git record missing after reload");
  console.log("PASS: plugin reload preserves team records and actual session identities");

  step = "restart isolated daemon";
  await closeClients();
  cli(["daemon", "stop"], step, true);
  cli(["daemon", "start"], step, true);
  await connect();
  const afterRestart = (await rpc("team.list", {}, "ready")).collection.teams;
  for (const before of [cleanWithMember, dirtyWithMember, unmerged, nonGit]) {
    const after = afterRestart.find(item => item.id === before.id);
    requireFact(after?.status === "active" && after.workspaceId === before.workspaceId &&
      after.leader.agentId === before.leader.agentId &&
      JSON.stringify(after.members.map(member => member.agentId)) === JSON.stringify(before.members.map(member => member.agentId)),
      "Daemon restart changed team or session identity");
  }
  console.log("PASS: isolated daemon restart preserves active team and session identities");

  step = "completion approval, archival and worktree safety";
  await writeFile(join(await containedExistingPath(dirtyWorktree.path), "fixture-dirty.txt"), "Retain me\n");
  if (archiveRpc) {
    const member = (await team(dirty.id)).members[0];
    const memberTarget = { kind: "agent", id: member.agentId };
    const { plan } = await rpc("team.archive.preview", memberTarget, "ready");
    requireFact(plan.kind === "member" && plan.teamId === dirty.id && plan.sessionId === member.id &&
      plan.blockedReason === null && plan.agentIds.length === 1 && plan.agentIds[0] === member.agentId, "Individual member archive preview mismatch");
    const { team: updated } = await rpc("team.archive.execute", { ...memberTarget, plan }, "completed");
    requireFact(updated.status === "active" && updated.members[0].status === "archived", "Individual archive closed team or failed to update member state");
    await assertAgent(member, "fixture-b", true);
    await assertAgent(updated.leader, "fixture-a");
    await assertAgent((await team(clean.id)).leader, "fixture-a");
    requireFact((await team(clean.id)).status === "active" && await readFile(join(dirtyWorktree.path, "fixture-dirty.txt"), "utf8") === "Retain me\n", "Individual archive affected another team or dirty worktree");
    const historical = await rpc("team.archive.preview", memberTarget, "ready");
    requireFact(historical.plan.blockedReason === "historical-session", "Archived member was offered for ordinary handling");
    await rpc("team.archive.execute", { ...memberTarget, plan }, "error");
    console.log("PASS: archive RPC member only, dirty worktree and both active leaders retained; historical retry refused");
  }
  // Closing a team archives its sessions, then removes only the worktrees that are verified
  // safe (clean, and their commits already on the base). Dirty and unmerged ones are kept for
  // the explicit cleanup requests exercised by --management.
  await finish(await team(clean.id), "retained");
  await finish(await team(dirty.id), "retained");
  await finish(await team(unmerged.id), "retained");
  // A foreign historical session deliberately blocks worktree cleanup as well.
  // Use the non-Git fixture for interrupted closure, independently of the
  // worktree-cleanup safety checks below.
  await finish(await team(nonGit.id), null, true);
  requireFact(await readFile(join(unmergedPath, "fixture-unmerged.txt"), "utf8") === "Unmerged commit\n",
    "Unmerged worktree data not retained");
  requireFact(await readFile(join(plain, "ordinary.txt"), "utf8") === "Preserved non-Git file\n",
    "Non-Git project contents not retained");
  const gone = async path => await stat(path).catch(error => error.code === "ENOENT" ? null : Promise.reject(error)) === null;
  const worktreeStatus = (record, id) => record.worktrees.find(row => row.id === id)?.status;
  // The background cleanup runs under the team lock after the closure reply; wait for its record.
  const cleanSettled = await waitTeam(clean.id, "Clean member worktree removed after closure",
    record => worktreeStatus(record, cleanWorktree.id) === "deleted");
  const dirtySettled = await waitTeam(dirty.id, "Clean primary worktree removed after closure",
    record => record.primaryWorktreeCleanup?.status === "deleted");
  requireFact(await gone(cleanWorktree.path) && await gone(dirtyPrimaryPath) &&
    dirtySettled.primaryWorktreeCleanup.path === dirtyPrimaryPath, "Safe worktrees were not removed after closure");
  requireFact(!cleanSettled.primaryWorktreeCleanup || cleanSettled.primaryWorktreeCleanup.status !== "deleted", "Dirty primary worktree was removed");
  requireFact(worktreeStatus(dirtySettled, dirtyWorktree.id) === "retained" &&
    worktreeStatus(await team(unmerged.id), unmerged.worktrees[0].id) === "retained", "Dirty or unmerged member worktree not retained");
  requireFact(await readFile(join(dirtyWorktree.path, "fixture-dirty.txt"), "utf8") === "Retain me\n", "Dirty data not retained");
  requireFact(await readFile(join(cleanPrimaryPath, "primary-only.txt"), "utf8") === "Isolated change\n", "Primary worktree work was not retained");
  console.log("PASS: fixture sessions archived; clean merged worktrees removed after closure; dirty and unmerged worktrees and the non-Git project preserved");
  if (management) {
    step = "inspect ended worktrees and reject unsafe cleanup";
    const cleanClosed = await team(clean.id);
    const dirtyClosed = await team(dirty.id);
    const unmergedClosed = await team(unmerged.id);
    const nonGitClosed = await team(nonGit.id);
    for (const record of [cleanClosed, dirtyClosed, unmergedClosed, nonGitClosed]) {
      requireFact(record.closedAt && Number.isFinite(Date.parse(record.closedAt)), "Closure timestamp not persisted");
    }
    const inspect = async (record, kind, worktreeId) => {
      const result = await rpc("team.worktree.inspect", { id: record.id }, "ready");
      return result.worktrees.find(row => row.kind === kind && row.id === worktreeId);
    };
    const attemptClean = (record, worktreeId, kind, status) => rpc("team.worktree.clean", {
      id: record.id, expectedRevision: record.revision, worktreeId, kind,
    }, status);
    requireFact((await inspect(cleanClosed, "member", cleanWorktree.id))?.state === "deleted", "Removed clean member inspection mismatch");
    requireFact((await inspect(cleanClosed, "primary", cleanClosed.id))?.state === "dirty", "Dirty primary inspection mismatch");
    requireFact((await inspect(dirtyClosed, "member", dirtyWorktree.id))?.state === "dirty", "Dirty member inspection mismatch");
    requireFact((await inspect(unmergedClosed, "member", unmerged.worktrees[0].id))?.state === "unmerged", "Unmerged member inspection mismatch");
    const nonGitState = await inspect(nonGitClosed, "primary", nonGitClosed.id);
    requireFact(!nonGitState || nonGitState.state === "not-applicable", "Non-Git primary is a cleanup candidate");
    await attemptClean(cleanClosed, cleanClosed.id, "primary", "error");
    await attemptClean(dirtyClosed, dirtyWorktree.id, "member", "error");
    await attemptClean(unmergedClosed, unmerged.worktrees[0].id, "member", "error");
    await attemptClean(nonGitClosed, nonGitClosed.id, "primary", "error");
    await rpc("team.record.delete", { id: dirtyClosed.id, expectedRevision: dirtyClosed.revision }, "error");
    requireFact(await readFile(join(dirtyWorktree.path, "fixture-dirty.txt"), "utf8") === "Retain me\n" &&
      await readFile(join(unmergedPath, "fixture-unmerged.txt"), "utf8") === "Unmerged commit\n", "Unsafe action lost fixture work");
    console.log("PASS: ended worktree inspection distinguishes dirty/unmerged/deleted; unsafe clean and record deletion refused");

    step = "explicit safe member cleanup";
    await unlink(join(await containedExistingPath(dirtyWorktree.path), "fixture-dirty.txt"));
    const beforeClean = await team(dirtyClosed.id);
    requireFact((await inspect(beforeClean, "member", dirtyWorktree.id))?.state === "safe", "Resolved member inspection not safe");
    await attemptClean(beforeClean, dirtyWorktree.id, "member", "saved");
    const afterMember = await team(dirtyClosed.id);
    requireFact(afterMember.worktrees.find(row => row.id === dirtyWorktree.id)?.status === "deleted", "Member cleanup evidence missing");
    // The clean primary went with the closure; its cleanup record stays as evidence.
    requireFact((await inspect(afterMember, "primary", dirtyClosed.id))?.state === "deleted", "Removed primary inspection mismatch");
    const afterPrimary = afterMember;
    requireFact(afterPrimary.primaryWorktreeCleanup?.status === "deleted" &&
      afterPrimary.primaryWorktreeCleanup.workspaceId === dirtyClosed.workspaceId &&
      afterPrimary.primaryWorktreeCleanup.path === dirtyPrimaryPath &&
      afterPrimary.closedAt === dirtyClosed.closedAt, "Primary cleanup evidence or closure timestamp mismatch");
    for (const path of [dirtyWorktree.path, dirtyPrimaryPath]) {
      requireFact(await stat(path).catch(error => error.code === "ENOENT" ? null : Promise.reject(error)) === null, "Safe cleanup left worktree directory");
    }
    await rpc("team.record.delete", { id: afterPrimary.id, expectedRevision: beforeClean.revision }, "conflict");
    // The record stays while the team's temporary folder is there, and that is cleaned up on its own after closure.
    await waitFor("Temporary folder was not cleaned up", async () => {
      const { folders } = await rpc("team.temp.list", {}, "ready");
      const folder = folders.find(item => item.teamId === afterPrimary.id);
      return !folder || folder.state === "deleted";
    }, gone => gone, 180_000);
    await rpc("team.record.delete", { id: afterPrimary.id, expectedRevision: afterPrimary.revision }, "deleted");
    const remaining = (await rpc("team.list", {}, "ready")).collection.teams;
    requireFact(!remaining.some(record => record.id === dirtyClosed.id) &&
      [cleanClosed.id, unmergedClosed.id, nonGitClosed.id].every(id => remaining.some(record => record.id === id)), "Record deletion crossed team boundary");
    requireFact(await readFile(join(cleanPrimaryPath, "primary-only.txt"), "utf8") === "Isolated change\n" &&
      await readFile(join(plain, "ordinary.txt"), "utf8") === "Preserved non-Git file\n", "Explicit cleanup affected unrelated work");
    console.log("PASS: resolved member safely cleaned; primary removed with closure; stale deletion refused; terminal record removed alone");
  }
  if (holdUi && !holdAbort.signal.aborted) {
    step = "prepare disposable UI fixtures";
    let activeUi = await makeTeam(ids[4], archiveRpc ? workspace : plainWorkspace);
    if (archiveRpc) {
      activeUi = await requestMember(activeUi, "fixture request member ui");
      requireFact(activeUi.members[0]?.roleId === "reviewer" && activeUi.members[0].task === "Review sample source",
        "UI fixture Reviewer assignment mismatch");
      await writeFile(join(await containedExistingPath(activeUi.worktrees[0].path), "ui-dirty.txt"), "Preserve UI test changes\n");
      console.log("PASS: disposable UI team includes an active member and dirty worktree for archive interaction");
    }
    const pendingUi = await makeTeam(ids[5], plainWorkspace);
    await send(pendingUi.id, pendingUi.leader, "fixture complete");
    await waitTeam(pendingUi.id, "UI completion pending", record => record.status === "completion-pending" && idle(record.leader));
    await rpc("team.create", {
      id: ids[6], projectId: plainWorkspace.projectId,
      composition: {
        name: "# Fixture UI user title", goal: "Synthetic configuring team for UI verification",
        plannerAi: ai("fixture-a"), leaderAi: ai("fixture-a"), leaderInstructions: "", roles: [],
        limits: { concurrentMembers: 1, totalMembers: 1, delegationDepth: 1 },
      },
    }, "saved");
    requireFact((await team(activeUi.id)).status === "active", "Active UI fixture unavailable");
    const web = await fetch(`http://${host}/`, { redirect: "manual", signal: AbortSignal.timeout(10_000) });
    requireFact(web.ok || (web.status >= 300 && web.status < 400), "Isolated web UI unavailable");
    await web.body?.cancel();
    // The browser runner needs an actual Reviewer session, not just a proposed
    // role. Plain --hold-ui remains useful for manual unassigned-role checks.
    await writeFile(join(home, "ui-fixture.json"), JSON.stringify({ archiveRpc }));
    step = "bounded isolated web UI hold";
    console.log(`UI READY: http://${host}/`);
    console.log(`UI HOME: ${home}`);
    console.log(`UI FIXTURES: ${ids[4]}, ${ids[5]}, # Fixture UI user title, and retained ended fixtures`);
    console.log(archiveRpc ? "UI BROWSER SMOKE: ready" : "UI BROWSER SMOKE: requires --archive-rpc --hold-ui (restart for an assigned Reviewer session)");
    console.log(`UI HOLD: only synthetic data; PID ${process.pid}; stop with Ctrl-C or SIGTERM; automatic cleanup after 20 minutes`);
    await delay(20 * 60 * 1000, undefined, { signal: holdAbort.signal }).catch(error => {
      if (error.name !== "AbortError") throw error;
    });
  }
  success = true;
} catch (error) {
  // Never print raw daemon, SDK, provider or filesystem errors.
  const detail = error instanceof SmokeFailure ? `: ${error.message}` : "";
  console.error(`FAIL: ${step}${detail}`);
} finally {
  if (started) {
    if (!success || holdUi) {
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
  if (home && !cleanupFailed) {
    // Only now: the daemon is stopped, and the home still tells its entries from everyone else's.
    try { console.log(`PASS: team temporary folders removed (${await removeTeamTempLeftovers(home)})`); }
    catch { cleanupFailed = true; console.error("FAIL: team temporary folders in ~/.atrium/t"); }
  }
  if (home && !cleanupFailed) {
    await rm(home, { recursive: true, force: true });
    console.log("PASS: temporary fixture home removed");
  }
  if (cleanupFailed) {
    // This is a generated fixture directory, not the user's real home.
    console.error(`Cleanup incomplete; isolated fixture home retained: ${home}`);
  }
  if (holdUi) {
    process.off("SIGINT", stopHolding);
    process.off("SIGTERM", stopHolding);
  }
  process.exitCode = success && !cleanupFailed ? 0 : 1;
}
