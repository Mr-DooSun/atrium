import assert from "node:assert/strict";
import { test } from "node:test";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { createHostRegistry } from "../client/team/host-registry";
import { isForeignRegistry, layerRegistries, type ForeignRegistry } from "../client/team/host-layers";
import type { TeamRecord } from "../shared/team/model";
import type { TeamListResult } from "../shared/team/rpc";

function installation(hostId: string) {
  const calls: string[] = [];
  const feeds: Array<(result: TeamListResult) => void> = [];
  const client = {
    async rpc({ name }: { name: string }) { calls.push(name); return { hostId }; },
    openScreen({ params }: { params: Record<string, string> }) { calls.push("open:" + params.hostId); },
    subscribe(_: unknown, __: unknown, receive: (result: TeamListResult) => void) {
      feeds.push(receive);
      return { ready: Promise.resolve(), async release() {} };
    },
  } as unknown as PluginClientContext;
  return { client, calls, feeds };
}

const ready = (hostId: string, ids: string[]): TeamListResult => ({ status: "ready", collection: {
  version: 2, hostId, teams: ids.map(id => ({ id, hostId } as TeamRecord)) } });

const cleanups: Array<() => void> = [];
test.afterEach(() => { for (const off of cleanups.splice(0)) off(); });

async function setup() {
  const dev = createHostRegistry();
  const release = createHostRegistry();
  const mini = { dev: installation("mini"), release: installation("mini") };
  const mbp = installation("mbp");
  cleanups.push(dev.install(mini.dev.client), release.install(mini.release.client), release.install(mbp.client));
  await Promise.resolve();
  return { dev, release, mini, mbp };
}

test("a host with only the released Atrium is served by its release installation", async () => {
  const { dev, release, mini, mbp } = await setup();
  const layered = layerRegistries(dev, () => release);
  layered.setOnline(new Set(["mini", "mbp"]));
  mini.dev.feeds[0](ready("mini", ["d"]));
  mini.release.feeds[0](ready("mini", ["r"]));
  mbp.feeds[0](ready("mbp", ["m"]));

  // The development installation keeps its own host.
  assert.equal(layered.snapshot("mini", "Mac mini", true).records[0].id, "d");
  assert.equal(layered.snapshot("mini", "Mac mini", true).release, undefined);
  layered.route("mini")!.open({ hostId: "mini" });
  assert.deepEqual(mini.dev.calls.slice(-1), ["open:mini"]);
  assert.equal(mini.release.calls.includes("open:mini"), false);

  // The MacBook Pro has no development build, so its release installation answers.
  const host = layered.snapshot("mbp", "MacBook Pro", true);
  assert.equal(host.status, "ready");
  assert.equal(host.release, true);
  assert.equal(host.records[0].id, "m");
  assert.ok(layered.readyRoute("mbp"));
  layered.route("mbp")!.open({ hostId: "mbp" });
  assert.deepEqual(mbp.calls.slice(-1), ["open:mbp"]);
});

test("no release registry, or a host with neither build, stays unavailable", async () => {
  const { dev } = await setup();
  const alone = layerRegistries(dev, () => null);
  alone.setOnline(new Set(["mbp"]));
  assert.equal(alone.snapshot("mbp", "MacBook Pro", true).status, "unavailable");
  assert.equal(alone.route("mbp"), null);
  const { release } = await setup();
  const layered = layerRegistries(dev, () => release);
  assert.equal(layered.snapshot("other", "x", true).status, "unavailable");
  assert.equal(layered.snapshot("mbp", "x", false).status, "offline");
});

test("a failing development installation is not silently swapped for the release one", async () => {
  const { dev, release, mini } = await setup();
  const layered = layerRegistries(dev, () => release);
  layered.setOnline(new Set(["mini"]));
  mini.dev.feeds[0](ready("other", []));
  mini.release.feeds[0](ready("mini", ["r"]));
  assert.equal(layered.snapshot("mini", "Mac mini", true).status, "error");
});

test("a release bundle loading later is picked up and its changes notify", async t => {
  const { dev, release, mbp } = await setup();
  let found: ForeignRegistry | null = null;
  const layered = layerRegistries(dev, () => found);
  layered.read();
  let calls = 0;
  t.mock.timers.enable({ apis: ["setInterval"] });
  const off = layerRegistries(dev, () => found).subscribe(() => { calls++; });
  const before = layered.read();
  found = release;
  t.mock.timers.tick(1_000);
  assert.ok(calls >= 1);
  assert.notEqual(layered.read(), before);
  release.setOnline(new Set(["mbp"]));
  const seen = calls;
  mbp.feeds[0](ready("mbp", []));
  assert.ok(calls > seen);
  off();
});

test("only a registry with every read method is used", () => {
  assert.equal(isForeignRegistry(createHostRegistry()), true);
  assert.equal(isForeignRegistry({ route() {} }), false);
  assert.equal(isForeignRegistry(undefined), false);
});

test("a host the development build reports as not installed still uses the release installation", async () => {
  let clock = 0;
  const dev = createHostRegistry(() => clock);
  const release = createHostRegistry();
  const mbp = installation("mbp");
  cleanups.push(release.install(mbp.client));
  await Promise.resolve();
  const layered = layerRegistries(dev, () => release);
  layered.setOnline(new Set(["mbp"]));
  clock = 60_000;
  assert.equal(dev.snapshot("mbp", "MBP", true).status, "not-installed");
  mbp.feeds[0](ready("mbp", ["m"]));
  assert.equal(layered.snapshot("mbp", "MBP", true).release, true);
  assert.ok(layered.readyRoute("mbp"));
  // With neither build there, the host reads as not installed rather than unknown.
  assert.equal(layerRegistries(dev, () => null).snapshot("mbp", "MBP", true).status, "not-installed");
});
