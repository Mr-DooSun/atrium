import "./helpers/isolated-home.ts";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { clearOwnHostId } from "../server/core/host-id.ts";
import { closeTeamTemp, registerTeam } from "../server/team/index.ts";
import { lasting } from "../server/team/lasting.ts";
import { plannedAgentId, plannedTeamBranch, plannedTeamWorkspaceId, plannedTeamWorktreeSlug } from "../server/team/sessions.ts";
import { createTeamStore, teamStorePath } from "../server/team/store.ts";
import { clearTeamHosts, resolveTeamHost } from "../server/team/team-host.ts";
import { createTempFolders, setTeamTempBase } from "../server/team/temp-folder.ts";
import { approveTeam, refreshTeam, sendTeamMessage, teamCommand } from "../shared/team/operations-rpc.ts";
import { DEFAULT_TEAM_LIMITS, type TeamRecord } from "../shared/team/model.ts";
import { createTeam, getTeam, listTeams } from "../shared/team/rpc.ts";
import { cleanTeamTempFolder } from "../shared/team/temp-rpc.ts";
import { requestScope } from "./helpers/request-scope.ts";
import { git, repository } from "./helpers/team-temp.ts";

const own = "own-host", other = "other-host", projectId = "project", teamId = "team", now = "2026-12-31T00:00:00.000Z";
const ai = { providerId: "codex", modelId: "model", thinkingOptionId: null, modeId: null };
const composition = { name: "Team", goal: "Goal", plannerAi: ai, leaderAi: ai, leaderInstructions: "", limits: { ...DEFAULT_TEAM_LIMITS }, roles: [] };
type Agent = Record<string, unknown> & { id: string; status: string; archivedAt: string | null };
type Workspace = Record<string, unknown> & { id: string; workspaceDirectory: string };

/** One daemon's API: sessions, workspaces and a project in a real repository. */
function daemon(hostId: string, source: string) {
  const agents = new Map<string, Agent>(), workspaces = new Map<string, Workspace>(), sent: string[] = [];
  const page = <T>(entries: T[]) => ({ entries, pageInfo: { hasMore: false, nextCursor: null } });
  const agent = (id: string) => ({
    id, current: () => agents.get(id) ?? null,
    refresh: async () => agents.has(id) ? { agent: agents.get(id), project: null } : null,
    archive: async () => { agents.set(id, { ...agents.get(id)!, status: "closed", archivedAt: now }); return { archivedAt: now }; },
    send: async (text: string) => { sent.push(text); },
    timeline: { refetch: async () => ({ agentId: id, entries: [], hasOlder: false }) },
  });
  const project = { projectId, projectKind: "git", projectRootPath: source };
  const api = {
    hosts: { list: async (): Promise<unknown> => ({ self: { serverId: hostId }, hosts: [] }), client: async (_id: string): Promise<unknown> => { throw new Error("no such host"); } },
    projects: { list: async () => ({ projects: [project] }) },
    providers: { listModels: async (provider: string) => ({ provider, models: [{ provider, id: ai.modelId, isDefault: true }] }) },
    terminals: { list: async () => ({ entries: [] }) },
    agents: { ref: agent, list: async () => page([...agents.values()].map(agent => ({ agent }))) },
    workspaces: {
      list: async () => page([...workspaces.values()]),
      ref: (id: string) => ({ id, current: () => workspaces.get(id) ?? null, refresh: async () => workspaces.get(id) ?? null,
        agents: { create: async (options: Record<string, unknown>) => {
          const id_ = options.agentId as string;
          agents.set(id_, { id: id_, workspaceId: id, metadata: options.metadata, provider: ai.providerId, model: ai.modelId, labels: options.labels ?? {}, status: "idle", archivedAt: null, activeTurn: null, pendingPermissions: [] });
          return agent(id_);
        } } }),
      create: async (options: Record<string, unknown>) => {
        const workspace = { id: options.workspaceId as string, projectId, projectRootPath: source, workspaceDirectory: source, workspaceKind: "checkout", projectKind: "git", status: "done", labels: [], metadata: options.metadata, archivingAt: null, archivedAt: null, internal: false, background: false };
        workspaces.set(workspace.id, workspace);
        return { id: workspace.id, refresh: async () => workspace };
      },
      archive: async (id: string) => { git(source, "worktree", "remove", workspaces.get(id)!.workspaceDirectory); workspaces.delete(id); return { workspaceId: id, archivedAt: now, error: null }; },
    },
  };
  return { api, agents, workspaces, sent };
}

/** The plugin on a daemon of Paseo 0.22 (one API for everything) or 0.23 (one for each request, and its own). */
function plugin(t: TestContext, version: "0.22" | "0.23") {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "atrium-lasting-")));
  const home = join(root, "home"), base = join(root, "user"), source = repository(join(root, "source"));
  repository(home); repository(base);
  const previous = process.env.PASEO_HOME;
  process.env.PASEO_HOME = home;
  clearOwnHostId(); clearTeamHosts(); closeTeamTemp(); setTeamTempBase(base);
  const here = daemon(own, source), there = daemon(other, source);
  here.api.hosts.list = async () => ({ self: { serverId: own }, hosts: [{ serverId: other, enabled: true, status: "online" }] });
  here.api.hosts.client = async () => there.api;
  const handlers = new Map<string, (input: never, context: never) => unknown>();
  const dispose = registerTeam({ ...(version === "0.23" ? { paseo: here.api } : {}), notifications: {},
    handle(contract: { name: string }, handler: never) { handlers.set(contract.name, handler); }, addHook() { return () => {}; } } as never);
  t.after(() => {
    dispose(); setTeamTempBase(null); clearOwnHostId(); clearTeamHosts();
    if (previous === undefined) delete process.env.PASEO_HOME; else process.env.PASEO_HOME = previous;
    rmSync(root, { recursive: true, force: true });
  });
  const call = async <T>(contract: { name: string; output: { parse(value: unknown): T } }, input: object): Promise<T> => {
    const scope = version === "0.23" ? requestScope(here.api) : { api: here.api, end() {} };
    try { return contract.output.parse(await handlers.get(contract.name)!(input as never, { paseo: scope.api } as never)); }
    finally { scope.end(); }
  };
  const store = createTeamStore(teamStorePath(home, own), own);
  const until = async (done: () => unknown, what: string) => {
    for (let i = 0; i < 1_000; i++) { if (await done()) return; await new Promise(resolve => setTimeout(resolve, 20)); }
    assert.fail(what);
  };
  return { home, base, source, here, there, call, store, until };
}
type Fixture = ReturnType<typeof plugin>;

/** An active team on this daemon, in a worktree of its own whose work is merged. */
async function localTeam(f: Fixture): Promise<TeamRecord> {
  const workspaceId = plannedTeamWorkspaceId(own, teamId), branch = plannedTeamBranch(own, teamId), slug = plannedTeamWorktreeSlug(own, teamId);
  const path = join(f.home, "worktrees", slug), agentId = plannedAgentId(own, teamId, "lead");
  git(f.source, "worktree", "add", "-q", "-b", branch, path);
  f.here.workspaces.set(workspaceId, { id: workspaceId, projectId, projectRootPath: f.source, workspaceDirectory: path, workspaceKind: "worktree", projectKind: "git", worktreeSlug: slug, status: "done", labels: [], archivingAt: null,
    gitRuntime: { isPaseoOwnedWorktree: true, currentBranch: branch }, metadata: { "atrium.team.workspace": { version: 2, hostId: own, projectId, teamId, mode: "worktree", branch, baseRef: git(f.source, "rev-parse", "HEAD").trim() } } });
  f.here.agents.set(agentId, { id: agentId, workspaceId, cwd: path, provider: ai.providerId, model: ai.modelId, status: "idle", archivedAt: null, labels: {}, pendingPermissions: [], activeTurn: null,
    metadata: { "atrium.team.session": { version: 1, hostId: own, teamId, projectId, sessionId: "lead", kind: "leader", roleId: null, ai, resolvedModelId: ai.modelId, parentAgentId: null } } });
  await f.store.create({ id: teamId, projectId, workspaceId: null, composition });
  const lead = { id: "lead", agentId: null as string | null, workspaceId, createdAt: now, ai };
  await f.store.mutate(teamId, null, team => ({ ...team, status: "starting", workspaceId, workspaceOwnership: "dedicated", leader: { ...lead, status: "creating" } }));
  const saved = await f.store.mutate(teamId, null, team => ({ ...team, status: "active", leader: { ...lead, agentId, status: "idle" } }));
  assert.ok(saved.status === "saved");
  return saved.team;
}

for (const version of ["0.22", "0.23"] as const) test(`Paseo ${version}: what goes on after the reply`, async t => {
  await t.test("listing the teams brings a session that ended elsewhere up to date", async t => {
    const f = plugin(t, version), team = await localTeam(f);
    f.here.agents.get(team.leader!.agentId!)!.archivedAt = now;
    assert.equal((await f.call(listTeams, { hostId: own })).status, "ready");
    await f.until(async () => (await f.store.get(teamId))!.leader!.status === "archived", "the record stayed as it was");
  });

  await t.test("closing removes the merged worktree and the temporary folder", async t => {
    const f = plugin(t, version), team = await localTeam(f);
    const folders = createTempFolders({ path: f.base, aliases: [], uid: process.getuid!() }, f.home), at = folders.paths(own, teamId);
    await folders.ensure(own, teamId, true);
    const path = f.here.workspaces.get(team.workspaceId!)!.workspaceDirectory;
    const closed = await f.call(teamCommand, { hostId: own, id: teamId, expectedRevision: team.revision, command: "close" });
    assert.ok(closed.status === "saved" && closed.team.status === "closed", JSON.stringify(closed));
    await f.until(async () => (await f.store.get(teamId))!.primaryWorktreeCleanup?.status === "deleted", "the worktree stayed");
    assert.equal(existsSync(path), false);
    // Asked for at once: the automatic attempt waits a few seconds.
    assert.equal((await f.call(cleanTeamTempFolder, { hostId: own, id: teamId })).status, "started");
    await f.until(() => !existsSync(at.folder), "the temporary folder stayed");
  });

  await t.test("a team on another host starts, gets messages and is watched, whichever request came first", async t => {
    const f = plugin(t, version), target = { hostId: other, id: teamId };
    assert.equal((await f.call(createTeam, { ...target, projectId, composition })).status, "saved");
    const approved = await f.call(approveTeam, { ...target, expectedRevision: 0 });
    assert.ok(approved.status === "saved" && approved.team.status === "active", JSON.stringify(approved));
    const lead = approved.team.leader!;
    // The watch has looked by now, and a request has opened a connection of its own in between.
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal((await f.call(getTeam, target)).status, "ready");
    const result = await f.call(sendTeamMessage, { ...target, sessionId: lead.id, message: "Go on.", messageId: "message" });
    assert.equal(result.status, "saved", JSON.stringify(result));
    assert.deepEqual(f.there.sent.length, 1);
    assert.equal((await f.call(refreshTeam, target)).status, "saved");
    // Nobody asks from here on: only the watch can notice.
    f.there.agents.get(lead.agentId!)!.archivedAt = now;
    const store = createTeamStore(teamStorePath(f.home, other), other);
    await f.until(async () => (await store.get(teamId))!.leader!.status === "archived", "the watch noticed nothing");
  });
});

test("a connection to another host is only shared by those who came through the same one", async t => {
  t.after(() => { clearOwnHostId(); clearTeamHosts(); });
  clearOwnHostId(); clearTeamHosts();
  let opened = 0;
  const api = { hosts: { list: async () => ({ self: { serverId: own }, hosts: [{ serverId: other, enabled: true, status: "online" }] }),
    client: async () => ({ number: ++opened, hosts: { list: async () => ({ self: { serverId: other }, hosts: [] }) } }) } };
  const first = requestScope(api), second = requestScope(api);
  const reach = async (scope: typeof first) => (await resolveTeamHost({ paseo: scope.api } as never, other)).paseo as unknown as typeof api & { number: number };
  assert.equal((await reach(first)).number, 1);
  assert.equal((await reach(second)).number, 2);
  assert.equal(await reach(second), await reach(second));
  first.end();
  // An ended request that asks again gets nothing, and takes nothing from the others.
  await assert.rejects(reach(first));
  const kept = await reach(second);
  assert.equal(kept.number, 2);
  await kept.hosts.list();
});

test("the plugin's own connection is taken only while it runs, and only where Paseo has one", () => {
  const server = (paseo?: object) => ({ ...(paseo ? { paseo } : {}), notifications: {}, handle() {}, addHook() { return () => {}; } }) as never;
  const request = { paseo: { hosts: {} }, account: "caller" } as never as { paseo: never; account: string }, mine = { hosts: {} };
  const old = registerTeam(server());
  assert.equal(lasting(request), request);
  old();
  const stop = registerTeam(server(mine));
  assert.equal(lasting(request).paseo, mine);
  assert.equal(lasting(request).account, "caller");
  stop();
  assert.equal(lasting(request), request);
});
