import "./helpers/isolated-home.ts";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { clearOwnHostId } from "../server/core/host-id.ts";
import { registerTeam } from "../server/team/index.ts";
import { createTeamStore, teamStorePath } from "../server/team/store.ts";
import { TEAM_GOAL_IMAGE_MAX_BYTES, TEAM_GOAL_IMAGES_MAX_TOTAL_BYTES, checkTeamGoalImages } from "../shared/team/attachments.ts";
import { executeTeamArchive, previewTeamArchive } from "../shared/team/archive-rpc.ts";
import { deleteTeamRecord } from "../shared/team/operations-rpc.ts";
import { createTeam } from "../shared/team/rpc.ts";
import { composition, hostId, teamId as id } from "./helpers/team-planner.ts";

const projectId = "project";
const draft = { hostId, id, projectId, composition: composition() };
const image = { name: "../../folder\\sample.png", mimeType: "image/png" as const, data: "iVBORw0KGgo=" };

async function fixture(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), "atrium-goal-images-"));
  const previous = process.env.PASEO_HOME;
  process.env.PASEO_HOME = home;
  clearOwnHostId();
  t.after(async () => {
    if (previous === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = previous;
    clearOwnHostId();
    await rm(home, { recursive: true, force: true });
  });
  const handlers = new Map<string, (input: never, context: never) => Promise<unknown>>();
  registerTeam({ handle(contract: { name: string }, handler: never) { handlers.set(contract.name, handler); }, addHook() { return () => {}; } } as never);
  const list = async () => ({ entries: [], pageInfo: { hasMore: false, nextCursor: null } });
  const context = { paseo: {
    hosts: { list: async () => ({ self: { serverId: hostId } }) },
    projects: { list: async () => ({ projects: [{ projectId, projectKind: "directory", projectRootPath: home }] }) },
    agents: { list }, workspaces: { list, ref: () => ({ refresh: async () => null }) },
  } };
  const call = (name: string, value: unknown) => handlers.get(name)!(value as never, context as never);
  const create = async (images: unknown) => createTeam.output.parse(await call(createTeam.name, { ...draft, images }));
  const file = teamStorePath(home, hostId);
  return { file, directory: join(dirname(file), "attachments", id), call, create };
}

test("team.create rejects count, per-file and total size, MIME and malformed base64 before writing", async t => {
  const { create, directory, file } = await fixture(t);
  const atLimit = Array(4).fill({ ...image, data: Buffer.alloc(TEAM_GOAL_IMAGES_MAX_TOTAL_BYTES / 4).toString("base64") });
  const overLimit = [...atLimit, { ...image, data: "AA==" }];
  assert.equal(checkTeamGoalImages(atLimit), null);
  assert.deepEqual(checkTeamGoalImages(overLimit), { problem: "total-too-large", index: 4 });
  for (const images of [
    Array(6).fill(image), overLimit,
    [{ ...image, data: Buffer.alloc(TEAM_GOAL_IMAGE_MAX_BYTES + 1).toString("base64") }],
    [{ ...image, mimeType: "image/svg+xml" }], [{ ...image, data: "not!" }],
    [{ ...image, data: "AB==" }], [image, { ...image, data: "data:image/png;base64,iVBORw0KGgo=" }],
  ]) assert.deepEqual(await create(images), { status: "error", code: "invalid-attachment" });
  await assert.rejects(readFile(file), { code: "ENOENT" });
  await assert.rejects(readdir(directory), { code: "ENOENT" });
  assert.equal((await create(atLimit)).status, "saved");
});

test("team.create saves references only, preserves images on conflict and archive, and deletes them with the record", async t => {
  const { create, file, directory, call } = await fixture(t);
  const images = [image, { ...image, mimeType: "image/jpeg", data: "/9j/" }];
  const result = await create(images);
  assert.ok(result.status === "saved");
  const refs = result.team.goalImages!;
  assert.deepEqual(refs.map(ref => ref.path), [join(directory, "1-sample.png"), join(directory, "2-sample.jpg")]);
  const json = await readFile(file, "utf8");
  for (const [index, ref] of refs.entries()) {
    const { name, data, mimeType } = images[index];
    assert.deepEqual(ref, { name, mimeType, path: ref.path, bytes: Buffer.from(data, "base64").length });
    assert.ok(!json.includes(data));
  }
  assert.deepEqual(await create([images[1]]), { status: "conflict", team: result.team });
  const target = { hostId, id, kind: "team" };
  const preview = previewTeamArchive.output.parse(await call(previewTeamArchive.name, target));
  assert.ok(preview.status === "ready");
  const archived = executeTeamArchive.output.parse(await call(executeTeamArchive.name, { ...target, plan: preview.plan }));
  assert.ok(archived.status === "completed");
  assert.deepEqual(archived.team.goalImages, refs);
  const remove = async (expectedRevision: number) => deleteTeamRecord.output.parse(await call(deleteTeamRecord.name, { hostId, id, expectedRevision }));
  assert.equal((await remove(0)).status, "conflict");
  for (const [index, ref] of refs.entries()) assert.equal(await readFile(ref.path, "base64"), images[index].data);
  assert.deepEqual(await remove(archived.team.revision), { status: "deleted" });
  await assert.rejects(readdir(directory), { code: "ENOENT" });
});

test("failed record commit removes the newly written files", async t => {
  const { file, directory } = await fixture(t);
  // A legal file name whose UUID-suffixed temporary name exceeds the filesystem limit.
  const store = createTeamStore(join(dirname(file), "x".repeat(250)), hostId);
  const { name, mimeType, data } = image;
  await assert.rejects(store.create({ id, projectId, composition: draft.composition, workspaceId: null },
    [{ name, mimeType, content: Buffer.from(data, "base64") }]), /storage-unavailable/);
  await assert.rejects(readdir(directory), { code: "ENOENT" });
});
