import assert from "node:assert/strict";
import test from "node:test";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type { TeamRecord } from "../shared/team/model";
import { archiveRecordedSessions, auditArchiveState, recordedButOpen } from "../server/team/archive-audit";

const now = "2026-12-20T00:00:00.000Z";
type A = { id: string; workspaceId: string | null; cwd: string; title: string | null; archivedAt: string | null; status: string;
  activeTurn: unknown; pendingPermissions: unknown[]; parentAgentId?: string };

function harness() {
  const agents: A[] = [];
  const workspaces: Record<string, unknown>[] = [];
  const archivedAgents: string[] = [];
  const archivedWorkspaces: string[] = [];
  const page = <T>(entries: T[]) => ({ entries, pageInfo: { hasMore: false, nextCursor: null } });
  const agent = (id: string, workspaceId: string, extra: Partial<A> = {}) =>
    agents.push({ id, workspaceId, cwd: "/synthetic", title: id, archivedAt: null, status: "idle", activeTurn: null, pendingPermissions: [], ...extra });
  const workspace = (id: string, extra: Record<string, unknown> = {}) =>
    workspaces.push({ id, title: `title-${id}`, projectId: "p", workspaceDirectory: "/synthetic", workspaceKind: "local_checkout", projectKind: "git",
      status: "done", archivingAt: null, pinnedAt: null, internal: false, background: false, scripts: [], ...extra });
  const paseo = {
    agents: {
      list: async () => page(agents.map(entry => ({ agent: entry }))),
      ref: (id: string) => ({
        refresh: async () => { const found = agents.find(entry => entry.id === id); return found ? { agent: found } : null; },
        archive: async () => {
          const found = agents.find(entry => entry.id === id)!;
          found.archivedAt = now;
          archivedAgents.push(id);
          // Paseo cascades an archive to children.
          for (const child of agents) if (child.parentAgentId === id && !child.archivedAt) { child.archivedAt = now; archivedAgents.push(child.id); }
        },
      }),
    },
    workspaces: {
      list: async () => page(workspaces.filter(entry => !archivedWorkspaces.includes(entry.id as string))),
      archive: async (id: string) => { archivedWorkspaces.push(id); return { workspaceId: id, archivedAt: now, error: null }; },
    },
    terminals: { list: async () => ({ entries: [], requestId: "t" }) },
  } as unknown as PluginHandlerContext["paseo"];
  return { agents, agent, workspace, archivedAgents, archivedWorkspaces, paseo };
}

const session = (id: string, agentId: string | null, status = "idle") =>
  ({ id, agentId, workspaceId: "w", status, createdAt: now, ai: { providerId: "x", modelId: "m", thinkingOptionId: null, modeId: null } });
const team = (status: TeamRecord["status"], extra: Partial<Record<keyof TeamRecord, unknown>> = {}) =>
  ({ id: `team-${status}`, hostId: "host", status, composition: { name: `Team ${status}` }, workspaceId: null, workspaceOwnership: "shared",
    planner: null, leader: null, previousLeaders: [], members: [], worktrees: [], ...extra }) as unknown as TeamRecord;

test("an open session is reported when its team ended or its record archived it, not otherwise", () => {
  const h = harness();
  h.agent("leader", "w"); h.agent("member", "w"); h.agent("live", "w"); h.agent("done", "w", { archivedAt: now });
  const closed = team("closed", { leader: session("l", "leader"), members: [session("m", "done", "archived")] });
  const active = team("active", { leader: session("l2", "live"), members: [session("m2", "member", "archived"), session("m3", "gone", "archived")] });
  assert.deepEqual(recordedButOpen([closed, active], h.agents as never).map(row => [row.agentId, row.reason, row.teamName]), [
    ["leader", "team-ended", "Team closed"],
    ["member", "session-archived", "Team active"],
  ]);
});

test("the audit lists mismatched sessions, archivable and kept workspaces and closing teams without changing anything", async () => {
  const h = harness();
  h.workspace("empty"); h.agent("a", "empty", { archivedAt: now });
  h.workspace("pinned", { pinnedAt: now }); h.agent("b", "pinned", { archivedAt: now });
  h.workspace("open"); h.agent("leader", "open");
  const closed = team("closed", { leader: session("l", "leader") });
  const audit = await auditArchiveState(h.paseo, [closed, team("closing")]);
  assert.deepEqual(audit.sessions.map(row => row.agentId), ["leader"]);
  assert.deepEqual(audit.archivable, [{ id: "empty", name: "title-empty", worktree: false, reason: "archivable" }]);
  assert.deepEqual(audit.kept, [{ id: "pinned", name: "title-pinned", worktree: false, reason: "pinned" }]);
  assert.deepEqual(audit.closing, [{ teamId: "team-closing", teamName: "Team closing" }]);
  assert.deepEqual([h.archivedAgents, h.archivedWorkspaces], [[], []]);
});

test("repair archives ended sessions leaf first and leaves busy ones and ones with an unknown open child", async () => {
  const h = harness();
  h.agent("leader", "w"); h.agent("member", "w", { parentAgentId: "leader" });
  h.agent("busy", "w", { status: "running" });
  h.agent("parent", "w"); h.agent("stranger", "w", { parentAgentId: "parent" });
  h.agent("top", "w"); h.agent("busy-child", "w", { parentAgentId: "top", status: "running" });
  const closed = team("closed", {
    leader: session("l", "leader"),
    members: [session("m", "member"), session("b", "busy"), session("p", "parent"), session("t", "top"), session("bc", "busy-child")],
  });
  const result = await archiveRecordedSessions(h.paseo, [closed], "host");
  assert.deepEqual(h.archivedAgents, ["member", "leader"]);
  assert.deepEqual(result.archivedSessions.sort(), ["leader", "member"]);
  assert.deepEqual(result.skippedSessions.map(row => [row.agentId, row.reason]).sort(), [
    ["busy", "busy"], ["busy-child", "busy"], ["parent", "descendants"], ["top", "descendants"],
  ]);
  assert.equal(h.agents.find(agent => agent.id === "stranger")!.archivedAt, null);
});
