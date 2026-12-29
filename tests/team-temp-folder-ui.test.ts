import assert from "node:assert/strict";
import { test } from "node:test";
import { createReact, findAll, loadClient, plain, textOf, typeName } from "./helpers/client-sandbox";
import * as rpc from "../shared/team/temp-rpc";
import type { TeamTempFolder } from "../shared/team/temp-rpc";
import * as logic from "../client/team/temp-folder-logic";
import * as diskLogic from "../client/team/disk-usage-logic";
import type { TempFolders } from "../client/team/use-temp-folders";
import type { TeamRoute } from "../client/team/host-routes";

const at = "2026-12-26T00:00:00.000Z";
const token = "a".repeat(64), newToken = "b".repeat(64);
const none = { total: 0, items: [] };
const repositories = { total: 3, items: [{ path: "work/repo", commits: 2, lastCommitAt: at }] };
function folder(patch: Partial<TeamTempFolder> = {}): TeamTempFolder {
  return { teamId: "team", state: "held", path: "/home/u/.atrium/t/abc", reasons: [], bytes: 1_234_000_000, sizeAt: at, checkedAt: at,
    noRemoteToken: null, noRemoteRepositories: none, interruptedToken: null, lastAttempt: { at, outcome: "held" }, ...patch };
}
const noRemote = (value: string) => folder({ reasons: [{ code: "git-no-remote", count: 1, examples: ["work/repo"] }], noRemoteToken: value, noRemoteRepositories: repositories });
const flush = async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve)); };

/** One host's daemon: the list answers `folders`, a cleanup marks the folder as cleaning. */
function daemon(folders: TeamTempFolder[] = []) {
  const state = { folders, calls: [] as unknown[][], error: null as Error | null, status: "ready" as "ready" | "remote" };
  const route = { temp: {
    async list(input: unknown) {
      state.calls.push(["list", plain(input)]);
      if (state.error) throw state.error;
      return state.status === "ready" ? { status: "ready", folders: state.folders } : { status: state.status };
    },
    async clean(input: { id: string }) {
      state.calls.push(["clean", plain(input)]);
      const next = { ...state.folders.find(item => item.teamId === input.id)!, state: "cleaning" };
      state.folders = state.folders.map(item => item.teamId === input.id ? next : item);
      return { status: "started", folder: next };
    },
  } } as unknown as TeamRoute;
  const cleans = () => state.calls.filter(call => call[0] === "clean").map(call => call[1]);
  return { state, route, cleans, lists: () => state.calls.filter(call => call[0] === "list").length };
}

function setup(daemons: Record<string, ReturnType<typeof daemon>>) {
  const { react, mount } = createReact({ runEffects: true });
  const timers = new Map<number, { run: () => void; ms: number }>();
  let timer = 0;
  const mod = loadClient<{ useTempFolders: typeof import("../client/team/use-temp-folders").useTempFolders }>("client/team/use-temp-folders.ts", [], {
    react, modules: { "../../shared/team/temp-rpc": rpc, "./temp-folder-logic": logic },
    globals: { setTimeout: (run: () => void, ms: number) => { timers.set(++timer, { run, ms }); return timer; }, clearTimeout: (id: number) => { timers.delete(id); } },
  });
  const routes = new Map(Object.entries(daemons).map(([id, item]) => [id, item.route]));
  let hooks!: TempFolders;
  const wanted = Object.keys(daemons).map(hostId => ({ hostId, teamIds: ["team"] }));
  const screen = mount((props: { wanted: typeof wanted }) => { hooks = mod.useTempFolders(props.wanted, id => routes.get(id) ?? null); return null; }, { wanted });
  const tick = async () => {
    const pending = [...timers.values()];
    timers.clear();
    for (const { run, ms } of pending) { assert.equal(ms, 2_000); run(); }
    await flush();
  };
  return { screen, routes, timers, tick, dialog: () => hooks.dialog, get temp() { return hooks; } };
}

test("the list is read again every two seconds only while a folder is being cleaned, and never after the screen closes", async () => {
  const host = daemon([folder()]);
  const h = setup({ host });
  await flush();
  assert.equal(host.lists(), 1);
  assert.equal(h.timers.size, 0);
  h.temp.clean("host", "team");
  await flush();
  assert.deepEqual(host.cleans(), [{ hostId: "host", id: "team" }]);
  assert.equal(h.temp.run("host", "team"), "running");
  await h.tick();
  assert.equal(host.lists(), 2);
  host.state.folders = [folder({ state: "deleted", bytes: null })];
  await h.tick();
  assert.equal(h.temp.run("host", "team"), "done");
  assert.equal(h.timers.size, 0);
  h.temp.clean("host", "team");
  await flush();
  assert.equal(h.timers.size, 1);
  h.screen.unmount();
  assert.equal(h.timers.size, 0);
});

test("leaving the ended list stops reading", async () => {
  const host = daemon([folder({ state: "cleaning" })]);
  const h = setup({ host });
  await flush();
  assert.equal(h.timers.size, 1);
  h.screen.update({ wanted: [] });
  assert.equal(h.timers.size, 0);
  assert.equal(h.temp.host("host"), null);
});

test("repositories without a remote are confirmed after a fresh check, with exactly the token the dialog showed", async () => {
  const host = daemon([noRemote(token)]);
  const h = setup({ host });
  await flush();
  // A saved token alone asks nothing: the user runs a cleanup first.
  assert.equal(h.temp.dialog, null);
  h.temp.clean("host", "team");
  await flush();
  assert.equal(h.temp.dialog, null);
  host.state.folders = [noRemote(token)];
  await h.tick();
  assert.equal(h.dialog()?.kind, "no-remote");
  assert.equal(h.temp.dialogValid, true);
  assert.equal(h.dialog()?.folder.noRemoteRepositories.total, 3);
  h.temp.confirm();
  await flush();
  assert.equal(h.temp.dialog, null);
  assert.deepEqual(host.cleans(), [{ hostId: "host", id: "team" }, { hostId: "host", id: "team", confirmNoRemote: token }]);

  // The repositories changed meanwhile: nothing was deleted, and the new list is asked about.
  host.state.folders = [{ ...noRemote(newToken), lastAttempt: { at, outcome: "confirmation-changed" } }];
  await h.tick();
  assert.equal(h.dialog()?.token, newToken);
  assert.equal(h.dialog()?.changed, true);
  h.temp.closeDialog();
  assert.equal(host.cleans().length, 2);
});

test("a confirmed run that fails does not ask again by itself", async () => {
  const host = daemon([noRemote(token)]);
  const h = setup({ host });
  await flush();
  h.temp.clean("host", "team");
  await flush();
  host.state.folders = [noRemote(token)];
  await h.tick();
  h.temp.confirm();
  await flush();
  host.state.folders = [{ ...noRemote(token), lastAttempt: { at, outcome: "failed" } }];
  await h.tick();
  assert.equal(h.temp.dialog, null);
});

test("a dialog whose token is no longer the listed one sends nothing", async () => {
  const host = daemon([noRemote(token)]);
  const h = setup({ host });
  await flush();
  h.temp.clean("host", "team");
  await flush();
  host.state.folders = [noRemote(token)];
  await h.tick();
  // The list is read again (another team ended) and now stands for other commits.
  host.state.folders = [noRemote(newToken)];
  h.screen.update({ wanted: [{ hostId: "host", teamIds: ["team", "other"] }] });
  await flush();
  assert.equal(h.dialog()?.token, token);
  assert.equal(h.temp.dialogValid, false);
  h.temp.confirm();
  await flush();
  assert.equal(host.cleans().length, 1);
});

test("an unfinished deletion is continued only through its own confirmation", async () => {
  const host = daemon([folder({ interruptedToken: token, lastAttempt: { at, outcome: "interrupted" } })]);
  const h = setup({ host });
  await flush();
  h.temp.askResume("host", "team");
  assert.equal(h.dialog()?.kind, "resume");
  assert.equal(host.cleans().length, 0);
  h.temp.confirm();
  await flush();
  assert.deepEqual(host.cleans(), [{ hostId: "host", id: "team", resumeInterrupted: token }]);
});

test("each host is asked and answered on its own route, even for the same team id", async () => {
  const a = daemon([folder({ bytes: 1 })]), b = daemon([folder({ bytes: 2 })]);
  const h = setup({ a, b });
  await flush();
  assert.equal(h.temp.host("a")?.folders.get("team")?.bytes, 1);
  assert.equal(h.temp.host("b")?.folders.get("team")?.bytes, 2);
  h.temp.clean("b", "team");
  await flush();
  assert.deepEqual(a.cleans(), []);
  assert.deepEqual(b.cleans(), [{ hostId: "b", id: "team" }]);
  assert.equal(h.temp.host("a")?.folders.get("team")?.state, "held");
  assert.equal(h.temp.run("a", "team"), null);
});

test("a replaced route drops what it read and the confirmation made from it", async () => {
  const host = daemon([folder({ interruptedToken: token })]);
  const h = setup({ host });
  await flush();
  h.temp.askResume("host", "team");
  const next = daemon([]);
  h.routes.set("host", next.route);
  h.screen.update({ wanted: [{ hostId: "host", teamIds: ["team"] }] });
  await flush();
  assert.equal(h.temp.dialog, null);
  assert.equal(h.temp.host("host")?.folders.size, 0);
  assert.equal(next.lists(), 1);
});

test("an older host hides the feature, a remote one says so, and a failed read is not an empty list", async () => {
  const old = daemon(), remote = daemon(), broken = daemon();
  old.state.error = new Error("Plugin atrium does not contribute RPC team.temp.list");
  remote.state.status = "remote";
  broken.state.error = new Error("Connection lost");
  const h = setup({ old, remote, broken });
  await flush();
  assert.deepEqual(["old", "remote", "broken"].map(id => h.temp.host(id)?.status), ["unsupported", "remote", "error"]);
  broken.state.error = null;
  h.temp.retry("broken");
  await flush();
  assert.equal(h.temp.host("broken")?.status, "ready");
  assert.equal(logic.isTempUnsupported(new Error("Unknown RPC method: team.temp.list")), true);
  assert.equal(logic.isTempUnsupported(new Error("Unknown RPC method: team.list")), false);
});

test("only a folder that is known to be there is shown or blocks deleting the record", () => {
  assert.equal(logic.showsTempFolder(undefined, false), false);
  assert.equal(logic.showsTempFolder(folder({ state: "active" }), false), false);
  assert.equal(logic.showsTempFolder(folder({ state: "deleted" }), false), false);
  assert.equal(logic.showsTempFolder(folder({ state: "deleted" }), true), true);
  for (const state of ["pending", "cleaning", "held"]) assert.equal(logic.blocksRecordDelete(folder({ state })), true);
  for (const state of ["active", "deleted", "later"]) assert.equal(logic.blocksRecordDelete(folder({ state })), false);
  assert.equal(logic.blocksRecordDelete(undefined), false);
  assert.equal(logic.blocksRecordDelete(folder({ reasons: [{ code: "not-ours", count: 1, examples: [] }] })), false);
});

test("sizes read in decimal units and an unmeasured folder shows none", () => {
  assert.equal(logic.formatBytes(null, "en"), null);
  assert.equal(logic.formatBytes(17_040_000_000, "en"), "17 GB");
  assert.equal(logic.formatBytes(1_550_000, "en"), "1.6 MB");
  assert.equal(logic.formatBytes(4096, "en"), "4.1 KB");
});

function view() {
  const { react } = createReact();
  return loadClient<typeof import("../client/team/temp-folder-view")>("client/team/temp-folder-view.tsx", [], {
    react, modules: {
      "@getpaseo/plugin/client": { useTranslation: () => ({ locale: "en", t: (key: string, vars?: object) => vars ? key + JSON.stringify(vars) : key }) },
      "../../shared/team/temp-rpc": rpc, "./temp-folder-logic": logic, "./disk-usage-logic": diskLogic,
      "./controls": { Action: "Action", Note: "Note" },
      "@getpaseo/plugin/client/ui": { Modal: Object.assign("Modal", { Content: "ModalContent" }), ScrollView: "ScrollView" },
    },
  });
}
const actions = (tree: unknown) => findAll(tree, el => typeName(el) === "Action").map(el => el.props);
const section = (value: TeamTempFolder, run: "running" | "done" | "failed" | null = null) =>
  view().TempFolderSection({ folder: value, run, disabled: false, p: {} as never, onClean() {}, onResume() {} });

test("a kept folder shows its size and reasons, and words from a newer host become general ones", () => {
  const tree = section(folder({ reasons: [{ code: "process", count: 2, examples: ["node (12)"] }, { code: "later-code", count: 1, examples: [] }] }));
  const text = textOf(tree);
  assert.match(text, /tempTitle · tempSize\{"size":"1.2 GB"\}/);
  assert.match(text, /tempReasonProcess \(2\).*node \(12\).*tempReasonOther/);
  assert.doesNotMatch(text, /later-code|git-|held/);
  assert.deepEqual(actions(tree).map(action => [action.label, action.disabled]), [["tempClean", false]]);
  const unknown = textOf(section(folder({ state: "later-state", lastAttempt: { at, outcome: "later-outcome" } })));
  assert.match(unknown, /tempUnknownState/);
  assert.doesNotMatch(unknown, /later/);
});

test("after a partial cleanup it lists what is left and why, and the room that is really gained", () => {
  const kept = { total: 22, items: [{ path: "work", reasons: ["git-uncommitted", "git-unpushed"] }, { path: "tree", reasons: ["linked"] }, { path: "odd", reasons: ["later"] }] };
  const value = folder({ kept, reasons: [{ code: "git-uncommitted", count: 1, examples: ["work"] }], reclaimableBytes: 200_000_000, reclaimableEstimated: true });
  const text = textOf(section(value, "done"));
  assert.match(text, /tempSize\{"size":"1.2 GB"\} · diskFreesAbout\{"size":"200 MB"\}/);
  assert.match(text, /tempKeptOnly.*work.*tempReasonUncommitted tempReasonUnpushed.*tree.*tempKeptLinked.*odd.*tempReasonOther.*tempMoreRepositories\{"n":19\}/);
  assert.doesNotMatch(text, /tempHeld|later/);
  assert.match(textOf(section(folder({ reclaimableBytes: null, reclaimableEstimated: true }))), /diskFreesUnknown/);
  assert.doesNotMatch(textOf(section(folder())), /diskFrees/);
  assert.match(textOf(section({ ...value, lastAttempt: { at, outcome: "failed" } })), /tempFailed.*tempReasonUncommitted/);
});

test("cleaning, deleted, held again, failed and interrupted read differently", () => {
  assert.match(textOf(section(folder({ state: "cleaning" }))), /tempCleaning/);
  assert.equal(actions(section(folder({ state: "cleaning" })))[0]!.disabled, true);
  const deleted = section(folder({ state: "deleted" }), "done");
  assert.match(textOf(deleted), /tempDeleted/);
  assert.equal(actions(deleted).length, 0);
  assert.match(textOf(section(folder(), "done")), /tempHeldAgain/);
  assert.match(textOf(section(folder({ lastAttempt: { at, outcome: "failed" } }), "done")), /tempFailed/);
  assert.match(textOf(section(folder(), "failed")), /tempRequestFailed/);
  const interrupted = section(folder({ interruptedToken: token }));
  assert.match(textOf(interrupted), /tempInterrupted/);
  assert.deepEqual(actions(interrupted).map(action => action.label), ["tempResume"]);
});

test("the confirmation lists the repositories and their total, and a stale one cannot delete", () => {
  const dialog = { kind: "no-remote" as const, hostId: "host", teamId: "team", token, folder: noRemote(token), changed: false };
  const render = (valid: boolean) => view().TempConfirmDialog({ dialog, valid, teamName: "Team", disabled: false, p: {} as never, onCancel() {}, onConfirm() {} });
  const text = textOf(render(true));
  assert.match(text, /tempConfirmHint/);
  assert.match(text, /tempRepositories\{"n":3\}.*work\/repo.*tempCommits\{"n":2\}.*tempLastCommit.*tempMoreRepositories\{"n":2\}/);
  assert.equal(actions(render(true)).at(-1)!.disabled, false);
  assert.equal(actions(render(false)).at(-1)!.disabled, true);
});
