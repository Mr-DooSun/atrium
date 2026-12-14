import assert from "node:assert/strict";
import { test } from "node:test";
import { createReact, findAll, loadClient, plain, textOf, typeName } from "./helpers/client-sandbox";
import type { AutoSession, AutoTeam } from "../client/team/auto-team-logic";
import * as logic from "../client/team/dashboard-logic";
import * as directory from "../client/team/directory-logic";
import * as graph from "../client/team/team-map-logic";
import * as status from "../client/team/status";
import * as theme from "../client/theme";

function session(id: string, role: string, parentId: string | null = "root"): AutoSession {
  return { id, parentId, hostId: "own", workspaceId: "wks-secret", title: "Title " + role, role, depth: parentId ? 1 : 0,
    status: "idle", backgroundCount: 0, subagentCount: 0, updatedAt: "2026-12-14T00:00:00Z" };
}
const team: AutoTeam = { id: "auto:internal", leader: session("root", "Main", null), members: [
  { ...session("a", "Check"), subagentCount: 2, backgroundCount: 3 },
  session("b", "Check"), { ...session("c", "Build", "a"), depth: 2, backgroundCount: 1 },
] };
const p = { background: "#ffffff" };
function setup() {
  const { react, mount } = createReact({ runEffects: true });
  const client = { useTranslation: () => ({ t: (key: string) => key }), useSettings: () => ({ status: "loading" }) };
  const modules = {
    "@getpaseo/plugin/client": client,
    "@getpaseo/plugin/client/ui": { Modal: Object.assign(function Modal() {}, { Content: "ModalContent" }), ScrollView: "ScrollView" },
    "./dashboard-logic": logic, "./directory-logic": directory, "./team-map-logic": graph, "./status": status, "../theme": theme,
    "./activity-indicator": { useMotionAllowed: () => false },
  };
  const dashboard = loadClient("client/team/dashboard.tsx", [], { react, modules });
  const mod = loadClient("client/team/auto-team-view.tsx", ["AutoOperations"], {
    react, modules: { ...modules, "./dashboard": dashboard },
  });
  return { AutoOperations: mod.AutoOperations, AutoTeamView: mod.AutoTeamView, mount };
}

test("auto operations reuse the graph, toggle, role colors and live counts without team controls", () => {
  const { AutoOperations, mount } = setup();
  const calls: unknown[] = [];
  const props = { team, p, navigation: { openAgent: (input: unknown) => calls.push(plain(input)) } };
  const h = mount(AutoOperations, props);
  const elements = (name: string) => findAll(h.tree(), el => typeName(el) === name);
  const map = () => elements("NodeGraph")[0]!.props;
  const items = map().items;
  assert.equal(items[0].roleColor, null);
  assert.equal(items[1].roleColor, theme.roleColors(p)[0]);
  assert.equal(items[1].roleColor, items[2].roleColor);
  assert.equal(items[3].roleColor, theme.roleColors(p)[1]);
  assert.equal(items[3].parentId, "a");
  assert.equal(items[1].subagents, 2);
  assert.deepEqual(findAll(h.tree(), el => el.props.accessibilityRole === "tab").map(el => el.props["aria-selected"]), [true]);
  const nodes = graph.groupMapItems(items);
  map().onOpen(nodes.find(n => n.kind === "group"));
  assert.equal(elements("Modal")[0]!.props.open, true);
  assert.deepEqual(elements("Action").map(el => el.props.label), ["openConversation", "openConversation"]);
  h.tree().props.onLayout({ nativeEvent: { layout: { width: 1100 } } });
  assert.equal(elements("Modal")[0]!.props.open, false);
  assert.equal(elements("View").filter(el => el.props.testID === "team-session-inspector").length, 1);
  elements("Action")[1]!.props.onPress();
  assert.deepEqual(calls, [{ serverId: "own", agentId: "b" }]);
  elements("MapViewToggle")[0]!.props.onChange("compact");
  const rows = elements("CompactRoleRow");
  assert.equal(rows[1]!.props.bar, items[1].roleColor);
  assert.equal(rows[1]!.props.subagentsRunning, 2);
  rows[2]!.props.onPress();
  assert.equal(elements("Action").length, 1);
  h.update({ ...props, team: { ...team, members: team.members.slice(0, 2) } });
  assert.equal(elements("Action").length, 0);
  assert.doesNotMatch(textOf(h.tree()), /wks-secret|auto:internal|configureTab|teamActions|goal|limits|worktrees/);
  assert.equal(elements("TextInput").length, 0);
});

test("a vanished team shows an inactive message and a route back without stale controls", () => {
  const { AutoTeamView, mount } = setup();
  let back = false;
  const props = { p, onBack: () => { back = true; }, team: team as AutoTeam | undefined };
  const h = mount(AutoTeamView, props);
  h.update({ ...props, team: undefined });
  assert.match(textOf(h.tree()), /autoTeamInactive/);
  assert.equal(findAll(h.tree(), el => typeName(el) === "AutoOperations").length, 0);
  findAll(h.tree(), el => typeName(el) === "Pressable")[0]!.props.onPress();
  assert.equal(back, true);
});
