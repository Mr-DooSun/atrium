// R-1: Paseo's app rejects a contribution whose id (or slash command name) is not /^[a-z][a-z0-9-]*$/
// (packages/app/src/plugins/evaluate.ts requireId) and a throw there fails the whole client entry, so
// no Atrium sidebar or panes. The rule (helpers/contributions.ts) is applied to what the real
// registration code contributes. Atrium Toolbox checks its own entry in its tests.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { loadClient, createReact } from "./helpers/client-sandbox.ts";
import { APP_ID_RULE, fakeClient, message } from "./helpers/contributions.ts";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

function loadEntry(warnings: unknown[][] = []) {
  const { react } = createReact();
  const globals = { console: { warn: (...args: unknown[]) => warnings.push(args), error() {}, log() {} } };
  const panes = loadClient<Any>("client/panes/index.tsx", [], {
    react, globals,
    modules: {
      "../chat-strings": { panesText: message },
      "./drop-bus": { onOpenInPanes: () => () => undefined, openInPanes() {} },
      "./store": { setPanes() {}, usePanes: () => [], watchOtherWindows: () => () => undefined },
      "./layout": { addPane: (list: unknown) => list },
    },
  });
  const badge = loadClient<Any>("client/worktree-badge-item.tsx", [], { react, globals, modules: { "./sidebar-strings": { sidebarText: message } } });
  const team = loadClient<Any>("client/team/index.tsx", [], {
    react, globals,
    modules: { "./strings": { teamText: message }, "./screen": { TeamScreen: () => null, TeamWorkspacePanel: () => null }, "./open-bus": { onOpenTeamScreen: () => () => undefined, onOpenTeamDirectory: () => () => undefined },
      "./directory": { TeamDirectoryScreen: () => null }, "./management-panel": { TeamManagementPanel: () => null }, "./panel-bus": { onOpenTeamPanel: () => () => undefined } },
  });
  const entry = loadClient<Any>("index.client.tsx", [], {
    react, globals,
    modules: {
      "./client/team/host-routes": { registerTeamHost: () => () => {} },
      "./client/nested-sidebar": { NestedSidebar: () => null },
      "./client/sidebar-strings": { sidebarText: message },
      "./client/panes": panes,
      "./client/team": team,
      "./client/team/strings": { teamText: message },
      "./client/team/external-programs": { ExternalProgramsSettings: () => null },
      "./client/worktree-badge-item": badge,
      "./client/sidebar-auto-select": { registerSidebarAutoSelect: () => () => {} },
    },
  });
  return entry.default as (client: unknown) => () => void;
}

describe("contributed ids follow the app's rule (R-1)", () => {
  test("the rule itself rejects what broke 0.3.x: dots, capitals, leading digits, underscores, empty", () => {
    for (const bad of ["atrium.worktree", "Atrium", "1panes", "_x", "a_b", "", "a b", "a/b"]) assert.equal(APP_ID_RULE.test(bad), false, bad);
    for (const ok of ["atrium", "panes-open-this", "toolbox-mcp", "worktree", "a1"]) assert.equal(APP_ID_RULE.test(ok), true, ok);
  });

  test("every item, badge, screen, command and slash command the client contributes passes it, and none throws", () => {
    const { client, contributions } = fakeClient();
    assert.doesNotThrow(() => loadEntry()(client));
    assert.ok(contributions.length >= 6, `only ${contributions.length} contributions were seen`);
    for (const { method, field, value } of contributions) {
      assert.match(String(value), APP_ID_RULE, `${method}.${field} = ${JSON.stringify(value)}`);
    }
  });

  test("the whole surface is there: sidebar view, panes entry and screen, panes commands and the badge", () => {
    const { client, contributions } = fakeClient();
    loadEntry()(client);
    const idsOf = (method: string) => contributions.filter((c) => c.method === method).map((c) => c.value).sort();
    assert.deepEqual(idsOf("addSidebarView"), ["atrium"]);
    assert.deepEqual(idsOf("addSettingsScreen"), ["external-programs", "sidebar"]);
    assert.deepEqual(idsOf("addScreen"), ["panes", "team-create", "team-directory"]);
    assert.deepEqual(idsOf("addAgentPanel"), ["team-management"]);
    assert.deepEqual(idsOf("addWorkspacePanel"), ["agent-team"]);
    assert.deepEqual(idsOf("addSidebarHeaderItem"), ["agent-team", "panes"]);
    assert.deepEqual(idsOf("addSlashCommand"), []);
    assert.deepEqual(idsOf("addWorkspaceRowBadgeItem"), ["worktree"]);
    assert.deepEqual(idsOf("addCommandCenterItem"), ["panes-open", "panes-open-this"]);
  });

  test("Atrium Toolbox's /mcp, /plugins and /plugin, its screens and Command Center items are not registered here", () => {
    // Paseo keeps only the first plugin slash command of a name, so Atrium registering these would hide
    // Atrium Toolbox's own (docs/ecosystem-plan.md, decision record).
    const { client, contributions } = fakeClient();
    loadEntry()(client);
    const taken = contributions.filter((c) =>
      (c.method === "addSlashCommand" && ["mcp", "plugins", "plugin"].includes(String(c.value))) ||
      (c.method === "addScreen" && ["mcp", "plugins"].includes(String(c.value))) ||
      (c.method === "addCommandCenterItem" && String(c.value).startsWith("toolbox-")));
    assert.deepEqual(taken, []);
  });

  test("ids are unique within each kind of contribution", () => {
    const { client, contributions } = fakeClient();
    loadEntry()(client);
    const seen = new Set<string>();
    for (const c of contributions) {
      const key = `${c.method}:${c.value}`;
      assert.equal(seen.has(key), false, key);
      seen.add(key);
    }
  });

  test("the cleanup removes every contribution", () => {
    const { client, contributions, removed } = fakeClient();
    loadEntry()(client)();
    assert.deepEqual([...removed].sort(), contributions.map((c) => `${c.method}:${c.value}`).sort());
  });

  test("no contribution method outside the ones audited here slips in unchecked", () => {
    const { client, contributions } = fakeClient();
    loadEntry()(client);
    const audited = new Set(["addSidebarView", "addSettingsScreen", "addScreen", "addSidebarHeaderItem", "addSlashCommand", "addWorkspaceRowBadgeItem", "addCommandCenterItem", "addAgentPanel", "addWorkspacePanel"]);
    for (const { method } of contributions) assert.ok(audited.has(method), `${method} is new: check its id rule`);
  });
});

describe("the optional worktree badge cannot take the client down (R-1, 6d13626)", () => {
  test("when the host refuses the badge, everything else still registers and the failure is only a warning", () => {
    const warnings: unknown[][] = [];
    const { client, contributions } = fakeClient({ refuse: (method) => method === "addWorkspaceRowBadgeItem" });
    let cleanup: () => void = () => undefined;
    assert.doesNotThrow(() => { cleanup = loadEntry(warnings)(client); });
    const kinds = new Set(contributions.map((c) => c.method));
    for (const kept of ["addSidebarView", "addSettingsScreen", "addScreen", "addSidebarHeaderItem", "addCommandCenterItem"]) assert.ok(kinds.has(kept), kept);
    assert.equal(kinds.has("addWorkspaceRowBadgeItem"), false);
    assert.equal(contributions.length, 11, "the sidebar, settings, panes and team contributions are all there");
    assert.ok(warnings.some((w) => String(w[0]).includes("worktree badge")), "logged, not thrown");
    assert.doesNotThrow(() => cleanup());
  });

  test("an invalid badge id alone would be refused by the host, and is swallowed the same way", () => {
    const { client, contributions } = fakeClient({ refuse: (method) => method === "addWorkspaceRowBadgeItem" });
    loadEntry()(client);
    assert.ok(contributions.some((c) => c.method === "addSidebarView" && c.value === "atrium"));
  });

  test("the other registrations are NOT shielded: an invalid id elsewhere still fails loudly", () => {
    const { client } = fakeClient({ refuse: (method) => method === "addScreen" });
    assert.throws(() => loadEntry()(client), /refused addScreen/);
  });
});

test("team menu opens its directory without a selected project or workspace, and clone routing preserves scope", () => {
  const { react } = createReact();
  let listener: ((target: Any) => void) | undefined;
  let backListener: ((params?: Record<string, string>) => void) | undefined;
  const hosts = [{ hostId: "host", status: "ready", records: [] }];
  let selection: string | null = null;
  const team = loadClient<Any>("client/team/index.tsx", [], {
    react,
    modules: {
      "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string) => key }) },
      "@getpaseo/plugin/client/ui": { SidebarRow: "SidebarRow" },
      "./host-routes": { useTeamHosts: () => hosts, getSidebarTeamHost: () => selection },
      "../theme": { palette: () => ({}) },
      "./use-auto-teams": { useDirectoryAutoTeams: () => ({ agents: [], teams: [] }) },
      "./sidebar-logic": { sidebarMemberFailures: () => 0 },
      "./status": { sidebarTeamCounts: () => ({ working: 0, waiting: 0, failures: 0, done: 0 }) },
      "./strings": { teamText: message },
      "./screen": { TeamScreen: () => null, TeamWorkspacePanel: () => null },
      "./directory": { TeamDirectoryScreen: () => null },
      "./open-bus": {
        onOpenTeamScreen: (fn: Any) => { listener = fn; return () => { listener = undefined; }; },
        onOpenTeamDirectory: (fn: Any) => { backListener = fn; return () => { backListener = undefined; }; },
      },
      "./management-panel": { TeamManagementPanel: () => null },
      "./panel-bus": { onOpenTeamPanel: () => () => undefined },
      "../dev-label": { devLabel: undefined },
    },
  });
  const opens: Any[] = [];
  const menu = team.TeamDirectorySidebarItem({ host: { id: "host" }, theme: { colors: {} }, currentScreen: null, openScreen: (screen: Any) => opens.push(screen) });
  assert.equal(menu.props.active, false);
  assert.equal(menu.props.label, "agentTeam");
  menu.props.onPress();
  assert.equal(JSON.stringify(opens.shift()), JSON.stringify({ screenId: "team-directory" }));
  hosts.push({ hostId: "second", status: "ready", records: [] });
  // The sidebar selection is read at press time, independent of when the item last rendered.
  selection = "second";
  menu.props.onPress();
  assert.equal(JSON.stringify(opens.shift()), JSON.stringify({ screenId: "team-directory", params: { initialHostId: "second" } }));
  selection = null;
  menu.props.onPress();
  assert.equal(JSON.stringify(opens.shift()), JSON.stringify({ screenId: "team-directory", params: { initialHostId: "" } }));
  const active = team.TeamDirectorySidebarItem({ host: { id: "host" }, theme: { colors: {} }, currentScreen: { screenId: "team-directory" }, openScreen: () => undefined });
  assert.equal(active.props.active, true);
  const { client } = fakeClient();
  const cleanup = team.registerTeam(new Proxy(client, { get(target, key) {
    return key === "openScreen" ? (screen: Any) => opens.push(screen) : Reflect.get(target, key);
  } }));
  // A team screen's back button opens the list.
  backListener!();
  assert.equal(JSON.stringify(opens.shift()), JSON.stringify({ screenId: "team-directory" }));
  backListener!({ initialHostId: "second" });
  assert.equal(JSON.stringify(opens.shift()), JSON.stringify({ screenId: "team-directory", params: { initialHostId: "second" } }));
  listener!({ hostId: "host", projectId: "project", teamId: "source", clone: true });
  assert.equal(JSON.stringify(opens.shift()), JSON.stringify({ screenId: "team-create", params: { hostId: "host", projectId: "project", teamId: "source", clone: "true" } }));
  cleanup();
  assert.equal(listener, undefined);
  assert.equal(backListener, undefined);
});

test("the development install names its sidebar rows and Show-menu entries Dev, so they differ from the marketplace install's", () => {
  const { react } = createReact();
  const titles: string[] = [];
  const modules = {
    "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string) => key }), useSettings: () => ({}) },
    "@getpaseo/plugin/client/ui": { SidebarRow: "SidebarRow" },
    "../dev-label": { devLabel: "Atrium Dev" },
  };
  const team = loadClient<Any>("client/team/index.tsx", [], {
    react,
    modules: {
      ...modules,
      "./host-routes": { useTeamHosts: () => [], getSidebarTeamHost: () => null },
      "../theme": { palette: () => ({}) },
      "./use-auto-teams": { useDirectoryAutoTeams: () => ({ agents: [], teams: [] }) },
      "./sidebar-logic": { sidebarMemberFailures: () => 0 },
      "./status": { sidebarTeamCounts: () => ({ working: 0, waiting: 0, failures: 0, done: 0 }) },
      "./strings": { teamText: message },
      "./screen": { TeamScreen: () => null, TeamWorkspacePanel: () => null },
      "./directory": { TeamDirectoryScreen: () => null },
      "./open-bus": { onOpenTeamScreen: () => () => undefined, onOpenTeamDirectory: () => () => undefined },
      "./management-panel": { TeamManagementPanel: () => null },
      "./panel-bus": { onOpenTeamPanel: () => () => undefined },
    },
  });
  const row = team.TeamDirectorySidebarItem({ host: { id: "host" }, theme: { colors: {} }, currentScreen: null, openScreen: () => undefined });
  assert.equal(row.props.label, "agentTeamDev");
  const { client } = fakeClient();
  const header = (target: Any) => new Proxy(target, { get(t, key) {
    return key === "addSidebarHeaderItem" ? (item: Any) => { titles.push(item.title); return () => undefined; } : Reflect.get(t, key);
  } });
  team.registerTeam(header(client))();
  const panes = loadClient<Any>("client/panes/index.tsx", [], {
    react,
    modules: {
      ...modules,
      "../chat-strings": { panesText: message },
      "./drop-bus": { onOpenInPanes: () => () => undefined, openInPanes() {} },
      "./store": { setPanes() {}, usePanes: () => [], watchOtherWindows: () => () => undefined },
      "./layout": { addPane: (list: unknown) => list },
    },
  });
  panes.registerPanes(header(fakeClient().client))();
  assert.deepEqual(titles, ["agentTeamDev", "titleDev"]);
});
