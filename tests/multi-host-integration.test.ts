import assert from "node:assert/strict";
import { test } from "node:test";
import { createReact, findAll, loadClient, stubModule, typeName } from "./helpers/client-sandbox.ts";
import * as collapse from "../client/collapse-logic.ts";
import { projectOrderKey } from "../shared/project-order.ts";

import * as tree from "../shared/tree.ts";
import * as projectOrder from "../shared/project-order.ts";
import * as projectGroups from "../shared/project-groups.ts";
import * as sessionGroups from "../shared/session-groups.ts";
import * as teamView from "../shared/team/view.ts";
import * as settings from "../shared/sidebar/settings-logic.ts";
import * as teamSidebar from "../client/team/sidebar-logic.ts";
import * as visibility from "../client/sidebar-visibility.ts";
import * as subagents from "../client/subagent-rows-logic.ts";

test("switching between installed copies preserves each host's folded project at the same path", () => {
  const values = new Map<string, string>();
  const localStorage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  };
  const installation = () => {
    const { react, mount } = createReact();
    const store = loadClient("client/collapsed-store.ts", [], {
      react, globals: { localStorage }, modules: { "./collapse-logic": collapse },
    });
    return mount(() => store.useCollapsed(), undefined);
  };
  const a = installation();
  const b = installation();
  const aKey = projectOrderKey("srv_a", "/repos/demo");
  const bKey = projectOrderKey("srv_b", "/repos/demo");
  a.tree()[1](aKey);
  b.tree()[1](bKey);
  assert.deepEqual([...installation().tree()[0]].sort(), [aKey, bKey].sort());
});

const ref = (kind: string, hostId: string, id: string) => ({ kind, hostId, id, key: JSON.stringify([kind, hostId, id]) });
const flush = () => new Promise<void>(resolve => setImmediate(resolve));

type Ref = ReturnType<typeof ref>;
type Query<T> = { where?: (row: T) => boolean; groupBy?: (row: T) => string | string[] };

function sdkQuery<T extends { ref: Ref }>(rows: T[], options: Query<T> = {}) {
  const visible = options.where ? rows.filter(options.where) : rows;
  if (!options.groupBy) return visible.map(row => row.ref);
  const groups = new Map<string, Ref[]>();
  for (const row of visible) {
    const grouping = options.groupBy(row);
    for (const key of typeof grouping === "string" ? [grouping] : grouping) {
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(row.ref);
    }
  }
  return [...groups].map(([key, items]) => ({ key, items }));
}

function host(hostId: string) {
  const project = { ...ref("project", hostId, "project"), ref: ref("project", hostId, "project"), rootPath: "/repos/demo" };
  const workspace = { ...ref("workspace", hostId, "workspace"), ref: ref("workspace", hostId, "workspace"), directory: project.rootPath,
    projectRootPath: project.rootPath, project: project.ref };
  const agents = ["parent", "child"].map(id => ({
    ...ref("agent", hostId, id), ref: ref("agent", hostId, id), cwd: workspace.directory, workspace: workspace.ref,
    workspaceId: workspace.id, parentAgent: id === "child" ? ref("agent", hostId, "parent") : null,
    pendingPermissions: [], status: "idle",
  }));
  type Observer = { snapshot(value: unknown): void; update(value: unknown): void };
  const listeners = { agents: new Set<Observer>(), workspaces: new Set<Observer>() };
  const archived = new Set<string>();
  const failNext = new Set<keyof typeof listeners>();
  const directory = (kind: keyof typeof listeners) => ({
    list: async ({ signal, subscribe }: { signal?: AbortSignal; subscribe?: object } = {}) => {
      if (failNext.delete(kind)) throw new Error("Fixture directory request failed");
      const entries = kind === "agents"
        ? agents.filter(agent => !archived.has(agent.id)).map(agent => ({ agent }))
        : archived.has(workspace.id) ? [] : [workspace];
      const page = { entries, pageInfo: { hasMore: false, nextCursor: null } };
      if (!subscribe) return page;
      let held: Observer | undefined;
      const release = () => { if (held) listeners[kind].delete(held); };
      return { ...page, subscription: {
        release: async () => release(),
        subscribe(observer: Observer) {
          held = observer;
          listeners[kind].add(observer);
          signal?.addEventListener("abort", release, { once: true });
          observer.snapshot(page);
          return () => listeners[kind].delete(observer);
        },
      } };
    },
  });
  return {
    hostId, project, workspace, agents, listeners, failNext,
    api: { agents: directory("agents"), workspaces: directory("workspaces") },
    publish(id: string, archivedNow: boolean) {
      if (archivedNow) archived.add(id);
      else archived.delete(id);
      const agent = agents.find(agent => agent.id === id);
      const payload = agent
        ? archivedNow ? { kind: "remove", agentId: id } : { kind: "upsert", agent }
        : archivedNow ? { kind: "remove", id } : { kind: "upsert", workspace };
      const message = { type: agent ? "agent_update" : "workspace_update", payload };
      for (const observer of listeners[agent ? "agents" : "workspaces"]) observer.update(message);
    },
  };
}

function sidebar(own: string, configured: ReturnType<typeof host>[]) {
  const { react, mount } = createReact({ runEffects: true });
  let online = [...configured];
  const sdk = stubModule({
    getPaseoClient: (id: string) => {
      const host = online.find(host => host.hostId === id);
      assert.ok(host);
      return host.api;
    },
    useHosts: () => configured.map(host => ({ serverId: host.hostId, label: "Studio", status: online.includes(host) ? "online" : "offline" })),
    useProjects: (opts: Query<(typeof online)[number]["project"]>) => sdkQuery(online.map(host => host.project), opts),
    useWorkspaces: (opts: Query<(typeof online)[number]["workspace"]>) => sdkQuery(online.map(host => host.workspace), opts),
    useAgents: (opts: Query<(typeof online)[number]["agents"][number]>) => sdkQuery(online.flatMap(host => host.agents), opts),
    useSettings: () => ({ status: "ready", values: {} }),
    useTranslation: () => ({ t: (key: string) => key }),
  });
  const modules: Record<string, unknown> = {
    "@getpaseo/plugin/client": sdk,
    "react-native": { View: "View", ScrollView: "ScrollView", PanResponder: { create: () => ({ panHandlers: {} }) } },
    "./collapsed-store": stubModule({ useCollapsed: () => [new Set(), () => {}], useExpanded: () => new Set() }),
    "./own-host": { useOwnHost: () => own },
    "./look": stubModule({ palette: () => ({}) }),
    "./worktrees": { useWorktrees: () => new Map() },
    "./subagent-feed": { useSubagentMap: () => ({ map: new Map() }) },
    "./project-order": stubModule({ useProjectOrder: () => ({ saved: [], nodes: {}, groups: [], projectGroups: [], projectNames: {}, hidden: [] }) }),
    "./team/host-routes": stubModule({ useTeamHosts: () => [] }),
    "../shared/tree": tree, "../shared/project-order": projectOrder, "../shared/project-groups": projectGroups,
    "../shared/session-groups": sessionGroups, "../shared/team/view": teamView, "../shared/sidebar/settings-logic": settings,
    "./team/sidebar-logic": teamSidebar, "./sidebar-visibility": visibility, "./collapse-logic": collapse, "./subagent-rows-logic": subagents,
  };
  const options = { react, modules, globals: { AbortController } };
  modules["./host-attention-feed"] = loadClient("client/host-attention-feed.tsx", [], options);
  const sidebarDirectory = loadClient("client/sidebar-directory.ts", [], options);
  modules["./sidebar-directory"] = sidebarDirectory;
  const { NestedSidebar } = loadClient("client/nested-sidebar.tsx", [], options);
  const props = { active: {}, layout: { compact: false }, theme: { colors: {} }, navigation: {} };
  const mounted = mount(NestedSidebar, props);
  return {
    rows() {
      const keys: string[] = [];
      function visit(node: tree.TreeNode) {
        keys.push(node.key);
        if (node.kind === "workspace" && node.agentKey) keys.push(node.agentKey);
        node.children.forEach(visit);
      }
      for (const { props } of findAll(mounted.tree(), el => typeName(el) === "ProjectBlock")) props.project.roots.forEach(visit);
      return keys.sort();
    },
    connect(hosts: typeof configured) { online = [...hosts]; mounted.update(props); },
    refresh: (id: string) => sidebarDirectory.refreshSidebarDirectory(id),
    unmount: mounted.unmount,
  };
}

test("two apps project archive and restore from host directory events while SDK row snapshots lag", async t => {
  const a = host("A"), b = host("B"), c = host("C");
  const apps = [sidebar("A", [a, b, c]), sidebar("B", [c, b, a])];
  t.after(() => apps.forEach(app => app.unmount()));
  await flush();
  const allKeys = (hosts: typeof a[]) => hosts.flatMap(host => [host.workspace.key, ...host.agents.map(agent => agent.key)]).sort();
  for (const app of apps) assert.deepEqual(app.rows(), allKeys([a, b, c]));

  // Native archive cascades to children. SDK snapshots still contain all three hosts' old rows.
  for (const id of ["child", "parent", "workspace"]) b.publish(id, true);
  for (const app of apps) assert.deepEqual(app.rows(), allKeys([a, c]));
  apps[1].connect([b]);
  for (const id of ["workspace", "parent", "child"]) b.publish(id, false);
  for (const id of ["parent", "child", "workspace"]) a.publish(id, true);
  assert.deepEqual(apps[0].rows(), allKeys([b, c]));
  assert.deepEqual(apps[1].rows(), allKeys([b]));
  apps[1].connect([a, b, c]);
  await flush();
  assert.deepEqual(apps[1].rows(), allKeys([b, c]), "reconnect uses the owning host's fresh baseline");
  for (const id of ["workspace", "parent", "child"]) a.publish(id, false);
  for (const app of apps) assert.deepEqual(app.rows(), allKeys([a, b, c]));
});

test("a failed directory refresh preserves visible SDK rows and a retry ignores events from the previous subscription", async t => {
  const a = host("A");
  const app = sidebar("A", [a]);
  t.after(() => {
    app.unmount();
    assert.equal(a.listeners.agents.size, 0);
    assert.equal(a.listeners.workspaces.size, 0);
  });
  await flush();
  const before = app.rows();
  const child = a.agents[1];
  assert.ok(before.includes(child.key));
  const [old] = a.listeners.agents;
  assert.ok(old);
  a.failNext.add("agents");
  app.refresh("A");
  await flush();
  assert.deepEqual(app.rows(), before);
  a.publish(child.id, true);
  app.refresh("A");
  await flush();
  assert.deepEqual(app.rows(), before.filter(key => key !== child.key));
  a.failNext.add("agents");
  app.refresh("A");
  await flush();
  assert.ok(!app.rows().includes(child.key), "a failed refresh cannot resurrect a confirmed archive");
  app.refresh("A");
  await flush();
  old.update({ type: "agent_update", payload: { kind: "upsert", agent: child } });
  assert.ok(!app.rows().includes(child.key));
  a.publish(child.id, false);
  assert.deepEqual(app.rows(), before);
});
