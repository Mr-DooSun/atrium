import assert from "node:assert/strict";
import { test } from "node:test";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { createHostRegistry, notInstalledAfterMs } from "../client/team/host-registry";
import type { TeamRecord } from "../shared/team/model";
import type { TeamListResult } from "../shared/team/rpc";

function installation(hostId: string) {
  const calls: string[] = [];
  const feeds: Array<{ receive(result: TeamListResult): void; close(): void }> = [];
  const client = {
    async rpc({ name }: { name: string }) { calls.push(name); return { hostId }; },
    openScreen({ params }: { params: Record<string, string> }) { calls.push(params.teamId); },
    subscribe(_: unknown, input: { hostId: string }, receive: (result: TeamListResult) => void, options: { onClosed(): void }) {
      assert.equal(input.hostId, hostId);
      feeds.push({ receive, close: options.onClosed });
      return { ready: Promise.resolve(), async release() {} };
    },
  } as unknown as PluginClientContext;
  return { client, calls, feeds };
}

function snapshot(hostId: string, ids: string[]): TeamListResult {
  return { status: "ready", collection: {
    version: 2, hostId, teams: ids.map(id => ({ id, hostId } as TeamRecord)),
  } };
}

test("identical team IDs stay on their installation for screens, inspections and writes", async t => {
  const registry = createHostRegistry();
  const a = installation("A");
  const b = installation("B");
  t.after(registry.install(a.client));
  t.after(registry.install(b.client));
  await Promise.resolve();
  registry.setOnline(new Set(["A", "B"]));
  for (const [hostId, source] of [["A", a], ["B", b]] as const) {
    source.feeds[0].receive(snapshot(hostId, ["same"]));
    assert.equal(registry.snapshot(hostId, "Mac", true).records[0]?.hostId, hostId);
  }
  const route = registry.route("B")!;
  route.open({ hostId: "B", projectId: "p", teamId: "same" });
  await route.inspect({ hostId: "B", id: "same" });
  await route.remove({ hostId: "B", id: "same", expectedRevision: 7 });
  assert.throws(() => route.open({ hostId: "A", teamId: "same" }));
  await assert.rejects(route.remove({ hostId: "A", id: "same", expectedRevision: 7 }));
  assert.deepEqual(a.calls.slice(1), []);
  assert.equal(b.calls[1], "same");
  assert.equal(b.calls.length, 4);
});

test("a caller that names no request, such as an older Atrium's sidebar, still opens a new team each time", async t => {
  const registry = createHostRegistry();
  const b = installation("B");
  const opened: Record<string, string>[] = [];
  const client = Object.assign(b.client, { openScreen: ({ params }: { params: Record<string, string> }) => { opened.push(params); } });
  t.after(registry.install(client));
  await Promise.resolve();
  registry.setOnline(new Set(["B"]));
  b.feeds[0].receive(snapshot("B", ["same"]));
  const route = registry.route("B")!;
  const create = { hostId: "B", projectId: "p" };
  route.open(create);
  route.open(create);
  route.open({ ...create, request: "pressed" });
  route.open({ ...create, teamId: "same" });
  assert.deepEqual(create, { hostId: "B", projectId: "p" });
  assert.ok(opened[0].request && opened[1].request && opened[0].request !== opened[1].request);
  assert.deepEqual(opened.slice(2), [{ ...create, request: "pressed" }, { ...create, teamId: "same" }]);
});

test("offline, missing, failed and confirmed empty are distinct and a retired stream cannot refill them", async t => {
  const registry = createHostRegistry();
  const a = installation("A");
  const read = () => registry.snapshot("A", "Mac", true);
  const online = () => registry.setOnline(new Set(["A"]));
  assert.equal(read().status, "unavailable");
  const unload = registry.install(a.client);
  t.after(unload);
  await Promise.resolve();
  online();
  const old = a.feeds[0];
  old.receive(snapshot("A", ["same"]));
  const route = registry.route("A")!;
  registry.setOnline(new Set());
  assert.equal(registry.route("A"), null);
  assert.equal(registry.snapshot("A", "Mac", false).status, "offline");
  assert.throws(() => route.open({ hostId: "A" }));
  online();
  old.receive(snapshot("A", ["stale"]));
  assert.equal(read().status, "loading");
  a.feeds[1].receive(snapshot("B", []));
  assert.equal(read().status, "error");
  assert.equal(read().records.length, 0);
  registry.route("A")!.refresh();
  a.feeds[2].receive(snapshot("A", []));
  a.feeds[1].receive(snapshot("A", ["stale"]));
  old.close();
  assert.equal(read().status, "ready");
  assert.throws(() => route.open({ hostId: "A" }));
  assert.equal(read().records.length, 0);
  a.feeds[2].close();
  assert.equal(read().status, "error");
  unload();
  assert.equal(read().status, "unavailable");
  assert.equal(registry.route("A"), null);
});

test("reload replaces the route, and late identification after cleanup never re-registers", async t => {
  const registry = createHostRegistry();
  const a = installation("A");
  const old = registry.install(a.client);
  await Promise.resolve();
  registry.setOnline(new Set(["A"]));
  const route = registry.route("A")!;
  const replacement = installation("A");
  t.after(registry.install(replacement.client));
  registry.install(installation("A").client)();
  await Promise.resolve();
  old();
  registry.setOnline(new Set(["A"]));
  replacement.feeds[0].receive(snapshot("A", ["new"]));
  assert.throws(() => route.open({ hostId: "A" }));
  assert.equal(registry.snapshot("A", "Mac", true).records[0].id, "new");
});

test("an old installation identifying last must not replace the reloaded host", async t => {
  const registry = createHostRegistry();
  const old = installation("A");
  const latest = installation("A");
  let identify!: (result: { hostId: string }) => void;
  const pending = new Promise<{ hostId: string }>(resolve => { identify = resolve; });
  t.after(registry.install({ ...old.client, rpc: () => pending } as unknown as PluginClientContext));
  t.after(registry.install(latest.client));
  await Promise.resolve();
  registry.setOnline(new Set(["A"]));
  latest.feeds[0].receive(snapshot("A", ["new"]));
  const route = registry.route("A")!;
  identify({ hostId: "A" });
  await Promise.resolve();
  registry.setOnline(new Set(["A"]));
  assert.equal(registry.route("A"), route);
  assert.equal(registry.snapshot("A", "Same", true).records[0]?.id, "new");
  assert.equal(old.feeds.length, 0);
});

test("a closed team stream invalidates open confirmations even when host status stays online", async t => {
  const registry = createHostRegistry();
  const a = installation("A");
  t.after(registry.install(a.client));
  await Promise.resolve();
  registry.setOnline(new Set(["A"]));
  a.feeds[0].receive(snapshot("A", ["id"]));
  const old = registry.route("A")!;
  a.feeds[0].close();
  registry.route("A")!.refresh();
  a.feeds[1].receive(snapshot("A", ["id"]));
  await assert.rejects(old.remove({ hostId: "A", id: "id", expectedRevision: 1 }));
  assert.equal(a.calls.length, 1);
});

test("an online host with no Atrium settles as not installed, and one identifying late recovers", async t => {
  let clock = 0;
  const registry = createHostRegistry(() => clock);
  let notified = 0;
  t.after(registry.subscribe(() => { notified++; }));
  t.mock.timers.enable({ apis: ["setTimeout"] });
  registry.setOnline(new Set(["B"]));
  assert.equal(registry.snapshot("B", "MBP", true).status, "unavailable");
  clock = notInstalledAfterMs;
  const before = notified;
  t.mock.timers.tick(notInstalledAfterMs);
  assert.ok(notified > before, "redraws when the grace period ends");
  assert.equal(registry.snapshot("B", "MBP", true).status, "not-installed");
  assert.equal(registry.snapshot("B", "MBP", false).status, "offline");
  // Going offline restarts the wait.
  registry.setOnline(new Set());
  registry.setOnline(new Set(["B"]));
  assert.equal(registry.snapshot("B", "MBP", true).status, "unavailable");
  t.mock.timers.reset();
  const b = installation("B");
  t.after(registry.install(b.client));
  await Promise.resolve();
  registry.setOnline(new Set(["B"]));
  b.feeds[0].receive(snapshot("B", []));
  assert.equal(registry.snapshot("B", "MBP", true).status, "ready");
});
