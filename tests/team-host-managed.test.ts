// A host with no Atrium of its own (B) has its teams run by the Atrium of an installed host (A):
// the registry subscribes B's snapshots through A's client and allows team operations only.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { createHostRegistry, managedRetryMs, notInstalledAfterMs } from "../client/team/host-registry";
import { layerRegistries } from "../client/team/host-layers";
import type { TeamRecord } from "../shared/team/model";
import type { TeamListResult } from "../shared/team/rpc";

type Feed = { hostId: string; receive(result: TeamListResult): void; close(): void; released: boolean };

function installation(hostId: string) {
  const calls: string[] = [];
  const feeds: Feed[] = [];
  const client = {
    async rpc({ name }: { name: string }, input?: { hostId?: string }) {
      calls.push(name + (input?.hostId ? ":" + input.hostId : ""));
      return { hostId };
    },
    openScreen({ params }: { params: Record<string, string> }) { calls.push("open:" + params.hostId); },
    subscribe(_: unknown, input: { hostId?: string }, receive: (result: TeamListResult) => void, options?: { onClosed?(): void }) {
      const feed: Feed = { hostId: input.hostId ?? "", receive, close: () => options?.onClosed?.(), released: false };
      feeds.push(feed);
      return { ready: Promise.resolve(), async release() { feed.released = true; } };
    },
  } as unknown as PluginClientContext;
  const feedsFor = (id: string) => feeds.filter(feed => feed.hostId === id);
  return { client, calls, feeds, feedsFor };
}

const ready = (hostId: string, ids: string[]): TeamListResult => ({ status: "ready", collection: {
  version: 2, hostId, teams: ids.map(id => ({ id, hostId } as TeamRecord)) } });
const mismatch: TeamListResult = { status: "error", code: "host-mismatch" };

/** A installed and online, B online with no Atrium, past the grace period. */
async function settledWithManager(t: TestContext) {
  let clock = 0;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const registry = createHostRegistry(() => clock);
  const a = installation("A");
  const unloadA = registry.install(a.client);
  t.after(unloadA);
  await Promise.resolve();
  registry.setOnline(new Set(["A", "B"]));
  a.feedsFor("A")[0].receive(ready("A", ["a"]));
  assert.equal(registry.snapshot("B", "MBP", true).status, "unavailable");
  assert.equal(a.feedsFor("B").length, 0, "no managed source while B may still identify itself");
  clock = notInstalledAfterMs;
  t.mock.timers.tick(notInstalledAfterMs);
  return { registry, a, unloadA, tick(ms: number) { clock += ms; t.mock.timers.tick(ms); } };
}

test("a settled host without Atrium is run by the installed host's Atrium", async t => {
  const { registry, a } = await settledWithManager(t);
  const feed = a.feedsFor("B")[0];
  assert.ok(feed, "B's snapshots are asked through A's client");
  // Until A answers for it, B still reads as not installed: no loading flash.
  assert.equal(registry.snapshot("B", "MBP", true).status, "not-installed");
  feed.receive(ready("B", ["t1"]));
  const host = registry.snapshot("B", "MBP", true);
  assert.equal(host.status, "ready");
  assert.equal(host.managedBy, "A");
  assert.deepEqual(host.records.map(team => team.id), ["t1"]);
  assert.equal(registry.snapshot("A", "Studio", true).managedBy, undefined);
  assert.equal(registry.managedBy("B"), "A");
  assert.equal(registry.managedBy("A"), null);

  // Callers that also send agent, project or settings calls never get the managed route.
  assert.equal(registry.route("B"), null);
  assert.equal(registry.readyRoute("B"), null);
  const route = registry.readyTeamRoute("B")!;
  assert.equal(registry.teamRoute("B"), route);
  route.open({ hostId: "B", projectId: "p" });
  await route.inspect({ hostId: "B", id: "t1" });
  await route.remove({ hostId: "B", id: "t1", expectedRevision: 1 });
  assert.equal(a.calls.at(-3), "open:B");
  assert.ok(a.calls.slice(-2).every(call => call.endsWith(":B")));
  // Its checks still hold: another host's ID is refused.
  assert.throws(() => route.open({ hostId: "A" }));
});

test("host-mismatch keeps the host not installed and asks again only slowly", async t => {
  const { registry, a, tick } = await settledWithManager(t);
  a.feedsFor("B")[0].receive(mismatch);
  const host = registry.snapshot("B", "MBP", true);
  assert.equal(host.status, "not-installed");
  assert.equal(host.managedBy, undefined);
  assert.equal(registry.teamRoute("B"), null);
  assert.equal(registry.managedBy("B"), null);
  assert.ok(a.feedsFor("B")[0].released, "the refused stream is released");
  // No retry storm: nothing within the usual 10 s retry, nor before the slow retry.
  tick(10_000);
  tick(30_000);
  assert.equal(a.feedsFor("B").length, 1);
  assert.equal(registry.snapshot("B", "MBP", true).status, "not-installed");
  tick(managedRetryMs - 40_000);
  assert.equal(a.feedsFor("B").length, 2);
  // The retry still reads as not installed while it waits.
  assert.equal(registry.snapshot("B", "MBP", true).status, "not-installed");
  a.feedsFor("B")[1].receive(mismatch);
  tick(managedRetryMs);
  assert.equal(a.feedsFor("B").length, 3);
  // The user registered B on A's daemon meanwhile.
  a.feedsFor("B")[2].receive(ready("B", []));
  assert.equal(registry.snapshot("B", "MBP", true).status, "ready");
  assert.equal(registry.snapshot("B", "MBP", true).managedBy, "A");
});

test("a host registered but offline on the managing daemon reads as unavailable, not an error", async t => {
  const { registry, a, tick } = await settledWithManager(t);
  a.feedsFor("B")[0].receive({ status: "error", code: "host-unavailable" });
  assert.equal(registry.snapshot("B", "MBP", true).status, "unavailable");
  tick(10_000);
  assert.equal(a.feedsFor("B").length, 2);
  a.feedsFor("B")[1].receive(ready("B", ["t"]));
  assert.equal(registry.snapshot("B", "MBP", true).status, "ready");
});

test("the host's own Atrium replaces the managed source, and the managed one cannot refill it", async t => {
  const { registry, a } = await settledWithManager(t);
  const managedFeed = a.feedsFor("B")[0];
  managedFeed.receive(ready("B", ["from-a"]));
  const managedRoute = registry.teamRoute("B")!;
  const b = installation("B");
  t.after(registry.install(b.client));
  await Promise.resolve();
  registry.setOnline(new Set(["A", "B"]));
  assert.ok(managedFeed.released);
  b.feedsFor("B")[0].receive(ready("B", ["own"]));
  managedFeed.receive(ready("B", ["stale"]));
  const host = registry.snapshot("B", "MBP", true);
  assert.equal(host.status, "ready");
  assert.equal(host.managedBy, undefined);
  assert.deepEqual(host.records.map(team => team.id), ["own"]);
  assert.equal(registry.managedBy("B"), null);
  assert.ok(registry.route("B"), "the own installation's route serves every call again");
  assert.notEqual(registry.teamRoute("B"), managedRoute);
  assert.throws(() => managedRoute.open({ hostId: "B" }));
  // Only one source: A's client opened no second managed stream for B.
  assert.equal(a.feedsFor("B").length, 1);
});

test("a managed route refuses every call that is not a team operation", async t => {
  const { registry, a } = await settledWithManager(t);
  a.feedsFor("B")[0].receive(ready("B", ["t"]));
  const route = registry.teamRoute("B")!;
  const before = a.calls.length;
  await assert.rejects(route.deleteAgent({ hostId: "B", agentId: "x" } as Parameters<typeof route.deleteAgent>[0]));
  await assert.rejects(route.deleteProject({ hostId: "B", projectId: "p" } as Parameters<typeof route.deleteProject>[0]));
  await assert.rejects(route.repair({ hostId: "B" } as Parameters<typeof route.repair>[0]));
  for (const call of [route.settings.get, route.settings.setOrder, route.settings.setNodes, route.settings.setProjectGroups,
    route.settings.setName, route.settings.hide, route.settings.unhide] as Array<(input: never) => Promise<unknown>>) {
    await assert.rejects(call({} as never));
  }
  assert.throws(() => route.settings.observe(() => {}, () => {}));
  assert.throws(() => route.observeSubagents(() => {}, () => {}));
  assert.equal(a.calls.length, before, "nothing reached A's Atrium");
  // Team operations still go through.
  await route.audit({ hostId: "B" } as Parameters<typeof route.audit>[0]);
  await route.archivePreview({ hostId: "B" } as Parameters<typeof route.archivePreview>[0]);
  await route.clean({ hostId: "B" } as Parameters<typeof route.clean>[0]);
  assert.equal(a.calls.length, before + 3);
});

test("the managing installation going away or offline drops the managed source", async t => {
  const { registry, a, unloadA } = await settledWithManager(t);
  const feed = a.feedsFor("B")[0];
  feed.receive(ready("B", ["t"]));
  registry.setOnline(new Set(["B"]));
  assert.ok(feed.released);
  assert.equal(registry.snapshot("B", "MBP", true).status, "not-installed");
  assert.equal(registry.teamRoute("B"), null);
  // A back online: B is taken again.
  registry.setOnline(new Set(["A", "B"]));
  assert.equal(a.feedsFor("B").length, 2);
  a.feedsFor("B")[1].receive(ready("B", ["t"]));
  assert.equal(registry.snapshot("B", "MBP", true).managedBy, "A");
  unloadA();
  assert.ok(a.feedsFor("B")[1].released);
  assert.equal(registry.snapshot("B", "MBP", true).status, "not-installed");
});

test("without any installed host nothing is managed", async t => {
  let clock = 0;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const registry = createHostRegistry(() => clock);
  registry.setOnline(new Set(["B"]));
  clock = notInstalledAfterMs;
  t.mock.timers.tick(notInstalledAfterMs);
  assert.equal(registry.snapshot("B", "MBP", true).status, "not-installed");
  assert.equal(registry.teamRoute("B"), null);
});

test("a development build's managed host goes to the release Atrium that host has", async t => {
  const { registry: dev, a } = await settledWithManager(t);
  a.feedsFor("B")[0].receive(ready("B", ["dev-managed"]));
  const release = createHostRegistry();
  const b = installation("B");
  t.after(release.install(b.client));
  await Promise.resolve();
  const layered = layerRegistries(dev, () => release);
  layered.setOnline(new Set(["A", "B"]));
  // As soon as B's own release installation identified itself, even while it loads.
  assert.equal(layered.snapshot("B", "MBP", true).release, true);
  assert.equal(layered.managedBy("B"), null);
  b.feedsFor("B")[0].receive(ready("B", ["own"]));
  const host = layered.snapshot("B", "MBP", true);
  assert.equal(host.release, true);
  assert.equal(host.managedBy, undefined);
  assert.equal(host.records[0].id, "own");
  assert.equal(layered.managedBy("B"), null);
  layered.teamRoute("B")!.open({ hostId: "B" });
  assert.equal(b.calls.at(-1), "open:B");
  assert.equal(a.calls.includes("open:B"), false);
});

test("a host whose own Atrium unloads gets the grace period again before it is managed", async t => {
  const { registry, a, tick } = await settledWithManager(t);
  const b = installation("B");
  const unloadB = registry.install(b.client);
  await Promise.resolve();
  registry.setOnline(new Set(["A", "B"]));
  b.feedsFor("B")[0].receive(ready("B", ["own"]));
  const managedBefore = a.feedsFor("B").length;
  unloadB();
  // A reload: the replacement may identify any moment, so A does not take B's teams yet.
  assert.equal(registry.snapshot("B", "MBP", true).status, "unavailable");
  assert.equal(a.feedsFor("B").length, managedBefore);
  tick(notInstalledAfterMs);
  assert.equal(a.feedsFor("B").length, managedBefore + 1);
});
