import assert from "node:assert/strict";
import { test } from "node:test";
import * as folder from "../shared/chat/folder.ts";
import * as settings from "../shared/chat/settings.ts";
import { createReact, findAll, loadClient, typeName, popupStub } from "./helpers/client-sandbox.ts";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

// A chat folder holds three chats on host "mini" and one on host "studio" that shares its ids.
const workspace = (hostId: string, id: string) => ({
  key: `${hostId}:${id}`, ref: { key: `${hostId}:${id}`, hostId, id }, hostId, id,
  projectId: "chat" as string | null, projectRootPath: "/home/.paseo-chat" as string | null, background: false, archivingAt: null, indicator: "idle",
});
const agent = (hostId: string, id: string, ws: ReturnType<typeof workspace>) => ({
  key: `${hostId}:${id}`, ref: { key: `${hostId}:${id}`, hostId, id }, hostId, id,
  workspace: ws.ref, background: false, parentAgent: null, status: "idle",
});

function mountSection(hasAgent: (ref: Any) => boolean, hasWorkspace: (ref: Any) => boolean, options: { projectless?: boolean } = {}) {
  const { react, mount } = createReact();
  const workspaces = [workspace("mini", "w1"), workspace("mini", "w2"), workspace("studio", "w1")];
  const agents = [agent("mini", "a1", workspaces[0]), agent("mini", "a2", workspaces[1]), agent("studio", "a1", workspaces[2])];
  if (options.projectless) {
    // A Paseo workspace with no project, and one in an ordinary project that General leaves out.
    const none = { ...workspace("mini", "w9"), projectId: null, projectRootPath: null };
    const other = { ...workspace("mini", "w8"), projectId: "p1", projectRootPath: "/home/app" };
    workspaces.push(none, other);
    agents.push(agent("mini", "a9", none), agent("mini", "a8", other));
  }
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

test("General lists chats in workspaces with no project next to those in the chat folder", () => {
  assert.deepEqual(mountSection(() => true, () => true, { projectless: true }), ["mini:a1", "mini:a2", "mini:a9", "studio:a1"]);
});

test("General lists every chat of the SDK while the host directory has nothing against them", () => {
  assert.deepEqual(mountSection(() => true, () => true), ["mini:a1", "mini:a2", "studio:a1"]);
});

test("General drops a chat the host's directory no longer lists, and only on that host", () => {
  // a2 was archived on another client; the SDK still holds it. studio's a1 shares an id with mini's a1.
  assert.deepEqual(mountSection((ref) => !(ref.hostId === "mini" && ref.id === "a2"), () => true), ["mini:a1", "studio:a1"]);
  assert.deepEqual(mountSection(() => true, (ref) => !(ref.hostId === "studio" && ref.id === "w1")), ["mini:a1", "mini:a2"]);
});

type Listed = { id: string; hostId: string; key: string; projectId: null; background: boolean; archivingAt: null; lastPromptAt: string | null };
const listed = (hostId: string, id: string, lastPromptAt: string | null = null): Listed =>
  ({ id, hostId, key: `${hostId}:${id}`, projectId: null, background: false, archivingAt: null, lastPromptAt });

function startHarness(options: { agentsIn?: string[] } = {}) {
  const { react, mount } = createReact({ runEffects: true });
  const world = { hosts: [{ serverId: "studio", label: "Studio", status: "online" }] as { serverId: string; label: string; status?: string }[],
    projects: [] as { id: string; hostId: string }[], workspaces: [] as Listed[] };
  const calls: unknown[] = [];
  const answers: ((value: { id: string; projectId: string | null }) => void)[] = [];
  const { useStartChat } = loadClient<Any>("client/chat.tsx", [], {
    react,
    modules: {
      "@getpaseo/plugin/client": {
        useHosts: () => world.hosts,
        useProjects: () => world.projects,
        useWorkspaces: ({ where }: { where: (w: Listed) => boolean }) => world.workspaces.filter(where),
        useAgents: () => (options.agentsIn ?? []).map((key) => ({ key, items: [{ key: `${key}:agent` }] })),
        useTranslation: () => ({ t: (key: string) => key }),
        useRpc: () => () => assert.fail("remote chat directory is never prepared locally"),
        getPaseoClient: (hostId: string) => ({ workspaces: {
          create: (input: unknown) => new Promise((resolve) => { calls.push(["create", hostId, JSON.stringify(input)]); answers.push(resolve as never); }),
          open: () => assert.fail("a host that makes workspaces with no project never opens the chat folder"),
        } }),
      },
      "@getpaseo/plugin/client/ui": { useToast: () => ({ error: (message: string) => calls.push(["toast", message]) }) },
      "../shared/chat/folder": folder,
      "./own-host": { useOwnHost: () => "mini" },
    },
  });
  const view = { navigation: {
    openProject: (project: unknown) => calls.push(["project", project]),
    openWorkspace: (workspace: Listed) => calls.push(["navigate", workspace.key]),
  } };
  const hook = mount(() => useStartChat(view, "/mini/.paseo-chat"), {});
  return { world, calls, answers, hook };
}

const CREATE = ["create", "studio", JSON.stringify({ source: { kind: "managed_directory" } })];

test("a new General chat is a Paseo workspace with no project, opened once the host lists it", async () => {
  const { world, calls, answers, hook } = startHarness();
  const started = hook.tree().start("studio");
  assert.equal(hook.tree().startingHost, "studio");
  answers[0]({ id: "w9", projectId: null });
  await started;
  hook.update({});
  assert.deepEqual(calls, [CREATE], "nothing to open until the SDK lists it");
  world.workspaces = [listed("studio", "w9")];
  hook.update({});
  assert.equal(hook.tree().startingHost, null);
  assert.deepEqual(calls, [CREATE, ["navigate", "studio:w9"]]);
});

test("an empty, never prompted workspace with no project on that host is reused instead of made again", async () => {
  const { world, calls, hook } = startHarness({ agentsIn: ["studio:busy"] });
  world.hosts = [...world.hosts, { serverId: "mini", label: "Mini", status: "online" }];
  world.workspaces = [listed("mini", "other"), listed("studio", "prompted", "2026-12-01T00:00:00Z"), listed("studio", "busy"), listed("studio", "empty")];
  hook.update({});
  await hook.tree().start("studio");
  assert.deepEqual(calls, [["navigate", "studio:empty"]]);
});

test("a chat start whose host dropped and came back does not navigate on the late answer", async () => {
  const { world, calls, answers, hook } = startHarness();
  const started = hook.tree().start("studio");
  assert.equal(hook.tree().startingHost, "studio");
  // The host drops mid-create: the start ends and the button frees up.
  world.hosts = [{ serverId: "studio", label: "Studio", status: "offline" }];
  hook.update({});
  assert.equal(hook.tree().startingHost, null);
  // It reconnects under the same id; the workspace now exists, and the old create answers late.
  world.hosts = [{ serverId: "studio", label: "Studio", status: "online" }];
  world.workspaces = [listed("studio", "w9", "2026-12-01T00:00:00Z")];
  hook.update({});
  answers[0]({ id: "w9", projectId: null });
  await started;
  hook.update({});
  assert.equal(hook.tree().startingHost, null);
  assert.deepEqual(calls, [CREATE], "no navigation, no stale toast");
});

test("a chat start whose host was removed ends the same way", async () => {
  const { world, calls, answers, hook } = startHarness();
  const started = hook.tree().start("studio");
  world.hosts = [];
  hook.update({});
  assert.equal(hook.tree().startingHost, null);
  world.hosts = [{ serverId: "studio", label: "Studio", status: "online" }];
  world.workspaces = [listed("studio", "w9", "2026-12-01T00:00:00Z")];
  hook.update({});
  answers[0]({ id: "w9", projectId: null });
  await started;
  hook.update({});
  assert.deepEqual(calls, [CREATE]);
});

test("a host that drops after the create answered, with its workspace already listed, is not navigated to", async () => {
  const { world, calls, answers, hook } = startHarness();
  const started = hook.tree().start("studio");
  answers[0]({ id: "w9", projectId: null });
  await started;
  // The workspace shows up in the same update that takes the host offline: going offline wins.
  world.hosts = [{ serverId: "studio", label: "Studio", status: "offline" }];
  world.workspaces = [listed("studio", "w9")];
  hook.update({});
  assert.equal(hook.tree().startingHost, null);
  assert.deepEqual(calls, [CREATE]);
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
        useWorkspaces: () => [],
        useAgents: () => [],
        useTranslation: () => ({ t: (key: string) => key }),
        useRpc: () => () => new Promise((resolve) => { ensured = resolve as never; }),
        getPaseoClient: () => ({ workspaces: {
          create: () => Promise.reject(new Error("Update the host to use projectless workspaces.")),
          open: () => { calls.push("open"); return Promise.resolve({ projectId: "g" }); },
        } }),
      },
      "@getpaseo/plugin/client/ui": { useToast: () => ({ error: (message: string) => calls.push(["toast", message]) }) },
      "../shared/chat/folder": folder,
      "./own-host": { useOwnHost: () => "mini" },
    },
  });
  const hook = mount(() => useStartChat({ navigation: { openProject: () => calls.push("navigate") } }, null), {});
  const started = hook.tree().start("mini");
  // The host refuses a workspace with no project, so the start goes on to prepare the chat folder.
  await new Promise((resolve) => setImmediate(resolve));
  hosts = [{ serverId: "mini", label: "Mini", status: "offline" }];
  hook.update({});
  ensured({ path: "/mini/.paseo-chat" });
  await started;
  assert.deepEqual(calls, [], "the folder is not opened on a host that dropped");
});
