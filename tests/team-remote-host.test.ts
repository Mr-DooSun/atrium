import "./helpers/isolated-home.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clearOwnHostId } from "../server/core/host-id.ts";
import { clearTeamHosts, remoteCleanupOverrides, resolveTeamHost } from "../server/team/team-host.ts";
import { createTeamSessionAdapter, REMOTE_STOP_MESSAGE, plannedAgentId, TeamSdkError } from "../server/team/sessions.ts";
import { createTeamStore, TeamStoreError } from "../server/team/store.ts";
import { createTeamOperations } from "../server/team/operations.ts";
import { remoteTeamGuide } from "../server/team/tools.ts";
import { DEFAULT_TEAM_LIMITS } from "../shared/team/model.ts";
import { assertBuildOutputRule } from "./helpers/build-output.ts";

const A = "host-a", B = "host-b";
const ai = { providerId: "claude", modelId: "m1", thinkingOptionId: null, modeId: null };

function local(hosts: object[], remote: object, opened: string[] = []) {
  return { paseo: { hosts: {
    list: async () => ({ self: { serverId: A }, hosts }),
    client: async (id: string) => { opened.push(id); return remote; },
  } } };
}
const online = { serverId: B, enabled: true, status: "online" };

async function code(promise: Promise<unknown>): Promise<string> {
  try { await promise; return "resolved"; }
  catch (error) { return error instanceof TeamStoreError || error instanceof TeamSdkError ? error.code : String(error); }
}

test("the own host stays local; a connected host opens once; others are refused", async t => {
  clearOwnHostId(); clearTeamHosts();
  t.after(() => { clearOwnHostId(); clearTeamHosts(); });
  const remote = { hosts: { list: async () => ({ self: { serverId: B }, hosts: [] }) } };
  const opened: string[] = [];
  const context = local([online], remote, opened);
  const own = await resolveTeamHost(context as never, A);
  assert.equal(own.remote, false);
  assert.equal(own.paseo, context.paseo);
  const first = await resolveTeamHost(context as never, B);
  const second = await resolveTeamHost(context as never, B);
  assert.equal(first.remote, true);
  assert.equal(first.paseo, remote);
  assert.equal(second.paseo, remote);
  assert.deepEqual(opened, [B]);
  assert.equal(await code(resolveTeamHost(context as never, "host-c")), "host-mismatch");
});

test("an offline, disabled or self-misnamed host is not driven", async t => {
  t.after(() => { clearOwnHostId(); clearTeamHosts(); });
  clearOwnHostId(); clearTeamHosts();
  assert.equal(await code(resolveTeamHost(local([{ ...online, status: "offline" }], {}) as never, B)), "host-unavailable");
  clearTeamHosts();
  assert.equal(await code(resolveTeamHost(local([{ ...online, enabled: false }], {}) as never, B)), "host-mismatch");
  clearTeamHosts();
  const liar = { hosts: { list: async () => ({ self: { serverId: "host-z" }, hosts: [] }) } };
  assert.equal(await code(resolveTeamHost(local([online], liar) as never, B)), "host-mismatch");
  clearTeamHosts();
  // A daemon without connected hosts of its own rejects hosts.list: the opened connection is enough.
  const quiet = { hosts: { list: async () => { throw new Error("unsupported_capability"); } } };
  assert.equal((await resolveTeamHost(local([online], quiet) as never, B)).remote, true);
});

test("cleanup on another host never reads its paths as removed or its Git as clean", async () => {
  const overrides = remoteCleanupOverrides(B);
  assert.equal(await overrides.getOwnHostId(), B);
  await assert.rejects(overrides.statPath(), (error: NodeJS.ErrnoException) => error.code !== "ENOENT");
  await assert.rejects(overrides.realPath(), (error: NodeJS.ErrnoException) => error.code !== "ENOENT");
  const result = await overrides.runCommand();
  assert.ok(result.code !== 0 || result.spawnError);
});

function remoteDaemon() {
  const created: Record<string, unknown>[] = [];
  const workspaces: Record<string, unknown>[] = [];
  const sent: { id: string; text: string; options: Record<string, unknown> }[] = [];
  const snapshots = new Map<string, Record<string, unknown>>();
  const project = { projectId: "p", projectRootPath: "/remote/repo", projectKind: "git" };
  const workspace = (id: string, metadata: object) => ({ id, projectId: "p", workspaceDirectory: "/remote/repo", projectRootPath: "/remote/repo",
    projectKind: "git", workspaceKind: "checkout", metadata, archivingAt: null, background: false, internal: false });
  const known = new Map<string, Record<string, unknown>>();
  const paseo = {
    projects: { list: async () => ({ projects: [project] }) },
    providers: { listModels: async () => ({ provider: "claude", models: [{ provider: "claude", id: "m1", isDefault: true }] }) },
    workspaces: {
      ref: (id: string) => ({
        refresh: async () => known.get(id) ?? null,
        agents: { create: async (options: Record<string, unknown>) => {
          created.push(options);
          const snapshot = { id: options.agentId, workspaceId: id, metadata: options.metadata, provider: "claude", model: "m1", status: "running",
            labels: { ...options.labels as object, ...(options.parent ? { "paseo.parent-agent-id": options.parent } : {}) }, archivedAt: null, activeTurn: null, pendingPermissions: [] };
          snapshots.set(String(options.agentId), snapshot);
          return { id: options.agentId, current: () => snapshot, refresh: async () => ({ agent: snapshot }) };
        } },
      }),
      create: async (options: Record<string, unknown>) => {
        workspaces.push(options);
        const snapshot = workspace(String(options.workspaceId), options.metadata as object);
        known.set(String(options.workspaceId), snapshot);
        return { id: options.workspaceId, refresh: async () => snapshot };
      },
    },
    agents: { ref: (id: string) => ({
      refresh: async () => snapshots.has(id) ? { agent: snapshots.get(id) } : null,
      send: async (text: string, options: Record<string, unknown>) => { sent.push({ id, text, options }); },
    }) },
  };
  return { paseo, created, workspaces, sent, snapshots };
}

test("a remote team works in the project folder, gets the call guide, and makes no worktrees", async () => {
  const daemon = remoteDaemon();
  const adapter = createTeamSessionAdapter(daemon.paseo as never, B, {
    getOwnHostId: async () => B,
    runCommand: async () => { throw new Error("no local Git for another host"); },
    remote: { guide: kind => "GUIDE:" + kind },
  });
  const workspaceId = await adapter.ensureTeamWorkspace({ teamId: "team-1", projectId: "p", title: "Team" });
  assert.equal(daemon.workspaces.length, 1);
  assert.deepEqual((daemon.workspaces[0].source as { kind: string }).kind, "directory");
  assert.equal((daemon.workspaces[0].metadata as Record<string, { version: number }>)["atrium.team.workspace"].version, 1);

  await adapter.createSession({ teamId: "team-1", projectId: "p", sessionId: "lead-1", workspaceId, kind: "leader", ai,
    title: "Lead", prompt: "Coordinate." }).catch(() => {});
  assert.equal(daemon.created.length, 1);
  assert.equal(daemon.created[0].prompt, "Coordinate.\n\nGUIDE:leader");

  assert.equal(await code(adapter.createWorktree({ teamId: "team-1", projectId: "p", worktreeId: "w1", sourceWorkspaceId: workspaceId,
    branch: "b", baseRef: "main" } as never)), "workspace-unavailable");
});

test("the lead and a member on a host without Atrium are sent the build output rule", async t => {
  const folder = await mkdtemp(join(tmpdir(), "atrium-remote-rule-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const daemon = remoteDaemon();
  const store = createTeamStore(join(folder, "teams.json"), B);
  const role = { id: "dev", name: "Developer", instructions: "Build it.", ai, permissions: { canDelegate: false, canCreateWorktree: false } };
  await store.create({ id: "team-1", projectId: "p", workspaceId: null, composition: {
    name: "Team", goal: "Build the app.", plannerAi: ai, leaderAi: ai, leaderInstructions: "", limits: { ...DEFAULT_TEAM_LIMITS }, roles: [role] } });
  const adapter = createTeamSessionAdapter(daemon.paseo as never, B, {
    getOwnHostId: async () => B,
    runCommand: async () => { throw new Error("no local Git for another host"); },
    remote: { guide: kind => remoteTeamGuide(kind, async () => { throw new Error("not called"); }) },
  });
  const operations = createTeamOperations({ hostId: B, store, adapter, validateScope: async () => {}, readProviderCatalog: async () => [], inlineGoalImages: true });
  const started = await operations.approve("team-1", 0);
  assert.ok(started.status === "saved", JSON.stringify(started));
  const lead = started.team.leader!;
  const asked = await operations.requestMember({ teamId: "team-1", sessionId: lead.id, kind: "leader", agentId: lead.agentId! },
    { requestId: "build", roleId: "dev", task: "Build it", placement: { kind: "team" } });
  assert.ok(asked.status === "saved", JSON.stringify(asked));
  assert.equal(daemon.created.length, 2);
  for (const { prompt } of daemon.created) assertBuildOutputRule(prompt as string);
});

test("pausing a remote session interrupts its turn with a stop request instead of Paseo's CLI", async () => {
  const daemon = remoteDaemon();
  const adapter = createTeamSessionAdapter(daemon.paseo as never, B, {
    getOwnHostId: async () => B,
    runCommand: async () => { throw new Error("the CLI must not run for another host"); },
    remote: { guide: () => "" },
  });
  const target = { teamId: "team-1", projectId: "p", sessionId: "lead-1", workspaceId: "w", kind: "leader" as const, ai };
  const id = plannedAgentId(B, "team-1", "lead-1");
  daemon.snapshots.set(id, { id, workspaceId: "w", provider: "claude", model: "m1", status: "running", activeTurn: { turnId: "t" }, labels: {}, pendingPermissions: [], archivedAt: null,
    metadata: { "atrium.team.session": { version: 1, hostId: B, teamId: "team-1", projectId: "p", sessionId: "lead-1", kind: "leader", roleId: null, ai, resolvedModelId: "m1", parentAgentId: null } } });
  await adapter.stop(target).catch(() => {});
  assert.equal(daemon.sent.length, 1);
  assert.equal(daemon.sent[0].text, REMOTE_STOP_MESSAGE);
  assert.equal(daemon.sent[0].options.activeTurnBehavior, "interrupt");
});
