import assert from "node:assert/strict";
import { test } from "node:test";
import { createReact, findAll, loadClient, textOf, typeName } from "./helpers/client-sandbox";
import { createTeamDraft } from "../shared/team/lifecycle";
import { DEFAULT_TEAM_LIMITS, type TeamRecord } from "../shared/team/model";
import * as logic from "../client/team/management-logic";
import * as work from "../client/team/background-work-logic";
import * as autoTeam from "../client/team/auto-team-logic";
import type { BackgroundSession, PaseoBackgroundItem } from "../client/team/background-work-logic";

const scope = { hostId: "host", projectId: "project", teamId: "team", sessionId: "session", agentId: "agent", workspaceId: "workspace" };
const item = { id: "work", kind: "shell", description: null, command: "npm run dev", startedAt: "2026-12-11T00:00:00Z", canStop: true, stopToken: "exact-token" };
const session = { key: scope.sessionId, title: "QA", scope };
const other = { key: "other", title: "QA (2)", scope: { ...scope, sessionId: "other", agentId: "other-agent" } };
type Module = typeof import("../client/team/background-work");

function fakeAgent(ownerScope = scope) {
  let current: PaseoBackgroundItem[] = [item];
  let owner = { ...ownerScope };
  let stopFails = false;
  const stopped: unknown[] = [];
  const agent = {
    refresh: async () => ({
      agent: { id: ownerScope.agentId, workspaceId: ownerScope.workspaceId, archivedAt: null, metadata: { "atrium.team.session": owner } },
    }),
    backgroundWork: {
      list: async () => current,
      stop: async (value: unknown) => {
        if (stopFails) throw new Error("Provider rejected stop");
        stopped.push(value);
      },
      subscribe: (listener: (items: typeof current) => void) => { listener(current); return () => {}; },
    },
  };
  return {
    agent, stopped, replace: (items: typeof current) => { current = items; },
    changeOwner: () => { owner = { ...owner, hostId: "other" }; },
    failStop: (fails: boolean) => { stopFails = fails; },
  };
}

const baseModules = {
  "./background-work-logic": work,
  "./auto-team-logic": autoTeam,
  "./management-logic": logic,
  "./menu": { useTeamTouch: () => true },
};
const t = (key: string, args?: Record<string, string | number>) => args ? [key, ...Object.values(args)].join(":") : key;

test("confirmed background stop rechecks owner, exact live item, stop token and current view", async () => {
  const { stopConfirmedBackgroundWork } = loadClient<Module>("client/team/background-work.tsx", [], { modules: baseModules });
  const f = fakeAgent();
  await stopConfirmedBackgroundWork(f.agent as never, scope, item, () => true);
  assert.deepEqual(f.stopped, [item]);
  f.replace([{ ...item, stopToken: "new-token" }]);
  await assert.rejects(stopConfirmedBackgroundWork(f.agent as never, scope, item, () => true));
  f.replace([{ ...item, canStop: false }]);
  await assert.rejects(stopConfirmedBackgroundWork(f.agent as never, scope, item, () => true));
  const monitor = { ...item, kind: "monitor", command: undefined, description: "original monitor" };
  f.replace([{ ...monitor, description: "replacement monitor" }]);
  await assert.rejects(stopConfirmedBackgroundWork(f.agent as never, scope, monitor, () => true));
  f.replace([item]);
  let checks = 0;
  await assert.rejects(stopConfirmedBackgroundWork(f.agent as never, scope, item, () => ++checks < 3));
  f.changeOwner();
  await assert.rejects(stopConfirmedBackgroundWork(f.agent as never, scope, item, () => true));
  assert.equal(f.stopped.length, 1);
});

test("list filters and paginates fixtures, confirms across sessions, and leaves failed items selectable", async () => {
  const f = fakeAgent();
  const g = fakeAgent(other.scope);
  g.failStop(true);
  const monitor = { ...item, kind: "monitor", command: undefined, description: "Waiting for the job", startedAt: "" };
  g.replace([monitor]);
  const fixtures = [item, ...Array.from({ length: 11 }, (_, i) => ({
    ...item, id: `shell-${i}`, command: `echo ${i}`, canStop: false,
  }))];
  f.replace(fixtures);
  const { react, mount } = createReact({ runEffects: true });
  const { BackgroundWorkList } = loadClient<{ BackgroundWorkList(props: unknown): unknown }>("client/team/background-work.tsx", ["BackgroundWorkList"], {
    react, globals: { setInterval: () => 1, clearInterval: () => undefined }, modules: {
      ...baseModules,
      "@getpaseo/plugin/client": { useTranslation: () => ({ t }), getPaseoClient: (host: string) => {
        assert.equal(host, scope.hostId);
        return { agents: { ref: (id: string) => id === scope.agentId ? f.agent : g.agent } };
      } },
      "@getpaseo/plugin/client/ui": { Modal: Object.assign("Modal", { Content: "ModalContent" }), ScrollView: "ScrollView" },
    },
  });
  const props = { targets: [session, other], p: {}, disabled: false };
  const h = mount(BackgroundWorkList, props);
  const rows = () => findAll(h.tree(), el => typeName(el) === "BackgroundWorkRow");
  const action = (label: string) => findAll(h.tree(), el => typeName(el) === "Action" && el.props.label === label).at(-1);
  const filter = (label: string) => findAll(h.tree(), el => typeName(el) === "Pressable" && textOf(el) === label)[0];
  const disclosure = () => findAll(h.tree(), el => el.props.accessibilityLabel?.startsWith("backgroundWorkSummary:"))[0];
  const source = (session: BackgroundSession) => findAll(h.tree(),
    el => typeName(el) === "BackgroundSubscription" && el.props.session.key === session.key)[0]!.props;
  // The sandbox renders one component at a time. Deliver the same fixture snapshots as the subscription children.
  source(session).update(session.key, { items: fixtures });
  assert.ok(textOf(h.tree()).includes("backgroundPartialCount"));
  source(other).update(other.key, { failed: true });
  action("retry")!.props.onPress();
  assert.equal(source(session).attempt, 0);
  assert.equal(source(other).attempt, 1);
  source(other).update(other.key, { items: [monitor] });

  assert.equal(disclosure()?.props.accessibilityLabel, "backgroundWorkSummary:12:1");
  assert.equal(disclosure()?.props.accessibilityState.expanded, false);
  assert.equal(disclosure()?.props["aria-expanded"], false);
  assert.equal(rows().length, 0);
  assert.equal(filter("backgroundAll"), undefined);
  disclosure()!.props.onPress();
  assert.equal(disclosure()?.props.accessibilityState.expanded, true);
  assert.equal(disclosure()?.props["aria-expanded"], true);
  assert.equal(rows().length, 10);
  disclosure()!.props.onPress();
  assert.equal(rows().length, 0);
  disclosure()!.props.onPress();
  action("backgroundShowMore:3")!.props.onPress();
  assert.equal(rows().length, 13);
  const shellRow = rows().find(el => el.props.item.id === item.id && el.props.item.kind === "shell");
  shellRow!.props.onSelect();
  filter("backgroundMonitor")!.props.onPress();
  assert.equal(rows().length, 1);
  rows()[0]!.props.onSelect();
  assert.equal(f.stopped.length + g.stopped.length, 0);
  action("backgroundStopSelected:2")!.props.onPress();
  assert.equal(f.stopped.length + g.stopped.length, 0);
  const modal = findAll(h.tree(), el => el.props.open === true)[0];
  assert.match(textOf(modal), /npm run dev.*Waiting for the job/);
  assert.ok(findAll(modal, el => typeName(el) === "ScrollView").length);
  action("backgroundStopSelected:2")!.props.onPress();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(f.stopped, [item]);
  assert.deepEqual(g.stopped, []);
  assert.match(textOf(h.tree()), /backgroundStopResult:1:1/);
  assert.equal(rows()[0]!.props.item, monitor);
  assert.equal(rows()[0]!.props.selected, false);
  filter("backgroundAll")!.props.onPress();
  assert.equal(rows().length, 10);
  assert.equal(disclosure()?.props.accessibilityLabel, "backgroundWorkSummary:11:1");

  filter("backgroundMonitor")!.props.onPress();
  g.failStop(false);
  rows()[0]!.props.onSelect();
  action("backgroundStopSelected:1")!.props.onPress();
  action("backgroundStopSelected:1")!.props.onPress();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(g.stopped, [monitor]);
  source(session).update(session.key, { items: [] });
  assert.equal(disclosure(), undefined);
  assert.equal(rows().length, 0);
  assert.match(textOf(h.tree()), /backgroundStopResult:1:0/);
});

test("a row previews one line and expands the exact command separately from selection", () => {
  const { react, mount } = createReact();
  const { BackgroundWorkRow } = loadClient<{ BackgroundWorkRow(props: unknown): unknown }>("client/team/background-work.tsx", ["BackgroundWorkRow"], {
    react, modules: { ...baseModules, "@getpaseo/plugin/client": { useTranslation: () => ({ t }) } },
  });
  const command = `printf '  long\\n\n${"ab".repeat(50)}'`;
  let selected = 0;
  const h = mount(BackgroundWorkRow, { item: { ...item, command }, now: Date.parse(item.startedAt) + 91_000, p: {},
    selected: false, locked: false, onSelect: () => selected++ });
  const press = (role: string) => findAll(h.tree(), el => el.props.accessibilityRole === role)[0];
  assert.ok(findAll(h.tree(), el => el.props.numberOfLines === 1 && textOf(el).endsWith("…")).length);
  assert.ok(textOf(h.tree()).includes("backgroundMinutes:1"));
  assert.ok(!textOf(h.tree()).includes(command));
  press("button")!.props.onPress();
  assert.equal(selected, 0);
  assert.ok(findAll(h.tree(), el => el.props.selectable === true && textOf(el) === command).length);
  press("checkbox")!.props.onPress();
  assert.equal(selected, 1);
});

test("discovery excludes foreign hosts, wrong workspaces and sessions without work", () => {
  const ai = { providerId: "profile", modelId: null, thinkingOptionId: null, modeId: null };
  const team: TeamRecord = { ...createTeamDraft({ id: scope.teamId, hostId: scope.hostId, projectId: scope.projectId, workspaceId: scope.workspaceId, createdAt: item.startedAt,
    composition: { name: "Team", goal: "Review", plannerAi: ai, leaderAi: ai, leaderInstructions: "", limits: DEFAULT_TEAM_LIMITS, roles: [] } }),
    status: "active", leader: { id: scope.sessionId, agentId: scope.agentId, workspaceId: scope.workspaceId, status: "idle", ai, createdAt: item.startedAt } };
  const agent = { id: scope.agentId, workspaceId: scope.workspaceId, ref: { id: scope.agentId, hostId: scope.hostId }, backgroundWork: { count: 1 } };
  let agents = [agent, { ...agent, id: "unrelated", ref: { ...agent.ref, id: "unrelated" } }, { ...agent, ref: { ...agent.ref, hostId: "foreign" } }, { ...agent, workspaceId: "foreign" }, { ...agent, backgroundWork: { count: 0 } }];
  const { TeamBackgroundWork, TeamBackgroundWorkCount } = loadClient<Module>("client/team/background-work.tsx", [], {
    modules: { ...baseModules, "@getpaseo/plugin/client": {
      useTranslation: () => ({ t }),
      useAgents: ({ where, groupBy }: { where: (agent: unknown) => boolean; groupBy: (agent: unknown) => string }) =>
        agents.filter(where).map(agent => ({ key: groupBy(agent), items: [agent.ref] })),
    } },
  });
  const render = () => TeamBackgroundWork({ team, p: {} as never, disabled: false });
  const targets = () => findAll(render(), el => typeName(el) === "BackgroundWorkList")[0]!.props.targets;
  assert.equal(targets().length, 1);
  assert.equal(targets()[0].scope.agentId, scope.agentId);
  assert.ok(findAll(TeamBackgroundWorkCount({ team, p: {} as never }), el => typeName(el) === "Text").length);
  agents = agents.slice(1);
  assert.equal(targets().length, 0);
  assert.equal(TeamBackgroundWorkCount({ team, p: {} as never }), null);
});

test("auto teams reuse Paseo streams only for live work and never offer selection or stop", () => {
  const { react, mount } = createReact({ runEffects: true });
  const subscribed: string[] = [];
  let unsubscribed = 0;
  const fixture = fakeAgent();
  fixture.replace([item, { ...item, id: "monitor", kind: "monitor", command: "watch changes" }]);
  const modules = {
    ...baseModules,
    "@getpaseo/plugin/client": { useTranslation: () => ({ t }), getPaseoClient: (host: string) => ({
      agents: { ref: (id: string) => ({ backgroundWork: { subscribe: (receive: (items: PaseoBackgroundItem[]) => void) => {
        subscribed.push(host + "/" + id);
        fixture.agent.backgroundWork.subscribe(receive);
        return () => { unsubscribed++; };
      } } }) },
    }) },
  };
  const { AutoBackgroundWork, BackgroundWorkList, BackgroundWorkRow } =
    loadClient("client/team/background-work.tsx", ["BackgroundWorkList", "BackgroundWorkRow"], {
      react, globals: { setInterval: () => 1, clearInterval: () => undefined }, modules,
    });
  const leader = { hostId: "own", id: "root", title: "Root", backgroundCount: 0, workspaceId: "ws" };
  const member = { ...leader, id: "child", title: "Review", backgroundCount: 2 };
  const team = { id: "auto:internal", leader, members: [member] };
  const list = AutoBackgroundWork({ team, p: {} });
  assert.equal(list.props.targets.length, 1);
  assert.ok(!("teamId" in list.props.targets[0].scope));
  assert.equal(AutoBackgroundWork({ team: { ...team, members: [] }, p: {} }), null);
  const h = mount(BackgroundWorkList, list.props);
  const source = findAll(h.tree(), el => typeName(el) === "BackgroundSubscription")[0]!;
  // Drive the subscription child separately and retain its cleanup as React would.
  let cleanup = () => {};
  const { BackgroundSubscription } = loadClient("client/team/background-work.tsx", ["BackgroundSubscription"], {
    modules: { ...modules, react: { useEffect: (run: () => () => void) => { cleanup = run(); } } },
  });
  BackgroundSubscription(source.props);
  assert.deepEqual(subscribed, ["own/child"]);
  const toggle = findAll(h.tree(), el => el.props.accessibilityLabel === "backgroundWorkSummary:1:1")[0]!;
  assert.equal(toggle.props["aria-expanded"], false);
  toggle.props.onPress();
  const rows = findAll(h.tree(), el => typeName(el) === "BackgroundWorkRow");
  assert.equal(rows.length, 2);
  assert.ok(rows.every(row => row.props.onSelect === undefined));
  assert.equal(findAll(BackgroundWorkRow(rows[0]!.props), el => el.props.accessibilityRole === "checkbox").length, 0);
  assert.equal(findAll(h.tree(), el => typeName(el) === "Action").length, 0);
  cleanup();
  assert.equal(unsubscribed, 1);
  assert.equal(fixture.stopped.length, 0);
});

test("the directory asks each candidate's list once and counts only shells and monitors", () => {
  const { react, mount } = createReact({ runEffects: true });
  const lists = new Map<string, (items: PaseoBackgroundItem[]) => void>();
  let unsubscribed: string[] = [];
  const modules = {
    ...baseModules,
    "@getpaseo/plugin/client": { useTranslation: () => ({ t }), getPaseoClient: (host: string) => ({
      agents: { ref: (id: string) => ({ backgroundWork: { subscribe: (receive: (items: PaseoBackgroundItem[]) => void) => {
        lists.set(host + "/" + id, receive);
        return () => { unsubscribed.push(host + "/" + id); };
      } } }) },
    }) },
  };
  const { useShownBackgroundCounts } = loadClient("client/team/background-work.tsx", [], { react, modules });
  const Probe = ({ sessions }: { sessions: { hostId: string; id: string }[] }) =>
    ({ type: "Probe", props: { counts: Object.fromEntries(useShownBackgroundCounts(sessions)) } });
  const solo = { hostId: "own", id: "solo" };
  const h = mount(Probe, { sessions: [solo, solo] });
  assert.deepEqual([...lists.keys()], ["own/solo"]);
  assert.deepEqual(h.tree().props.counts, {});
  lists.get("own/solo")!([{ id: "beat", kind: "heartbeat", startedAt: "2026-12-11T00:00:00Z", description: null }]);
  assert.deepEqual(h.tree().props.counts, { '["own","solo"]': 0 });
  lists.get("own/solo")!([{ ...item, id: "a" }, { ...item, id: "a" }, { ...item, id: "m", kind: "monitor" }]);
  assert.deepEqual(h.tree().props.counts, { '["own","solo"]': 2 });
  // A session that is no longer a candidate stops its list and drops its answer.
  h.update({ sessions: [] });
  assert.deepEqual(unsubscribed, ["own/solo"]);
  assert.deepEqual(h.tree().props.counts, {});
});

/** Every background list the directory opens, with its callbacks, and the client each host has now. */
function countLists() {
  type List = { id: string; client: number; receive(items: PaseoBackgroundItem[]): void; fail(): void; open: boolean };
  const opened: List[] = [];
  const clients = new Map<string, object | null>();
  const connect = (host: string, client: number | null) => clients.set(host, client === null ? null : {
    agents: { ref: (agent: string) => ({ backgroundWork: { subscribe: (receive: List["receive"], { onError }: { onError(): void }) => {
      const list = { id: `${host}/${agent}`, client, receive, fail: onError, open: true };
      opened.push(list);
      return () => { assert.ok(list.open, "a list is released once"); list.open = false; };
    } } }) },
  });
  connect("own", 1);
  const { react, mount } = createReact({ runEffects: true });
  const { useShownBackgroundCounts } = loadClient("client/team/background-work.tsx", [], { react, modules: {
    ...baseModules, "@getpaseo/plugin/client": { useTranslation: () => ({ t }), getPaseoClient: (host: string) => {
      const client = clients.get(host);
      if (!client) throw new Error("Paseo host is disconnected");
      return client;
    } },
  } });
  const Probe = ({ ids }: { ids: string[] }) => ({ type: "Probe", props: {
    counts: Object.fromEntries(useShownBackgroundCounts(ids.map(id => ({ hostId: id.split("/")[0], id: id.split("/")[1] })))) } });
  const h = mount(Probe, { ids: [] as string[] });
  return {
    opened, connect, show: (...ids: string[]) => { h.update({ ids }); }, unmount: h.unmount,
    open: () => opened.filter(list => list.open).map(list => list.id).sort(),
    last: (id: string) => opened.filter(list => list.id === id).at(-1)!,
    counts: () => Object.fromEntries(Object.entries(h.tree().props.counts).map(([key, count]) => [JSON.parse(key).join("/"), count])),
  };
}

test("a session that comes or goes opens or closes only its own background list", () => {
  const f = countLists();
  const team = Array.from({ length: 20 }, (_, i) => `own/s${i}`);
  f.show(...team);
  assert.equal(f.opened.length, 20);
  for (const id of team) f.last(id).receive([item]);
  for (let i = 0; i < 25; i++) {
    f.show(...team, "own/guest");
    assert.equal(f.counts()["own/s0"], 1);
    f.show(...team);
  }
  assert.equal(f.opened.length, 45);
  assert.deepEqual(f.open(), [...team].sort());
  assert.deepEqual(f.counts(), Object.fromEntries(team.map(id => [id, 1])));
  f.unmount();
  assert.deepEqual(f.open(), []);
});

test("each background list answers for its own session, and not after it closed", () => {
  const f = countLists();
  f.show("own/a", "own/b");
  f.last("own/a").receive([item]);
  f.last("own/b").receive([item, { ...item, id: "two" }]);
  assert.deepEqual(f.counts(), { "own/a": 1, "own/b": 2 });
  const old = f.last("own/a");
  f.show("own/b");
  old.receive([item]);
  assert.deepEqual(f.counts(), { "own/b": 2 });
  f.show("own/a", "own/b");
  f.last("own/a").receive([item]);
  old.fail();
  old.receive([]);
  assert.deepEqual(f.counts(), { "own/a": 1, "own/b": 2 });
});

test("a failed background list opens again at the next change, unless it recovered by itself", () => {
  const f = countLists();
  f.show("own/a", "own/b");
  for (const id of ["own/a", "own/b"]) { f.last(id).receive([item]); f.last(id).fail(); }
  assert.deepEqual(f.counts(), {});
  f.last("own/b").receive([item]);
  assert.deepEqual(f.counts(), { "own/b": 1 });
  f.show("own/a", "own/b", "own/c");
  assert.deepEqual(f.opened.map(list => list.id), ["own/a", "own/b", "own/a", "own/c"]);
  assert.deepEqual(f.open(), ["own/a", "own/b", "own/c"]);
});

test("a host's new client opens its lists again; other hosts and a disconnected host keep theirs", () => {
  const f = countLists();
  f.connect("far", 1);
  f.show("own/a", "far/b");
  for (const id of ["own/a", "far/b"]) f.last(id).receive([item]);
  f.connect("far", null);
  f.show("own/a", "far/b", "far/c");
  assert.deepEqual(f.counts(), { "own/a": 1, "far/b": 1 });
  assert.deepEqual(f.open(), ["far/b", "own/a"]);
  f.connect("far", 2);
  f.show("own/a", "far/b", "far/c", "own/d");
  assert.deepEqual(f.open(), ["far/b", "far/c", "own/a", "own/d"]);
  assert.deepEqual(["far/b", "far/c", "own/a"].map(id => f.last(id).client), [2, 2, 1]);
  assert.equal(f.opened.filter(list => list.id === "own/a").length, 1);
});
