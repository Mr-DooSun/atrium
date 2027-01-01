// Runs docs/external-team-api.md from outside, as another program would, against isolated daemons.
// Never pointed at an existing daemon; the AI app is a fixture, so no model is used.
// Usage: node scripts/external-team-smoke.mjs <local-git-ref> [main|cancel|restart|kill|refuse]
//        PASEO_BIN picks the Paseo to test with. Without a scenario all of them run, two at a time.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { markDisposable } from "./lib/disposable.mjs";
import { pluginSource } from "./lib/plugin-source.mjs";
import { requireTeamTempBase } from "./lib/team-temp-base.mjs";

const self = fileURLToPath(import.meta.url);
const repo = resolve(self, "../..");
const [ref, scenario] = process.argv.slice(2);
const names = ["main", "cancel", "restart", "kill", "refuse"];
if (!ref || !/^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/.test(ref) || scenario && !names.includes(scenario)) {
  console.error("Usage: node scripts/external-team-smoke.mjs <local-git-ref> [main|cancel|restart|kill|refuse]");
  process.exit(2);
}
try { requireTeamTempBase(repo, ref); }
catch (error) { console.error(error.message); process.exit(2); }
if (!scenario) {
  const waiting = [...names], codes = [];
  const next = async () => {
    for (let name; (name = waiting.shift());) {
      codes.push(await new Promise(done => {
        const child = spawn(process.execPath, [self, ref, name], { stdio: ["ignore", "pipe", "pipe"] });
        let output = "";
        for (const stream of [child.stdout, child.stderr]) stream.on("data", data => { output += data; });
        child.on("close", code => { console.log(output.trimEnd()); done(code); });
      }));
    }
  };
  // Each has a daemon of its own, so more at once only slows this computer down.
  await Promise.all([next(), next()]);
  process.exit(codes.every(code => code === 0) ? 0 : 1);
}

const paseo = process.env.PASEO_BIN || "/Applications/Paseo.app/Contents/Resources/bin/paseo";
const pluginId = "atrium-test";
const home = markDisposable(realpathSync(mkdtempSync(join(tmpdir(), "external-smoke."))));
// Neither account credentials nor the provider settings of this computer reach the daemon.
const env = {
  ...Object.fromEntries(["PATH", "TMPDIR", "LANG", "USER", "LOGNAME", "SHELL"].filter(key => process.env[key]).map(key => [key, process.env[key]])),
  HOME: home, PASEO_HOME: home, ATRIUM_TEAM_TEMP_BASE: home, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0",
};
async function freePort() {
  const server = createServer();
  await new Promise((done, fail) => server.once("error", fail).listen(0, "127.0.0.1", done));
  const { port } = server.address();
  await new Promise(done => server.close(done));
  return [6767, 6791].includes(port) ? freePort() : port;
}
const port = await freePort();
const address = `127.0.0.1:${port}`;
function run(binary, args, label) {
  const result = spawnSync(binary, args, { env, encoding: "utf8", timeout: 180_000, stdio: ["ignore", "pipe", "pipe"] });
  if (result.status !== 0) throw new Error(`${label}: ${(result.stderr || result.stdout || "").slice(-600)}`);
}
const daemon = action => run(paseo, ["daemon", action, "--home", home], "daemon " + action);

const began = Date.now();
let client, hostId, passed = 0;
function check(what, value, detail) {
  if (!value) throw new Error(`${what}: ${JSON.stringify(detail)?.slice(0, 1500)}`);
  passed++;
  console.log(`  ok ${scenario} ${((Date.now() - began) / 1000).toFixed(1)}s: ${what}`);
}
async function until(what, read, wanted, ms = 40_000) {
  const end = Date.now() + ms;
  let value;
  do {
    value = await read();
    if (wanted(value)) { check(what, true); return value; }
    await delay(300);
  } while (Date.now() < end);
  check(what, false, value);
}
async function connect() {
  client = new DaemonClient({ url: `ws://${address}/ws`, clientId: randomUUID(), clientType: "cli", reconnect: { enabled: false } });
  await client.connect();
  hostId = (await client.listHosts()).self.serverId;
}
const daemonPid = () => Number(spawnSync("lsof", ["-nP", "-iTCP:" + port, "-sTCP:LISTEN", "-t"], { encoding: "utf8" }).stdout.trim().split("\n")[0]);
async function restart(kill = false) {
  await client.close().catch(() => {});
  if (kill) {
    await delay(800);
    try { daemon("stop"); } catch { /* It is gone already. */ }
  } else daemon("stop");
  daemon("start");
  await connect();
  await until("the plugin runs after a daemon restart", () => client.listPlugins(),
    plugins => plugins.some(plugin => plugin.id === pluginId && plugin.enabled && plugin.status === "running"));
}
const rpc = (method, input) => client.invokePluginRpc(pluginId, method, input);
const inner = (method, input) => rpc(method, { hostId, ...input });

try {
  const providers = Object.fromEntries(["claude", "codex", "copilot", "pi", "opencode", "cursor", "muse"].map(id => [id, { enabled: false }]));
  for (const id of ["fixture-a", "fixture-b"]) {
    providers[id] = {
      extends: "acp", label: id, command: [process.execPath, join(repo, "tests/fixtures/team-echo-agent.cjs"), String(port)],
      models: [{ id: "echo", label: "Echo", isDefault: true }],
    };
  }
  writeFileSync(join(home, "config.json"), JSON.stringify({
    version: 1, daemon: { listen: address, mcp: { injectIntoAgents: true }, relay: { enabled: false } }, pluginsEnabled: true, agents: { providers },
    // Paseo 0.23 fetches and unpacks speech models of up to 1 GB for every new home otherwise.
    features: { dictation: { enabled: false }, voiceMode: { enabled: false } },
  }), { mode: 0o600 });
  const project = join(home, "sample");
  mkdirSync(project);
  const git = (args, label) => run("git", args, label);
  git(["init", "-q", "-b", "main", project], "sample repository");
  writeFileSync(join(project, "sample.txt"), "sample\n");
  git(["-C", project, "add", "."], "sample files");
  git(["-C", project, "-c", "user.name=Fixture", "-c", "user.email=fixture@invalid", "commit", "-qm", "sample"], "sample commit");
  daemon("start");
  await connect();
  run(paseo, ["plugin", "install", ...await pluginSource(repo, ref, home, git), "--id", pluginId, "--host", address], "plugin install");
  await client.addProject(project);

  // What the settings screen does.
  const allow = enabled => rpc("external.programs.enable", { enabled });
  const mine = "sample-program";
  const as = (program, requestId) => ({
    create: (change = {}) => rpc("external.v1.team.create", request(program, requestId, change)),
    status: () => rpc("external.v1.team.status", { program, requestId }),
    message: (messageId, text) => rpc("external.v1.team.message", { program, requestId, messageId, text }),
    cancel: () => rpc("external.v1.team.cancel", { program, requestId }),
    close: reportId => rpc("external.v1.team.close", { program, requestId, ...(reportId ? { reportId } : {}) }),
  });
  const request = (program, requestId, change) => ({
    program, requestId, name: "Sample " + requestId, project: { path: project }, goal: "Say ok",
    lead: { ai: { profile: "fixture-a", model: "echo" } },
    roles: [{ id: "reviewer", name: "Reviewer", instructions: "Review", ai: { profile: "fixture-b", model: "echo" } }],
    members: { concurrent: 1, total: 2 }, profiles: [{ id: "fixture-a" }, { id: "fixture-b", model: "echo" }], ...change,
  });
  const state = wanted => answer => answer.status === "ok" && answer.team.state === wanted;
  const lead = answer => answer.team.sessions.find(session => session.kind === "lead");
  const resting = answer => state("active")(answer) && answer.team.sessions.every(session => session.status === "idle");
  const allTeams = async () => (await inner("team.list", {})).collection.teams;
  const agentOf = async id => (await allTeams()).find(team => team.id === id)?.leader?.agentId;
  const refused = (what, answer, code) => check(what, answer.status === "error" && answer.code === code, answer);

  if (scenario === "main") {
    check("external.info tells that it is off", (await rpc("external.info", {})).enabled === false);
    refused("a request is refused while the feature is off", await as(mine, "first").create(), "disabled");
    await allow(true);
    const info = await rpc("external.info", {});
    check("external.info names the version and that it is on", info.versions.includes(1) && info.enabled === true, info);
    const team = as(mine, "first");
    const both = await Promise.all([team.create(), team.create()]);
    check("the same request sent twice at once makes one team", both.every(answer => answer.status === "ok") &&
      both.filter(answer => answer.created).length === 1 && (await allTeams()).length <= 1, both);
    refused("the same ID with other content is refused", await team.create({ goal: "Something else" }), "request-conflict");
    await until("the team starts without approval and its lead comes to rest", team.status, resting);
    check("one team exists", (await allTeams()).length === 1);
    check("asking again finds the running team", (await team.create()).created === false);

    check("a message is accepted", (await team.message("m-1", "fixture request member")).delivery === "accepted");
    const grown = await until("the member shows with its own worktree and profile", team.status,
      answer => resting(answer) && answer.team.sessions.some(session => session.kind === "member" && session.profile.actual === "fixture-b") && answer.team.worktrees[0]?.state === "present");
    check("the same message again is not sent twice", (await team.message("m-1", "fixture request member")).delivery === "already-accepted");
    refused("the same message ID with other text is refused", await team.message("m-1", "something else"), "message-conflict");
    check("nothing changed by it", resting(await team.status()));

    await team.message("m-2", "fixture ui running");
    refused("closing is refused while the lead works and nothing is reported", await team.close(), "not-finished");
    await until("the lead rests again", team.status, resting);
    await team.message("m-3", "fixture permission");
    const asked = await until("a permission shows as a question", team.status, answer => answer.team?.questions.some(question => question.kind === "permission"));
    const question = asked.team.questions.find(entry => entry.kind === "permission");
    await client.respondToPermission(await agentOf(asked.team.teamId), question.id, { behavior: "allow" });
    await until("the lead rests after the answer", team.status, resting);
    await team.message("m-4", "fixture complete");
    const reported = await until("the report arrives and the team may be closed", team.status, answer => state("completion-pending")(answer) && answer.team.close.ready);

    await team.message("m-5", "fixture complete");
    const second = await until("a second report with the same words has its own ID", team.status,
      answer => state("completion-pending")(answer) && answer.team.close.ready && answer.team.report.id !== reported.team.report.id);
    refused("the first report's ID closes nothing", await team.close(reported.team.report.id), "report-changed");

    await restart();
    const again = await team.status();
    check("state, report and members survive the restart", state("completion-pending")(again) && again.team.report.id === second.team.report.id &&
      again.team.sessions.length === second.team.sessions.length, again);
    check("a message accepted before the restart is still known", (await team.message("m-4", "fixture complete")).delivery === "already-accepted");
    refused("a report the caller has not read is not closed", await team.close("report-" + "0".repeat(32)), "report-changed");
    const leadAgent = await agentOf(again.team.teamId);
    const closing = await team.close(again.team.report.id);
    check("closing is accepted", closing.status === "ok" && ["closing", "closed"].includes(closing.team.state), closing);
    const closed = await until("the team closes as completed", team.status, state("closed"));
    check("its report stays", closed.team.outcome === "completed" && closed.team.report.id === again.team.report.id, closed);
    check("all its sessions ended", closed.team.sessions.every(session => session.status === "ended"), closed.team.sessions);
    check("closing again answers the same", state("closed")(await team.close(again.team.report.id)));
    check("the conversation stays readable", (await client.fetchAgentTimeline(leadAgent, { direction: "tail", limit: 50 })).entries.length > 0);
    check("the unmerged worktree stays", existsSync(grown.team.worktrees[0].path), closed.team.worktrees);
    const made = grown.team.workspace;
    const removed = await until("the team's own folder, where nothing changed, is removed", team.status, answer => answer.team?.workspace?.state === "removed");
    check("and still named with the branch it was made with", removed.team.workspace.branch === made.branch && removed.team.workspace.path === made.path && !existsSync(made.path), removed.team.workspace);
  }

  if (scenario === "cancel") {
    await allow(true);
    const working = as(mine, "working"), early = as(mine, "early");
    await working.create();
    await until("a team runs", working.status, resting);
    await working.message("m-1", "fixture ui running");
    await until("its lead works", working.status, answer => lead(answer)?.status === "working");
    const cancelling = await working.cancel();
    check("cancelling is accepted at once", cancelling.status === "ok" && ["cancelling", "cancelled"].includes(cancelling.team.state), cancelling);
    const cancelled = await until("nothing works any more", working.status, state("cancelled"));
    check("a cancelled team may be closed", cancelled.team.close.ready && lead(cancelled).status !== "working", cancelled);
    check("cancelling again answers the same", state("cancelled")(await working.cancel()));
    refused("a cancelled team takes no message", await working.message("m-2", "fixture complete"), "team-ended");
    await working.close();
    const closed = await until("it closes as cancelled", working.status, state("closed"));
    check("its outcome says so", closed.team.outcome === "cancelled" && closed.team.sessions.every(session => session.status === "ended"), closed);

    await early.create();
    await early.cancel();
    const stopped = await until("a team cancelled while it starts stops", early.status, answer => state("cancelled")(answer) || state("closed")(answer));
    if (stopped.team.state === "cancelled") await early.close();
    check("and closes as cancelled", (await until("it is closed", early.status, state("closed"))).team.outcome === "cancelled");

  }

  if (scenario === "restart") {
    await allow(true);
    const cut = as(mine, "cut");
    await cut.create();
    await restart();
    const resumed = await cut.create();
    check("the same request after a restart finds the same team", resumed.status === "ok" && resumed.created === false, resumed);
    await until("a start that was cut off is finished", cut.status, resting);
    check("without a second team", (await allTeams()).length === new Set((await allTeams()).map(team => team.id)).size &&
      (await allTeams()).filter(team => team.id === resumed.team.teamId).length === 1);
    const { workspace } = (await cut.status()).team;
    check("its branch and folder are told", /^atrium-team\/./.test(workspace?.branch ?? "") && existsSync(workspace.path), workspace);
    // No app looks at the folder here, so Paseo does not notice the switch, and after the restart it
    // knows nothing of the folder's Git state at all.
    const branch = "renamed/by-the-lead";
    run("git", ["-C", workspace.path, "checkout", "--quiet", "-b", branch], "git checkout");
    const same = answer => answer.team?.workspace?.branch === branch && answer.team.workspace.path === workspace.path;
    await until("a branch switched in the folder is told", cut.status, same, 15_000);
    await cut.message("m-1", "fixture ui running");
    await cut.cancel();
    await restart();
    const cancelled = await until("a cancel that was cut off is finished", cut.status, state("cancelled"));
    check("its branch and folder are still told after the restart", same(cancelled), cancelled.team.workspace);
    await cut.close();
    const closed = await until("it closes", cut.status, state("closed"));
    check("and after it closed", same(closed), closed.team.workspace);
  }

  if (scenario === "kill") {
    await allow(true);
    // The first look at the profiles takes seconds; after it a start reaches Git at once.
    await as(mine, "warm").create({ lead: { ai: { profile: "fixture-a", model: "none" } } });
    const folders = () => { try { return readdirSync(join(project, ".git/worktrees")); } catch { return []; } };
    const interrupted = answer => answer.team?.startProblem?.code === "start-interrupted";
    const cut = async (ids, wait) => {
      const pid = daemonPid();
      for (const id of ids) { as(mine, id).create().catch(() => {}); await delay(120); }
      for (const end = Date.now() + 5_000; !wait() && Date.now() < end;) await delay(1);
      process.kill(pid, "SIGKILL");
      await restart(true);
      for (const id of ids) {
        const team = as(mine, id);
        await team.create();
        const seen = await until(`"${id}", killed while it started, runs or says that it never will`, team.status, answer => resting(answer) || interrupted(answer), 60_000);
        if (!interrupted(seen)) continue;
        const left = folders().length;
        check("which is final", seen.team.state === "starting" && seen.team.startProblem.retryable === false, seen.team);
        await team.cancel();
        const ended = await until("cancelling ends it", team.status, state("closed"));
        check("as cancelled", ended.team.outcome === "cancelled", ended.team);
        console.log(`     worktrees in the repository before and after the cancel: ${left}, ${folders().length}`);
        await as(mine, id + "-again").create();
        await until("a new request ID works", as(mine, id + "-again").status, resting);
      }
    };
    await cut(["early"], () => folders().length > 0);
    await cut(["a", "b", "c"], () => true);
    const teams = await allTeams();
    check("no request made two teams", new Set(teams.map(team => team.composition.name)).size === teams.length, teams.map(team => team.composition.name));
  }

  if (scenario === "refuse") {
    await allow(true);
    const team = as(mine, "mine"), other = as("other-program", "mine");
    const unnamed = await rpc("external.v1.team.create", { token: "atrium_old", requestId: "mine" });
    check("a request without a program name is told so", unnamed.code === "invalid-input" && ["program", "token"].every(field => unnamed.fields.includes(field)), unnamed);
    const misnamed = await as("Sample Program", "mine").create();
    check("a name of another form is told so", misnamed.code === "invalid-input" && misnamed.fields.join() === "program", misnamed);
    const wrong = await team.create({ surprise: 1, members: { concurrent: 1, total: -1 } });
    check("wrong input is named by its place", wrong.code === "invalid-input" && wrong.fields.includes("surprise") && wrong.fields.includes("members.total"), wrong);
    const profile = await team.create({ profiles: [{ id: "fixture-a" }, { id: "fixture-b" }, { id: "no-such-profile" }] });
    check("a missing profile is named by its place", profile.code === "profile-unavailable" && profile.fields[0] === "profiles[2]", profile);
    refused("an unknown project is refused", await team.create({ project: { path: join(home, "nowhere") } }), "project-not-found");
    check("no refused request left a team", (await allTeams()).length === 0);

    check("the ID of a refused request is still free", (await team.create()).created === true);
    refused("another name does not see the team", await other.status(), "not-found");
    refused("nor cancels it", await other.cancel(), "not-found");
    refused("nor closes it", await other.close(), "not-found");
    check("the same ID under another name is another team", (await other.create()).created === true);

    const [found] = (await client.listProjects()).projects;
    const ai = { providerId: "fixture-a", modelId: "echo", thinkingOptionId: null, modeId: null };
    const human = await inner("team.create", { id: "by-a-person", projectId: found.projectId, composition: {
      name: "By a person", goal: "Say ok", plannerAi: ai, leaderAi: ai, leaderInstructions: "", roles: [], limits: { concurrentMembers: 1, totalMembers: 1, delegationDepth: 1 },
    } });
    check("a team made by a person waits for approval as before", human.team.status === "draft", human);
    refused("no program sees it", await as(mine, "by-a-person").status(), "not-found");

    await until("the team runs", team.status, resting);
    for (const id of ["two", "three", "four", "five"]) check(`team "${id}" is accepted`, (await as(mine, id).create()).created === true);
    refused("a sixth open team is refused", await as(mine, "six").create(), "team-limit");
    await allow(false);
    refused("once it is off again every request is refused", await team.status(), "disabled");
    refused("before anything else is looked at", await rpc("external.v1.team.create", { nonsense: true }), "disabled");
    check("its teams stay for the user", (await allTeams()).find(team => team.id !== "by-a-person" && team.composition.name === "Sample mine")?.status === "active");
    await allow(true);
    check("and the program finds them when it is on again", state("active")(await team.status()));
    check("the person's team was never started", (await allTeams()).find(team => team.id === "by-a-person").status === "draft");
  }
  console.log(`PASS ${scenario}: ${passed} checks`);
} catch (error) {
  console.error(`FAIL ${scenario}: ${error.message}`);
  process.exitCode = 1;
} finally {
  await client?.close().catch(() => {});
  try { daemon("stop"); if (!process.env.KEEP_HOME) rmSync(home, { recursive: true, force: true }); }
  catch (error) { console.error(`The daemon in ${home} was not stopped: ${error.message}`); process.exitCode = 1; }
}
