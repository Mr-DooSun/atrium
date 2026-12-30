import "./helpers/disposable";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { createTeamDraft } from "../shared/team/lifecycle";
import { TeamRecordSchema, type TeamRecord, type TeamSession, type TeamWorktree } from "../shared/team/model";
import { finalizeTeamClosure, inspectRecordedClosure, cleanRecordedWorktree, cleanMergedWorktrees, inspectRecordedWorktrees, ownedWorktrees, regenerableIgnored, type TeamClosureOptions } from "../server/team/cleanup";
import { TeamSdkError, plannedAgentId, plannedTeamBranch, plannedTeamWorkspaceId, plannedTeamWorktreeSlug, plannedWorktreeSlug, plannedWorktreeWorkspaceId } from "../server/team/sessions";

const hostId = "host";
const teamId = "team";
const projectId = "project";
const workspaceId = "home";
const now = "2026-12-09T00:00:00.000Z";
const ai = { providerId: "codex", modelId: "model", thinkingOptionId: null, modeId: null };
const worktreeId = "worktree";
const ownedWorkspaceId = plannedWorktreeWorkspaceId(hostId, teamId, worktreeId);
const agentId = (id: string) => plannedAgentId(hostId, teamId, id);

function git(cwd: string, ...args: string[]): string {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
    env: { ...env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null", GIT_TERMINAL_PROMPT: "0" },
  });
}

type TestAgent = {
  id: string; workspaceId: string; cwd: string; status: string; archivedAt: string | null;
  activeTurn: null; pendingPermissions: []; labels: Record<string, string>;
};
type TestWorkspace = {
  workspaceKind?: string; projectKind?: string; worktreeSlug?: string; gitRuntime?: { isPaseoOwnedWorktree: boolean; currentBranch: string }; metadata?: Record<string, unknown>;
  id: string; projectId: string; workspaceDirectory: string; projectRootPath: string; status: string; archivingAt: null;
};
type TestTerminal = { id: string; workspaceId: string; cwd: string; name: string };
function session(id: string, workspace: string, status: TeamSession["status"] = "idle"): TeamSession {
  return { id, agentId: agentId(id), workspaceId: workspace, status, createdAt: now, ai };
}

function fixture(options: { report?: boolean; withWorktree?: boolean; primary?: boolean; primaryBranch?: string } = {}) {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), "atrium-team-cleanup-")));
  const source = join(temp, "source");
  git(temp, "init", "-b", "main", source);
  // Local test-only identities, no access to real Git user configuration.
  git(source, "config", "user.name", "Synthetic Test");
  git(source, "config", "user.email", "test@example.invalid");
  git(source, "config", "commit.gpgsign", "false");
  writeFileSync(join(source, "base.txt"), "base");
  git(source, "add", "base.txt");
  git(source, "commit", "-m", "base");
  const candidateId = options.primary ? plannedTeamWorkspaceId(hostId, teamId) : ownedWorkspaceId;
  const branch = options.primary ? options.primaryBranch ?? plannedTeamBranch(hostId, teamId) : "task";
  const worktree = join(temp, options.primary ? plannedTeamWorktreeSlug(hostId, teamId) : plannedWorktreeSlug(hostId, teamId, worktreeId));
  git(source, "worktree", "add", "-b", branch, worktree);
  const owned: TeamWorktree = { id: worktreeId, workspaceId: ownedWorkspaceId, path: worktree, branch: "task", baseRef: "main", status: "created" };
  let team = TeamRecordSchema.parse({
    ...createTeamDraft({ id: teamId, hostId, projectId, workspaceId, createdAt: now, composition: {
      name: "Demo", goal: "Build software", plannerAi: ai, leaderAi: ai, leaderInstructions: "",
      limits: { concurrentMembers: 5, totalMembers: 20, delegationDepth: 3 },
      roles: [{ id: "role", name: "Developer", ai, instructions: "", permissions: { canDelegate: true, canCreateWorktree: true } }],
    } }),
    status: "closing", completionReport: options.report === false ? null : "Completed",
    leader: session("lead", workspaceId),
    members: [
      { ...session("worker", ownedWorkspaceId), roleId: "role", parentMemberId: null, task: "Work" },
      { ...session("child", ownedWorkspaceId), roleId: "role", parentMemberId: "worker", task: "Test" },
    ],
    worktrees: options.withWorktree === false ? [] : [owned],
  });
  if (options.primary) team = TeamRecordSchema.parse({
    ...team, workspaceId: candidateId, workspaceOwnership: "dedicated",
    leader: { ...team.leader!, workspaceId: candidateId },
    members: team.members.map(member => ({ ...member, workspaceId: candidateId })),
    worktrees: [],
  });
  const agents = new Map<string, TestAgent>();
  const workspaces = new Map<string, TestWorkspace>();
  for (const [id, workspace, parent] of [["lead", workspaceId, null], ["worker", ownedWorkspaceId, "lead"], ["child", ownedWorkspaceId, "worker"]] as const) {
    agents.set(agentId(id), {
      id: agentId(id), workspaceId: options.primary ? candidateId : workspace, cwd: options.primary || workspace !== workspaceId ? worktree : source,
      status: "idle", archivedAt: null, activeTurn: null, pendingPermissions: [],
      labels: parent ? { "paseo.parent-agent-id": agentId(parent) } : {},
    });
  }
  workspaces.set(workspaceId, { id: workspaceId, projectId, workspaceDirectory: source, projectRootPath: source, status: "done", archivingAt: null });
  workspaces.set(candidateId, { id: candidateId, projectId, workspaceDirectory: worktree, projectRootPath: source, status: "done", archivingAt: null,
    ...(options.primary ? { workspaceKind: "worktree", projectKind: "git", worktreeSlug: plannedTeamWorktreeSlug(hostId, teamId), gitRuntime: { isPaseoOwnedWorktree: true, currentBranch: branch },
      metadata: { "atrium.team.workspace": { version: 2, hostId, projectId, teamId, mode: "worktree", branch, baseRef: git(source, "rev-parse", "HEAD").trim() } } } : {}),
  });
  const archived: string[] = [];
  const workspaceArchives: string[] = [];
  const terminals: TestTerminal[] = [];
  let terminalLists = 0;
  let failTerminalList = false;
  let scopedTerminalOnly = false;
  let lateTerminal: TestTerminal | null = null;
  let failArchive = false;
  let loseArchiveResponse = false;
  let badPage = false;
  let paginate = false;
  let foreignTeam: TeamRecord | null = null;
  const store = {
    get: async () => structuredClone(team),
    list: async () => ({ version: 2 as const, hostId, teams: [structuredClone(team), ...(foreignTeam ? [foreignTeam] : [])] }),
    mutate: async (_id: string, revision: number | null, change: (team: TeamRecord) => TeamRecord) => {
      if (revision !== team.revision) return { status: "conflict" as const, team: structuredClone(team) };
      team = TeamRecordSchema.parse({ ...change(structuredClone(team)), revision: team.revision + 1 });
      return { status: "saved" as const, team: structuredClone(team) };
    },
  };
  const listAgents = async (options?: { page?: { cursor?: string } }) => {
    const all = [...agents.values()].map(agent => ({ agent }));
    if (badPage) return { entries: all, pageInfo: { hasMore: true, nextCursor: null } };
    if (paginate && !options?.page?.cursor) return { entries: all.slice(0, 3), pageInfo: { hasMore: true, nextCursor: "second" } };
    if (paginate) return { entries: all.slice(3), pageInfo: { hasMore: false, nextCursor: null } };
    return { entries: all, pageInfo: { hasMore: false, nextCursor: null } };
  };
  const paseo = {
    agents: { list: listAgents },
    terminals: { list: async (options?: { workspaceId?: string }) => {
      if (failTerminalList) throw new Error("Synthetic unavailable terminal collection");
      terminalLists++;
      // Simulate a terminal opening after the first complete preflight.
      if (terminalLists === 3 && lateTerminal) terminals.push(lateTerminal);
      return {
        entries: options?.workspaceId ? terminals.filter(terminal => terminal.workspaceId === options.workspaceId) :
          scopedTerminalOnly ? [] : terminals.slice(),
        requestId: "synthetic",
      };
    } },
    projects: { list: async () => ({ projects: [{ projectId, projectKind: "git", projectRootPath: source }] }) },
    workspaces: {
      list: async () => ({ entries: [...workspaces.values()], pageInfo: { hasMore: false, nextCursor: null } }),
      ref: (id: string) => ({ refresh: async () => workspaces.get(id) ?? null }),
      archive: async (id: string) => {
        workspaceArchives.push(id);
        if (failArchive) throw new Error("Synthetic failure");
        assert.equal(id, candidateId);
        git(source, "worktree", "remove", worktree);
        workspaces.delete(id);
        if (loseArchiveResponse) throw new Error("Synthetic disconnected acknowledgment");
        return { workspaceId: id, archivedAt: now, error: null };
      },
    },
  } as unknown as PluginHandlerContext["paseo"];
  const adapter: TeamClosureOptions["adapter"] = {
    reconcileSession: async target => {
      const agent = agents.get(agentId(target.sessionId));
      if (!agent) return null;
      return { agentId: agent.id, workspaceId: agent.workspaceId, status: agent.archivedAt ? "archived" : "idle" };
    },
    archive: async target => {
      const agent = agents.get(agentId(target.sessionId));
      assert.ok(agent);
      assert.equal(agent.workspaceId, target.workspaceId);
      // Simulate the adapter's leaf-only archive.
      assert.ok(![...agents.values()].some(other => !other.archivedAt && other.labels["paseo.parent-agent-id"] === agent.id));
      archived.push(target.sessionId);
      agent.archivedAt = now;
      return { agentId: agent.id, workspaceId: agent.workspaceId, status: "archived" };
    },
    reconcileWorktree: async target => {
      assert.equal(target.teamId, teamId);
      const workspace = workspaces.get(plannedWorktreeWorkspaceId(hostId, teamId, target.worktreeId));
      return workspace ? { workspaceId: workspace.id, path: workspace.workspaceDirectory } : null;
    },
  };
  const cleanupOptions = (calledHost = hostId): TeamClosureOptions => ({ store, adapter, paseo, hostId: calledHost, teamId, overrides: {
    getOwnHostId: async () => hostId,
  } });
  const inspectClosure = async () => inspectRecordedClosure(cleanupOptions(), team);
  const close = async (calledHost = hostId) => finalizeTeamClosure(cleanupOptions(calledHost));
  const clean = async () => cleanRecordedWorktree(cleanupOptions(), team, options.primary ? teamId : worktreeId, options.primary ? "primary" : "member");
  const inspect = async () => (await inspectRecordedWorktrees(cleanupOptions(), team)).find(item => item.kind === (options.primary ? "primary" : "member"))!;
  const foreign = (cwd: string, parent?: string, workspace = workspaceId, isArchived = false): TestAgent => ({
    id: "foreign", workspaceId: workspace, cwd, status: "idle", archivedAt: isArchived ? now : null, activeTurn: null,
    pendingPermissions: [], labels: parent ? { "paseo.parent-agent-id": agentId(parent) } : {},
  });
  return {
    source, worktree, candidateId, branch, agents, workspaces, terminals, archived, workspaceArchives, close, clean, inspect, inspectClosure, foreign, adapter, get team() { return team; },
    options: () => cleanupOptions(),
    failTerminalList() { failTerminalList = true; },
    scopedTerminalOnly() { scopedTerminalOnly = true; },
    openLateTerminal(terminal: TestTerminal) { lateTerminal = terminal; },
    edit(change: (team: TeamRecord) => TeamRecord) { team = TeamRecordSchema.parse(change(team)); },
    fail() { failArchive = true; },
    lostResponse() { loseArchiveResponse = true; },
    badPage() { badPage = true; },
    paginate() { paginate = true; },
    otherTeam(other: TeamRecord) { foreignTeam = other; },
    dispose() { rmSync(temp, { recursive: true, force: true }); },
  };
}

test("only a worktree the record, Paseo and its name all call the team's is one Atrium may clean in", async t => {
  const member = fixture(), primary = fixture({ primary: true });
  t.after(() => { member.dispose(); primary.dispose(); });
  const owned = (f: ReturnType<typeof fixture>) => ownedWorktrees(f.options(), f.team);
  // While the team still works, and never the checkout it was started from.
  assert.deepEqual(await owned(member), [member.worktree]);
  assert.deepEqual(await owned(primary), [primary.worktree]);
  const workspace = member.workspaces.get(member.candidateId)!;
  workspace.workspaceDirectory = member.source;
  assert.deepEqual(await owned(member), []);
  member.edit(team => ({ ...team, worktrees: team.worktrees.map(tree => ({ ...tree, path: member.source })) }));
  assert.deepEqual(await owned(member), []);
  // A team given a folder that was there before owns nothing in it.
  const own = primary.workspaces.get(primary.candidateId)!;
  const { metadata } = own;
  own.metadata = {};
  assert.deepEqual(await owned(primary), []);
  own.metadata = metadata;
  primary.edit(({ workspaceOwnership: _, ...team }) => team as TeamRecord);
  assert.deepEqual(await owned(primary), []);
});

test("closure archives owned descendants and preserves an integrated clean worktree until explicit cleanup", async t => {
  const f = fixture();
  t.after(f.dispose);
  writeFileSync(join(f.worktree, "work.txt"), "finished");
  git(f.worktree, "add", "work.txt");
  git(f.worktree, "commit", "-m", "finished");
  git(f.source, "merge", "--ff-only", "task");

  const closed = await f.close();
  assert.equal(closed.status, "closed");
  assert.deepEqual(f.archived, ["child", "worker", "lead"]);
  assert.equal(closed.worktrees[0].status, "retained");
  assert.deepEqual(f.workspaceArchives, []);
  assert.equal((await f.inspect()).state, "safe");
  const cleaned = await f.clean();
  assert.equal(cleaned.worktrees[0].status, "deleted");
  const retried = await f.clean();
  assert.deepEqual(retried, cleaned);
  assert.deepEqual(f.workspaceArchives, [ownedWorkspaceId]);
});

for (const scenario of ["dirty", "ignored", "unmerged", "self-base", "locked", "ambiguous-base", "different-repo", "assume-unchanged", "skip-worktree"] as const) {
  test(`closure retains the ${scenario} worktree`, async t => {
    const f = fixture();
    t.after(f.dispose);
    if (scenario === "dirty") writeFileSync(join(f.worktree, "untracked"), "preserve");
    if (scenario === "ignored") {
      writeFileSync(join(f.source, ".gitignore"), "ignored\n");
      git(f.source, "add", ".gitignore");
      git(f.source, "commit", "-m", "ignore");
      git(f.worktree, "merge", "--ff-only", "main");
      writeFileSync(join(f.worktree, "ignored"), "preserve");
    }
    if (scenario === "assume-unchanged" || scenario === "skip-worktree") {
      git(f.worktree, "update-index", "--" + scenario, "base.txt");
      writeFileSync(join(f.worktree, "base.txt"), "hidden change");
      assert.equal(git(f.worktree, "status", "--porcelain"), "");
    }
    if (scenario === "unmerged") {
      writeFileSync(join(f.worktree, "unmerged"), "preserve");
      git(f.worktree, "add", "unmerged");
      git(f.worktree, "commit", "-m", "unmerged");
    }
    if (scenario === "self-base") f.edit(team => ({ ...team, worktrees: team.worktrees.map(w => ({ ...w, baseRef: "task" })) }));
    if (scenario === "locked") git(f.source, "worktree", "lock", f.worktree);
    if (scenario === "ambiguous-base") git(f.source, "tag", "main");
    if (scenario === "different-repo") {
      const other = join(f.source, "other");
      git(f.source, "init", "-b", "main", other);
      f.workspaces.get(ownedWorkspaceId)!.projectRootPath = other;
    }
    const closed = await f.close();
    assert.equal(closed.status, "closed");
    assert.equal(closed.worktrees[0].status, "retained");
    assert.equal(closed.worktrees[0].path, f.worktree);
    const inspection = await f.inspect();
    assert.notEqual(inspection.state, "safe");
    if (scenario === "dirty" || scenario === "ignored") assert.equal(inspection.state, "dirty");
    if (scenario === "unmerged") assert.equal(inspection.state, "unmerged");
    await assert.rejects(f.clean(), /invalid-state/);
    assert.deepEqual(f.workspaceArchives, []);
  });
}

test("early termination archives team sessions but retains all worktree directories", async t => {
  const f = fixture({ report: false });
  t.after(f.dispose);
  const closed = await f.close();
  assert.equal(closed.status, "closed");
  assert.equal(closed.worktrees[0].status, "retained");
  assert.equal(f.workspaceArchives.length, 0);
});

test("an approved team waits for a session at work; ending it without a report or asking again does not", async t => {
  for (const [report, force, archives] of [[true, false, false], [true, true, true], [false, false, true]] as const) {
    const f = fixture({ report });
    t.after(() => f.dispose());
    const { archive } = f.adapter;
    let working = true;
    // As the real adapter does: with requireIdle it refuses a session at work.
    f.adapter.archive = async (target, requireIdle) => {
      if (requireIdle && working && target.sessionId === "child") throw new Error("at work");
      return archive(target);
    };
    const team = await finalizeTeamClosure({ ...f.options(), force });
    assert.equal(team.status, archives ? "closed" : "closing");
    assert.deepEqual(f.archived, archives ? ["child", "worker", "lead"] : []);
    working = false;
    assert.equal((await finalizeTeamClosure(f.options())).status, "closed");
  }
});

test("foreign actual descendants stop parent archive without accidentally archiving the descendant", async t => {
  const f = fixture();
  t.after(f.dispose);
  f.agents.set("foreign", f.foreign(f.source, "worker"));
  const partial = await f.close();
  assert.equal(partial.status, "closing");
  assert.deepEqual(f.archived, ["child"]);
  assert.equal(partial.members[0].status, "idle");
  assert.equal(f.workspaceArchives.length, 0);
  assert.equal(f.agents.get("foreign")?.archivedAt, null);
});

test("foreign historical agent on the same directory under a different workspace ID preserves worktree", async t => {
  const f = fixture();
  t.after(f.dispose);
  f.agents.set("foreign", f.foreign(f.worktree, undefined, "different-workspace", true));
  const closed = await f.close();
  assert.equal(closed.status, "closed");
  assert.equal(closed.worktrees[0].status, "retained");
  await assert.rejects(f.clean(), /invalid-state/);
  assert.deepEqual(f.workspaceArchives, []);
});

test("another workspace using the same path prevents worktree archive", async t => {
  const f = fixture();
  t.after(f.dispose);
  f.workspaces.set("foreign", { id: "foreign", projectId: "other-project", workspaceDirectory: f.worktree, projectRootPath: f.source, status: "done", archivingAt: null });
  const closed = await f.close();
  assert.equal(closed.worktrees[0].status, "retained");
  await assert.rejects(f.clean(), /invalid-state/);
  assert.deepEqual(f.workspaceArchives, []);
});

test("a confirmed removed session preserves identity; uncreated reservations cancel after deterministic reconciliation", async t => {
  const f = fixture();
  t.after(f.dispose);
  f.agents.delete(agentId("worker"));
  f.edit(team => ({ ...team, members: [...team.members, {
    ...session("failed", workspaceId, "creation-failed"), agentId: null, roleId: "role", parentMemberId: null, task: "Work",
  }] }));
  const closed = await f.close();
  assert.equal(closed.status, "closed");
  assert.equal(closed.members.find(m => m.id === "failed")?.status, "cancelled");
  const removed = closed.members.find(m => m.id === "worker");
  assert.equal(removed?.status, "removed");
  assert.equal(removed?.agentId, agentId("worker"));
  assert.equal(removed?.workspaceId, ownedWorkspaceId);
  assert.deepEqual([...f.archived].sort(), ["child", "lead"]);
});

test("workspace archive uncertainty retains the known path; a lost success response reconciles observed absence", async t => {
  const f = fixture();
  t.after(f.dispose);
  f.fail();
  const retained = await f.close();
  assert.equal(retained.worktrees[0].status, "retained");
  await assert.rejects(f.clean(), /invalid-state/);
  const other = fixture();
  t.after(other.dispose);
  other.lostResponse();
  await other.close();
  const removed = await other.clean();
  assert.equal(removed.status, "closed");
  assert.equal(removed.worktrees[0].status, "deleted");
});

test("incomplete global pagination refuses all archive side effects", async t => {
  const f = fixture();
  t.after(f.dispose);
  f.badPage();
  const partial = await f.close();
  assert.equal(partial.status, "closing");
  assert.deepEqual(f.archived, []);
  assert.deepEqual(f.workspaceArchives, []);
});

test("unknown-host closure fails before touching sessions or worktrees", async t => {
  const f = fixture();
  t.after(f.dispose);
  await assert.rejects(f.close("other"), /other-host/);
  assert.deepEqual(f.archived, []);
  assert.deepEqual(f.workspaceArchives, []);
});

test("failed worktree reservation without a descriptor or Git registration cancels; orphaned registration stays unresolved", async t => {
  const f = fixture();
  t.after(f.dispose);
  f.workspaces.delete(ownedWorkspaceId);
  f.edit(team => ({ ...team, worktrees: team.worktrees.map(w => ({ ...w, workspaceId: null, path: null, status: "creation-failed" })) }));
  const orphaned = await f.close();
  assert.equal(orphaned.status, "closing");
  assert.equal(orphaned.worktrees[0].status, "creation-failed");
  git(f.source, "worktree", "remove", f.worktree);
  const closed = await f.close();
  assert.equal(closed.status, "closed");
  assert.equal(closed.worktrees[0].status, "cancelled");
  assert.deepEqual(f.workspaceArchives, []);
});

test("a late created reservation is verified and archived before final closure", async t => {
  const f = fixture();
  t.after(f.dispose);
  f.edit(team => ({ ...team, members: team.members.map(m =>
    m.id === "worker" ? { ...m, status: "cancelled", agentId: null } : m) }));
  const closed = await f.close();
  assert.equal(closed.status, "closed");
  assert.equal(closed.members[0].agentId, agentId("worker"));
  assert.equal(closed.members[0].status, "archived");
  assert.deepEqual(f.archived, ["child", "worker", "lead"]);
});

test("an agent using a symlink to the worktree prevents explicit cleanup", async t => {
  const f = fixture();
  t.after(f.dispose);
  const alias = join(f.source, "alias");
  symlinkSync(f.worktree, alias, "dir");
  f.agents.set("foreign", f.foreign(alias));
  const closed = await f.close();
  assert.equal(closed.worktrees[0].status, "retained");
  await assert.rejects(f.clean(), /invalid-state/);
  assert.deepEqual(f.workspaceArchives, []);
});

test("a terminal owned by the candidate workspace blocks cleanup even with a cwd elsewhere", async t => {
  const f = fixture();
  t.after(f.dispose);
  f.terminals.push({ id: "terminal", workspaceId: ownedWorkspaceId, cwd: f.source, name: "Shell" });
  // Even if the unscoped list cannot see it, the candidate's own list must protect it.
  f.scopedTerminalOnly();
  const closed = await f.close();
  assert.equal(closed.status, "closed");
  assert.equal(closed.worktrees[0].status, "retained");
  await assert.rejects(f.clean(), /invalid-state/);
  assert.deepEqual(f.workspaceArchives, []);
});

test("a terminal in another workspace launched inside the candidate worktree or via a symlink protects it", async t => {
  const f = fixture();
  t.after(f.dispose);
  const alias = join(f.source, "terminal-alias");
  symlinkSync(f.worktree, alias, "dir");
  f.terminals.push({ id: "terminal", workspaceId, cwd: alias, name: "Shell" });
  const closed = await f.close();
  assert.equal(closed.worktrees[0].status, "retained");
  await assert.rejects(f.clean(), /invalid-state/);
  assert.deepEqual(f.workspaceArchives, []);
});

test("an unrelated terminal with a known workspace and working directory does not prevent cleanup", async t => {
  const f = fixture();
  t.after(f.dispose);
  f.terminals.push({ id: "terminal", workspaceId, cwd: f.source, name: "Shell" });
  await f.close();
  const cleaned = await f.clean();
  assert.equal(cleaned.worktrees[0].status, "deleted");
  assert.deepEqual(f.workspaceArchives, [ownedWorkspaceId]);
});

for (const scenario of ["unavailable", "unknown-workspace", "invalid-cwd", "duplicate-id"] as const) {
  test(`uncertain terminal occupancy (${scenario}) retains the worktree`, async t => {
    const f = fixture();
    t.after(f.dispose);
    const terminal = { id: "terminal", workspaceId, cwd: f.source, name: "Shell" };
    if (scenario === "unavailable") f.failTerminalList();
    if (scenario === "unknown-workspace") f.terminals.push({ ...terminal, workspaceId: "unknown" });
    if (scenario === "invalid-cwd") f.terminals.push({ ...terminal, cwd: "relative" });
    if (scenario === "duplicate-id") f.terminals.push(terminal, { ...terminal });
    const closed = await f.close();
    assert.equal(closed.status, "closed");
    assert.equal(closed.worktrees[0].status, "retained");
    await assert.rejects(f.clean(), /invalid-state/);
    assert.deepEqual(f.workspaceArchives, []);
  });
}

test("a terminal opened after the first worktree preflight blocks archive on the repeated check", async t => {
  const f = fixture();
  t.after(f.dispose);
  f.openLateTerminal({ id: "late", workspaceId, cwd: f.worktree, name: "Shell" });
  const closed = await f.close();
  assert.equal(closed.worktrees[0].status, "retained");
  await assert.rejects(f.clean(), /invalid-state/);
  assert.deepEqual(f.workspaceArchives, []);
});

test("another team owning the same candidate workspace preserves the worktree", async t => {
  const f = fixture();
  t.after(f.dispose);
  f.otherTeam({ ...f.team, id: "other-team", workspaceId: ownedWorkspaceId, members: [], leader: null, worktrees: [] });
  const closed = await f.close();
  assert.equal(closed.worktrees[0].status, "retained");
  await assert.rejects(f.clean(), /invalid-state/);
  assert.deepEqual(f.workspaceArchives, []);
});

test("inconsistent observed session identity cannot be treated as confirmed archived", async t => {
  const f = fixture();
  t.after(f.dispose);
  f.edit(team => ({ ...team, leader: { ...team.leader!, status: "archived" } }));
  f.agents.get(agentId("lead"))!.archivedAt = now;
  const before = f.adapter.reconcileSession;
  f.adapter.reconcileSession = async target => {
    if (target.sessionId === "lead") throw new Error("Synthetic ownership mismatch");
    return before(target);
  };
  const pending = await f.close();
  assert.equal(pending.status, "closing");
  assert.deepEqual(f.workspaceArchives, []);
});

test("foreign occupancy on a later SDK page also blocks explicit worktree cleanup", async t => {
  const f = fixture();
  t.after(f.dispose);
  f.agents.set("foreign", f.foreign(f.worktree));
  f.paginate();
  const closed = await f.close();
  assert.equal(closed.worktrees[0].status, "retained");
  await assert.rejects(f.clean(), /invalid-state/);
  assert.deepEqual(f.workspaceArchives, []);
});

for (const scenario of ["untracked", "ignored"] as const) test(`${scenario} submodule changes preserve a worktree even when its branch is integrated`, async t => {
  const f = fixture();
  t.after(f.dispose);
  const moduleSource = join(f.source, "..", "subrepo");
  git(f.source, "init", "-b", "main", moduleSource);
  git(moduleSource, "config", "user.name", "Synthetic Test");
  git(moduleSource, "config", "user.email", "test@example.invalid");
  writeFileSync(join(moduleSource, "tracked.txt"), "module");
  writeFileSync(join(moduleSource, ".gitignore"), "ignored\n");
  git(moduleSource, "add", "tracked.txt", ".gitignore");
  git(moduleSource, "commit", "-m", "module");
  git(f.source, "-c", "protocol.file.allow=always", "submodule", "add", moduleSource, "module");
  git(f.source, "commit", "-m", "submodule");
  git(f.worktree, "merge", "--ff-only", "main");
  git(f.worktree, "-c", "protocol.file.allow=always", "submodule", "update", "--init");
  writeFileSync(join(f.worktree, "module", scenario), "preserve");
  if (scenario === "ignored") assert.equal(git(f.worktree, "status", "--porcelain", "--ignore-submodules=none"), "");
  const closed = await f.close();
  assert.equal(closed.worktrees[0].status, "retained");
  await assert.rejects(f.clean(), /invalid-state/);
  assert.deepEqual(f.workspaceArchives, []);
});

test("an absent known session is not removed when exact lookup fails or the global listing disagrees", async t => {
  const f = fixture();
  t.after(f.dispose);
  const before = f.adapter.reconcileSession;
  f.adapter.reconcileSession = async target => target.sessionId === "worker" ? null : before(target);
  const disagree = await f.close();
  assert.equal(disagree.status, "closing");
  assert.equal(disagree.members[0].status, "idle");
  f.agents.delete(agentId("worker"));
  f.adapter.reconcileSession = async target => {
    if (target.sessionId === "worker") throw new Error("Synthetic unavailable lookup");
    return before(target);
  };
  const unavailable = await f.close();
  assert.equal(unavailable.status, "closing");
  assert.equal(unavailable.members[0].status, "idle");
  assert.deepEqual(f.workspaceArchives, []);
});

test("primary Git workspace is preserved on close, independently inspected and cleaned after merge", async t => {
  const f = fixture({ primary: true });
  t.after(f.dispose);
  writeFileSync(join(f.worktree, "result.txt"), "work");
  git(f.worktree, "add", "result.txt");
  git(f.worktree, "commit", "-m", "work");
  const closed = await f.close();
  assert.equal(closed.status, "closed");
  assert.deepEqual(f.workspaceArchives, []);
  assert.equal((await f.inspect()).state, "unmerged");
  await assert.rejects(f.clean(), /invalid-state/);
  git(f.source, "merge", "--ff-only", f.branch);
  assert.equal((await f.inspect()).state, "safe");
  const cleaned = await f.clean();
  assert.equal(cleaned.primaryWorktreeCleanup?.status, "deleted");
  assert.equal(cleaned.workspaceId, f.candidateId);
  assert.deepEqual(f.workspaceArchives, [f.candidateId]);
  assert.equal((await f.inspect()).state, "deleted");
  assert.deepEqual(await f.clean(), cleaned);
});

test("primary cleanup durable pending evidence preserves retry after lost transaction", async t => {
  const f = fixture({ primary: true });
  t.after(f.dispose);
  await f.close();
  f.edit(team => ({ ...team, primaryWorktreeCleanup: { workspaceId: f.candidateId, path: f.worktree, branch: f.branch, status: "cleaning" } }));
  // Simulate a daemon archive that completed before the final record write.
  git(f.source, "worktree", "remove", f.worktree);
  f.workspaces.delete(f.candidateId);
  const cleaned = await f.clean();
  assert.equal(cleaned.primaryWorktreeCleanup?.status, "deleted");
  assert.deepEqual(f.workspaceArchives, []);
});

test("new readable primary branch uses the same exact workspace cleanup identity as the legacy branch", async t => {
  const branch = "atrium-team/demo-" + plannedTeamWorkspaceId(hostId, teamId).slice(4, 10);
  const f = fixture({ primary: true, primaryBranch: branch });
  t.after(f.dispose);
  await f.close();
  assert.equal((await f.inspect()).state, "safe");
  const cleaned = await f.clean();
  assert.equal(cleaned.primaryWorktreeCleanup?.branch, branch);
  assert.equal((await f.inspect()).state, "deleted");
  assert.deepEqual(f.workspaceArchives, [f.candidateId]);
});

test("a user branch or matching name without ownership metadata is never a primary cleanup target", async t => {
  const ownSuffix = plannedTeamWorkspaceId(hostId, teamId).slice(4, 10);
  const foreignSuffix = (ownSuffix[0] === "a" ? "b" : "a") + ownSuffix.slice(1);
  for (const branch of ["feature/user-work", "atrium-team/demo-" + foreignSuffix, "atrium-team/demo-" + ownSuffix]) {
    const f = fixture({ primary: true, primaryBranch: branch });
    t.after(f.dispose);
    if (branch.endsWith(ownSuffix)) delete f.workspaces.get(f.candidateId)!.metadata;
    await f.close();
    assert.equal((await f.inspect()).state, "unknown");
    await assert.rejects(f.clean(), /invalid-state/);
    assert.deepEqual(f.workspaceArchives, []);
    assert.equal(git(f.worktree, "branch", "--show-current").trim(), branch);
  }
});

test("a readable primary name still requires the exact recorded branch, not just the reservation suffix", async t => {
  const suffix = plannedTeamWorkspaceId(hostId, teamId).slice(4, 10);
  const branch = "atrium-team/demo-" + suffix;
  const f = fixture({ primary: true, primaryBranch: branch });
  t.after(f.dispose);
  await f.close();
  const ws = f.workspaces.get(f.candidateId)!;
  ws.gitRuntime!.currentBranch = "atrium-team/other-" + suffix;
  assert.equal((await f.inspect()).state, "unknown");
  await assert.rejects(f.clean(), /invalid-state/);
  assert.deepEqual(f.workspaceArchives, []);
});

test("orphaned primary Git registration is not a confirmed deletion", async t => {
  const f = fixture({ primary: true });
  t.after(f.dispose);
  await f.close();
  f.edit(team => ({ ...team, primaryWorktreeCleanup: { workspaceId: f.candidateId, path: f.worktree, branch: f.branch, status: "cleaning" } }));
  rmSync(f.worktree, { recursive: true, force: true });
  f.workspaces.delete(f.candidateId);
  assert.equal((await f.inspect()).state, "unknown");
  await assert.rejects(f.clean(), /invalid-state/);
  assert.deepEqual(f.workspaceArchives, []);
});

test("closure diagnoses foreign descendants and SDK/ownership uncertainty without side effects", async t => {
  const f = fixture({ withWorktree: false });
  t.after(f.dispose);
  f.agents.set("foreign", f.foreign(f.source, "lead"));
  assert.ok((await f.inspectClosure()).some(issue => issue.sessionId === "lead" && issue.reason === "descendants"));
  const reconcile = f.adapter.reconcileSession;
  f.adapter.reconcileSession = async target => {
    if (target.sessionId === "worker") throw new TeamSdkError("ownership-mismatch");
    if (target.sessionId === "child") throw new TeamSdkError("sdk-failed");
    return reconcile(target);
  };
  const issues = await f.inspectClosure();
  assert.ok(issues.some(issue => issue.sessionId === "worker" && issue.reason === "ownership"));
  assert.ok(issues.some(issue => issue.sessionId === "child" && issue.reason === "lookup"));
  assert.equal(f.archived.length, 0);
  assert.equal(f.workspaceArchives.length, 0);
  assert.equal(f.team.revision, 0);
});

test("already archived sessions with stale team records settle without a duplicate archive", async t => {
  const f = fixture({ withWorktree: false });
  t.after(f.dispose);
  for (const agent of f.agents.values()) {
    agent.archivedAt = now;
    agent.status = "closed";
    agent.labels = {};
  }
  assert.ok((await f.inspectClosure()).every(issue => issue.reason === "pending"));
  const record = await f.close();
  assert.equal(record.status, "closed");
  assert.equal(record.members.every(session => session.status === "archived"), true);
  assert.equal(f.archived.length, 0);
  assert.equal(f.workspaceArchives.length, 0);
});

test("ignored dependency and build folders do not count as changes, an ignored file does", async t => {
  const f = fixture();
  t.after(f.dispose);
  writeFileSync(join(f.source, ".gitignore"), "node_modules/\ndist/\n.env\n");
  git(f.source, "add", ".gitignore");
  git(f.source, "commit", "-m", "ignore");
  git(f.worktree, "merge", "--ff-only", "main");
  for (const dir of ["node_modules/pkg", "dist", "packages/app/node_modules"]) {
    mkdirSync(join(f.worktree, dir), { recursive: true });
    writeFileSync(join(f.worktree, dir, "file.js"), "generated");
  }
  await f.close();
  assert.equal((await f.inspect()).state, "safe");
  writeFileSync(join(f.worktree, ".env"), "SECRET=1");
  assert.equal((await f.inspect()).state, "dirty");
});

test("a squash-merged branch is safe; a branch with changes the base lacks stays unmerged", async t => {
  const f = fixture();
  t.after(f.dispose);
  writeFileSync(join(f.worktree, "work.txt"), "one");
  git(f.worktree, "add", "work.txt");
  git(f.worktree, "commit", "-m", "one");
  writeFileSync(join(f.worktree, "work.txt"), "two");
  git(f.worktree, "commit", "-am", "two");
  await f.close();
  assert.equal((await f.inspect()).state, "unmerged");
  git(f.source, "merge", "--squash", "task");
  git(f.source, "commit", "-m", "squashed");
  // The base moving on elsewhere does not make the squashed work unmerged again.
  writeFileSync(join(f.source, "later.txt"), "later");
  git(f.source, "add", "later.txt");
  git(f.source, "commit", "-m", "later");
  assert.equal((await f.inspect()).state, "safe");
  writeFileSync(join(f.worktree, "extra.txt"), "extra");
  git(f.worktree, "add", "extra.txt");
  git(f.worktree, "commit", "-m", "extra");
  assert.equal((await f.inspect()).state, "unmerged");
});

test("an unmerged worktree is cleaned only when the user allows it, and the branch stays", async t => {
  const f = fixture();
  t.after(f.dispose);
  writeFileSync(join(f.worktree, "work.txt"), "unmerged");
  git(f.worktree, "add", "work.txt");
  git(f.worktree, "commit", "-m", "unmerged");
  const head = git(f.worktree, "rev-parse", "HEAD").trim();
  await f.close();
  await assert.rejects(f.clean(), /invalid-state/);
  const cleaned = await cleanRecordedWorktree(f.options(), f.team, worktreeId, "member", true);
  assert.equal(cleaned.worktrees[0].status, "deleted");
  assert.deepEqual(f.workspaceArchives, [ownedWorkspaceId]);
  assert.equal(git(f.source, "rev-parse", "refs/heads/task").trim(), head);
});

test("uncommitted changes are never cleaned, even when unmerged work is allowed", async t => {
  const f = fixture();
  t.after(f.dispose);
  writeFileSync(join(f.worktree, "untracked"), "preserve");
  await f.close();
  await assert.rejects(cleanRecordedWorktree(f.options(), f.team, worktreeId, "member", true), /invalid-state/);
  assert.deepEqual(f.workspaceArchives, []);
});

test("the sweep after closure removes a merged worktree and keeps an unmerged one", async t => {
  const merged = fixture();
  t.after(merged.dispose);
  writeFileSync(join(merged.worktree, "work.txt"), "done");
  git(merged.worktree, "add", "work.txt");
  git(merged.worktree, "commit", "-m", "done");
  git(merged.source, "merge", "--ff-only", "task");
  await merged.close();
  const swept = await cleanMergedWorktrees(merged.options());
  assert.equal(swept?.worktrees[0].status, "deleted");
  assert.deepEqual(merged.workspaceArchives, [ownedWorkspaceId]);

  const open = fixture();
  t.after(open.dispose);
  writeFileSync(join(open.worktree, "work.txt"), "open");
  git(open.worktree, "add", "work.txt");
  git(open.worktree, "commit", "-m", "open");
  await open.close();
  const kept = await cleanMergedWorktrees(open.options());
  assert.equal(kept?.worktrees[0].status, "retained");
  assert.deepEqual(open.workspaceArchives, []);
});

test("regenerated build output and caches are not user data; other ignored entries are", () => {
  for (const entry of ["!! node_modules/", "!! src/a/__pycache__/", "!! .ruff_cache/CACHEDIR.TAG", "!! .ruff_cache/0.15.7/",
    "!! tsconfig.tsbuildinfo", "!! packages/web/next-env.d.ts", "!! test-results/", "!! dist/assets/app.js"]) assert.equal(regenerableIgnored(entry), true, entry);
  for (const entry of ["!! .codex/state/", "!! .agents/state/run.json", "!! .claude/state/", "!! src-tauri/gen/schemas/", "!! apps/desk/src-tauri/gen/x.json"]) assert.equal(regenerableIgnored(entry), true, entry);
  for (const entry of ["!! .env", "!! .agents/", "!! .codex/config.toml", "!! .claude/settings.local.json", "?? node_modules/", "?? README.md", "!! dist"]) assert.equal(regenerableIgnored(entry), false, entry);
});

test("an unmerged branch whose commits are on a remote branch is safe: nothing is lost with the folder", async t => {
  const f = fixture();
  t.after(f.dispose);
  writeFileSync(join(f.worktree, "work.txt"), "pushed");
  git(f.worktree, "add", "work.txt");
  git(f.worktree, "commit", "-m", "pushed");
  await f.close();
  assert.equal((await f.inspect()).state, "unmerged");
  const remote = join(f.source, "..", "remote.git");
  git(f.source, "init", "--bare", remote);
  git(f.source, "remote", "add", "origin", remote);
  git(f.worktree, "push", "origin", "task");
  assert.equal((await f.inspect()).state, "safe");
});

test("a branch whose commits were cherry-picked onto the base, with the base moved on since, is safe", async t => {
  const f = fixture();
  t.after(f.dispose);
  writeFileSync(join(f.worktree, "a.txt"), "a");
  git(f.worktree, "add", "a.txt");
  git(f.worktree, "commit", "-m", "a");
  writeFileSync(join(f.worktree, "base.txt"), "changed by branch");
  git(f.worktree, "commit", "-am", "b");
  await f.close();
  assert.equal((await f.inspect()).state, "unmerged");
  git(f.source, "cherry-pick", "task~1", "task");
  // The base later edits the same line, so replaying the branch now conflicts.
  writeFileSync(join(f.source, "base.txt"), "changed again on main");
  git(f.source, "commit", "-am", "later");
  assert.equal((await f.inspect()).state, "safe");
  writeFileSync(join(f.worktree, "c.txt"), "c");
  git(f.worktree, "add", "c.txt");
  git(f.worktree, "commit", "-m", "c");
  assert.equal((await f.inspect()).state, "unmerged");
});

test("a base recorded as a commit hash is proven kept only by a remote: pushed is safe, local-only stays unknown", async t => {
  const f = fixture();
  t.after(f.dispose);
  const sha = git(f.source, "rev-parse", "HEAD").trim();
  f.edit(team => ({ ...team, worktrees: team.worktrees.map(w => ({ ...w, baseRef: sha.slice(0, 7) })) }));
  writeFileSync(join(f.worktree, "work.txt"), "work");
  git(f.worktree, "add", "work.txt");
  git(f.worktree, "commit", "-m", "work");
  await f.close();
  assert.equal((await f.inspect()).state, "unknown");
  const remote = join(f.source, "..", "remote.git");
  git(f.source, "init", "--bare", remote);
  git(f.source, "remote", "add", "origin", remote);
  git(f.worktree, "push", "origin", "task");
  assert.equal((await f.inspect()).state, "safe");
  writeFileSync(join(f.worktree, "notes.txt"), "uncommitted");
  assert.equal((await f.inspect()).state, "dirty");
});
