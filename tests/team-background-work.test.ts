import assert from "node:assert/strict";
import { test } from "node:test";
import { createReact, findAll, loadClient, typeName } from "./helpers/client-sandbox";
import { createTeamDraft } from "../shared/team/lifecycle";
import { DEFAULT_TEAM_LIMITS, type TeamRecord } from "../shared/team/model";
import * as logic from "../client/team/management-logic";

const scope = { hostId: "host", projectId: "project", teamId: "team", sessionId: "session", agentId: "agent", workspaceId: "workspace" };
const item = { id: "work", kind: "shell", description: null, command: "npm run dev", startedAt: "2026-12-11T00:00:00Z", canStop: true, stopToken: "exact-token" };
type Module = typeof import("../client/team/background-work");
function fakeAgent() {
  let current = [item];
  let owner = { ...scope };
  const stopped: unknown[] = [];
  const agent = {
    refresh: async () => ({ agent: { id: scope.agentId, workspaceId: scope.workspaceId, archivedAt: null, metadata: { "atrium.team.session": owner } } }),
    backgroundWork: {
      list: async () => current,
      stop: async (value: unknown) => { stopped.push(value); },
      subscribe: (listener: (items: typeof current) => void) => { listener(current); return () => {}; },
    },
  };
  return { agent, stopped, replace: (items: typeof current) => { current = items; }, changeOwner: () => { owner = { ...owner, hostId: "other" }; } };
}
test("confirmed background stop is restricted to the same agent, workspace, owner and exact live item", async () => {
  const { stopConfirmedBackgroundWork } = loadClient<Module>("client/team/background-work.tsx");
  const f = fakeAgent();
  await stopConfirmedBackgroundWork(f.agent as never, scope, item, () => true);
  assert.deepEqual(f.stopped, [item]);
  f.replace([{ ...item, stopToken: "new-token" }]);
  await assert.rejects(stopConfirmedBackgroundWork(f.agent as never, scope, item, () => true));
  f.replace([{ ...item, canStop: false }]);
  await assert.rejects(stopConfirmedBackgroundWork(f.agent as never, scope, item, () => true));
  f.replace([item]); f.changeOwner();
  await assert.rejects(stopConfirmedBackgroundWork(f.agent as never, scope, item, () => true));
  await assert.rejects(stopConfirmedBackgroundWork(f.agent as never, scope, item, () => false));
  assert.equal(f.stopped.length, 1);
});
test("background work is not stopped until the user confirms its exact command", async () => {
  const f = fakeAgent();
  const { react, mount } = createReact({ runEffects: true });
  const { AgentBackgroundWork } = loadClient<{ AgentBackgroundWork(props: unknown): unknown }>("client/team/background-work.tsx", ["AgentBackgroundWork"], {
    react, modules: {
      "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string) => key }), getPaseoClient: (host: string) => {
        assert.equal(host, scope.hostId); return { agents: { ref: (id: string) => { assert.equal(id, scope.agentId); return f.agent; } } };
      } },
      "@getpaseo/plugin/client/ui": { Modal: Object.assign("Modal", { Content: "ModalContent" }) },
    },
  });
  const h = mount(AgentBackgroundWork, { scope, title: "QA", p: {}, disabled: false });
  const actions = () => findAll(h.tree(), el => typeName(el) === "Action" && el.props.label === "backgroundStop");
  assert.equal(f.stopped.length, 0);
  actions()[0]!.props.onPress();
  assert.equal(f.stopped.length, 0);
  assert.ok(findAll(h.tree(), el => el.props.open === true).length);
  actions().at(-1)!.props.onPress();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(f.stopped.length, 1);
});
test("background section excludes foreign agents, unowned workspace IDs and sessions without work", () => {
  const ai = { providerId: "profile", modelId: null, thinkingOptionId: null, modeId: null };
  const team: TeamRecord = { ...createTeamDraft({ id: scope.teamId, hostId: scope.hostId, projectId: scope.projectId, workspaceId: scope.workspaceId, createdAt: item.startedAt,
    composition: { name: "Team", goal: "Review", plannerAi: ai, leaderAi: ai, leaderInstructions: "", limits: DEFAULT_TEAM_LIMITS, roles: [] } }),
    status: "active", leader: { id: scope.sessionId, agentId: scope.agentId, workspaceId: scope.workspaceId, status: "idle", ai, createdAt: item.startedAt } };
  const agent = { id: scope.agentId, workspaceId: scope.workspaceId, ref: { id: scope.agentId, hostId: scope.hostId }, backgroundWork: { count: 1 } };
  let agents = [agent, { ...agent, id: "unrelated", ref: { ...agent.ref, id: "unrelated" } }, { ...agent, ref: { ...agent.ref, hostId: "foreign" } }, { ...agent, workspaceId: "foreign" }, { ...agent, backgroundWork: { count: 0 } }];
  const { TeamBackgroundWork, TeamBackgroundWorkCount } = loadClient<Module>("client/team/background-work.tsx", [], {
    modules: { "@getpaseo/plugin/client": {
      useTranslation: () => ({ t: (key: string) => key }),
      useAgents: ({ where, groupBy }: { where: (agent: unknown) => boolean; groupBy?: (agent: unknown) => string }) => groupBy
        ? agents.filter(where).map(agent => ({ key: groupBy(agent), items: [agent.ref] }))
        : agents.filter(where).map(agent => agent.ref),
    }, "./management-logic": logic },
  });
  const render = () => TeamBackgroundWork({ team, p: {} as never, disabled: false });
  const rows = findAll(render(), el => typeName(el) === "AgentBackgroundWork");
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.props.scope.agentId, scope.agentId);
  assert.ok(findAll(TeamBackgroundWorkCount({ team, p: {} as never }), el => typeName(el) === "Text").length);
  agents = agents.slice(1);
  assert.equal(render(), null);
  assert.equal(TeamBackgroundWorkCount({ team, p: {} as never }), null);
});
