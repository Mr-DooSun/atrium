// docs/external-team-api.md, against stored files and a scripted team. The same contract is run from
// outside against a real daemon by scripts/external-team-smoke.mjs.
import "./helpers/isolated-home.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { clearOwnHostId } from "../server/core/host-id.ts";
import { clearWorktreeCache } from "../server/core/worktree.ts";
import { registerExternalTeams } from "../server/team/external.ts";
import { registerExternalPrograms } from "../server/team/external-programs.ts";
import { keepOwnPaseo } from "../server/team/lasting.ts";
import { noteWorkspaceInterruption } from "../server/team/sessions.ts";
import { countExternalReport, externalTeamId, listExternalRecords, readExternalRecord, serializeExternal } from "../server/team/external-store.ts";
import { changeLimitFile } from "../server/team/limit-store.ts";
import { MAX_EXTERNAL_INPUT_BYTES, MAX_OPEN_EXTERNAL_TEAMS, EXTERNAL_ERRORS } from "../shared/team/external-rpc.ts";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const SECRET = "/secret/path of the owner";
const previousHome = process.env.PASEO_HOME;
const root = await realpath(await mkdtemp(join(tmpdir(), "atrium-external-")));
after(async () => {
  if (previousHome === undefined) delete process.env.PASEO_HOME; else process.env.PASEO_HOME = previousHome;
  clearOwnHostId();
  await rm(root, { recursive: true, force: true });
});
let count = 0;
beforeEach(async () => {
  process.env.PASEO_HOME = join(root, "home-" + ++count);
  await mkdir(process.env.PASEO_HOME, { recursive: true });
  clearOwnHostId();
});
const files = () => join(process.env.PASEO_HOME!, "atrium", "external");
/** Until everything accepted so far was carried out or given up: each team's work stands in one line. */
const settle = async () => { for (const { teamId } of await listExternalRecords()) await serializeExternal("advance:" + teamId, async () => {}); };

/** A host with one project, whose teams do what the test says. */
function world() {
  const teams = new Map<string, Any>();
  const agents = new Map<string, Any>();
  const calls: string[] = [];
  const notices: Any[] = [];
  const script: Any = { approve: null, send: null, pause: null, plan: null, archive: null, timeline: [], projectsDown: false, workspace: null, workspaceDelay: 0 };
  const save = (id: string, change: Any) => {
    const team = { ...teams.get(id), ...change };
    team.revision++;
    teams.set(id, team);
    return { status: "saved", team };
  };
  const launch = (id: string) => {
    agents.set("agent-" + id, { id: "agent-" + id, provider: "claude", model: "large", status: "idle", archivedAt: null, pendingPermissions: [], activeTurn: null });
    return save(id, { status: "active", leader: { id: "lead", agentId: "agent-" + id, status: "idle", pendingMessage: null, ai: { providerId: "claude" } } });
  };
  const operations = {
    async refreshTeam(id: string) { calls.push("refresh"); return { status: "saved", team: teams.get(id) }; },
    async approve(id: string, revision: number) { calls.push("approve"); return script.approve ? script.approve(id, revision) : launch(id); },
    async command(id: string, _revision: number, command: string) {
      calls.push(command);
      if (command === "pause") { if (script.pause) return script.pause(id); return save(id, { status: "paused" }); }
      if (command === "cancel") return save(id, { status: "cancelled", closedAt: new Date().toISOString() });
      return save(id, { status: "closed", closedAt: new Date().toISOString() });
    },
    async sessionCommand(id: string) { calls.push("stop"); agents.get("agent-" + id).status = "idle"; return { status: "saved", team: teams.get(id) }; },
    async send(id: string, _session: string, text: string, messageId: string) {
      calls.push("send " + messageId);
      return script.send ? script.send(id, text, messageId) : { status: "saved", team: teams.get(id) };
    },
  };
  const store = {
    async get(id: string) { return teams.get(id) ?? null; },
    async list() { return { teams: [...teams.values()] }; },
    async create({ id, projectId, composition }: Any): Promise<Any> {
      calls.push("create");
      const at = new Date().toISOString();
      const team = { id, hostId: "host-a", projectId, workspaceId: null, composition, status: "draft", planner: null, leader: null, previousLeaders: [], members: [], worktrees: [], tasks: [], completionReport: null, createdAt: at, updatedAt: at, revision: 0 };
      if (teams.has(id)) return { status: "conflict", team: teams.get(id) };
      teams.set(id, team);
      return { status: "saved", team };
    },
  };
  const paseo = {
    hosts: { list: async () => ({ self: { serverId: "host-a" } }) },
    projects: { list: async () => { if (script.projectsDown) throw new Error(SECRET); return { projects: [{ projectId: "project-a", projectRootPath: root }] }; } },
    providers: { waitForReady: async () => ({ entries: ["claude", "codex-work"].map(provider => ({
      provider, enabled: true, status: "ready", label: provider, models: [{ provider, id: "large", label: "Large", isDefault: true, thinkingOptions: [{ id: "high" }] }],
      modes: [{ id: "default", label: "Ask" }, { id: "bypassPermissions", label: "Bypass" }], defaultModeId: "default",
    })) }) },
    agents: { ref: (id: string) => ({
      refresh: async () => agents.has(id) ? { agent: agents.get(id) } : null,
      timeline: { refetch: async () => ({ agentId: id, epoch: "e", entries: script.timeline, hasOlder: false }) },
    }) },
    workspaces: { ref: () => ({ refresh: async () => { await delay(script.workspaceDelay); return script.workspace; } }) },
  };
  const handlers = new Map<string, (input: unknown, context: unknown) => Promise<Any>>();
  const server: Any = {
    handle(contract: { name: string }, handler: never) { handlers.set(contract.name, handler); },
    notifications: { send: async (notice: Any) => { notices.push(notice); } },
  };
  const context: Any = { paseo };
  const load = () => {
    registerExternalPrograms(server);
    return registerExternalTeams(server, {
      operations: async () => ({ store, operations }) as never,
      archivePlan: async () => script.plan ?? { kind: "close", blockedReason: null, extraAgentIds: [] },
      archive: async (_context: unknown, target: Any) => {
        calls.push("archive");
        return script.archive ? script.archive(target.id) : (save(target.id, { status: "closed", closedAt: new Date().toISOString() }), { status: "completed" });
      },
    } as never);
  };
  let external = load();
  /** An undefined that is given goes through as it is, as Paseo hands on a request without input. */
  const call = (name: string, ...sent: [input?: unknown]) => handlers.get(name)!(sent.length ? sent[0] : {}, context);
  return {
    teams, agents, calls, store, notices, script, save, server, context, call,
    /** What a restart of the plugin leaves: the files and the teams. */
    reload() { external.stop(); external = load(); return external; },
    external: () => external,
    async allow(program = "sample") {
      await call("external.programs.enable", { enabled: true });
      return { program, id: (requestId: string) => externalTeamId("host-a", program, requestId) };
    },
  };
}
const request = (program: string, requestId = "r-1", change = {}) => ({
  program, requestId, name: "Sample", project: { id: "project-a" }, goal: "Say ok", lead: { ai: { profile: "claude" } },
  roles: [{ id: "tester", name: "Tester", instructions: "Test", ai: { profile: "codex-work", model: "large", reasoning: "high" } }],
  members: { concurrent: 1, total: 2 }, profiles: [{ id: "claude" }, { id: "codex-work" }], ...change,
});
const CREATE = "external.v1.team.create", STATUS = "external.v1.team.status", MESSAGE = "external.v1.team.message", CANCEL = "external.v1.team.cancel", CLOSE = "external.v1.team.close";
const refused = (answer: Any, code: string) => {
  assert.equal(answer.status, "error", JSON.stringify(answer));
  assert.equal(answer.code, code);
  assert.equal(answer.retryable, EXTERNAL_ERRORS[code as keyof typeof EXTERNAL_ERRORS]);
};
async function running(w: ReturnType<typeof world>) {
  const { program, id } = await w.allow();
  const created = await w.call(CREATE, request(program));
  assert.equal(created.status, "ok", JSON.stringify(created));
  await settle();
  return { program, team: id("r-1"), on: (more = {}) => ({ program, requestId: "r-1", ...more }) };
}

test("nothing works before the user turned it on, whatever is asked", async () => {
  const w = world();
  for (const input of [undefined, null, 5, {}, { nonsense: 1 }, request("sample")]) refused(await w.call(CREATE, input), "disabled");
  for (const method of [STATUS, MESSAGE, CANCEL, CLOSE]) refused(await w.call(method, { program: "sample", requestId: "r-1" }), "disabled");
  const info = { status: "ok", versions: [1], enabled: false, features: ["limit-resume", "limit-retry"], hostId: "host-a" };
  for (const input of [undefined, {}]) assert.deepEqual(await w.call("external.info", input), info);
  assert.deepEqual(await w.call("external.programs.read"), { status: "ready", enabled: false });
  const { program } = await w.allow();
  assert.deepEqual(await w.call("external.info"), { ...info, enabled: true });
  assert.equal((await w.call(CREATE, request(program))).created, true);
  await settle();
  await w.call("external.programs.enable", { enabled: false });
  refused(await w.call(STATUS, { program, requestId: "r-1" }), "disabled");
  assert.equal(w.teams.size, 1, "its team goes on");
  await w.allow();
  assert.equal((await w.call(STATUS, { program, requestId: "r-1" })).team.state, "active");
});

test("a program gives a plain name; the token of an earlier draft is named as the mistake", async () => {
  const w = world();
  await w.allow();
  for (const program of [undefined, null, 5, "", "Sample", "sample program", "1st", "-a", "a_b", "예시", "a/../b", "a\n", "a".repeat(61)])
    for (const method of [CREATE, STATUS]) {
      const answer = await w.call(method, method === CREATE ? { ...request("x"), program } : { program, requestId: "r-1" });
      refused(answer, "invalid-input");
      assert.deepEqual(answer.fields, ["program"], JSON.stringify(program));
    }
  const { program: _program, ...rest } = request("x");
  assert.deepEqual((await w.call(CREATE, { token: "SENTINEL", ...rest })).fields.sort(), ["program", "token"]);
  assert.deepEqual((await w.call("external.info", { token: "SENTINEL" })).fields, ["token"]);
  assert.equal(w.teams.size, 0);
  for (const program of ["a", "a-1", "a".repeat(60)]) assert.equal((await w.call(CREATE, request(program))).created, true);
});

test("a request without an input object is wrong input, not a failure to try again", async () => {
  const w = world();
  const inputs = [undefined, null, [], [request("sample")], "", "SENTINEL", 5];
  const methods = [CREATE, STATUS, MESSAGE, CANCEL, CLOSE];
  for (const method of methods) for (const input of inputs) refused(await w.call(method, input), "disabled");
  await w.allow();
  for (const method of methods) for (const input of inputs) {
    const answer = await w.call(method, input);
    refused(answer, "invalid-input");
    // Nothing sent is an empty request; anything else that is no object has no place to name.
    if (input === undefined || input === null) assert.ok(["program", "requestId"].every(field => answer.fields.includes(field)), JSON.stringify(answer));
    else assert.deepEqual(answer.fields, []);
  }
  assert.equal(w.teams.size, 0);
});

test("the user hears when it is turned on, not when nothing changed or it is turned off", async () => {
  const w = world();
  const turn = async (enabled: boolean) => assert.deepEqual(await w.call("external.programs.enable", { enabled }), { status: "ready", enabled });
  await turn(false);
  assert.equal(w.notices.length, 0);
  await turn(true);
  await turn(true);
  assert.equal(w.notices.length, 1);
  assert.equal(w.notices[0].open.screenId, "external-programs");
  assert.equal((await stat(join(files(), "settings.json"))).mode & 0o777, 0o600);
  await turn(false);
  await turn(true);
  assert.equal(w.notices.length, 2);
});

test("what was accepted is finished after the user turned it off", async () => {
  const w = world();
  const { program, id } = await w.allow();
  // Each step is held until the switch is off.
  let go = () => {};
  const hold = () => new Promise<void>(resolve => { go = resolve; });
  const { create } = w.store;
  let gate = hold();
  w.store.create = async input => { await gate; return create(input); };
  await w.call(CREATE, request(program));
  await w.call("external.programs.enable", { enabled: false });
  go();
  await settle();
  assert.equal(w.teams.get(id("r-1")).status, "active");

  await w.allow();
  w.agents.get("agent-" + id("r-1")).status = "running";
  gate = hold();
  w.script.pause = async (team: string) => { await gate; w.agents.get("agent-" + team).status = "idle"; return w.save(team, { status: "paused" }); };
  await w.call(CANCEL, { program, requestId: "r-1" });
  await w.call("external.programs.enable", { enabled: false });
  go();
  await settle();
  assert.equal((await readExternalRecord(id("r-1")))?.cancel?.stopped, true);

  await w.allow();
  gate = hold();
  w.script.archive = async (team: string) => { await gate; w.save(team, { status: "closed", closedAt: new Date().toISOString() }); return { status: "completed" }; };
  assert.equal((await w.call(CLOSE, { program, requestId: "r-1" })).status, "ok");
  await w.call("external.programs.enable", { enabled: false });
  go();
  await settle();
  assert.equal(w.teams.get(id("r-1")).status, "closed");
});

test("a new request starts its team without approval, in the mode that asks nobody", async () => {
  const w = world();
  const { program, team } = await running(w);
  assert.deepEqual(w.calls.filter(call => call !== "refresh"), ["create", "approve"]);
  assert.equal(w.teams.get(team).composition.leaderAi.modeId, "bypassPermissions");
  const { team: seen } = await w.call(STATUS, { program, requestId: "r-1" });
  assert.equal(seen.state, "active");
  assert.equal(seen.limit, null);
  assert.deepEqual(seen.sessions[0].profile, { requested: "claude", actual: "claude", model: "large" });
});

test("the same request makes one team, also at once, after a restart and when the profile is gone since", async () => {
  const w = world();
  const { program } = await w.allow();
  const answers = await Promise.all([1, 2, 3].map(() => w.call(CREATE, request(program))));
  await settle();
  assert.deepEqual(answers.map(answer => answer.created).sort(), [false, false, true]);
  // The order of the keys says nothing.
  assert.equal((await w.call(CREATE, Object.fromEntries(Object.entries(request(program)).reverse()))).created, false);
  w.reload();
  w.context.paseo.providers.waitForReady = async () => ({ entries: [] });
  assert.equal((await w.call(CREATE, request(program))).created, false);
  refused(await w.call(CREATE, request(program, "r-1", { goal: "Other" })), "request-conflict");
  assert.equal(w.teams.size, 1);
  assert.equal(w.calls.filter(call => call === "approve").length, 1);
});

test("input is refused by its place, never by its content", async () => {
  const w = world();
  const { program } = await w.allow();
  const fields = async (change: object, code = "invalid-input") => {
    const answer = await w.call(CREATE, request(program, "r-1", change));
    refused(answer, code);
    assert.equal(JSON.stringify(answer).includes("SENTINEL"), false);
    return answer.fields;
  };
  assert.deepEqual(await fields({ extra: "SENTINEL" }), ["extra"]);
  assert.deepEqual(await fields({ profiles: [{ id: "claude" }, { id: "claude" }, { id: "codex-work" }] }), ["profiles[1].id"]);
  assert.deepEqual(await fields({ profiles: [{ id: "claude" }] }), ["roles[0].ai.profile"]);
  assert.deepEqual(await fields({ members: { concurrent: 1e9, total: 2 } }), ["members.concurrent"]);
  assert.deepEqual(await fields({ project: { path: "sample" } }), ["project.path"]);
  assert.deepEqual(await fields({ project: { path: "../" + root.split("/").at(-1) } }), ["project.path"]);
  assert.deepEqual(await fields({ goal: "x".repeat(MAX_EXTERNAL_INPUT_BYTES) }), []);
  assert.deepEqual(await fields({ profiles: [{ id: "claude" }, { id: "codex-work" }, { id: "gone" }] }, "profile-unavailable"), ["profiles[2]"]);
  assert.deepEqual(await fields({ lead: { ai: { profile: "claude", model: "SENTINEL" } } }, "model-unavailable"), ["lead.ai"]);
  refused(await w.call(CREATE, request(program, "r-1", { project: { path: join(root, "nowhere") } })), "project-not-found");
  assert.equal(w.teams.size, 0);
  // None of it used the ID up, and a path names the same project as its ID.
  assert.equal((await w.call(CREATE, request(program, "r-1", { project: { path: root } }))).created, true);
});

test("teams under another name and a person's do not exist for a program", async () => {
  const w = world();
  await running(w);
  const other = "other";
  w.teams.set("by-a-person", { id: "by-a-person", status: "draft" });
  for (const requestId of ["r-1", "by-a-person"]) for (const method of [STATUS, CANCEL, CLOSE])
    refused(await w.call(method, { program: other, requestId }), "not-found");
  refused(await w.call(MESSAGE, { program: other, requestId: "r-1", messageId: "m", text: "x" }), "not-found");
  assert.equal(w.teams.get("by-a-person").status, "draft");
  assert.equal((await w.call(CREATE, request(other))).created, true, "the same ID under another name is another team");
  assert.equal((await listExternalRecords()).length, 2);
});

test("only so many teams under one name are open at once; ended ones do not count", async () => {
  const w = world();
  const { program, id } = await w.allow();
  for (let n = 0; n < MAX_OPEN_EXTERNAL_TEAMS; n++) assert.equal((await w.call(CREATE, request(program, "r-" + n))).created, true);
  await settle();
  refused(await w.call(CREATE, request(program, "one-more")), "team-limit");
  assert.equal((await w.call(CREATE, request("other", "one-more"))).created, true, "each name has its own");
  assert.equal((await w.call(CREATE, request(program, "r-0"))).created, false);
  w.save(id("r-0"), { status: "closed", closedAt: new Date().toISOString() });
  assert.equal((await w.call(CREATE, request(program, "one-more"))).created, true);
});

test("a team that starts while the open ones are counted is not missed", async () => {
  const w = world();
  const { program } = await w.allow();
  for (let n = 0; n < MAX_OPEN_EXTERNAL_TEAMS - 1; n++) await w.call(CREATE, request(program, "r-" + n));
  await settle();
  // The last place is taken by a request that is still being started.
  let go = () => {};
  const gate = new Promise<void>(resolve => { go = resolve; });
  const { create, list } = w.store;
  w.store.create = async input => { await gate; return create(input); };
  await w.call(CREATE, request(program, "last"));
  w.store.list = async () => {
    const seen = await list();
    w.store.list = list;
    go();
    await settle();
    return seen;
  };
  refused(await w.call(CREATE, request(program, "one-more")), "team-limit");
});

test("a report with the same words after more work is another report", async () => {
  const w = world();
  const { team, on } = await running(w);
  const report = async () => {
    await countExternalReport(team);
    w.save(team, { status: "completion-pending", completionReport: "All done" });
    return (await w.call(STATUS, on())).team.report.id;
  };
  const first = await report();
  assert.equal((await w.call(STATUS, on())).team.report.id, first);
  w.reload();
  assert.equal((await w.call(STATUS, on())).team.report.id, first, "neither reading nor a restart changes it");
  w.save(team, { status: "active", completionReport: null });
  const second = await report();
  assert.notEqual(second, first);
  refused(await w.call(CLOSE, on({ reportId: first })), "report-changed");
  assert.equal((await w.call(CLOSE, on({ reportId: second }))).team.outcome, "completed");
  await countExternalReport("by-a-person");
  assert.equal((await readdir(join(files(), "teams"))).length, 1, "a person's team gets no file");
});

test("closing needs the report the caller read and sessions at rest", async () => {
  const w = world();
  const { team, on } = await running(w);
  refused(await w.call(CLOSE, on()), "not-finished");
  w.save(team, { status: "completion-pending", completionReport: "All done" });
  const { report } = (await w.call(STATUS, on())).team;
  assert.equal(report.text, "All done");
  refused(await w.call(CLOSE, on()), "report-changed");
  w.agents.get("agent-" + team).status = "running";
  refused(await w.call(CLOSE, on({ reportId: report.id })), "sessions-working");
  w.agents.get("agent-" + team).status = "idle";
  w.script.plan = { blockedReason: "foreign-descendants", extraAgentIds: [] };
  refused(await w.call(CLOSE, on({ reportId: report.id })), "other-sessions");
  // Went to work between the check and the lock.
  w.script.plan = null;
  w.script.archive = () => ({ status: "error", code: "busy" });
  refused(await w.call(CLOSE, on({ reportId: report.id })), "sessions-working");
  assert.equal((await w.call(STATUS, on())).team.state, "completion-pending", "a refused close leaves nothing behind");
  assert.equal(w.calls.includes("close"), false);
  w.script.archive = null;
  const closed = await w.call(CLOSE, on({ reportId: report.id }));
  assert.equal(closed.team.state, "closed");
  assert.equal(closed.team.outcome, "completed");
  assert.equal((await w.call(CLOSE, on({ reportId: report.id }))).team.state, "closed");
  assert.equal(w.calls.filter(call => call === "archive").length, 2);
});

test("a cancelled team counts as stopped only once nothing works, and then may be closed", async () => {
  const w = world();
  const { team, on } = await running(w);
  const agent = w.agents.get("agent-" + team);
  agent.status = "running";
  assert.equal((await w.call(CANCEL, on())).team.state, "cancelling");
  await settle();
  assert.equal((await w.call(STATUS, on())).team.state, "cancelling");
  refused(await w.call(CLOSE, on()), "not-finished");
  refused(await w.call(MESSAGE, on({ messageId: "m-1", text: "x" })), "team-ended");
  agent.status = "idle";
  await w.call(STATUS, on());
  await settle();
  const cancelled = (await w.call(STATUS, on())).team;
  assert.equal(cancelled.state, "cancelled");
  assert.deepEqual(cancelled.close, { ready: true, blockedBy: [] });
  assert.equal((await w.call(CLOSE, on())).team.outcome, "cancelled");
});

test("a session a person woke in a cancelled team holds the close, and cancelling again stops it", async () => {
  const w = world();
  const { team, on } = await running(w);
  await w.call(CANCEL, on());
  await settle();
  const agent = w.agents.get("agent-" + team);
  agent.status = "running";
  const busy = (await w.call(STATUS, on())).team;
  assert.equal(busy.state, "cancelled");
  assert.deepEqual(busy.close, { ready: false, blockedBy: ["sessions-working"] });
  refused(await w.call(CLOSE, on()), "sessions-working");
  w.script.pause = (id: string) => { agent.status = "idle"; return { status: "saved", team: w.teams.get(id) }; };
  assert.equal((await w.call(CANCEL, on())).team.state, "cancelling");
  await settle();
  assert.deepEqual((await w.call(STATUS, on())).team.close, { ready: true, blockedBy: [] });
  const pauses = w.calls.filter(call => call === "pause").length;
  await w.call(CANCEL, on());
  await settle();
  assert.equal(w.calls.filter(call => call === "pause").length, pauses, "nothing left to stop");
  assert.equal((await w.call(CLOSE, on())).team.outcome, "cancelled");
});

test("a person who goes on with a cancelled team takes it back", async () => {
  const w = world();
  const { team, on } = await running(w);
  await w.call(CANCEL, on());
  await settle();
  assert.equal((await w.call(STATUS, on())).team.state, "cancelled");
  w.save(team, { status: "active" });
  await w.external().takenUp(team);
  assert.equal((await w.call(STATUS, on())).team.state, "active");
  refused(await w.call(CLOSE, on()), "not-finished");
});

test("what was accepted is carried out after a restart, asked for or not", async () => {
  const w = world();
  const { program, id } = await w.allow();
  let release = () => {};
  w.script.approve = () => new Promise(resolve => { release = () => resolve({ status: "conflict", team: { status: "closed" } }); });
  await w.call(CREATE, request(program));
  while (!w.calls.includes("approve")) await new Promise(resolve => setImmediate(resolve));
  assert.equal(w.teams.get(id("r-1")).status, "draft");
  w.script.approve = null;
  release();
  await settle();
  await w.reload().resume(w.context, "host-a");
  await settle();
  assert.equal(w.teams.get(id("r-1")).status, "active");
  assert.equal(w.calls.filter(call => call === "create").length, 1);
});

test("a failed start is told, tried again only on request, and says nothing about the reason", async () => {
  const w = world();
  const { program } = await w.allow();
  w.script.approve = () => { throw new Error(SECRET); };
  await w.call(CREATE, request(program));
  await settle();
  const failed = await w.call(STATUS, { program, requestId: "r-1" });
  await settle();
  assert.equal(failed.team.state, "starting");
  assert.deepEqual(failed.team.startProblem, { code: "internal", retryable: true });
  assert.equal(JSON.stringify(failed).includes(SECRET), false);
  assert.equal(w.calls.filter(call => call === "approve").length, 1, "reading the status starts nothing");
  w.script.approve = null;
  await w.call(CREATE, request(program));
  await settle();
  assert.equal((await w.call(STATUS, { program, requestId: "r-1" })).team.state, "active");
});

test("a start Paseo can never finish is told as final and can be cancelled", async () => {
  const w = world();
  const { program, id } = await w.allow();
  const lost = (id: string) => noteWorkspaceInterruption("host-a", id, async () => { throw new Error("workspace_request_outcome_unknown"); })
    .catch(() => ({ status: "error", code: "sdk-failed" }));
  w.script.approve = lost;
  await w.call(CREATE, request(program));
  await settle();
  const seen = (await w.call(STATUS, { program, requestId: "r-1" })).team;
  assert.deepEqual([seen.state, seen.startProblem], ["starting", { code: "start-interrupted", retryable: false }]);
  // Any other failure of the same call stays one worth a retry.
  w.script.approve = (id: string) => noteWorkspaceInterruption("host-a", id, async () => { throw new Error("socket closed"); })
    .catch(() => ({ status: "error", code: "sdk-failed" }));
  await w.call(CREATE, request(program));
  await settle();
  assert.deepEqual((await w.call(STATUS, { program, requestId: "r-1" })).team.startProblem, { code: "host-unavailable", retryable: true });
  await w.call(CANCEL, { program, requestId: "r-1" });
  await settle();
  const ended = (await w.call(STATUS, { program, requestId: "r-1" })).team;
  assert.deepEqual([ended.state, ended.outcome], ["closed", "cancelled"]);
  assert.equal(w.teams.get(id("r-1")).status, "cancelled");
  w.script.approve = null;
  assert.equal((await w.call(CREATE, request(program, "r-2"))).created, true);
});

test("a first request that may still be under way is waited for", async () => {
  const w = world();
  const { program } = await w.allow();
  w.script.approve = (id: string) => {
    w.script.approve = null;
    return noteWorkspaceInterruption("host-a", id, async () => { throw new Error("workspace_request_key_conflict"); }).catch(() => ({ status: "error", code: "sdk-failed" }));
  };
  await w.call(CREATE, request(program));
  await settle();
  assert.equal((await w.call(STATUS, { program, requestId: "r-1" })).team.state, "active");
});

test("work that outlasts its request uses the plugin's own connection where Paseo gives it one", async t => {
  const w = world();
  const { program } = await w.allow();
  const own = { ...w.context.paseo };
  w.server.paseo = own;
  t.after(keepOwnPaseo(w.server));
  const used: unknown[] = [];
  const later = registerExternalTeams(w.server, {
    operations: async (context: Any) => { used.push(context.paseo); return { store: { get: async () => null, list: async () => ({ teams: [] }), create: async () => ({ status: "not-found" }) }, operations: {} } as never; },
    archivePlan: async () => ({}) as never, archive: async () => ({ status: "completed" }),
  });
  await w.call(CREATE, request(program));
  await settle();
  assert.ok(used.length > 1 && used.every(paseo => paseo === own));
  later.stop();
});

test("a message goes out once, whatever the caller repeats", async () => {
  const w = world();
  const { on } = await running(w);
  const sent = () => w.calls.filter(call => call.startsWith("send ")).map(call => call.slice(5));
  assert.equal((await w.call(MESSAGE, on({ messageId: "m-1", text: "hello" }))).delivery, "accepted");
  w.reload();
  assert.equal((await w.call(MESSAGE, on({ messageId: "m-1", text: "hello" }))).delivery, "already-accepted");
  refused(await w.call(MESSAGE, on({ messageId: "m-1", text: "other" })), "message-conflict");
  assert.equal(sent().length, 1);
  assert.equal(sent()[0]!.includes("m-1"), false, "two teams may use the same message ID");
});

test("a message without a clear answer is looked for before it is sent again", async () => {
  const w = world();
  const { team, on } = await running(w);
  const sent = () => w.calls.filter(call => call.startsWith("send ")).map(call => call.slice(5));
  const message = on({ messageId: "m-1", text: "hello" });
  w.script.send = (id: string, _text: string, messageId: string) => {
    w.save(id, { leader: { ...w.teams.get(id).leader, pendingMessage: { id: messageId, digest: "d", acknowledged: false } } });
    return { status: "error", code: "sdk-failed" };
  };
  assert.equal((await w.call(MESSAGE, message)).delivery, "unconfirmed");
  // The lead works, perhaps on this very message.
  w.agents.get("agent-" + team).status = "running";
  assert.equal((await w.call(MESSAGE, message)).delivery, "unconfirmed");
  assert.equal(sent().length, 1);
  w.agents.get("agent-" + team).status = "idle";
  w.script.send = null;
  w.save(team, { leader: { ...w.teams.get(team).leader, pendingMessage: null } });
  assert.equal((await w.call(MESSAGE, message)).delivery, "accepted");
  assert.equal(new Set(sent()).size, 1, "the same ID, so Paseo drops the second one if the first arrived");
});

test("a message Paseo never took leaves its ID free", async () => {
  const w = world();
  const { on } = await running(w);
  w.script.send = () => ({ status: "error", code: "message-unconfirmed" });
  refused(await w.call(MESSAGE, on({ messageId: "m-1", text: "hello" })), "lead-busy");
  w.script.send = null;
  assert.equal((await w.call(MESSAGE, on({ messageId: "m-1", text: "better" }))).delivery, "accepted");
});

test("only a lead that waits for its own limit refuses a message", async () => {
  const w = world();
  const { team, on } = await running(w);
  const at = "2026-12-30T12:00:00.000Z";
  const limited = (sessionId: string, step: "wait" | "switch" | "person" | "sent") => changeLimitFile("host-a", team, file => ({ ...file, sessions: [{
    sessionId, turnId: "turn", profile: "claude", observedAt: at, resetsAt: null, step, reason: null, resumeAt: null, target: null, stoppedOn: ["claude"], refused: [], unclear: 0 }] }));
  let count = 0;
  const send = () => w.call(MESSAGE, on({ messageId: "m-" + ++count, text: "hello" }));
  for (const step of ["wait", "switch"] as const) {
    await limited("lead", step);
    refused(await send(), "limit-waiting");
    await limited("member-1", step);
    assert.equal((await send()).delivery, "accepted", "the lead can work while a member waits");
  }
  // Nobody continues these by itself, or it was continued already.
  for (const step of ["person", "sent"] as const) {
    await limited("lead", step);
    assert.equal((await send()).delivery, "accepted", step);
  }
});

test("questions of a session and a lead that stopped without a report wait for a person", async () => {
  const w = world();
  const { team, on } = await running(w);
  w.script.timeline = [{ item: { type: "assistant_message", text: "Which one?" } }];
  const idle = (await w.call(STATUS, on())).team.questions;
  assert.deepEqual(idle.map((question: Any) => [question.kind, question.text]), [["lead-idle", "Which one?"]]);
  w.agents.get("agent-" + team).pendingPermissions = [{ id: "p-1", kind: "tool", name: "Run", title: "Run it", actions: [{ label: "Allow" }], input: { path: SECRET } }];
  const { questions } = (await w.call(STATUS, on())).team;
  assert.deepEqual(questions, [{ id: "p-1", kind: "permission", sessionId: "lead", text: "Run it", options: ["Allow"] }]);
});

test("the branch is the one checked out in the folder, whatever Paseo remembers", async t => {
  const w = world();
  const { team, on } = await running(w);
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { stdio: "ignore" });
  const repo = join(root, "repo"), plain = join(root, "plain");
  await Promise.all([mkdir(repo), mkdir(plain)]);
  git("init", "-b", "atrium-team/sample");
  git("commit", "--allow-empty", "-m", "first");
  w.save(team, { workspaceId: "ws-1" });
  const stale = { currentBranch: "atrium-team/old" };
  const told = async (path: string, gitRuntime?: unknown) => {
    w.script.workspace = { id: "ws-1", workspaceDirectory: path, gitRuntime };
    return (await w.call(STATUS, on())).team.workspace;
  };
  const at = (path: string, branch: string | null) => ({ branch, path, state: "present" });

  assert.deepEqual(await told(repo), at(repo, "atrium-team/sample"), "Paseo tells nothing after a restart");
  git("switch", "-c", "atrium-team/next");
  assert.deepEqual(await told(repo), at(repo, "atrium-team/sample"), "Git is not run for every status");
  clearWorktreeCache();
  assert.deepEqual(await told(repo, stale), at(repo, "atrium-team/next"), "what Paseo tells can be old");
  git("switch", "--detach");
  clearWorktreeCache();
  assert.deepEqual(await told(repo, stale), at(repo, null));
  assert.deepEqual(await told(plain, stale), at(plain, null));
  assert.deepEqual(await told(join(root, "gone"), stale), at(join(root, "gone"), null));

  // A Git that takes its time costs the branch of this answer, not the folder, also when Paseo was slow.
  git("switch", "atrium-team/next");
  clearWorktreeCache();
  const bin = join(root, "slow-bin"), path = process.env.PATH!;
  await mkdir(bin);
  await writeFile(join(bin, "git"), `#!/bin/sh\nsleep 1.7\nPATH='${path}' exec git "$@"\n`);
  await chmod(join(bin, "git"), 0o755);
  process.env.PATH = bin + ":" + path;
  t.after(() => { process.env.PATH = path; clearWorktreeCache(); });
  w.script.workspaceDelay = 2_000;
  assert.deepEqual(await told(repo, stale), at(repo, null));
});

test("a folder that is being cleaned up keeps the branch it was made with", async () => {
  const w = world();
  const { team, on } = await running(w);
  const cleanup = { workspaceId: "ws-1", path: join(root, "cleaned"), branch: "atrium-team/made" };
  for (const [status, state] of [["cleaning", "present"], ["deleted", "removed"]]) {
    w.save(team, { workspaceId: "ws-1", primaryWorktreeCleanup: { ...cleanup, status } });
    assert.deepEqual((await w.call(STATUS, on())).team.workspace, { branch: cleanup.branch, path: cleanup.path, state });
  }
});

test("damaged and missing files stop only what they belong to and are never written over", async () => {
  const w = world();
  const { program, team, on } = await running(w);
  const file = join(files(), "teams", team + ".json");
  const kept = await readFile(file, "utf8");
  await writeFile(file, "{ " + SECRET);
  for (const [method, more] of [[STATUS, {}], [CANCEL, {}], [CLOSE, {}], [MESSAGE, { messageId: "m", text: "x" }]] as const) {
    const answer = await w.call(method, on(more));
    refused(answer, "storage-error");
    assert.equal(JSON.stringify(answer).includes(SECRET), false);
  }
  refused(await w.call(CREATE, request(program)), "storage-error");
  assert.equal(await readFile(file, "utf8"), "{ " + SECRET);
  assert.equal((await w.call(CREATE, request(program, "r-2"))).created, true, "other teams go on");
  await rm(file);
  refused(await w.call(STATUS, on()), "record-lost");
  refused(await w.call(CREATE, request(program)), "record-lost");
  await writeFile(file, kept);
  w.teams.delete(team);
  refused(await w.call(STATUS, on()), "team-removed");
  refused(await w.call(CREATE, request(program)), "team-removed");
  await writeFile(join(files(), "settings.json"), "broken");
  refused(await w.call(STATUS, on()), "storage-error");
  assert.deepEqual(await w.call("external.programs.enable", { enabled: false }), { status: "error", code: "storage-error" });
  assert.equal(await readFile(join(files(), "settings.json"), "utf8"), "broken");
  assert.equal((await readdir(files())).some(name => name.endsWith(".tmp")), false);
});

test("a host that does not answer is a kind of failure, not its text", async () => {
  const w = world();
  const { program } = await w.allow();
  w.script.projectsDown = true;
  const answer = await w.call(CREATE, request(program));
  refused(answer, "host-unavailable");
  assert.equal(JSON.stringify(answer).includes(SECRET), false);
});
