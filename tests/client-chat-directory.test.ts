import assert from "node:assert/strict";
import { test } from "node:test";
import * as folder from "../shared/chat/folder.ts";
import * as settings from "../shared/chat/settings.ts";
import { createReact, findAll, loadClient, typeName, popupStub } from "./helpers/client-sandbox.ts";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

// A chat folder holds three chats on host "mini" and one on host "studio" that shares its ids.
const workspace = (hostId: string, id: string) => ({
  key: `${hostId}:${id}`, ref: { key: `${hostId}:${id}`, hostId, id }, hostId, id,
  projectRootPath: "/home/.paseo-chat", background: false, archivingAt: null, indicator: "idle",
});
const agent = (hostId: string, id: string, ws: ReturnType<typeof workspace>) => ({
  key: `${hostId}:${id}`, ref: { key: `${hostId}:${id}`, hostId, id }, hostId, id,
  workspace: ws.ref, background: false, parentAgent: null, status: "idle",
});

function mountSection(hasAgent: (ref: Any) => boolean, hasWorkspace: (ref: Any) => boolean) {
  const { react, mount } = createReact();
  const workspaces = [workspace("mini", "w1"), workspace("mini", "w2"), workspace("studio", "w1")];
  const agents = [agent("mini", "a1", workspaces[0]), agent("mini", "a2", workspaces[1]), agent("studio", "a1", workspaces[2])];
  const query = <T extends { key: string }>(rows: T[]) => ({ where, groupBy }: { where?: (row: T) => boolean; groupBy?: (row: T) => string }) => {
    const found = rows.filter((row) => !where || where(row));
    if (!groupBy) return found.map((row: Any) => row.ref);
    const groups = new Map<string, Any[]>();
    for (const row of found as Any[]) groups.set(groupBy(row as T), [...(groups.get(groupBy(row as T)) ?? []), row.ref]);
    return [...groups].map(([key, items]) => ({ key, items }));
  };
  const { ChatSection } = loadClient<Any>("client/chat.tsx", [], {
    react,
    modules: {
      "./popup-menu": popupStub(react as Any),
      "@getpaseo/plugin/client": {
        useAgents: query(agents),
        useWorkspaces: query(workspaces),
        useHosts: () => [{ serverId: "mini", label: "Mini", status: "online" }, { serverId: "studio", label: "Studio", status: "online" }],
        useSettings: () => ({ status: "loading" }),
        useTranslation: () => ({ t: (key: string) => key }),
      },
      "../shared/chat/folder": folder,
      "../shared/chat/settings": settings,
      "./own-host": { useOwnHost: () => "mini" },
      "./collapsed-store": { useCollapsed: () => [new Set<string>(), () => {}] },
      "./sidebar-directory": { useSidebarDirectory: () => ({ hasAgent, hasWorkspace }) },
      "./marks": { URGENT: ["running"], isAgentTurnActive: () => false, mostUrgent: () => "done", agentBucket: () => "done" },
      "./look": { ROW: { minHeight: 36, paddingVertical: 4, gap: 2 }, TITLE_LINE: 18 },
    },
  });
  const view = { layout: { compact: false }, navigation: {} };
  const launcher = { startingHost: null, start: async () => {} };
  const section = mount(ChatSection, { view, p: {}, chatDir: "/home/.paseo-chat", launcher, showPanes: true });
  return findAll(section.tree(), (el) => typeName(el) === "ChatRow").map((el) => el.props.reference.key);
}

test("General lists every chat of the SDK while the host directory has nothing against them", () => {
  assert.deepEqual(mountSection(() => true, () => true), ["mini:a1", "mini:a2", "studio:a1"]);
});

test("General drops a chat the host's directory no longer lists, and only on that host", () => {
  // a2 was archived on another client; the SDK still holds it. studio's a1 shares an id with mini's a1.
  assert.deepEqual(mountSection((ref) => !(ref.hostId === "mini" && ref.id === "a2"), () => true), ["mini:a1", "studio:a1"]);
  assert.deepEqual(mountSection(() => true, (ref) => !(ref.hostId === "studio" && ref.id === "w1")), ["mini:a1", "mini:a2"]);
});

function startHarness() {
  const { react, mount } = createReact({ runEffects: true });
  const world = { hosts: [{ serverId: "studio", label: "Studio", status: "online" }] as { serverId: string; label: string; status?: string }[],
    projects: [] as { id: string; hostId: string }[] };
  const calls: unknown[] = [];
  const answers: ((value: { projectId: string }) => void)[] = [];
  const { useStartChat } = loadClient<Any>("client/chat.tsx", [], {
    react,
    modules: {
      "@getpaseo/plugin/client": {
        useHosts: () => world.hosts,
        useProjects: () => world.projects,
        useTranslation: () => ({ t: (key: string) => key }),
        useRpc: () => () => assert.fail("remote chat directory is never prepared locally"),
        getPaseoClient: () => ({ workspaces: { open: () => new Promise((resolve) => { calls.push("open"); answers.push(resolve as never); }) } }),
      },
      "@getpaseo/plugin/client/ui": { useToast: () => ({ error: (message: string) => calls.push(["toast", message]) }) },
      "../shared/chat/folder": folder,
      "./own-host": { useOwnHost: () => "mini" },
    },
  });
  const view = { navigation: { openProject: (project: unknown) => calls.push(["navigate", project]) } };
  const hook = mount(() => useStartChat(view, "/mini/.paseo-chat"), {});
  return { world, calls, answers, hook };
}

test("a chat start whose host dropped and came back does not navigate on the late answer", async () => {
  const { world, calls, answers, hook } = startHarness();
  const started = hook.tree().start("studio");
  assert.equal(hook.tree().startingHost, "studio");
  // The host drops mid-open: the start ends and the button frees up.
  world.hosts = [{ serverId: "studio", label: "Studio", status: "offline" }];
  hook.update({});
  assert.equal(hook.tree().startingHost, null);
  // It reconnects under the same id; the project now exists, and the old open answers late.
  world.hosts = [{ serverId: "studio", label: "Studio", status: "online" }];
  world.projects = [{ id: "general", hostId: "studio" }];
  hook.update({});
  answers[0]({ projectId: "general" });
  await started;
  hook.update({});
  assert.equal(hook.tree().startingHost, null);
  assert.deepEqual(calls, ["open"], "no navigation, no stale toast");
});

test("a chat start whose host was removed ends the same way", async () => {
  const { world, calls, answers, hook } = startHarness();
  const started = hook.tree().start("studio");
  world.hosts = [];
  hook.update({});
  assert.equal(hook.tree().startingHost, null);
  world.hosts = [{ serverId: "studio", label: "Studio", status: "online" }];
  world.projects = [{ id: "general", hostId: "studio" }];
  hook.update({});
  answers[0]({ projectId: "general" });
  await started;
  hook.update({});
  assert.deepEqual(calls, ["open"]);
});

test("a host that drops after the open answered, with its project already listed, is not navigated to", async () => {
  const { world, calls, answers, hook } = startHarness();
  const started = hook.tree().start("studio");
  answers[0]({ projectId: "general" });
  await started;
  // The project shows up in the same update that takes the host offline: going offline wins.
  world.hosts = [{ serverId: "studio", label: "Studio", status: "offline" }];
  world.projects = [{ id: "general", hostId: "studio" }];
  hook.update({});
  assert.equal(hook.tree().startingHost, null);
  assert.deepEqual(calls, ["open"]);
});

test("a chat start is dropped when the host drops while the local chat folder is being prepared", async () => {
  const { react, mount } = createReact({ runEffects: true });
  let hosts = [{ serverId: "mini", label: "Mini", status: "online" }];
  const calls: unknown[] = [];
  let ensured: (value: { path: string }) => void = () => {};
  const { useStartChat } = loadClient<Any>("client/chat.tsx", [], {
    react,
    modules: {
      "@getpaseo/plugin/client": {
        useHosts: () => hosts,
        useProjects: () => [],
        useTranslation: () => ({ t: (key: string) => key }),
        useRpc: () => () => new Promise((resolve) => { ensured = resolve as never; }),
        getPaseoClient: () => ({ workspaces: { open: () => { calls.push("open"); return Promise.resolve({ projectId: "g" }); } } }),
      },
      "@getpaseo/plugin/client/ui": { useToast: () => ({ error: (message: string) => calls.push(["toast", message]) }) },
      "../shared/chat/folder": folder,
      "./own-host": { useOwnHost: () => "mini" },
    },
  });
  const hook = mount(() => useStartChat({ navigation: { openProject: () => calls.push("navigate") } }, null), {});
  const started = hook.tree().start("mini");
  hosts = [{ serverId: "mini", label: "Mini", status: "offline" }];
  hook.update({});
  ensured({ path: "/mini/.paseo-chat" });
  await started;
  assert.deepEqual(calls, [], "the folder is not opened on a host that dropped");
});
