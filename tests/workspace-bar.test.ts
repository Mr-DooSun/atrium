import assert from "node:assert/strict";
import { test } from "node:test";
import type { ProjectRef, WorkspaceRef } from "@getpaseo/plugin/client";
import { isChatFolder } from "../shared/chat/folder";
import { createReact, findAll, loadClient, plain, textOf } from "./helpers/client-sandbox";

function dialog() {
  const { react, mount } = createReact({ runEffects: true });
  const calls: unknown[] = [];
  const hosts = ["left", "right"].map(serverId => ({ serverId, label: "Desktop", status: "online" }));
  const projects = hosts.map(({ serverId: hostId }) => ({
    kind: "project" as const, hostId, id: "same", key: hostId + ":same", rootPath: "/tmp/tool-aiur", displayName: "Tool",
  }));
  const workspaces = hosts.map(({ serverId: hostId }) => ({
    kind: "workspace" as const, hostId, projectId: "same", id: "ws", key: hostId + ":ws",
  }));
  const timers = new Set<() => void>();
  const { WorkspaceBarDialog, ProjectChoice } = loadClient("client/workspace-bar.tsx", ["WorkspaceBarDialog", "ProjectChoice"], {
    react,
    globals: {
      setTimeout: (fn: () => void) => { timers.add(fn); return fn; },
      clearTimeout: (fn: () => void) => timers.delete(fn),
    },
    modules: {
      "../shared/chat/folder": { isChatFolder },
      "./hide-project": { useUnhideProject: () => async (ref: unknown) => calls.push(["unhide", plain(ref)]) },
      "@getpaseo/plugin/client": {
        useTranslation: () => ({ t: (key: string) => key }),
        useHosts: () => hosts,
        useProjects: ({ where }: { where: (pr: ProjectRef) => boolean }) => projects.filter(where),
        useProject: (ref: ProjectRef, select: (pr: ProjectRef) => unknown) => select(ref),
        useWorkspaces: ({ where }: { where: (ws: WorkspaceRef) => boolean }) => workspaces.filter(where),
        getPaseoClient: (hostId: string) => ({ workspaces: { open: async (path: string) => {
          calls.push(["open", hostId, path]);
          if (path === "/missing") throw Error("Directory not found");
          return { id: "ws", projectId: "same" };
        } } }),
      },
    },
  });
  const state = mount(() => WorkspaceBarDialog({
    p: {}, selectedHostId: "left", onHostSelected: (host: string) => calls.push(["select", host]),
    hidden: [{ hostId: "right", projectId: "same" }],
    onOpen: (w: WorkspaceRef, p: ProjectRef) => calls.push(["navigate", w.key, p.key]),
    onClose: () => calls.push("close"),
  }), undefined);
  const byLabel = (label: string) => findAll(state.tree(), e => e.props.accessibilityLabel === label)[0].props;
  const project = () => findAll(state.tree(), e => e.type === ProjectChoice)[0].props;
  return {
    calls, workspaces, hosts, timers, state, byLabel, project,
    change: (value: string) => byLabel("workspaceBarPath").onChangeText(value),
    add: () => byLabel("workspaceBarAdd").onPress(),
  };
}

test("folder addition resets the path on host change, restores only that host's project and opens its live ref once", async () => {
  const d = dialog();
  d.change("/left");
  d.byLabel("Desktop · right").onPress();
  assert.equal(d.byLabel("workspaceBarPath").value, "");
  const { project, choose } = d.project();
  assert.equal(project.hostId, "right");
  choose(project.rootPath);
  const add = d.byLabel("workspaceBarAdd").onPress;
  await Promise.all([add(), add()]);
  assert.deepEqual(d.calls, [
    ["open", "right", "/tmp/tool-aiur"], ["unhide", { hostId: "right", projectId: "same" }],
    ["select", "right"], "close", ["navigate", "right:ws", "right:same"],
  ]);
});

test("cancel, offline, invalid paths and failed registration cannot produce a row or navigate", async () => {
  const d = dialog();
  for (const path of ["", "relative", "~/.paseo-chat"]) {
    d.change(path);
    await d.add();
  }
  assert.deepEqual(d.calls, []);
  d.change("/missing");
  await d.add();
  assert.match(textOf(d.state.tree()), /workspaceBarFailed/);
  assert.equal(d.byLabel("workspaceBarAdd").disabled, false);
  d.hosts[0].status = "offline";
  d.state.update(undefined);
  assert.equal(d.byLabel("workspaceBarAdd").disabled, true);
  await d.add();
  d.byLabel("cancel").onPress();
  assert.deepEqual(d.calls, [["open", "left", "/missing"], "close"]);
});

test("a matching ID on another host never satisfies a pending registration and rerenders do not restart the deadline", async () => {
  const d = dialog();
  const left = d.workspaces.shift()!;
  d.change("/tmp/tool-aiur");
  await d.add();
  const timer = [...d.timers][0];
  assert.ok(timer);
  d.state.update(undefined);
  assert.ok(d.timers.has(timer));
  assert.deepEqual(d.calls, [["open", "left", "/tmp/tool-aiur"]]);
  d.workspaces.push(left);
  d.state.update(undefined);
  assert.deepEqual(d.calls.slice(1), ["close", ["navigate", "left:ws", "left:same"]]);
});

test("a delayed subscription allows retry without inserting a synthetic workspace", async () => {
  const d = dialog();
  d.workspaces.length = 0;
  d.change("/tmp/tool-aiur");
  await d.add();
  [...d.timers][0]();
  assert.match(textOf(d.state.tree()), /workspaceBarSync/);
  assert.equal(d.byLabel("workspaceBarAdd").disabled, false);
  assert.deepEqual(d.calls, [["open", "left", "/tmp/tool-aiur"]]);
});

test("a disconnected host cannot unhide a project or navigate with an earlier open reply", async () => {
  const d = dialog();
  d.byLabel("Desktop · right").onPress();
  d.change("/right");
  const request = d.add();
  d.hosts[1].status = "offline";
  d.state.update(undefined);
  d.hosts[1].status = "online";
  d.state.update(undefined);
  await request;
  assert.deepEqual(d.calls, [["open", "right", "/right"]]);
  assert.equal(d.byLabel("workspaceBarAdd").disabled, false);
  await d.add();
  assert.deepEqual(d.calls.slice(-2), ["close", ["navigate", "right:ws", "right:same"]]);
});
