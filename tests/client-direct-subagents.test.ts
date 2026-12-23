// Subagent rows for a remote host without Atrium: the client runs the shared hub on that host's
// getPaseoClient, and useRemoteSubagents picks it only when the host has no Atrium route.
import assert from "node:assert/strict";
import { test } from "node:test";
import { applySubagentEvent, type SubagentEvent, type SubagentMap } from "../client/subagent-rows-logic";
import { createSubagentHub } from "../shared/subagents/hub";
import { createReact, loadClient } from "./helpers/client-sandbox";

const T0 = Date.now();
const at = (ms: number) => new Date(ms).toISOString();
const tick = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));
async function eventually(check: () => void, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try { return check(); } catch (error) { if (Date.now() >= deadline) throw error; }
    await tick(2);
  }
}

type Observer = { snapshot(value: unknown): void; update(message: unknown): void; error?(error: unknown): void };

/** A remote host's PaseoApi as getPaseoClient hands it out: one parent with one running subagent. */
function remotePaseo(options: { listAnswer?: unknown; observeError?: Error } = {}) {
  const streams: { observer?: Observer; released: boolean }[] = [];
  let tailReads = 0;
  const paseo = {
    observeEvents() {
      if (options.observeError) throw options.observeError;
      const stream: { observer?: Observer; released: boolean } = { released: false };
      streams.push(stream);
      return {
        ready: new Promise(() => {}),
        subscribe(observer: Observer) { stream.observer = observer; return () => {}; },
        async release() { stream.released = true; },
      };
    },
    agents: {
      list: async () => options.listAnswer ?? {
        entries: [{ agent: { id: "p1", provider: "claude", status: "running", updatedAt: at(T0) } }],
        pageInfo: { nextCursor: null },
      },
      ref: (id: string) => ({
        refresh: async () => ({ agent: { id, provider: "claude", archivedAt: null } }),
        timeline: {
          refetch: async () => {
            tailReads++;
            return { entries: [] };
          },
        },
      }),
    },
  };
  return { paseo, streams, tailReads: () => tailReads };
}

const upsert = (id: string) => ({
  type: "agent.provider_subagents.update",
  payload: {
    kind: "upsert",
    subagent: {
      id, toolCallId: id, parentAgentId: "p1", provider: "claude", title: "Explore", description: `task ${id}`,
      status: "running", createdAt: at(T0), updatedAt: at(T0), parentSubagentId: null,
    },
  },
});

function loadDirect(getPaseoClient: (hostId: string) => unknown) {
  return loadClient<typeof import("../client/team/direct-subagents")>("client/team/direct-subagents.ts", [], {
    modules: {
      "@getpaseo/plugin/client": { getPaseoClient },
      // Short timers so a stopped hub does not keep the test process alive for its 10-minute grace.
      "../../shared/subagents/hub": { createSubagentHub: () => createSubagentHub({ flushMs: 5, graceMs: 20 }) },
      "../subagent-rows-logic": { applySubagentEvent },
    },
    globals: { AbortController },
  });
}

test("a host without Atrium gets subagent rows from its own Paseo API, and stopping releases the stream", async () => {
  const remote = remotePaseo();
  const asked: string[] = [];
  const { observeDirectSubagents } = loadDirect((hostId) => { asked.push(hostId); return remote.paseo; });
  const seen: SubagentMap[] = [];
  const stop = observeDirectSubagents("B", (map) => seen.push(map));
  assert.deepEqual(asked, ["B"]);
  assert.equal(seen.length, 1, "the hub's snapshot arrives at once");
  assert.equal(seen[0]!.size, 0);
  assert.equal(remote.streams.length, 1);

  const observer = remote.streams[0]!.observer!;
  observer.snapshot({});
  await eventually(() => assert.equal(remote.tailReads(), 1, "the running parent's tail is read once"));
  observer.update(upsert("toolu_1"));
  observer.update({ type: "agent.provider_subagents.update", payload: { kind: "timeline", parentAgentId: "p1" } });
  await eventually(() => assert.equal(seen.at(-1)?.get("p1")?.runningTotal, 1));

  // A second view of the same host shares the stream and starts from the current rows.
  const other: SubagentMap[] = [];
  const stopOther = observeDirectSubagents("B", (map) => other.push(map));
  assert.equal(remote.streams.length, 1);
  assert.equal(other[0]!.get("p1")?.runningTotal, 1);

  stop();
  stopOther();
  await eventually(() => assert.equal(remote.streams[0]!.released, true));
  const count = seen.length;
  observer.update(upsert("toolu_2"));
  await tick();
  assert.equal(seen.length, count, "nothing reaches a stopped listener");
  await tick(40);
});

test("an unreachable host or an unknown answer shape shows no rows and never throws", async () => {
  const thrown = loadDirect(() => { throw new Error("no such host"); });
  const seen: SubagentMap[] = [];
  const stop = thrown.observeDirectSubagents("gone", (map) => seen.push(map));
  assert.deepEqual(seen, []);
  stop();

  // The app's wire mode could answer with a shape this code does not read: the listing fails and
  // retries instead of seeding, and no tail is read.
  const odd = remotePaseo({ listAnswer: { compact: true } });
  const loaded = loadDirect(() => odd.paseo);
  const maps: SubagentMap[] = [];
  const stopOdd = loaded.observeDirectSubagents("C", (map) => maps.push(map));
  odd.streams[0]!.observer!.snapshot({});
  await tick(40);
  assert.equal(odd.tailReads(), 0);
  assert.equal(maps.at(-1)?.size, 0);
  stopOdd();

  const failing = remotePaseo({ observeError: new Error("closed") });
  const stopFailing = loadDirect(() => failing.paseo).observeDirectSubagents("D", (map) => maps.push(map));
  stopFailing();
  await tick(40);
});

test("useRemoteSubagents reads a host's own Atrium when it has one, and the direct stream only for a settled host without one", () => {
  const { react, mount } = createReact({ runEffects: true });
  const direct = new Map<string, { emit(map: SubagentMap): void; stopped: boolean }>();
  const routeCallbacks: Array<(event: SubagentEvent) => void> = [];
  let routeReleased = 0;
  let route: object | null = null;
  const installation = () => ({
    observeSubagents(receive: (event: SubagentEvent) => void) {
      routeCallbacks.push(receive);
      return { ready: Promise.resolve(), async release() { routeReleased++; } };
    },
  });
  let status = "unavailable";
  const { useRemoteSubagents } = loadClient<typeof import("../client/team/directory-subagents")>("client/team/directory-subagents.ts", [], {
    react, modules: {
      "@getpaseo/plugin/client": { useSettings: () => ({ status: "ready" }) },
      "../../shared/sidebar/settings-logic": { sidebarFeatures: () => ({ showSubagents: true }) },
      "../subagent-rows-logic": { applySubagentEvent },
      "./host-routes": {
        getTeamRoute: (id: string) => id === "B" ? route : null,
        useTeamHosts: () => [{ hostId: "A", status: "ready" }, { hostId: "B", status }],
      },
      "./direct-subagents": {
        observeDirectSubagents(hostId: string, listener: (map: SubagentMap) => void) {
          const entry = { emit: listener, stopped: false };
          direct.set(hostId, entry);
          return () => { entry.stopped = true; };
        },
      },
    },
  });
  const summary = (runningTotal: number) => ({ parentId: "root", running: [], runningTotal, failed: [], done: null });
  const read = mount(() => useRemoteSubagents(["A", "B"], "A")("B").get("root")?.runningTotal, undefined);
  assert.equal(direct.size, 0, "no direct stream while the host's Atrium may still identify itself");

  status = "not-installed";
  read.update(undefined);
  assert.deepEqual([...direct.keys()], ["B"], "only the remote host, never the own one");
  direct.get("B")!.emit(new Map([["root", summary(2)]]));
  assert.equal(read.tree(), 2);

  // The host goes offline: the stream stops and its rows go.
  status = "offline";
  read.update(undefined);
  assert.equal(direct.get("B")!.stopped, true);
  assert.equal(read.tree(), undefined);

  // Back without Atrium, then its Atrium appears: the route takes over.
  status = "not-installed";
  read.update(undefined);
  const second = direct.get("B")!;
  assert.equal(second.stopped, false);
  route = installation();
  status = "ready";
  read.update(undefined);
  assert.equal(second.stopped, true);
  routeCallbacks[0]!({ type: "snapshot", summaries: [summary(3)] });
  assert.equal(read.tree(), 3);

  read.unmount();
  assert.equal(routeReleased, 1);
});
