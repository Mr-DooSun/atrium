import "./helpers/isolated-home.ts";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { registerTeam, teamStoreFor } from "../server/team/index.ts";
import { plannedAgentId } from "../server/team/sessions.ts";
import { clearOwnHostId } from "../server/core/host-id.ts";
import { cloneTeam, createTeam, getTeam, listTeams, previewTeamOrigin, saveTeamDraft, teamSnapshots } from "../shared/team/rpc.ts";
import { DEFAULT_TEAM_LIMITS } from "../shared/team/model.ts";

const ai = { providerId: "codex-profile", modelId: "example-model", thinkingOptionId: null, modeId: null };
const composition = { name: "Team", goal: "Implement an application feature", plannerAi: ai, leaderAi: ai, leaderInstructions: "", limits: { ...DEFAULT_TEAM_LIMITS }, roles: [] };
const workspaceId = "workspace-a";
const input = { hostId: "host-a", projectId: "project-a", id: "team-a", composition };

test("team RPC schemas expose only host-scoped draft writes with strict input and revision contracts", () => {
  assert.equal(createTeam.input.safeParse(input).success, true);
  assert.equal(createTeam.input.safeParse({ ...input, workspaceId }).success, false);
  assert.equal(createTeam.input.safeParse({ ...input, status: "active" }).success, false);
  assert.equal(createTeam.input.safeParse({ ...input, hostId: "" }).success, false);
  assert.equal(createTeam.input.safeParse({ ...input, composition: { ...composition, authToken: "example" } }).success, false);
  assert.equal(saveTeamDraft.input.safeParse({ hostId: "host-a", id: "team-a", expectedRevision: -1, composition }).success, false);
  assert.equal(saveTeamDraft.input.safeParse({ hostId: "host-a", id: "team-a", expectedRevision: 0, composition, leader: {} }).success, false);
  assert.equal(cloneTeam.input.safeParse({ ...input, sourceId: "source", expectedRevision: 0 }).success, false); // No composition override.
  assert.equal(getTeam.input.safeParse({ id: "team-a" }).success, false);
  assert.equal(listTeams.input.safeParse({ hostId: "host-a" }).success, true);
  assert.equal(teamSnapshots.input.safeParse({ hostId: "host-a" }).success, true);
});

test("registered team handlers enforce exact daemon, project, and workspace before creating or modifying records", async () => {
  const home = await mkdtemp(join(tmpdir(), "atrium-team-rpc-"));
  const previous = process.env.PASEO_HOME;
  process.env.PASEO_HOME = home;
  clearOwnHostId();
  try {
    const handlers = new Map<string, (input: never, context: never) => Promise<unknown>>();
    registerTeam({ handle(contract: { name: string }, handler: never) { handlers.set(contract.name, handler); }, addHook() { return () => {}; } } as never);
    let projectReads = 0;
    let projectExists = true;
    let workspaceExists = true;
    let workspaceProject = "project-a";
    let workspaceArchiving: string | null = null;
    let workspaceArchived: string | null = null;
    let originExists = true;
    let timelineReads = 0;
    const origin = { agentId: "agent-a", context: "Only this user-approved context" };
    const context = { paseo: {
      hosts: { list: async () => ({ self: { serverId: "host-a" } }) },
      projects: { list: async () => { projectReads++; return { projects: projectExists ? [{ projectId: "project-a" }, { projectId: "project-b" }] : [] }; } },
      agents: { ref: (id: string) => ({
        refresh: async () => originExists ? { agent: { id, workspaceId } } : null,
        timeline: { refetch: async () => {
          timelineReads++;
          return { agentId: id, entries: [
            { item: { type: "user_message", text: "request" } },
            { item: { type: "reasoning", text: "hidden" } },
            { item: { type: "tool_call", text: "tool output" } },
            { item: { type: "assistant_message", text: "answer" } },
          ] };
        } },
      }) },
      workspaces: { ref: (id: string) => ({ refresh: async () => workspaceExists ? { id, projectId: workspaceProject, archivingAt: workspaceArchiving, archivedAt: workspaceArchived } : null }) },
    } };
    const call = (name: string, value: unknown) => handlers.get(name)!(value as never, context as never);
    assert.deepEqual(await call(createTeam.name, { ...input, hostId: "foreign" }), { status: "error", code: "host-mismatch" });
    assert.equal(projectReads, 0);
    assert.deepEqual(await call(createTeam.name, { ...input, projectId: "missing" }), { status: "error", code: "project-missing" });
    workspaceProject = "project-b";
    assert.deepEqual(await call(createTeam.name, { ...input, origin }), { status: "error", code: "workspace-project-mismatch" });
    workspaceProject = "project-a";
    workspaceExists = false;
    assert.deepEqual(await call(createTeam.name, { ...input, origin }), { status: "error", code: "workspace-missing" });
    workspaceExists = true;
    workspaceArchiving = "2026-12-09";
    assert.deepEqual(await call(createTeam.name, { ...input, origin }), { status: "error", code: "workspace-missing" });
    workspaceArchiving = null;
    workspaceArchived = "2026-12-09";
    assert.deepEqual(await call(createTeam.name, { ...input, origin }), { status: "error", code: "workspace-missing" });
    workspaceArchived = null;
    const previewInput = { hostId: input.hostId, projectId: input.projectId, agentId: origin.agentId };
    assert.deepEqual(await call(previewTeamOrigin.name, previewInput), { status: "ready", context: "User: request\n\nAssistant: answer" });
    assert.equal(timelineReads, 1);
    const created = createTeam.output.parse(await call(createTeam.name, { ...input, origin }));
    assert.equal(created.status, "saved");
    assert.ok(created.status === "saved");
    assert.equal(created.team.workspaceId, null);
    assert.deepEqual(created.team.origin, origin);
    originExists = false;
    // Origin is a reference only; its deletion does not invalidate a saved draft.
    const updated = saveTeamDraft.output.parse(await call(saveTeamDraft.name, { hostId: input.hostId, id: input.id, expectedRevision: 0, composition }));
    assert.ok(updated.status === "saved");
    assert.deepEqual(updated.team.origin, origin);
    assert.deepEqual(await call(previewTeamOrigin.name, previewInput), { status: "error", code: "scope-unavailable" });
    assert.equal((getTeam.output.parse(await call(getTeam.name, { hostId: "host-a", id: input.id }))).status, "ready");
    const clone = cloneTeam.output.parse(await call(cloneTeam.name, { hostId: "host-a", id: "copy", sourceId: input.id, expectedRevision: 1, projectId: "project-b" }));
    assert.equal(clone.status, "saved");
    assert.ok(clone.status === "saved");
    assert.equal(clone.team.workspaceId, null);
    assert.equal(clone.team.origin, undefined);
    projectExists = false;
    assert.deepEqual(await call(saveTeamDraft.name, { hostId: "host-a", id: input.id, expectedRevision: 1, composition }), { status: "error", code: "project-missing" });
    // History remains readable even after the underlying project's deletion.
    const listed = listTeams.output.parse(await call(listTeams.name, { hostId: "host-a" }));
    assert.equal(listed.status, "ready");
    assert.equal(listed.status === "ready" && listed.collection.teams.length, 2);
    assert.deepEqual(await call(getTeam.name, { hostId: "foreign", id: input.id }), { status: "error", code: "host-mismatch" });
  } finally {
    if (previous === undefined) delete process.env.PASEO_HOME; else process.env.PASEO_HOME = previous;
    clearOwnHostId();
    await rm(home, { recursive: true, force: true });
  }
});

test("list and subscription answer at once and reconcile existing sessions behind, without creating a replacement", async () => {
  const home = await mkdtemp(join(tmpdir(), "atrium-team-reconnect-"));
  const previous = process.env.PASEO_HOME;
  process.env.PASEO_HOME = home;
  clearOwnHostId();
  try {
    const handlers = new Map<string, (input: never, context: never) => Promise<unknown>>();
    const dispose = registerTeam({ handle(contract: { name: string }, handler: never) { handlers.set(contract.name, handler); }, addHook() { return () => {}; } } as never);
    let missing = true;
    let reads = 0;
    let hold: Promise<void> | null = null;
    let launchCalls = 0;
    const reservationId = "lead-1";
    const agentId = plannedAgentId(input.hostId, input.id, reservationId);
    const agent = {
      id: agentId, workspaceId: workspaceId, status: "idle", provider: ai.providerId,
      model: ai.modelId, labels: {}, pendingPermissions: [],
      metadata: { "atrium.team.session": {
        version: 1, hostId: input.hostId, teamId: input.id, projectId: input.projectId,
        sessionId: reservationId, kind: "leader", roleId: null, ai, resolvedModelId: ai.modelId, parentAgentId: null,
      } },
    };
    const context = { paseo: {
      hosts: { list: async () => ({ self: { serverId: input.hostId } }) },
      projects: { list: async () => ({ projects: [{ projectId: input.projectId }] }) },
      agents: {
        ref: (id: string) => ({ refresh: async () => { reads++; assert.equal(id, agentId); await hold; return missing ? null : { agent, project: null }; } }),
        create: async () => { launchCalls++; throw new Error("unexpected launch"); },
      },
      workspaces: { ref: (id: string) => ({
        refresh: async () => ({ id, projectId: input.projectId }),
        agents: { create: async () => { launchCalls++; throw new Error("unexpected launch"); } },
      }) },
    } };
    const store = await teamStoreFor(context as never, input.hostId);
    await store.create({ id: input.id, projectId: input.projectId, workspaceId: workspaceId, composition });
    await store.mutate(input.id, null, team => ({ ...team, status: "starting", leader: {
      id: reservationId, agentId: null, workspaceId: workspaceId,
      status: "creating", createdAt: team.createdAt, ai,
    } }));
    await store.mutate(input.id, null, team => ({ ...team, status: "active", leader: { ...team.leader!, agentId, status: "running" } }));
    const status = async () => (await store.get(input.id))?.leader?.status;
    const until = async (check: () => Promise<boolean>, what: string) => {
      for (let i = 0; i < 400; i++) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 5)); }
      assert.fail("timed out: " + what);
    };
    const list = async () => {
      const listed = listTeams.output.parse(await handlers.get(listTeams.name)!({ hostId: input.hostId } as never, context as never));
      assert.ok(listed.status === "ready");
      return listed.collection.teams[0].leader?.status;
    };
    // The session never answers yet, and every list still returns the saved record.
    let release!: () => void;
    hold = new Promise(resolve => { release = resolve; });
    assert.equal(await list(), "running");
    await until(async () => reads === 1, "the check starts");
    assert.equal(await list(), "running");
    assert.equal(await list(), "running");
    assert.equal(reads, 1);
    release();
    await until(async () => reads === 2, "requests during a check share one more");
    await until(async () => await status() === "missing", "the check is saved");
    hold = null;
    missing = false;
    const controller = new AbortController();
    const seen: (string | undefined)[] = [];
    handlers.get(teamSnapshots.name)!({ hostId: input.hostId } as never, {
      ...context, signal: controller.signal, push: async (event: unknown) => {
        const snapshot = teamSnapshots.event.parse(event);
        assert.ok(snapshot.status === "ready");
        seen.push(snapshot.collection.teams[0].leader?.status);
      },
    } as never);
    await until(async () => seen.at(-1) === "idle", "the stream reports the change");
    assert.deepEqual(seen, ["missing", "idle"]);
    assert.equal(reads, 3);
    assert.equal(launchCalls, 0);
    controller.abort();
    dispose();
  } finally {
    if (previous === undefined) delete process.env.PASEO_HOME; else process.env.PASEO_HOME = previous;
    clearOwnHostId();
    await rm(home, { recursive: true, force: true });
  }
});

test("record deletion is host and revision scoped, terminal only, with no session or workspace deletion", async () => {
  const home = await mkdtemp(join(tmpdir(), "atrium-team-delete-rpc-"));
  const previous = process.env.PASEO_HOME;
  process.env.PASEO_HOME = home;
  clearOwnHostId();
  try {
    const handlers = new Map<string, (input: never, context: never) => Promise<unknown>>();
    registerTeam({ handle(contract: { name: string }, handler: never) { handlers.set(contract.name, handler); }, addHook() { return () => {}; } } as never);
    const context = { paseo: {
      hosts: { list: async () => ({ self: { serverId: input.hostId } }) },
      projects: { list: async () => ({ projects: [{ projectId: input.projectId, projectKind: "directory", projectRootPath: home }] }) },
      agents: { list: async () => ({ entries: [], pageInfo: { hasMore: false, nextCursor: null } }) },
      workspaces: {
        list: async () => ({ entries: [], pageInfo: { hasMore: false, nextCursor: null } }),
        ref: () => ({ refresh: async () => null }),
        archive: async () => assert.fail("record deletion must never archive a workspace"),
      },
    } };
    const store = await teamStoreFor(context as never, input.hostId);
    await store.create({ ...input, workspaceId: null });
    await store.create({ ...input, id: "other-team", workspaceId: null });
    const call = (name: string, params: object) => handlers.get(name)!(params as never, context as never);
    const scope = { hostId: input.hostId, id: input.id };
    assert.deepEqual(await call("team.record.delete", { ...scope, expectedRevision: 0 }), { status: "error", code: "invalid-state" });
    await store.mutate(input.id, 0, team => ({ ...team, status: "cancelled" }));
    assert.equal((await store.get(input.id))?.closedAt, (await store.get(input.id))?.updatedAt);
    assert.deepEqual(await call("team.record.delete", { ...scope, hostId: "foreign", expectedRevision: 1 }), { status: "error", code: "host-mismatch" });
    const conflict = await call("team.record.delete", { ...scope, expectedRevision: 0 }) as { status: string };
    assert.equal(conflict.status, "conflict");
    assert.deepEqual(await call("team.worktree.inspect", scope), { status: "ready", worktrees: [{ id: input.id, kind: "primary", state: "not-applicable" }] });
    assert.deepEqual(await call("team.record.delete", { ...scope, expectedRevision: 1 }), { status: "deleted" });
    assert.equal(await store.get(input.id), null);
    assert.equal((await store.get("other-team"))?.status, "draft");
  } finally {
    if (previous === undefined) delete process.env.PASEO_HOME; else process.env.PASEO_HOME = previous;
    clearOwnHostId();
    await rm(home, { recursive: true, force: true });
  }
});
