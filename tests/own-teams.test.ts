import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { projectWorktrees } from "../shared/project-rpc";
import { createTeamDraft } from "../shared/team/lifecycle";
import type { TeamRecord } from "../shared/team/model";
import { teamChanges } from "../shared/team/rpc";
import { createHostRegistry, type TeamHost } from "../client/team/host-registry";
import { withPlanning } from "../client/team/planning-feed";
import { createReact, loadClient } from "./helpers/client-sandbox";
import type * as OwnTeams from "../client/team/own-teams";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const ai = { providerId: "claude", modelId: null, thinkingOptionId: null, modeId: null };
const team = (id: string, hostId = "A"): TeamRecord => createTeamDraft({
  id, hostId, projectId: "p", workspaceId: "w", createdAt: "2026-12-26T00:00:00.000Z",
  composition: { name: id, goal: "Work", plannerAi: ai, leaderAi: ai, leaderInstructions: "", roles: [], limits: { concurrentMembers: 5, totalMembers: 20, delegationDepth: 3 } },
});
const host = (hostId: string, status: TeamHost["status"], records: readonly TeamRecord[] = [], managedBy?: string): TeamHost => ({ hostId, label: hostId, status, records, ...(managedBy ? { managedBy } : {}) });

/** The hook as the sidebar uses it. `show` renders with these hosts and says what the rows get. */
function sidebar(ownHost: string | null, hosts: readonly TeamHost[]) {
  const { react, mount } = createReact({ runEffects: true });
  const { useOwnTeams } = loadClient<typeof OwnTeams>("client/team/own-teams.ts", [], { react });
  const view = mount<{ ownHost: string | null; hosts: readonly TeamHost[] }>(props => useOwnTeams(props.ownHost, props.hosts), { ownHost, hosts });
  const names = () => view.tree().records.map((record: TeamRecord) => record.id).join();
  return { view, names, show(own: string | null, next: readonly TeamHost[]) { view.update({ ownHost: own, hosts: next }); return names(); } };
}

test("the last teams stay through every kind of lost connection, and a confirmed empty list clears them", () => {
  const s = sidebar("A", [host("A", "ready", [team("one"), team("two")])]);
  assert.equal(s.names(), "one,two");
  for (const status of ["loading", "error", "offline", "loading", "unavailable", "not-installed"] as const) assert.equal(s.show("A", [host("A", status)]), "one,two", status);
  assert.equal(s.show("A", []), "one,two", "no longer listed among the hosts");
  assert.equal(s.show("A", [host("A", "ready", [team("two")])]), "two", "an ended team goes once the host says so");
  assert.equal(s.show("A", [host("A", "loading")]), "two");
  assert.equal(s.show("A", [host("A", "ready", [])]), "");
  assert.equal(s.show("A", [host("A", "error")]), "", "and does not come back");
});

test("the same list again is the same object, so no row redraws", () => {
  const s = sidebar("A", [host("A", "ready", [team("one")])]);
  const first = s.view.tree().records;
  s.show("A", [host("A", "ready", [team("one")]), host("B", "ready", [team("far", "B")])]);
  assert.equal(s.view.tree().records, first);
  s.show("A", [host("A", "loading")]);
  s.show("A", [host("A", "ready", [team("one")])]);
  assert.equal(s.view.tree().records, first, "also after a reconnect");
});

test("another host starts empty, and its former teams do not return with it", () => {
  const s = sidebar("A", [host("A", "ready", [team("one")]), host("B", "ready", [team("far", "B")])]);
  const late = s.view.tree().receive;
  assert.equal(s.show("B", [host("A", "ready", [team("one")]), host("B", "loading")]), "");
  assert.equal(s.show("A", [host("A", "loading")]), "", "A again, before it answers");
  assert.equal(s.show(null, [host("A", "ready", [team("one")])]), "", "no host named");
  assert.equal(s.view.tree().standby, false);
  late([team("one")]);
  assert.equal(s.names(), "");
  assert.equal(s.show("A", [host("A", "loading")]), "", "an answer from before the switch is not kept for the return");
});

test("the sidebar asks by itself only while the registry has no source of this host's own", () => {
  const standby = (own: string | null, hosts: readonly TeamHost[]) => { const s = sidebar(own, hosts); return s.view.tree().standby; };
  for (const status of ["ready", "loading", "error", "offline"] as const) assert.equal(standby("A", [host("A", status)]), false, status);
  assert.equal(standby("A", [host("A", "unavailable")]), true);
  assert.equal(standby("A", [host("A", "not-installed")]), true);
  assert.equal(standby("A", [host("B", "ready")]), true, "not among the hosts");
  assert.equal(standby(null, []), false);
  // Another host's Atrium keeps its own records for a host without one: they are not this host's.
  const managed = sidebar("A", [host("A", "ready", [team("theirs")], "B")]);
  assert.deepEqual([managed.names(), managed.view.tree().standby], ["", true]);

  const s = sidebar("A", [host("A", "unavailable")]);
  s.view.tree().receive([team("one"), team("far", "B")]);
  assert.equal(s.names(), "one", "its own answer shows, without other hosts' teams");
  const renders = s.view.renders();
  s.view.tree().receive([team("one")]);
  assert.equal(s.view.renders(), renders, "the same answer again draws nothing");
  assert.equal(s.show("A", [host("A", "loading")]), "one", "and stays while the registry takes over");
  assert.equal(s.show("A", [host("A", "ready", [team("one"), team("two")])]), "one,two");
});

test("with the real registry one team change is one redraw over one subscription, across a lost stream", async t => {
  mock.timers.enable({ apis: ["setTimeout", "Date"] });
  t.after(() => mock.timers.reset());
  const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
  const registry = createHostRegistry();
  const streams: Any[] = [];
  let live = 0;
  const client: Any = {
    rpc: async (contract: Any) => { assert.equal(contract.name, projectWorktrees.name); return { hostId: "A", worktrees: {} }; },
    subscribe(contract: Any, input: Any, send: Any, options: Any) {
      assert.equal(contract.name, teamChanges.name);
      live++;
      streams.push({ send: (...teams: TeamRecord[]) => send({ status: "ready", sequence: 1, collection: { version: 2, hostId: input.hostId, teams } }), close: () => options.onClosed({}) });
      return { ready: Promise.resolve(), release: async () => { live--; } };
    },
  };
  registry.install(client);
  // As useTeamHosts gives them: a new array each time, planner questions merged in.
  const hosts = () => { const source = registry.snapshot("A", "A", true); return [{ ...source, records: withPlanning(source.records, null) }]; };
  const s = sidebar("A", hosts());
  assert.equal(s.view.tree().standby, true, "not identified yet");
  registry.subscribe(() => { s.show("A", hosts()); registry.setOnline(new Set(["A"])); });
  await flush();
  assert.equal(s.view.tree().standby, false);
  streams[0].send(team("one"));
  assert.equal(s.names(), "one");
  let renders = s.view.renders();
  streams[0].send(team("one"), team("two"));
  assert.deepEqual([s.names(), s.view.renders() - renders, streams.length, live], ["one,two", 1, 1, 1]);
  renders = s.view.renders();
  streams[0].send(team("one"), team("two"));
  assert.equal(s.view.renders(), renders, "the same snapshot again");
  streams[0].close();
  await flush();
  assert.equal(s.names(), "one,two", "lost");
  mock.timers.tick(10_000);
  await flush();
  assert.deepEqual([s.names(), streams.length, s.view.tree().standby], ["one,two", 2, false], "asked again");
  streams[1].send(team("two"));
  assert.equal(s.names(), "two");
});
