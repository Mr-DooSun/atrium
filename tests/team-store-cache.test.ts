import assert from "node:assert/strict";
import fsp, { chmod, mkdtemp, readFile, rm, stat, unlink, utimes, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createTeamStore } from "../server/team/store.ts";
import { DEFAULT_TEAM_LIMITS, TeamCollectionSchema, type TeamComposition } from "../shared/team/model.ts";

const ai = { providerId: "claude-profile", modelId: "example-model", thinkingOptionId: "high", modeId: null };
const composition: TeamComposition = {
  name: "Example team", goal: "Develop a local application feature", plannerAi: ai, leaderAi: ai,
  leaderInstructions: "Coordinate the software project", limits: { ...DEFAULT_TEAM_LIMITS }, roles: [],
};
const input = { id: "team-a", projectId: "project-a", workspaceId: "workspace-a", composition };
const now = () => "2026-12-09T00:00:00.000Z";
const real = { readFile: fsp.readFile, rename: fsp.rename };

type AnyCall = (...args: unknown[]) => Promise<unknown>;
/** Replaces one fs function for this test, in the store's named import too. */
function replace(t: TestContext, name: keyof typeof real, call: AnyCall) {
  (fsp as unknown as Record<string, AnyCall>)[name] = call;
  syncBuiltinESMExports();
  t.after(() => { (fsp as unknown as Record<string, unknown>)[name] = real[name]; syncBuiltinESMExports(); });
}

async function setup(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "atrium-team-cache-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "teams.json");
  const store = createTeamStore(file, "host-a", now);
  await store.create(input);
  let reads = 0;
  replace(t, "readFile", (...args) => { if (args[0] === file) reads += 1; return (real.readFile as unknown as AnyCall)(...args); });
  /** What another process does: a new file renamed into place. */
  const replaceFile = async (name: string) => {
    const data = JSON.parse(await real.readFile(file, "utf8") as string);
    data.teams[0].composition.name = name;
    await writeFile(file + ".other", JSON.stringify(data));
    await real.rename(file + ".other", file);
  };
  const nameNow = async () => (await store.get(input.id))!.composition.name;
  return { file, store, replaceFile, nameNow, reads: () => reads };
}

test("an unchanged file is read once, also after our own write and by another store of the same file", async t => {
  const { file, store, reads } = await setup(t);
  await store.saveDraft(input.id, 0, { ...composition, name: "Updated" });
  await store.list();
  assert.equal((await createTeamStore(file, "host-a", now).get(input.id))!.composition.name, "Updated");
  assert.equal(reads(), 0, "the write already knows what the file holds");
  await assert.rejects(createTeamStore(file, "host-b", now).list(), /storage-corrupt/);
});

test("what a write remembers equals what the file reads back as", async t => {
  const { file, store } = await setup(t);
  await store.mutate(input.id, 0, team => ({ ...team, origin: undefined, composition: { ...team.composition, nameSource: undefined } }));
  assert.deepStrictEqual(await store.list(), TeamCollectionSchema.parse(JSON.parse(await readFile(file, "utf8"))));
});

test("a file replaced or edited by another process is read again", async t => {
  const { file, store, replaceFile, nameNow } = await setup(t);
  await replaceFile("Replaced team");
  assert.equal(await nameNow(), "Replaced team");
  // An edit in place that keeps the size and puts the time back still moves ctime.
  const before = await stat(file);
  await writeFile(file, (await readFile(file, "utf8")).replace("Replaced team", "Changed teams"));
  await utimes(file, before.atime, before.mtime);
  assert.equal(await nameNow(), "Changed teams");
  // The next write builds on the other process's record, not on the remembered one.
  await store.mutate(input.id, null, team => ({ ...team, composition: { ...team.composition, goal: "Another goal" } }));
  assert.equal(await nameNow(), "Changed teams");
});

test("a remembered file that breaks, disappears or cannot be read is not served from memory", async t => {
  const { file, store } = await setup(t);
  const good = await readFile(file, "utf8");
  await writeFile(file, "{");
  await assert.rejects(store.list(), /storage-corrupt/);
  await assert.rejects(store.mutate(input.id, null, team => team), /storage-corrupt/);
  await writeFile(file, good);
  assert.equal((await store.list()).teams.length, 1);
  if (process.platform !== "win32" && process.getuid?.() !== 0) {
    await chmod(file, 0o000);
    await assert.rejects(store.list(), /storage-unavailable/);
    await chmod(file, 0o600);
  }
  await unlink(file);
  assert.deepEqual((await store.list()).teams, []);
});

test("nobody can change what the store remembers, and a mutation gets its own copy", async t => {
  const { store } = await setup(t);
  const objects = (value: unknown): object[] => value && typeof value === "object" ? [value, ...Object.values(value).flatMap(objects)] : [];
  const frozen = (value: unknown) => objects(value).every(Object.isFrozen);
  assert.ok(frozen(await store.list()));
  assert.ok(frozen(await store.get(input.id)));
  await store.subscribe(collection => { assert.ok(frozen(collection)); }, new AbortController().signal);
  const saved = await store.mutate(input.id, 0, team => {
    team.composition.name = "Changed in place";
    team.composition.roles.length = 0;
    return team;
  });
  assert.ok(saved.status === "saved");
  // A change that is refused leaves nothing behind either.
  await assert.rejects(store.mutate(input.id, 1, team => { team.composition.name = "Refused"; team.projectId = "other"; return team; }), /invalid-team/);
  assert.equal((await store.get(input.id))!.composition.name, "Changed in place");
  // What the writer gets back shares no object with what is remembered.
  assert.ok(objects(saved.team).every(value => !Object.isFrozen(value)));
});

test("a slow read that a write overtakes does not replace what the write remembered", async t => {
  const { file, store, replaceFile, nameNow } = await setup(t);
  await replaceFile("Old"); // so that the next read goes to the file
  let release!: () => void, started!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const reading = new Promise<void>(resolve => { started = resolve; });
  let reads = 0;
  replace(t, "readFile", async (...args) => {
    const text = await (real.readFile as unknown as AnyCall)(...args);
    if (args[0] === file && ++reads === 1) { started(); await held; }
    return text;
  });
  const slow = store.list();
  await reading;
  await store.mutate(input.id, null, team => ({ ...team, composition: { ...team.composition, name: "New" } }));
  release();
  assert.equal((await slow).teams[0].composition.name, "Old");
  assert.equal(await nameNow(), "New");
  assert.equal(reads, 2, "the slow read and the write's own; nothing had to be read again");
});

test("a file another process puts in place right after our rename is not mistaken for ours", async t => {
  const { file, store, replaceFile, nameNow } = await setup(t);
  replace(t, "rename", async (from, to) => {
    await (real.rename as unknown as AnyCall)(from, to);
    if (to === file) await replaceFile("Theirs");
  });
  const saved = await store.saveDraft(input.id, 0, { ...composition, name: "Ours" });
  assert.equal(saved.status, "saved");
  assert.equal(await nameNow(), "Theirs");
});
