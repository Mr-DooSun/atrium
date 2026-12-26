import "./helpers/isolated-home.ts";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { clearOwnHostId } from "../server/core/host-id.ts";
import { closeTeamTemp, registerTeam, teamOperationsFor, teamStoreFor } from "../server/team/index.ts";
import { createTeamOperations } from "../server/team/operations.ts";
import { plannedAgentId, type createTeamSessionAdapter, type TeamSessionCreate, type TeamSessionObservation, type TeamSessionTarget } from "../server/team/sessions.ts";
import { createTeamStore } from "../server/team/store.ts";
import { createTempFolders, setTeamTempBase, teamTempEnv } from "../server/team/temp-folder.ts";
import { registerTeamAgentTools } from "../server/team/tools.ts";
import { formatTeamLaunchPrompt, splitTeamLaunchPrompt, withLaunchNote } from "../shared/team/launch-prompt.ts";
import { DEFAULT_TEAM_LIMITS, type TeamComposition, type TeamRecord } from "../shared/team/model.ts";
import { deleteTeamRecord, type TeamOperationResult } from "../shared/team/operations-rpc.ts";
import { cleanTeamTempFolder, listTeamTempFolders } from "../shared/team/temp-rpc.ts";
import { put, repository } from "./helpers/team-temp.ts";

const hostId = "test-host", projectId = "project", workspaceId = "workspace", teamId = "team", now = "2026-12-26T00:00:00.000Z";
const ai = { providerId: "codex", modelId: "model", thinkingOptionId: null, modeId: null };
const role = { id: "role", name: "Developer", instructions: "Implement it.", ai, permissions: { canDelegate: false, canCreateWorktree: false } };
const composition: TeamComposition = { name: "Team", goal: "Improve the app.", plannerAi: ai, leaderAi: ai, leaderInstructions: "", limits: { ...DEFAULT_TEAM_LIMITS }, roles: [role] };
const saved = (result: TeamOperationResult): TeamRecord => { assert.ok(result.status === "saved", JSON.stringify(result)); return result.team; };
const metadata = (sessionId: string, kind: string, team = teamId) => ({ "atrium.team.session": {
  version: 1, hostId, teamId: team, projectId, sessionId, kind, roleId: kind === "member" ? "role" : null, ai, resolvedModelId: ai.modelId, parentAgentId: null } });
type Open = (payload: never, context: never) => Promise<{ env?: Record<string, string>; tools: { name: string }[] } | undefined>;

/** A daemon in memory, with this plugin's handlers and hooks on it. Files are under the test's own
 * directories: the daemon home, and the directory that stands in for the user's home. */
async function daemon(t: TestContext) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "atrium-temp-daemon-")));
  const base = realpathSync(mkdtempSync(join(tmpdir(), "atrium-temp-home-")));
  const previous = process.env.PASEO_HOME;
  process.env.PASEO_HOME = home;
  clearOwnHostId(); setTeamTempBase(base); closeTeamTemp();
  const handlers = new Map<string, (input: never, context: never) => Promise<unknown>>(), hooks = new Map<string, Open>();
  const dispose = registerTeam({ handle(contract: { name: string }, handler: never) { handlers.set(contract.name, handler); }, addHook(name: string, handler: Open) { hooks.set(name, handler); return () => {}; } } as never);
  t.after(() => {
    dispose(); setTeamTempBase(null);
    if (previous === undefined) delete process.env.PASEO_HOME; else process.env.PASEO_HOME = previous;
    clearOwnHostId();
    rmSync(home, { recursive: true, force: true }); rmSync(base, { recursive: true, force: true });
  });
  type Agent = Record<string, unknown> & { id: string; status: string; archivedAt: string | null };
  const agents = new Map<string, Agent>(), creates: Record<string, unknown>[] = [], opened: Awaited<ReturnType<Open>>[] = [];
  const page = <T>(entries: T[]) => ({ entries, pageInfo: { hasMore: false, nextCursor: null } });
  const ref = (id: string) => ({
    id, current: () => agents.get(id) ?? null,
    refresh: async () => agents.has(id) ? { agent: agents.get(id), project: null } : null,
    archive: async () => { agents.set(id, { ...agents.get(id)!, status: "closed", archivedAt: now }); return { archivedAt: now }; },
    send: async () => {},
  });
  const workspace = { id: workspaceId, projectId, projectRootPath: home, workspaceDirectory: home, workspaceKind: "checkout", projectKind: "directory", status: "done", labels: [], archivingAt: null, archivedAt: null };
  const context = { paseo: {
    hosts: {
      list: async () => ({ self: { serverId: hostId }, hosts: [{ serverId: "other-host", enabled: true, status: "online" }] }),
      client: async () => ({ hosts: { list: async () => ({ self: { serverId: "other-host" } }) } }),
    },
    projects: { list: async () => ({ projects: [{ projectId, projectKind: "directory", projectRootPath: home }] }) },
    providers: { listModels: async (provider: string) => ({ provider, models: [{ provider, id: ai.modelId, isDefault: true }] }) },
    terminals: { list: async () => ({ entries: [] }) },
    agents: { ref, list: async () => page([...agents.values()].map(agent => ({ agent }))) },
    workspaces: { list: async () => page([workspace]), ref: (id: string) => ({ id, current: () => id === workspaceId ? workspace : null, refresh: async () => id === workspaceId ? workspace : null, agents: { create: async (options: Record<string, unknown>) => {
      creates.push(options);
      const id = options.agentId as string;
      // Paseo asks the hook while the session is being created, before the plugin has its answer.
      opened.push(await open(id, options.metadata));
      agents.set(id, { id, workspaceId, metadata: options.metadata, provider: ai.providerId, model: ai.modelId, labels: options.labels ?? {}, status: "running", archivedAt: null, activeTurn: null, pendingPermissions: [] });
      return ref(id);
    } } }) },
  } };
  const open = (agentId: string, meta: unknown, purpose = "interactive") =>
    hooks.get("agent.open.before")!({ request: { agentId, workspaceId, metadata: meta, purpose, env: { KEEP: "1" }, tools: [] } } as never, context as never);
  const call = (name: string, value: unknown) => handlers.get(name)!(value as never, context as never);
  const folders = createTempFolders({ path: base, aliases: [], uid: process.getuid!() }, home);
  const store = await teamStoreFor(context as never, hostId);
  const list = async (host = hostId) => listTeamTempFolders.output.parse(await call(listTeamTempFolders.name, { hostId: host }));
  const clean = async (id = teamId, more = {}, host = hostId) => cleanTeamTempFolder.output.parse(await call(cleanTeamTempFolder.name, { hostId: host, id, ...more }));
  const shown = async () => { const result = await list(); assert.ok(result.status === "ready"); return result.folders.find(folder => folder.teamId === teamId); };
  return { home, base, context, agents, creates, opened, open, call, folders, at: folders.paths(hostId, teamId), store, list, clean, shown,
    settled: async () => { for (let i = 0; i < 1_500; i++) { const folder = await shown(); if (folder?.state !== "cleaning") return folder!; await new Promise(resolve => setTimeout(resolve, 20)); } assert.fail("still cleaning"); } };
}

test("a team's first session gets the folder, its variables and its note, and the record never holds the path", async t => {
  const d = await daemon(t);
  await d.store.create({ id: teamId, projectId, workspaceId, composition });
  const { operations } = await teamOperationsFor(d.context as never, hostId);
  const draft = saved(await operations.startPlanner(teamId, 0));
  assert.ok(existsSync(d.at.folder));
  assert.deepEqual(d.opened[0]?.env, { KEEP: "1", ...teamTempEnv(d.at.folder) });
  assert.equal(d.opened[0]!.env!.TMPDIR, d.at.folder);
  assert.ok((d.creates[0]!.prompt as string).includes(d.at.folder));
  assert.equal("env" in d.creates[0]!, false);
  assert.equal(JSON.stringify(await d.store.get(teamId)).includes(d.at.folder), false);
  assert.equal(readFileSync(d.at.owner, "utf8").includes(d.at.folder), false);
  // Reopening after a restart asks the hook again.
  assert.equal((await d.open(draft.planner!.agentId!, metadata(draft.planner!.id, "planner")))!.env!.TMPDIR, d.at.folder);
  assert.equal((await d.shown())!.state, "active");
  assert.deepEqual(await d.clean(), { status: "not-ended" });
  // Cancelling answers without waiting for the folder, which goes by itself later.
  const cancelled = saved(await operations.command(teamId, (await d.store.get(teamId))!.revision, "cancel"));
  assert.equal(cancelled.status, "cancelled");
  assert.ok(existsSync(d.at.folder));
  assert.equal((await d.clean()).status, "started");
  assert.equal((await d.settled()).state, "deleted");
  // A restored session gets the system's own directory, not a path that is gone.
  assert.equal((await d.open(draft.planner!.agentId!, metadata(draft.planner!.id, "planner")))?.env?.TMPDIR, undefined);
});

test("RPCs: absent, remote and foreign teams, cleaning to deleted, and the record after its folder", async t => {
  const d = await daemon(t);
  await d.store.create({ id: teamId, projectId, workspaceId: null, composition });
  await d.store.create({ id: "legacy", projectId, workspaceId: null, composition });
  await d.store.mutate("legacy", null, team => ({ ...team, status: "cancelled" }));
  await d.folders.ensure(hostId, teamId, true);
  repository(join(d.at.folder, "work"));
  const ended = await d.store.mutate(teamId, null, team => ({ ...team, status: "cancelled" }));
  assert.ok(ended.status === "saved");
  assert.deepEqual(await d.clean("missing"), { status: "not-found" });
  assert.deepEqual(await d.clean("legacy"), { status: "not-found" });
  assert.deepEqual(await d.list("other-host"), { status: "remote" });
  assert.deepEqual(await d.clean(teamId, {}, "other-host"), { status: "remote" });
  assert.equal((await d.list("unknown-host")).status, "error");
  const first = await d.clean();
  assert.ok(first.status === "started" && first.folder.state === "cleaning");
  const held = await d.settled();
  assert.deepEqual([held.state, held.reasons.map(reason => reason.code)], ["held", ["git-no-remote"]]);
  const remove = async () => deleteTeamRecord.output.parse(await d.call(deleteTeamRecord.name, { hostId, id: teamId, expectedRevision: ended.team.revision }));
  assert.notEqual((await remove()).status, "deleted");
  assert.ok(await d.store.get(teamId) && existsSync(d.at.folder));
  const second = await d.clean(teamId, { confirmNoRemote: held.noRemoteToken });
  assert.ok(second.status === "started" && second.folder.state === "cleaning");
  assert.equal((await d.settled()).state, "deleted");
  assert.deepEqual(await remove(), { status: "deleted" });
  assert.equal(existsSync(d.at.owner), false);
});

test("a folder of another daemon does not block deleting this one's record", async t => {
  const d = await daemon(t);
  await d.store.create({ id: teamId, projectId, workspaceId: null, composition });
  const ended = await d.store.mutate(teamId, null, team => ({ ...team, status: "cancelled" }));
  assert.ok(ended.status === "saved");
  await createTempFolders({ path: d.base, aliases: [], uid: process.getuid!() }, "/another-daemon").ensure(hostId, teamId, true);
  assert.deepEqual(await d.call(deleteTeamRecord.name, { hostId, id: teamId, expectedRevision: ended.team.revision }), { status: "deleted" });
  assert.ok(existsSync(d.at.folder) && existsSync(d.at.owner));
});

test("the hook covers every session the record names and leaves all others alone", async t => {
  const session = (id: string, status = "idle") => ({ id, agentId: status === "creating" ? null : plannedAgentId(hostId, teamId, id), workspaceId, status, createdAt: now, ai });
  const team = { id: teamId, hostId, projectId, workspaceId, composition, worktrees: [], status: "active", planner: session("planner"), leader: session("lead"), previousLeaders: [session("old-lead")],
    members: [{ ...session("worker", "creating"), roleId: "role", parentMemberId: null, task: "Work" }] } as unknown as TeamRecord;
  const env = { TMPDIR: "/team-folder" };
  let broken: "none" | "store" | "env" = "none", reads = 0;
  let open!: Open;
  registerTeamAgentTools({ addHook: (name: string, handler: Open) => { if (name === "agent.open.before") open = handler; return () => {}; } } as never,
    async () => { if (broken === "store") throw new Error("storage"); return { store: { list: async () => { reads++; return { teams: [team] }; } }, operations: {} } as never; },
    async (_context, found) => { assert.deepEqual(found, { teamId, hostId }); if (broken === "env") throw new Error("disk"); return env; });
  const ask = (id: string, kind: string, change = {}) => open({ request: { agentId: plannedAgentId(hostId, teamId, id), workspaceId, metadata: metadata(id, kind), purpose: "interactive", env: { TMPDIR: "/mine", KEEP: "1" }, tools: [], ...change } } as never, {} as never);
  for (const [id, kind] of [["planner", "planner"], ["lead", "leader"], ["old-lead", "leader"], ["worker", "member"]] as const)
    for (const purpose of ["create", "resume"]) assert.deepEqual((await ask(id, kind, { purpose }))?.env, { TMPDIR: "/team-folder", KEEP: "1" }, id);
  assert.equal(await ask("lead", "leader", { purpose: "history" }), undefined);
  assert.equal(await ask("lead", "leader", { metadata: {} }), undefined);
  assert.equal(await ask("lead", "leader", { agentId: "copied-metadata" }), undefined);
  assert.equal(await ask("stranger", "member"), undefined);
  assert.equal(await ask("lead", "leader", { metadata: metadata("lead", "leader", "other-team") }), undefined);
  // Neither failure may stop the session from opening, nor take the other part with it.
  broken = "env";
  const tools = await ask("lead", "leader");
  assert.ok(tools!.tools.length > 0);
  assert.deepEqual(tools!.env, { TMPDIR: "/mine", KEEP: "1" });
  broken = "store";
  assert.equal(await ask("lead", "leader"), undefined);
  assert.ok(reads > 0);
});

test("the note joins the common part of a launch prompt and follows an unmarked one", () => {
  const marked = withLaunchNote(formatTeamLaunchPrompt(["Common."], ["Assignment."]), "Note.");
  assert.deepEqual(splitTeamLaunchPrompt(marked), { common: "Common.\n\nNote.", assignment: "Assignment." });
  assert.equal(withLaunchNote("Plan it.", "Note."), "Plan it.\n\nNote.");
});

test("launches prepare the folder first, say whether the team is new, and go on without it", async t => {
  const folder = mkdtempSync(join(tmpdir(), "atrium-temp-launch-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  t.mock.method(console, "warn", () => {});
  const store = createTeamStore(join(folder, "teams.json"), hostId);
  await store.create({ id: teamId, projectId, workspaceId, composition });
  const agents = new Map<string, TeamSessionObservation>(), log: string[] = [];
  let ids = 0;
  const adapter = {
    ensureTeamWorkspace: async () => workspaceId,
    async createSession(request: TeamSessionCreate) {
      log.push("create " + request.kind);
      const observation: TeamSessionObservation = { agentId: plannedAgentId(hostId, teamId, request.sessionId), workspaceId, status: "running" };
      agents.set(request.sessionId, observation);
      return observation;
    },
    reconcileSession: async (target: TeamSessionTarget) => agents.get(target.sessionId) ?? null,
    async archive(target: TeamSessionTarget) { const observation = { ...agents.get(target.sessionId)!, status: "archived" as const }; agents.set(target.sessionId, observation); return observation; },
    async stop(target: TeamSessionTarget) { return agents.get(target.sessionId)!; }, async send() {},
  } as unknown as ReturnType<typeof createTeamSessionAdapter>;
  const operations = createTeamOperations({
    hostId, store, adapter, validateScope: async () => {}, newId: () => "session-" + ++ids,
    readProviderCatalog: async () => [],
    prepareTempFolder: async (id, first) => { log.push(`prepare ${id} ${first}`); throw new Error("disk full"); },
    afterCancel: id => { log.push("cancelled " + id); },
  });
  let team = saved(await operations.startPlanner(teamId, 0));
  assert.deepEqual(log.splice(0), ["prepare team true", "create planner"]);
  agents.set(team.planner!.id, { ...agents.get(team.planner!.id)!, status: "idle" });
  team = saved(await operations.approve(teamId, team.revision));
  assert.deepEqual(log.splice(0), ["prepare team false", "create leader"]);
  const actor = { teamId, sessionId: team.leader!.id, kind: "leader" as const, agentId: team.leader!.agentId! };
  team = saved(await operations.requestMember(actor, { requestId: "build", roleId: "role", task: "Build it", placement: { kind: "team" } }));
  assert.deepEqual(log.splice(0), ["prepare team false", "create member"]);
  for (const [id, observation] of agents) if (observation.status === "running") agents.set(id, { ...observation, status: "idle" });
  // Replacing the lead is not the team's end: nothing asks for a cleanup.
  team = saved(await operations.refreshTeam(teamId));
  team = saved(await operations.command(teamId, team.revision, "pause"));
  team = saved(await operations.command(teamId, team.revision, "replace-leader"));
  assert.ok(team.previousLeaders.length === 1 && !log.some(line => line.startsWith("cancelled")));
  await store.create({ id: "draft", projectId, workspaceId, composition });
  saved(await operations.command("draft", 0, "cancel"));
  assert.equal(log.at(-1), "cancelled draft");
});

test("a member's archive and a stopped session leave a running team's folder alone", async t => {
  const d = await daemon(t);
  await d.store.create({ id: teamId, projectId, workspaceId, composition });
  await d.folders.ensure(hostId, teamId, true);
  put(join(d.at.folder, "work.txt"));
  const agentId = plannedAgentId(hostId, teamId, "lead");
  await d.store.mutate(teamId, null, team => ({ ...team, status: "starting", leader: { id: "lead", agentId: null, workspaceId, status: "creating", createdAt: now, ai } }));
  await d.store.mutate(teamId, null, team => ({ ...team, status: "active", leader: { ...team.leader!, agentId, status: "idle" },
    members: [{ id: "worker", agentId: plannedAgentId(hostId, teamId, "worker"), workspaceId, status: "archived", createdAt: now, ai, roleId: "role", task: "Work", parentMemberId: null, parentAgentId: agentId }] }));
  assert.equal((await d.shown())!.state, "active");
  assert.deepEqual(await d.clean(), { status: "not-ended" });
  assert.ok(existsSync(join(d.at.folder, "work.txt")));
  mkdirSync(join(d.at.folder, "more"));
  assert.equal((await d.shown())!.lastAttempt, null);
});
