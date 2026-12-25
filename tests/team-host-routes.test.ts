// The yes/no hooks of host-routes must redraw their caller only when the answer changes, not at
// every team update of any host.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { createHostRegistry } from "../client/team/host-registry";
import * as layers from "../client/team/host-layers";
import type { TeamListResult } from "../shared/team/rpc";
import { loadClient } from "./helpers/client-sandbox";

type Routes = typeof import("../client/team/host-routes");
const ready = (hostId: string): TeamListResult => ({ status: "ready", collection: { version: 2, hostId, teams: [] } });

function setup(t: TestContext) {
  const registry = createHostRegistry();
  const stops = new Set<() => void>();
  let redraws = 0;
  const react = {
    useMemo: <T>(make: () => T) => make(), useEffect: () => {},
    // As React does it: subscribe, and redraw when the snapshot differs from the one drawn.
    useSyncExternalStore<T>(subscribe: (changed: () => void) => () => void, read: () => T): T {
      let drawn = read();
      stops.add(subscribe(() => { const next = read(); if (!Object.is(next, drawn)) { drawn = next; redraws++; } }));
      return drawn;
    },
  };
  const routes = loadClient<Routes>("client/team/host-routes.ts", [], { react, modules: {
    "../dev-label": { devLabel: null }, "./host-layers": layers, "./host-registry": { createHostRegistry: () => registry },
    "./planning-feed": { createPlanningRegistry: () => ({ install: () => () => {} }), withPlanning: (records: unknown) => records },
    "@getpaseo/plugin/client": { useHosts: () => [] },
  } });
  const removes = new Set<() => void>();
  // Also after a failure: a live installation keeps timers that would hold the test process open.
  t.after(() => { for (const end of [...stops, ...removes]) end(); registry.setOnline(new Set()); });
  const install = (client: PluginClientContext) => { const remove = registry.install(client); removes.add(remove); return remove; };
  return { registry, routes, install, redraws: () => redraws };
}

function installation(hostId: string) {
  const feeds = new Map<string, (result: TeamListResult) => void>();
  const client = {
    async rpc() { return { hostId }; },
    subscribe(_: unknown, input: { hostId: string }, receive: (result: TeamListResult) => void) {
      feeds.set(input.hostId, receive);
      return { ready: Promise.resolve(), async release() {} };
    },
  } as unknown as PluginClientContext;
  return { client, feeds };
}

test("useReadyTeamRoute redraws when the host becomes ready or leaves, not at each team update", async t => {
  const f = setup(t);
  const far = installation("far");
  const remove = f.install(far.client);
  await Promise.resolve();
  assert.equal(f.routes.useReadyTeamRoute("far"), false);
  f.registry.setOnline(new Set(["far"]));
  assert.equal(f.redraws(), 0);
  far.feeds.get("far")!(ready("far"));
  assert.equal(f.redraws(), 1);
  assert.equal(f.routes.useReadyTeamRoute("far"), true);
  assert.equal(f.routes.useReadyTeamRoute(null), false);
  for (let i = 0; i < 20; i++) far.feeds.get("far")!(ready("far"));
  assert.equal(f.redraws(), 1);
  remove();
  assert.equal(f.redraws(), 3); // both callers that drew the host see it leave
  assert.equal(f.routes.useReadyTeamRoute("far"), false);
});

test("useManagedTeamHost redraws only when this installation starts or stops running the host's teams", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const f = setup(t);
  const own = installation("own");
  const remove = f.install(own.client);
  await Promise.resolve();
  f.registry.setOnline(new Set(["own", "bare"]));
  own.feeds.get("own")!(ready("own"));
  assert.equal(f.routes.useManagedTeamHost("bare", "own"), false);
  assert.equal(f.routes.useManagedTeamHost("own", "own"), false);
  t.mock.timers.tick(20_000);
  own.feeds.get("bare")!(ready("bare"));
  assert.equal(f.redraws(), 1);
  assert.equal(f.routes.useManagedTeamHost("bare", "own"), true);
  for (let i = 0; i < 20; i++) { own.feeds.get("own")!(ready("own")); own.feeds.get("bare")!(ready("bare")); }
  assert.equal(f.redraws(), 1);
  assert.equal(f.routes.useManagedTeamHost("bare", "other"), false);
  remove();
  assert.equal(f.redraws(), 3);
});
