import assert from "node:assert/strict";
import test from "node:test";
import { createTeamDraft } from "../shared/team/lifecycle";
import { indexTeamViews, type TeamAgentView } from "../shared/team/view";
import * as viewModel from "../shared/team/view";
import { createReact, findAll, loadClient, textOf, typeName } from "./helpers/client-sandbox";

const ai = { providerId: "fixture", modelId: null, thinkingOptionId: null, modeId: null };
const time = "2026-12-09T00:00:00.000Z";
const team = {
  ...createTeamDraft({
    id: "team-1", hostId: "host", projectId: "project", workspaceId: "workspace", createdAt: time,
    composition: {
      name: "Independent team", goal: "Work", plannerAi: ai, leaderAi: ai, leaderInstructions: "",
      limits: { concurrentMembers: 5, totalMembers: 20, delegationDepth: 3 },
      roles: [{ id: "review", name: "Reviewer", instructions: "", ai, permissions: { canDelegate: false, canCreateWorktree: false } }],
    },
  }),
  status: "active" as const,
  leader: { id: "leader", agentId: "lead-agent", workspaceId: "workspace", ai, status: "idle" as const, createdAt: time },
};
const p = { muted: "#777", danger: "#f00", running: "#00f", warning: "#fa0", pressed: "#333" };

function client() {
  const { react } = createReact();
  return loadClient<{
    TeamAnnotation: (props: { view: TeamAgentView; rowTitle?: string; p: typeof p }) => unknown;
    TeamWaitingRows: (props: { team: typeof team; indent: number; p: typeof p }) => unknown;
    TeamSidebarButton: (props: { action: "create" | "manage"; onPress(): void; p: typeof p }) => unknown;
  }>("client/team/sidebar.tsx", [], {
    react,
    modules: {
      "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string, params?: { n: number }) => params ? key + ":" + params.n : key }) },
      "@getpaseo/plugin/client/ui": { Icon: "Icon" },
      "../../shared/team/rpc": { teamSnapshots: {} },
      "../../shared/team/view": viewModel,
      "./strings": { teamText: {} },
    },
  });
}

test("leader annotation displays explicit team, role and aggregate state", () => {
  const { TeamAnnotation } = client();
  const membership = indexTeamViews([team]).byAgent("host", "lead-agent")!;
  const rendered = TeamAnnotation({ view: membership, p });
  assert.equal(textOf(rendered), "Independent team · leader · waitingRole");
  assert.equal(textOf(TeamAnnotation({view: membership, rowTitle: "Independent team", p})), "leader · waitingRole");
  assert.equal(findAll(rendered, el => typeName(el) === "Icon")[0]?.props.name, "Crown");
});

test("planned roles are plain decoration rows with no press or drag targets", () => {
  const rendered = client().TeamWaitingRows({ team, indent: 24, p });
  assert.equal(textOf(rendered), "Reviewer · waitingRole");
  assert.equal(findAll(rendered, el => typeName(el) === "Pressable").length, 0);
  assert.equal(findAll(rendered, el => el.props.onPress !== undefined).length, 0);
});

test("create and manage buttons have independent accessible actions", () => {
  const model = client();
  const calls: string[] = [];
  for (const action of ["create", "manage"] as const) {
    const rendered = model.TeamSidebarButton({ action, p, onPress: () => calls.push(action) });
    const button = findAll(rendered, el => el.props.accessibilityRole === "button")[0];
    assert.equal(button.props.accessibilityLabel, action === "create" ? "createTeam" : "manageTeam");
    button.props.onPress();
  }
  assert.deepEqual(calls, ["create", "manage"]);
});
