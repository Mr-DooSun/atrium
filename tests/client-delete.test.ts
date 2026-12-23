import "./helpers/isolated-home.ts";
import assert from "node:assert/strict";
import { beforeEach, describe, test } from "node:test";
import * as deleteRpc from "../shared/delete-rpc.ts";
import * as logic from "../client/delete-logic.ts";
import { createReact, loadClient, plain } from "./helpers/client-sandbox.ts";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const ORDER_KEY = ["projectOrder", 2];
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const CODES = ["agent-running", "dirty-worktree", "other-host", "not-found", "cli-failed", "in-flight"];

describe("delete-logic", () => {
  test("deleteFailureKey maps all six codes, unknown → deleteFailed", () => {
    assert.deepEqual(CODES.map(logic.deleteFailureKey), [
      "deleteErrAgentRunning", "deleteErrDirtyWorktree", "deleteErrOtherHost", "deleteErrNotFound", "deleteErrCliFailed", "deleteErrInFlight",
    ]);
    for (const c of ["", "weird", "toString", "__proto__", "constructor"]) assert.equal(logic.deleteFailureKey(c), "deleteFailed");
  });
  test("deleteMayBePartial: only cli-failed and not-found", () => {
    assert.deepEqual(CODES.filter(logic.deleteMayBePartial), ["not-found", "cli-failed"]);
    assert.equal(logic.deleteMayBePartial("weird"), false);
  });
  test("deleteFailureText appends detail only for dirty-worktree, not-found, cli-failed, in-flight", () => {
    const t = (k: string) => `T:${k}`;
    for (const code of ["dirty-worktree", "not-found", "cli-failed", "in-flight"]) {
      assert.match(logic.deleteFailureText({ code, detail: " why " }, t as Any), /\nwhy$/);
    }
    for (const code of ["agent-running", "other-host"]) {
      assert.doesNotMatch(logic.deleteFailureText({ code, detail: "why" }, t as Any), /why/);
    }
    assert.equal(logic.deleteFailureText({ code: "cli-failed", detail: "  " }, t as Any), "T:deleteErrCliFailed");
    assert.equal(logic.deleteFailureText({ code: "cli-failed" }, t as Any), "T:deleteErrCliFailed");
    assert.equal(logic.deleteFailureText({ code: "weird", detail: "d" }, t as Any), "T:deleteFailed\nd");
  });
  test("isOtherHost: unknown on either side never blocks", () => {
    assert.equal(logic.isOtherHost("a", "b"), true);
    assert.equal(logic.isOtherHost("a", "a"), false);
    for (const v of [null, undefined, ""]) {
      assert.equal(logic.isOtherHost(v, "b"), false);
      assert.equal(logic.isOtherHost("a", v), false);
    }
  });
  test("canDeleteSession", () => {
    const ok = { running: false, hasActiveDescendants: false, hasAgent: true, ownHost: "a", hostId: "a" };
    assert.equal(logic.canDeleteSession(ok), true);
    assert.equal(logic.canDeleteSession({ ...ok, running: true }), false);
    assert.equal(logic.canDeleteSession({ ...ok, hasActiveDescendants: true }), false);
    assert.equal(logic.canDeleteSession({ ...ok, hasAgent: false }), false);
    assert.equal(logic.canDeleteSession({ ...ok, hostId: "b" }), false);
    assert.equal(logic.canDeleteSession({ ...ok, ownHost: null }), true);
  });
  test("canDeleteProject", () => {
    assert.equal(logic.canDeleteProject({ ownHost: "a", hostId: "a" }), true);
    assert.equal(logic.canDeleteProject({ ownHost: "a", hostId: "b" }), false);
    assert.equal(logic.canDeleteProject({}), true);
  });
  test("sessionDeleteWarning adds the nested line only with descendants", () => {
    assert.deepEqual(logic.sessionDeleteWarning(0), [{ key: "deleteSessionBody" }]);
    assert.deepEqual(logic.sessionDeleteWarning(3), [{ key: "deleteSessionBody" }, { key: "deleteSessionDescendants", n: 3 }]);
    assert.deepEqual(logic.sessionDeleteWarning(0, { workspaces: 2, worktrees: 1 }), [
      { key: "deleteSessionBody" },
      { key: "deleteSessionWorkspace", n: 2 },
      { key: "deleteSessionWorktree", n: 1 },
    ]);
  });
  test("chatFamily walks every level and tells whether the workspace empties", () => {
    const children = new Map([["root", ["a", "b"]], ["a", ["c"]], ["other", ["d"]]]);
    assert.deepEqual(logic.chatFamily("root", children, ["root", "a", "b", "c"]), {
      descendants: ["a", "b", "c"],
      emptiesWorkspace: true,
    });
    assert.deepEqual(logic.chatFamily("root", children, ["root", "a", "b", "c", "other"]).emptiesWorkspace, false);
    assert.deepEqual(logic.chatFamily("lone", children, ["lone"]), { descendants: [], emptiesWorkspace: true });
  });
});

test("deleteScope counts every session that goes and each workspace left empty, worktrees apart", () => {
  const children = new Map([["root", ["a", "b"]], ["a", ["c"]]]);
  const inWorkspace = new Map([["chat", ["root", "a"]], ["project", ["b", "other"]], ["tree", ["c"]], ["elsewhere", ["x"]]]);
  assert.deepEqual(logic.deleteScope("root", children, inWorkspace, new Set(["tree", "elsewhere"])),
    { descendants: 3, emptied: { workspaces: 2, worktrees: 1 } });
  assert.deepEqual(logic.deleteScope("x", new Map(), new Map([["w", ["x", "y"]]]), new Set()), { descendants: 0, emptied: { workspaces: 0, worktrees: 0 } });
});

test("a closed delete dialog counts nothing; only an open one mounts the scan", () => {
  const { react, mount } = createReact();
  let scans = 0;
  const { DeleteSessionModal } = loadClient<Any>("client/delete.tsx", [], { react, modules: {
    "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string, params?: object) => (params ? `${key}:${JSON.stringify(params)}` : key) }) },
    "./archive": { ArchiveModal: "ArchiveModal" }, "./delete-logic": logic, "./sidebar-strings": { sidebarText: {} },
    "./delete-scope": { useDeleteScope: () => { scans++; return { descendants: 2, emptied: { workspaces: 1, worktrees: 0 } }; } },
  } });
  const props = (confirming: boolean) => ({ title: "chat", agent: { key: "h:a" }, state: { confirming }, p: {} });
  const closed = mount(DeleteSessionModal, props(false)).tree() as Any;
  assert.equal(closed.props.warning, "deleteSessionBody");
  const open = mount(DeleteSessionModal, props(true)).tree() as Any;
  assert.equal(scans, 0, "a row's own dialog element never scans");
  const text = mount(open.props.warning.type, open.props.warning.props).tree() as Any;
  assert.equal(scans, 1);
  assert.match(JSON.stringify(text), /deleteSessionDescendants.*2.*deleteSessionWorkspace.*1/);
});

describe("useDelete", () => {
  let calls: [string, unknown][];
  let invalidated: unknown[];
  let refreshed: string[];
  let toasts: string[];
  let opened: unknown[];
  let impl: (name: string, input: Any) => Promise<Any>;

  function load() {
    const { react, mount } = createReact();
    const queryClient = { invalidateQueries: async (f: { queryKey: unknown }) => { invalidated.push(f.queryKey); } };
    const mod = loadClient<Any>("client/delete.tsx", ["useDelete"], {
      react,
      modules: {
        "react-native": { Pressable: "Pressable" },
        "@tanstack/react-query": { useQueryClient: () => queryClient },
        "@getpaseo/plugin/client": {
          useRpc: (rpc: { name: string }) => (input: unknown) => { calls.push([rpc.name, input]); return impl(rpc.name, input); },
          useTranslation: () => ({ t: (key: string, params?: object) => (params ? `${key}:${JSON.stringify(params)}` : key) }),
        },
        "@getpaseo/plugin/client/ui": { useToast: () => ({ show: (m: string) => toasts.push(m), error: (m: string) => toasts.push(m) }), Icon: "Icon" },
        "../shared/delete-rpc": deleteRpc,
        "./archive": { ArchiveModal: "ArchiveModal" },
        "./delete-logic": logic,
        "./sidebar-directory": { refreshSidebarDirectory: (id: string) => refreshed.push(id) },
        "./look": { TITLE_LINE: 1 },
        "./project-order": { PROJECT_ORDER_KEY: ORDER_KEY },
        "./sidebar-strings": { sidebarText: {} },
      },
    });
    return { mod, mount };
  }
  beforeEach(() => { calls = []; invalidated = []; refreshed = []; toasts = []; opened = []; impl = async () => ({ ok: true, deleted: ["x"] }); });
  const session = { kind: "session", agentId: "a1", hostId: "h1" };
  const projectT = { kind: "project", projectId: "p1", hostId: "h1" };

  test("session success: agent.delete, invalidates PROJECT_ORDER_KEY, closes, toasts, opens project", async () => {
    const { mod, mount } = load();
    const proj = { id: "p1", hostId: "h1" };
    const hook = mount(() => mod.useDelete(session, proj, (r: unknown) => opened.push(r)), undefined);
    hook.tree().begin();
    assert.equal(hook.tree().confirming, true);
    hook.tree().confirm();
    await flush();
    assert.deepEqual(plain(calls), [["agent.delete", { agentId: "a1", hostId: "h1" }]]);
    assert.deepEqual(invalidated[0], ORDER_KEY);
    assert.deepEqual(refreshed, ["h1"]);
    assert.equal(hook.tree().confirming, false);
    assert.deepEqual(toasts, ["deleteSessionDone"]);
    assert.deepEqual(plain(opened), [proj]);
  });
  test("a session with no project leaves through the caller's own way out, only once it is deleted", async () => {
    const { mod, mount } = load();
    let left = 0;
    const hook = mount(() => mod.useDelete(session, null, (r: unknown) => opened.push(r), () => { left++; }), undefined);
    impl = async () => ({ ok: false, code: "agent-running", detail: "" });
    hook.tree().begin(); hook.tree().confirm();
    await flush();
    assert.equal(left, 0);
    impl = async () => ({ ok: true, deleted: ["a1"] });
    hook.tree().confirm();
    await flush();
    assert.equal(left, 1);
    assert.deepEqual(opened, []);
  });
  test("project success: project.delete, invalidates, no navigation", async () => {
    const { mod, mount } = load();
    const hook = mount(() => mod.useDelete(projectT, null, (r: unknown) => opened.push(r)), undefined);
    hook.tree().begin(); hook.tree().confirm();
    await flush();
    assert.deepEqual(plain(calls), [["project.delete", { projectId: "p1", hostId: "h1" }]]);
    assert.deepEqual(invalidated[0], ORDER_KEY);
    assert.deepEqual(refreshed, ["h1"]);
    assert.deepEqual(toasts, ["deleteWorkspaceDone"]);
    assert.deepEqual(opened, []);
  });
  test("failure keeps the dialog open with the mapped message (detail on dirty-worktree), no refresh", async () => {
    impl = async () => ({ ok: false, code: "dirty-worktree", detail: "A workspace has uncommitted changes." });
    const { mod, mount } = load();
    const hook = mount(() => mod.useDelete(projectT, null, () => {}), undefined);
    hook.tree().begin(); hook.tree().confirm();
    await flush();
    assert.equal(hook.tree().confirming, true);
    assert.equal(hook.tree().error, "deleteErrDirtyWorktree\nA workspace has uncommitted changes.");
    assert.equal(hook.tree().pending, false);
    assert.equal(invalidated.length, 0);
    assert.deepEqual(toasts, []);
  });
  test("agent-running hides detail; cli-failed refreshes the sidebar but stays open", async () => {
    impl = async () => ({ ok: false, code: "agent-running", detail: "secret" });
    const { mod, mount } = load();
    const hook = mount(() => mod.useDelete(session, null, () => {}), undefined);
    hook.tree().begin(); hook.tree().confirm();
    await flush();
    assert.equal(hook.tree().error, "deleteErrAgentRunning");
    impl = async () => ({ ok: false, code: "cli-failed", detail: "boom" });
    hook.tree().confirm();
    await flush();
    assert.equal(hook.tree().error, "deleteErrCliFailed\nboom");
    assert.equal(hook.tree().confirming, true);
    assert.equal(invalidated.length, 2);
  });
  test("a thrown error shows its message; blank falls back to deleteFailed", async () => {
    impl = async () => { throw new Error("rpc down"); };
    const { mod, mount } = load();
    const hook = mount(() => mod.useDelete(session, null, () => {}), undefined);
    hook.tree().begin(); hook.tree().confirm();
    await flush();
    assert.equal(hook.tree().error, "rpc down");
    assert.deepEqual(refreshed, ["h1"]);
    assert.equal(invalidated.length, 2);
    impl = async () => { throw new Error(""); };
    hook.tree().confirm();
    await flush();
    assert.equal(hook.tree().error, "deleteFailed");
    assert.equal(hook.tree().confirming, true);
  });
  test("missing host id sends nothing", async () => {
    const { mod, mount } = load();
    const hook = mount(() => mod.useDelete({ ...session, hostId: "" }, null, () => {}), undefined);
    hook.tree().begin(); hook.tree().confirm();
    await flush();
    assert.deepEqual(calls, []);
    assert.equal(hook.tree().error, "deleteFailed");
  });
  test("a second confirm while pending sends one RPC", async () => {
    let release: () => void = () => {};
    impl = () => new Promise((r) => { release = () => r({ ok: true, deleted: [] }); });
    const { mod, mount } = load();
    const hook = mount(() => mod.useDelete(session, null, () => {}), undefined);
    hook.tree().begin();
    hook.tree().confirm(); await flush();
    hook.tree().confirm(); await flush();
    release(); await flush();
    assert.equal(calls.length, 1);
  });
  test("a confirmation cannot follow the same session ID onto another host", async () => {
    const { mod, mount } = load();
    const hook = mount((target: typeof session) => mod.useDelete(target, null, () => {}), session);
    hook.tree().begin();
    const stale = hook.tree().confirm;
    hook.update({ ...session, hostId: "h2" });
    await stale();
    assert.equal(hook.tree().confirming, false);
    await hook.tree().confirm();
    assert.deepEqual(calls, []);
    assert.deepEqual(refreshed, []);
  });
  test("no target: begin/confirm do nothing", async () => {
    const { mod, mount } = load();
    const hook = mount(() => mod.useDelete(null, null, () => {}), undefined);
    hook.tree().begin(); hook.tree().confirm();
    await flush();
    assert.equal(hook.tree().confirming, false);
    assert.deepEqual(calls, []);
  });
});
