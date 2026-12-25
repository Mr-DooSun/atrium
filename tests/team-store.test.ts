import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { createTeamStore, teamStorePath } from "../server/team/store.ts";
import { DEFAULT_TEAM_LIMITS, type TeamCollection, type TeamComposition } from "../shared/team/model.ts";

const ai = { providerId: "claude-profile", modelId: "example-model", thinkingOptionId: "high", modeId: null };
const composition: TeamComposition = {
  name: "Example team", goal: "Develop a local application feature", plannerAi: ai, leaderAi: ai,
  leaderInstructions: "Coordinate the software project", limits: { ...DEFAULT_TEAM_LIMITS }, roles: [],
};
const input = { id: "team-a", projectId: "project-a", workspaceId: "workspace-a", composition };
const now = () => "2026-12-09T00:00:00.000Z";

async function inTemp(run: (file: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), "atrium-team-store-"));
  try { await run(join(dir, "teams.json")); }
  finally { await rm(dir, { recursive: true, force: true }); }
}

test("host-scoped atomic storage survives reload, preserves multiple teams and avoids duplicate creations", async () => inTemp(async file => {
  const store = createTeamStore(file, "host-a", now);
  assert.deepEqual(await store.list(), { version: 2, hostId: "host-a", teams: [] });
  assert.equal(await store.get("missing"), null);
  const [first, duplicate, second] = await Promise.all([
    store.create(input), createTeamStore(file, "host-a", now).create(input), store.create({ ...input, id: "team-b" }),
  ]);
  assert.equal(first.status, "saved");
  assert.equal(duplicate.status, "conflict");
  assert.equal(second.status, "saved");
  const reloaded = createTeamStore(file, "host-a");
  assert.deepEqual((await reloaded.list()).teams.map(team => team.id), ["team-a", "team-b"]);
  assert.deepEqual(await reloaded.get("team-a"), first.status === "saved" && first.team);
  assert.deepEqual(await readdir(dirname(file)), ["teams.json"]);
  await assert.rejects(createTeamStore(file, "host-b").list(), /storage-corrupt/);
  assert.notEqual(teamStorePath(dirname(file), "host-a"), teamStorePath(dirname(file), "host-b"));
  assert.equal(dirname(teamStorePath(dirname(file), "../foreign")), join(dirname(file), "atrium", "team"));
}));

test("simultaneous draft revisions yield one winner; stale writes and duplicate IDs do not replace data", async () => inTemp(async file => {
  const a = createTeamStore(file, "host-a", now);
  const b = createTeamStore(file, "host-a", now);
  await a.create(input);
  const edits = await Promise.all([
    a.saveDraft(input.id, 0, { ...composition, name: "A" }), b.saveDraft(input.id, 0, { ...composition, name: "B" }),
  ]);
  assert.deepEqual(edits.map(edit => edit.status).sort(), ["conflict", "saved"]);
  const winner = edits.find(edit => edit.status === "saved")!;
  assert.equal(winner.team.revision, 1);
  assert.deepEqual(await a.get(input.id), winner.team);
  assert.deepEqual(await b.create(input), { status: "conflict", team: winner.team });
}));

test("clone uses an explicit destination and copies configuration only, never sessions or lifecycle state", async () => inTemp(async file => {
  const store = createTeamStore(file, "host-a", now);
  await store.create(input);
  await store.mutate(input.id, 0, team => ({ ...team, status: "starting" }));
  await store.mutate(input.id, 1, team => ({ ...team, status: "active", leader: {
    id: "leader", agentId: "leader-agent", workspaceId: "workspace-a", status: "idle", createdAt: now(), ai,
  } }));
  const target = { id: "copy", sourceId: input.id, expectedRevision: 2, projectId: "project-b", name: "Clone" };
  assert.equal((await store.clone({ ...target, expectedRevision: 0 })).status, "conflict");
  const result = await store.clone(target);
  assert.equal(result.status, "saved");
  if (result.status !== "saved") return;
  assert.equal(result.team.status, "draft");
  assert.equal(result.team.projectId, "project-b");
  assert.equal(result.team.workspaceId, null);
  assert.equal(result.team.id, "copy");
  assert.equal(result.team.revision, 0);
  assert.equal(result.team.leader, null);
  assert.deepEqual(result.team.worktrees, []);
  assert.deepEqual(result.team.members, []);
  assert.deepEqual(result.team.composition, { ...composition, name: "Clone" });
  await assert.rejects(store.saveDraft(input.id, 2, composition), /not-draft/);
}));

test("mutations preserve immutable identity, lifecycle and cross-team ownership invariants", async () => inTemp(async file => {
  const store = createTeamStore(file, "host-a", now);
  await store.create(input);
  await store.create({ ...input, id: "team-b" });
  await assert.rejects(store.mutate(input.id, null, team => ({ ...team, hostId: "host-b" })), /invalid-team/);
  await assert.rejects(store.mutate(input.id, null, team => ({ ...team, id: "team-b" })), /invalid-team/);
  await assert.rejects(store.mutate(input.id, null, team => ({ ...team, status: "closed" })), /invalid-team/);
  const planner = { id: "planner", agentId: "shared-agent", workspaceId: "workspace-a", status: "idle" as const, createdAt: now(), ai };
  await store.mutate(input.id, null, team => ({ ...team, planner }));
  await assert.rejects(store.mutate("team-b", null, team => ({ ...team, planner })), /invalid-team/);
  assert.equal((await store.get("team-b"))?.revision, 0);
  assert.equal((await store.get(input.id))?.revision, 1);
}));

test("malformed and unsupported data fail closed and cannot be overwritten", async () => inTemp(async file => {
  for (const broken of ["{broken", JSON.stringify({ version: 3, hostId: "host-a", teams: [] }), JSON.stringify({ version: 1, hostId: "host-b", teams: [] })]) {
    await writeFile(file, broken);
    const store = createTeamStore(file, "host-a", now);
    await assert.rejects(store.list(), /storage-corrupt/);
    await assert.rejects(store.create(input), /storage-corrupt/);
    await assert.rejects(store.saveDraft(input.id, 0, composition), /storage-corrupt/);
    assert.equal(await readFile(file, "utf8"), broken);
  }
}));

test("version 1 records without tasks are migrated and the next write persists version 2", async () => inTemp(async file => {
  const store = createTeamStore(file, "host-a", now);
  const saved = await store.create(input);
  assert.equal(saved.status, "saved");
  const { tasks, ...legacy } = saved.team;
  assert.deepEqual(tasks, []);
  await writeFile(file, JSON.stringify({ version: 1, hostId: "host-a", teams: [legacy, { ...legacy, id: "team-b" }] }));

  const migrated = await store.list();
  assert.equal(migrated.version, 2);
  assert.deepEqual(migrated.teams, [saved.team, { ...saved.team, id: "team-b" }]);
  await store.saveDraft(input.id, 0, composition);
  const written = JSON.parse(await readFile(file, "utf8"));
  assert.equal(written.version, 2);
  assert.deepEqual(written.teams.map((team: { tasks: unknown }) => team.tasks), [[], []]);

  for (const [version, invalid] of [[1, { ...legacy, tasks: null }], [2, legacy]] as const) {
    await writeFile(file, JSON.stringify({ version, hostId: "host-a", teams: [saved.team, { ...invalid, id: "broken" }] }));
    await assert.rejects(store.list(), /storage-corrupt/);
  }
}));

test("subscriptions receive a serialized first snapshot and committed writes only until released", async () => inTemp(async file => {
  const a = createTeamStore(file, "host-a", now);
  const b = createTeamStore(file, "host-a", now);
  const controller = new AbortController();
  const seen: string[][] = [];
  const subscribed = a.subscribe(collection => {
    seen.push(collection.teams.map(team => `${team.id}:${team.revision}`));
    assert.throws(() => { collection.teams.length = 0; }, TypeError); // Frozen: no subscriber can change the store or another subscriber.
  }, controller.signal);
  await Promise.all([subscribed, b.create(input)]);
  await b.saveDraft(input.id, 0, { ...composition, name: "Updated" });
  await b.saveDraft(input.id, 0, composition); // Conflict: no event.
  controller.abort();
  await b.create({ ...input, id: "team-b" });
  assert.deepEqual(seen, [[], ["team-a:0"], ["team-a:1"]]);
  assert.equal((await a.list()).teams.length, 2);
}));

test("subscribers share one frozen snapshot, which nothing else can reach", async () => inTemp(async file => {
  const store = createTeamStore(file, "host-a", now);
  await store.create(input);
  const controller = new AbortController();
  const seen: TeamCollection[][] = [[], []];
  const failures: unknown[] = [];
  await store.subscribe(collection => {
    seen[0].push(collection);
    if (seen[0].length === 1) return;
    try { collection.teams[0].composition.name = "Changed"; } catch (error) { failures.push(error); throw error; }
  }, controller.signal);
  await store.subscribe(collection => { seen[1].push(collection); }, controller.signal);
  const saved = await store.mutate(input.id, 0, team => ({ ...team, composition: { ...team.composition, name: "Updated" } }));
  assert.equal(seen[1][1], seen[0][1]);
  assert.ok(failures[0] instanceof TypeError);
  assert.equal(seen[1][1].teams[0].composition.name, "Updated");
  // What the writer gets back stays its own to change: it shares no object with the snapshot.
  assert.ok(saved.status === "saved");
  const objects = (value: unknown): object[] => value && typeof value === "object" ? [value, ...Object.values(value).flatMap(objects)] : [];
  assert.ok(objects(seen[1][1]).every(Object.isFrozen));
  assert.ok(objects(saved.team).every(value => !Object.isFrozen(value)));
  assert.equal(seen[1][0], seen[0][0]);
  controller.abort();
}));

test("legacy terminal mutation freezes its old updatedAt as closedAt", async () => inTemp(async file => {
  const original = createTeamStore(file, "host-a", now);
  await original.create(input);
  await original.mutate(input.id, 0, team => ({ ...team, status: "cancelled" }));
  const stored = JSON.parse(await readFile(file, "utf8"));
  delete stored.teams[0].closedAt;
  await writeFile(file, JSON.stringify(stored));
  const later = createTeamStore(file, "host-a", () => "2026-12-10T00:00:00.000Z");
  const updated = await later.mutate(input.id, 1, team => ({ ...team }));
  assert.equal(updated.status, "saved");
  if (updated.status !== "saved") return;
  assert.equal(updated.team.closedAt, now());
  assert.equal(updated.team.updatedAt, "2026-12-10T00:00:00.000Z");
  assert.equal((await later.get(input.id))?.closedAt, now());
}));
