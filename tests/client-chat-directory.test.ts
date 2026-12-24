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
  const launcher = { start: async () => {} };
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
