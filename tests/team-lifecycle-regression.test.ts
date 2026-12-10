import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import { createTeamStore, teamStorePath } from "../server/team/store";
import { excludedTeamRows, teamSessionTitle } from "../client/team/sidebar-logic";
import type { TreeNode } from "../shared/tree";
import { indexSidebarTeamViews, indexTeamViews, teamClosedAt, teamListCategory } from "../shared/team/view";

const start = "2026-12-08T10:00:00.000Z";
const ended = "2026-12-09T10:00:00.000Z";
const current = "2026-12-10T10:00:00.000Z";
const ai = { providerId: "codex", modelId: "fixture-model", thinkingOptionId: null, modeId: null };
const composition = {
  name: "# User-defined name", goal: "Synthetic project", plannerAi: ai, leaderAi: ai,
  leaderInstructions: "", limits: { concurrentMembers: 5, totalMembers: 20, delegationDepth: 3 }, roles: [],
};

// Deliberately raw PR #89 shape, not generated via today's schema or draft factory.
// Neither workspaceOwnership nor closedAt is present in these historical records.
function legacy(id: string, hostId = "local", projectId = "project-a", closed = false) {
  return {
    id, hostId, projectId, workspaceId: "shared", composition,
    status: closed ? "closed" : "active",
    planner: { id: "planner", agentId: id + "-planner", workspaceId: "shared", status: "archived", createdAt: start, ai },
    leader: { id: "lead", agentId: id + "-leader", workspaceId: "shared", status: closed ? "archived" : "idle", createdAt: start, ai },
    previousLeaders: [], members: [], worktrees: [],
    completionReport: closed ? "Finished" : null, createdAt: start, updatedAt: ended, revision: 7,
  };
}

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "atrium-regression-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const local = teamStorePath(root, "local");
  const remote = teamStorePath(root, "remote");
  await mkdir(dirname(local), { recursive: true });
  await writeFile(local, JSON.stringify({ version: 1, hostId: "local", teams: [
    legacy("one"), legacy("two", "local", "project-a", true), legacy("other", "local", "project-b"),
  ] }));
  await writeFile(remote, JSON.stringify({ version: 1, hostId: "remote", teams: [legacy("one", "remote")] }));
  return { local, remote };
}

test("PR89 legacy records survive management classification, project sidebar indexing and store reload without migration", async t => {
  const { local, remote } = await fixture(t);
  const before = await readFile(local, "utf8");
  const store = createTeamStore(local, "local");
  const localTeams = (await store.list()).teams;
  const remoteTeams = (await createTeamStore(remote, "remote").list()).teams;
  const view = indexTeamViews([...localTeams, ...remoteTeams]);
  assert.deepEqual(localTeams.map(teamListCategory), ["operating", "ended", "operating"]);
  assert.equal(teamClosedAt(localTeams[0]), null);
  assert.equal(teamClosedAt(localTeams[1]), ended);
  assert.deepEqual(view.inProject("local", "project-a").map(team => team.id), ["one"]);
  assert.deepEqual(view.inProject("local", "project-b").map(team => team.id), ["other"]);
  assert.equal(view.byAgent("local", "two-leader"), undefined);
  assert.equal(view.byAgent("local", "one-planner"), undefined);
  assert.equal(view.byAgent("local", "one-leader")?.team.hostId, "local");
  assert.equal(view.byAgent("remote", "one-leader")?.team.hostId, "remote");
  assert.equal(view.byAgent("local", "ordinary-#-origin"), undefined);
  assert.equal(localTeams[0].composition.name, "# User-defined name");
  assert.equal(await readFile(local, "utf8"), before);
  assert.deepEqual(await createTeamStore(local, "local").list(), await store.list());
});

test("cloning an ended legacy team is configuration-only and concurrent duplicate requests cannot recreate old sessions", async t => {
  const { local, remote } = await fixture(t);
  const store = createTeamStore(local, "local", () => current);
  const original = await store.get("two");
  const remoteBefore = await readFile(remote, "utf8");
  const input = { id: "copy", sourceId: "two", expectedRevision: 7, projectId: "project-b" };
  const results = await Promise.all([store.clone(input), createTeamStore(local, "local").clone(input)]);
  assert.deepEqual(results.map(r => r.status).sort(), ["conflict", "saved"]);
  const reload = createTeamStore(local, "local");
  const copy = await reload.get("copy");
  assert.ok(copy);
  assert.equal(copy.status, "draft");
  assert.equal(copy.projectId, "project-b");
  assert.equal(copy.workspaceId, null);
  assert.equal(copy.leader, null);
  assert.equal(copy.planner, null);
  assert.deepEqual(copy.members, []);
  assert.deepEqual(copy.worktrees, []);
  assert.equal(copy.closedAt, undefined);
  assert.deepEqual(copy.composition, original?.composition);
  assert.deepEqual(await reload.get("two"), original);
  assert.equal(await readFile(remote, "utf8"), remoteBefore);
});

test("partial closure persists without hiding the team; terminal closure preserves history and timestamp after reload", async t => {
  const { local, remote } = await fixture(t);
  const beforeRemote = await readFile(remote, "utf8");
  const store = createTeamStore(local, "local", () => current);
  const other = await store.get("other");
  const partial = await store.mutate("one", 7, record => ({ ...record, status: "closing" }));
  assert.equal(partial.status, "saved");
  const restart = createTeamStore(local, "local", () => current);
  const closing = await restart.get("one");
  assert.ok(closing);
  assert.equal(closing.status, "closing");
  assert.deepEqual(indexTeamViews((await restart.list()).teams).inProject("local", "project-a").map(team => team.id), ["one"]);
  assert.equal((await restart.mutate("one", 7, record => record)).status, "conflict");
  const final = await restart.mutate("one", closing.revision, record => ({
    ...record, status: "closed", leader: record.leader && { ...record.leader, status: "archived" },
  }));
  assert.equal(final.status, "saved");
  const reloaded = createTeamStore(local, "local");
  const closed = await reloaded.get("one");
  assert.ok(closed);
  assert.equal(closed.status, "closed");
  assert.equal(closed.closedAt, current);
  assert.equal(teamClosedAt(closed), current);
  assert.equal(closed.leader?.agentId, "one-leader");
  assert.equal(closed.workspaceId, "shared");
  assert.equal(indexTeamViews((await reloaded.list()).teams).inProject("local", "project-a").length, 0);
  assert.deepEqual(await reloaded.get("other"), other);
  assert.equal(await readFile(remote, "utf8"), beforeRemote);
});


test("legacy title normalization preserves a user-owned # name and sidebar exclusion retains ordinary descendants", async t => {
  const { local } = await fixture(t);
  const records = (await createTeamStore(local, "local").list()).teams;
  const sidebar = indexSidebarTeamViews(records);
  const leader = sidebar.byAgent("local", "one-leader");
  assert.ok(leader);
  assert.equal(teamSessionTitle("# # User-defined name", leader), "# User-defined name");
  assert.equal(teamSessionTitle("# User-defined name", leader), "# User-defined name");
  assert.equal(teamSessionTitle("# Deliberately renamed", leader), "# Deliberately renamed");

  const row = (key: string, children: TreeNode[] = []): TreeNode => ({ kind: "agent", key, ownsWorkspace: false, children });
  const refs = new Map(["one-planner", "two-leader", "ordinary", "one-leader"].map(id => [id, { hostId: "local", id }]));
  const workspaces = new Map([["shared", { hostId: "local", id: "shared" }]]);
  const excluded = excludedTeamRows(records, sidebar);
  assert.equal(excluded(row("one-planner"), refs, workspaces), true);
  assert.equal(excluded(row("two-leader"), refs, workspaces), true);
  assert.equal(excluded(row("ordinary"), refs, workspaces), false);
  assert.equal(excluded(row("one-leader"), refs, workspaces), false);
  assert.equal(excluded(row("two-leader", [row("ordinary")]), refs, workspaces), false);
  assert.equal(excluded({ kind: "workspace", key: "shared", agentKey: null, children: [] }, refs, workspaces), false);
});
