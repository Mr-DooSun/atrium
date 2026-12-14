// Where a team session's details open (docs/design/team-live-view.md §4): the map keeps its
// arrangement when the wide details panel opens, and the shown session or role is marked.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  compactRows, compactRowSelected, DETAILS_PANEL_GAP, DETAILS_PANEL_WIDTH, graphLayout, nodeSelected, roleSessionEntries, teamGraph,
} from "../client/team/dashboard-logic.ts";
import { createTeamDraft } from "../shared/team/lifecycle.ts";
import { DEFAULT_TEAM_LIMITS, type TeamMember, type TeamRecord, type TeamSession } from "../shared/team/model.ts";

const ai = { providerId: "codex", modelId: "model", thinkingOptionId: null, modeId: null };
const now = "2026-12-14T00:00:00.000Z";
const permissions = { canDelegate: true, canCreateWorktree: false };
const roles = ["a", "b", "c", "d", "e"].map(id => ({ id, name: id.toUpperCase(), instructions: id, ai, permissions }));
const session = (id: string, status: TeamSession["status"] = "running"): TeamSession => ({ id, workspaceId: "w", agentId: "agent-" + id, status, ai, createdAt: now });
const member = (id: string, roleId: string, parentMemberId: string | null = null, status: TeamMember["status"] = "running"): TeamMember => ({
  ...session(id), roleId, task: "Task " + id, parentMemberId, status,
});
const record = (members: TeamMember[]): TeamRecord => ({
  ...createTeamDraft({
    id: "team", hostId: "host", workspaceId: "w", projectId: "project", createdAt: now,
    composition: { name: "Team", goal: "Goal", plannerAi: ai, leaderAi: ai, leaderInstructions: "Lead", limits: { ...DEFAULT_TEAM_LIMITS }, roles },
  }), status: "active", leader: session("lead"), members,
});

test("opening the wide details panel never changes the map's arrangement", () => {
  // Five sibling members fit a branch diagram in 1100px but not in the 716px left beside the panel.
  const nodes = teamGraph(record(roles.map(role => member(role.id + "1", role.id)))).nodes;
  const reserve = DETAILS_PANEL_WIDTH + DETAILS_PANEL_GAP;
  assert.equal(graphLayout(nodes, 1100).mode, "branch");
  assert.equal(graphLayout(nodes, 1100 - reserve).mode, "rail");
  const closed = graphLayout(nodes, 1100, undefined, undefined, 1100 - reserve);
  const open = graphLayout(nodes, 1100 - reserve);
  assert.equal(closed.mode, open.mode);
  // Cards still use the real width while it is closed.
  assert.ok(closed.placements.every(({ x, width }) => x + width <= 1100));
  assert.ok(Math.max(...closed.placements.map(({ width }) => width)) > Math.max(...open.placements.map(({ width }) => width)));
  // Two-rank flow, too: chosen only when it fits beside the panel.
  const pair = teamGraph(record([member("a1", "a")])).nodes;
  assert.equal(graphLayout(pair, 900).mode, "flow");
  assert.equal(graphLayout(pair, 900, undefined, undefined, 900 - reserve).mode, graphLayout(pair, 900 - reserve).mode);
  // A wider mode width than the map is ignored.
  assert.deepEqual(graphLayout(nodes, 700, undefined, undefined, 5000), graphLayout(nodes, 700));
});

test("the shown session or role is marked on its card and its compact row", () => {
  const team = record([member("a1", "a"), member("a2", "a"), member("b1", "b")]);
  const model = teamGraph(team);
  const marked = (selection: Parameters<typeof nodeSelected>[1]) => model.nodes.filter(node => nodeSelected(node, selection)).map(node => node.id);
  assert.deepEqual(marked({ kind: "session", id: "a2" }), ["a2"]);
  assert.deepEqual(marked({ kind: "role", id: "a" }), [model.nodes.find(node => node.kind === "role-group")!.id]);
  assert.deepEqual(marked(null), []);
  const rows = compactRows(team, model);
  assert.deepEqual(rows.filter(row => compactRowSelected(row, { kind: "session", id: "a2", via: "a" })).map(row => row.key), ["role:a"]);
  assert.deepEqual(rows.filter(row => compactRowSelected(row, { kind: "role", id: "b" })).map(row => row.key), ["role:b"]);
  assert.deepEqual(rows.filter(row => compactRowSelected(row, { kind: "session", id: "lead" })).map(row => row.key), ["leader"]);
  assert.deepEqual(rows.filter(row => compactRowSelected(row, undefined)), []);
});

test("a role's details list its current sessions only", () => {
  const team = record([member("a1", "a"), member("a-old", "a", null, "archived"), member("a2", "a", "a1", "failed"), member("b1", "b")]);
  assert.deepEqual(roleSessionEntries(team, "a").map(({ session }) => session.id), ["a1", "a2"]);
  assert.deepEqual(roleSessionEntries(team, "e"), []);
});

test("a selected card is marked in the foreground color, apart from a running card, and says so on the web", async () => {
  const { createReact, findAll, loadClient } = await import("./helpers/client-sandbox.ts");
  const graphLogic = await import("../client/team/dashboard-logic.ts");
  const status = await import("../client/team/status.ts");
  const p = { foreground: "#fff", background: "#111", muted: "#888", idle: "#777", guide: "#555", hover: "#222", panel: "#1a1a1a", pressed: "#333",
    selected: "#444", running: "#0af", warning: "#fa0", danger: "#f00", success: "#0f0", worktrees: [], projects: [] };
  const { react, mount } = createReact();
  const { NodeCard } = loadClient<any>("client/team/dashboard.tsx", ["NodeCard"], { react, modules: {
    "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string) => key }), useAgents: () => [] },
    "@getpaseo/plugin/client/ui": { Icon: "Icon", ScrollView: "ScrollView" },
    "./dashboard-logic": graphLogic, "./status": status, "../provider-icons": { providerMark: () => null }, "./strings": {},
  } });
  const team = record([member("a1", "a")]);
  const entry = { kind: "member" as const, session: team.members[0]! };
  const card = (selected: boolean) => {
    const pressable = findAll(mount(NodeCard, { team, entry, p, selected, onPress() {} }).tree(), el => el.props.accessibilityRole === "button")[0]!;
    return { border: pressable.props.style({ pressed: false }).borderColor, current: pressable.props["aria-current"], state: JSON.parse(JSON.stringify(pressable.props.accessibilityState)) };
  };
  assert.deepEqual(card(false), { border: p.running, current: undefined, state: { selected: false } });
  assert.deepEqual(card(true), { border: p.foreground, current: "true", state: { selected: true } });
});
