// Runs the cleanup of unused .venv and node_modules folders (server/team/temp-reclaim.ts) from end to
// end in a disposable Paseo daemon, with real uv and npm and a scripted session.
//
//   node scripts/team-reclaim-smoke.mjs [folder or commit]      (default: this checkout as it is)
//
// The plugin under test deletes folders, so two things keep it away from the user's own:
//   1. ATRIUM_TEAM_TEMP_BASE puts the teams' folders into the disposable home.
//   2. Everything runs under sandbox-exec, which denies every write to ~/.atrium and ~/.paseo except
//      in the one folder this run made. The script proves that first and starts nothing otherwise.
// macOS only, and it downloads two small packages into a cache of its own.
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { accessSync, constants, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir, userInfo } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { markDisposable } from "./lib/disposable.mjs";

const self = fileURLToPath(import.meta.url), root = resolve(dirname(self), "..");
const paseo = process.env.PASEO_BIN || "/Applications/Paseo.app/Contents/Resources/bin/paseo";
const user = realpathSync(userInfo().homedir);
const guarded = [join(user, ".atrium"), join(user, ".paseo")];
const say = text => console.log(text);
function need(value, what) { if (!value) throw new Error("FAIL: " + what); }

const inside = process.argv[2] === "--inside";
if (process.platform !== "darwin") { console.error("macOS only: it needs sandbox-exec"); process.exit(2); }
if (inside) await run(process.argv[3], process.argv[4]); else await guard(process.argv[2] ?? root);

/** Outside the sandbox: only makes the folder, starts the rest and compares the user's folders. */
async function guard(target) {
  const work = markDisposable(realpathSync(mkdtempSync(join(tmpdir(), "atrium-reclaim-smoke-"))));
  const allowed = join(work, "allowed"), standIn = join(work, "stand-in");
  mkdirSync(allowed); mkdirSync(standIn); writeFileSync(join(standIn, "kept"), "kept");
  const quote = path => JSON.stringify(path);
  // The last matching rule wins. The stand-in is denied exactly as the user's folders are.
  // /bin/ps is setuid, which no sandboxed process may run; it only reads, and the cleanup needs it.
  const profile = `(version 1)(allow default)(allow process-exec (literal "/bin/ps") (with no-sandbox))(deny file-write* ${[...guarded, standIn].map(path => `(subpath ${quote(path)})`).join(" ")})(allow file-write* (subpath ${quote(allowed)}))`;
  const teams = () => { try { return readdirSync(join(guarded[0], "t")).sort(); } catch { return []; } };
  const before = teams();
  say(`allowed folder: ${allowed}`);
  const child = spawn("/usr/bin/sandbox-exec", ["-p", profile, process.execPath, self, "--inside", work, target], { stdio: "inherit" });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => {});
  const code = await new Promise(done => child.once("exit", value => done(value ?? 1)));
  const after = teams();
  const gone = before.filter(name => !after.includes(name)), added = after.filter(name => !before.includes(name));
  const ours = added.filter(name => name.endsWith(".json") && readFileSync(join(guarded[0], "t", name), "utf8").includes(work));
  // Teams of the user's own daemon may come and go meanwhile; name every difference.
  say(`~/.atrium/t: ${before.length} entries before, ${after.length} after; gone: ${gone.join(", ") || "none"}; new: ${added.join(", ") || "none"}`);
  const intact = !ours.length && !gone.length && readFileSync(join(standIn, "kept"), "utf8") === "kept" && readdirSync(standIn).length === 1;
  say(intact ? "PASS: the user's team folders are all still there and none is from this run" : "FAIL: look at the differences above");
  if (existsSync(join(allowed, "home/paseo.pid"))) say(`The daemon did not stop; kept: ${work}`);
  else if (code) say(`Kept to look at: ${work}`);
  else rmSync(work, { recursive: true, force: true });
  process.exit(code || (intact ? 0 : 1));
}

/** Nothing of the plugin has been loaded yet. Throws unless every write that has to fail does. */
function proveBlocked(work) {
  const standIn = join(work, "stand-in"), allowed = join(work, "allowed"), kept = join(standIn, "kept");
  const denied = (what, action) => {
    try { action(); } catch (error) { if (error.code === "EPERM") return; throw new Error(`Not blocked as expected: ${what} (${error.code})`); }
    throw new Error("NOT BLOCKED: " + what);
  };
  // The user's own folders are only asked about, never written to.
  for (const path of [...guarded, join(guarded[0], "t"), dirname(work)].filter(existsSync))
    if (guarded.some(top => path === top || path.startsWith(top + "/"))) denied("writing to " + path, () => accessSync(path, constants.W_OK));
  denied("a new file", () => writeFileSync(join(standIn, "new"), ""));
  denied("a change", () => writeFileSync(kept, "changed"));
  denied("a deletion", () => unlinkSync(kept));
  denied("a rename", () => renameSync(kept, join(allowed, "kept")));
  denied("new times", () => utimesSync(kept, 1, 1));
  spawnSync("/bin/sh", ["-c", 'rm -rf "$1"; touch "$1/new"', "sh", standIn], { stdio: "ignore" });
  need(readFileSync(kept, "utf8") === "kept" && readdirSync(standIn).length === 1, "a child process got through");
  writeFileSync(join(allowed, "probe"), ""); unlinkSync(join(allowed, "probe"));
}

async function run(work, target) {
  proveBlocked(work);
  say("PASS: writes to ~/.atrium and ~/.paseo are blocked for this process and its children");
  const { createPaseoClient } = await import("@getpaseo/client");
  const { DaemonClient } = await import("@getpaseo/client/internal/daemon-client");
  const { checkoutTarget } = await import("./perf/lib/daemon.mjs");
  const home = join(work, "allowed/home"), caches = { uv: join(home, "uv-cache"), npm: join(home, "npm-cache") };
  mkdirSync(home, { mode: 0o700 });
  mkdirSync(join(home, "tmp"));
  const port = await new Promise((done, fail) => { const server = createServer().once("error", fail).listen(0, "127.0.0.1", () => { const value = server.address().port; server.close(() => done(value)); }); });
  need(port !== 6767, "a port of its own");
  const env = { ...Object.fromEntries(["PATH", "LANG", "USER", "LOGNAME", "SHELL"].filter(key => process.env[key]).map(key => [key, process.env[key]])),
    HOME: home, PASEO_HOME: home, ATRIUM_TEAM_TEMP_BASE: home, TMPDIR: join(home, "tmp"), UV_CACHE_DIR: caches.uv, npm_config_cache: caches.npm,
    // uv looks for its interpreters below HOME otherwise; they are only read.
    UV_PYTHON_INSTALL_DIR: join(user, ".local/share/uv/python"), UV_PYTHON_DOWNLOADS: "never", UV_NO_CONFIG: "1",
    GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0" };
  const sh = (command, args, options = {}) => {
    const result = spawnSync(command, args, { env, encoding: "utf8", timeout: 180_000, ...options });
    if (result.status !== 0) throw new Error(`FAIL: ${command} ${args.slice(0, 3).join(" ")}: ${String(result.stderr || result.error).slice(0, 400)}`);
    return result.stdout;
  };
  const waitFor = async (label, observe, timeout = 60_000) => {
    for (const end = Date.now() + timeout; Date.now() < end; await delay(300)) { const value = await observe(); if (value) return value; }
    throw new Error("FAIL: timed out: " + label);
  };
  let sdk, client, sleeper, started = false;
  const stop = async () => {
    sleeper?.kill();
    await Promise.allSettled([sdk?.close(), client?.close()]);
    if (started) { sh(paseo, ["daemon", "stop", "--home", home]); started = false; }
  };
  try {
    // A disposable copy with shorter times and this run's package caches. The product has no such setting.
    const source = join(home, "plugin");
    const measured = await checkoutTarget(target, source);
    const file = join(source, "server/team/temp-reclaim.ts");
    let text = readFileSync(file, "utf8");
    for (const [from, to] of [["CHECK_INTERVAL_MS = 30 * 60_000", "CHECK_INTERVAL_MS = 3_000"], ["IDLE_MS = 2 * 60 * 60_000", "IDLE_MS = 9_000"],
      [`uv: join(userInfo().homedir, ".cache", "uv")`, "uv: " + JSON.stringify(caches.uv)], [`npm: join(userInfo().homedir, ".npm")`, "npm: " + JSON.stringify(caches.npm)]]) {
      need(text.split(from).length === 2, "the plugin copy has " + from);
      text = text.replace(from, to);
    }
    writeFileSync(file, text);
    say(`plugin: ${measured.commit}; checks every 3 s, idle after 9 s`);
    const ai = { providerId: "fixture-a", modelId: "echo", thinkingOptionId: null, modeId: null };
    const providers = Object.fromEntries(["claude", "codex", "copilot", "pi", "opencode", "cursor", "muse"].map(name => [name, { enabled: false }]));
    for (const name of ["fixture-a", "fixture-b"]) providers[name] = { extends: "acp", label: name, command: [process.execPath, join(root, "tests/fixtures/team-echo-agent.cjs"), String(port)], models: [{ id: "echo", label: "Echo", isDefault: true }] };
    writeFileSync(join(home, "config.json"), JSON.stringify({ version: 1, daemon: { listen: `127.0.0.1:${port}`, mcp: { injectIntoAgents: true }, relay: { enabled: false } }, pluginsEnabled: true, features: { webUi: { enabled: false } }, agents: { providers } }), { mode: 0o600 });
    const git = (cwd, ...args) => sh("git", ["-C", cwd, "-c", "user.name=Fixture", "-c", "user.email=fixture@invalid", ...args]);
    const repo = join(home, "repo");
    mkdirSync(repo); git(repo, "init", "-q", "-b", "main"); writeFileSync(join(repo, "a.txt"), "a\n"); git(repo, "add", "."); git(repo, "commit", "-qm", "first");

    started = true;
    sh(paseo, ["daemon", "start", "--home", home]);
    const url = `ws://127.0.0.1:${port}/ws`;
    sdk = createPaseoClient({ url, reconnect: { enabled: false } });
    client = new DaemonClient({ url, clientId: randomUUID(), clientType: "cli", reconnect: { enabled: false } });
    await Promise.all([sdk.connect(), client.connect()]);
    const hostId = readFileSync(join(home, "server-id"), "utf8").trim();
    sh(paseo, ["plugin", "install", source, "--id", "atrium-reclaim-test", "--host", `127.0.0.1:${port}`]);
    await waitFor("the plugin", async () => {
      const plugin = (await client.listPlugins()).find(item => item.id === "atrium-reclaim-test");
      if (plugin?.status === "failed") throw new Error("FAIL: the plugin did not load");
      return plugin?.status === "running";
    }, 120_000);
    const rpc = async (method, input, status) => {
      const result = await client.invokePluginRpc("atrium-reclaim-test", method, { hostId, ...input });
      need(result?.status === status, `${method}: ${result?.status} ${result?.code ?? ""}`);
      return result;
    };
    const id = "reclaim-smoke";
    const idle = session => session?.status === "idle" && session.agentId && !session.pendingMessage;
    const team = (label, ready) => waitFor(label, async () => { const { team } = await rpc("team.refresh", { id }, "saved"); return ready(team) && team; });
    const send = async (session, message) => rpc("team.message.send", { id, sessionId: session.id, message, messageId: randomUUID() }, "saved");
    const workspace = await (await sdk.workspaces.create({ source: { kind: "directory", path: repo } })).refresh();
    const draft = (await rpc("team.create", { id, projectId: workspace.projectId, composition: { name: id, goal: "Review fixture source", plannerAi: ai, leaderAi: ai, leaderInstructions: "", roles: [], limits: { concurrentMembers: 1, totalMembers: 1, delegationDepth: 1 } } }, "saved")).team;
    await rpc("team.planner.start", { id, expectedRevision: draft.revision }, "saved");
    await send((await team("the planner", record => idle(record.planner))).planner, "fixture propose");
    const proposed = await team("a proposal", record => idle(record.planner) && record.composition.roles.length === 1);
    await rpc("team.approve", { id, expectedRevision: proposed.revision }, "saved");
    const { leader } = await team("the lead", record => record.status === "active" && idle(record.leader));

    const teams = join(home, ".atrium/t"), folder = join(teams, readdirSync(teams).find(name => /^[0-9a-f]{12}$/.test(name)) ?? "missing");
    need(lstatSync(folder).isDirectory(), "the team's folder is in the disposable home");
    say("PASS: a team runs, and its folder is in the disposable home");

    // Not the one uv would choose for a new environment, and the project does not say which it wants.
    const installed = JSON.parse(sh("uv", ["python", "list", "--only-installed", "--managed-python", "--output-format", "json"]))
      .filter(item => item.implementation === "cpython" && item.variant === "default" && item.version_parts.major === 3 && item.version_parts.minor >= 12 && /^3\.\d+\.\d+$/.test(item.version))
      .sort((a, b) => a.version_parts.minor - b.version_parts.minor || a.version_parts.patch - b.version_parts.patch);
    need(new Set(installed.map(item => item.version_parts.minor)).size > 1, "two versions of Python installed by uv, 3.12 or later");
    const python = installed[0].version;
    const project = name => {
      const path = join(folder, name);
      mkdirSync(path); git(path, "init", "-q", "-b", "main");
      writeFileSync(join(path, "pyproject.toml"), `[project]\nname = "${name}"\nversion = "0.1.0"\nrequires-python = ">=3.12"\ndependencies = ["iniconfig==2.1.0"]\n`);
      writeFileSync(join(path, ".gitignore"), ".venv\nnode_modules\n__pycache__\n");
      sh("uv", ["sync", "-q", "--managed-python", "--python", python], { cwd: path });
      return path;
    };
    const app = project("app"), busy = project("busy"), web = join(folder, "web");
    mkdirSync(web); git(web, "init", "-q", "-b", "main");
    writeFileSync(join(web, "package.json"), JSON.stringify({ name: "web", version: "1.0.0", dependencies: { "is-odd": "3.0.1" } }));
    writeFileSync(join(web, ".gitignore"), "node_modules\n");
    sh("npm", ["install", "--no-audit", "--no-fund"], { cwd: web });
    for (const path of [app, busy, web]) { git(path, "add", "."); git(path, "commit", "-qm", "first"); }
    mkdirSync(join(app, "dist")); writeFileSync(join(app, "dist/result.txt"), "kept"); writeFileSync(join(app, "work.txt"), "not committed");
    const freeze = path => sh("uv", ["pip", "freeze", "-q"], { cwd: path });
    const packages = freeze(app), version = () => sh(join(app, ".venv/bin/python"), ["-c", "import platform; print(platform.python_version())"]).trim();
    need(version() === python && !existsSync(join(app, ".python-version")), "an environment of Python " + python);
    // What a plain "uv sync" would have made instead.
    const other = sh("uv", ["python", "find", "--managed-python", ">=3.12"], { cwd: home }).trim();
    need(other !== installed[0].path, `uv prefers another Python than ${python}`);
    sleeper = spawn(".venv/bin/python", ["-c", "import time; time.sleep(600)"], { cwd: busy, env, stdio: "ignore" });

    await waitFor("the unused environments to go", () => !existsSync(join(app, ".venv")) && !existsSync(join(web, "node_modules")), 90_000);
    need(existsSync(join(busy, ".venv/pyvenv.cfg")), "an environment in use stays");
    need(readFileSync(join(app, "dist/result.txt"), "utf8") === "kept" && readFileSync(join(app, "work.txt"), "utf8") === "not committed", "everything else stays");
    say("PASS: the unused .venv and node_modules went; the .venv of a running program, build output and uncommitted work stayed");

    await waitFor("the notice", () => { const notice = join(folder, "ATRIUM-REMOVED.md"); return existsSync(notice) && ["app/.venv", "web/node_modules"].every(path => readFileSync(notice, "utf8").includes(path)); });
    await send(leader, "fixture restore environments");
    const report = JSON.parse(await waitFor("the session's report", () => existsSync(join(folder, "restored.json")) && readFileSync(join(folder, "restored.json"), "utf8")));
    need(/^2 unused .*ATRIUM-REMOVED\.md/.test(report.told), "team_tasks says what happened: " + report.told);
    need(report.commands.length === 2 && report.failed.length === 0, "the notice's commands work: " + JSON.stringify(report));
    need(freeze(app) === packages && version() === python, "the same packages and Python are back");
    sh(join(app, ".venv/bin/python"), ["-c", "import iniconfig"]);
    sh(process.execPath, ["-e", "require('is-odd')"], { cwd: web });
    say("PASS: the session read the reason and installed both again without a network, with the same Python (" + python + ")");

    sleeper.kill();
    await waitFor("the environment that was in use", () => !existsSync(join(busy, ".venv")), 90_000);
    const exact = await waitFor("its line in the notice", () => readFileSync(join(folder, "ATRIUM-REMOVED.md"), "utf8").split("\n").find(line => line.startsWith("- Or exactly") && line.includes("/busy "))?.match(/`(.+)`/)?.[1]);
    sh("/bin/sh", ["-c", exact], { env: { ...env, UV_OFFLINE: "1" } });
    sh(join(busy, ".venv/bin/python"), ["-c", "import iniconfig"]);
    say("PASS: once its program ended it went too, and the exact package list brings it back");
    await stop();
    say("PASS: the disposable daemon stopped");
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
    await stop().catch(() => console.error("The disposable daemon may still run"));
  }
  process.exit(process.exitCode ?? 0);
}
