import assert from "node:assert/strict";
import test from "node:test";
import { createReact, loadClient } from "./helpers/client-sandbox";
import * as rpc from "../shared/team/rpc";
import * as form from "../client/team/form";

/** The planner-questions feed has its own tests; here it must not take part. */
const planningFeedStub = { usePlanningFeed: () => ({ status: "ready", teams: new Map() }), withPlanning: (records: unknown) => records };

test("manual refresh reopens a terminal subscription generation without changing host scope", async () => {
  const { mount, react } = createReact();
  let state = "live";
  const inputs: Array<{ hostId: string; reconnect: number }> = [];
  const mod = loadClient<typeof import("../client/team/use-team-records")>("client/team/use-team-records.ts", [], {
    react, modules: {
      "@getpaseo/plugin/client": {
        useRpc: () => async () => ({ status: "error" }),
        useSubscription: (_contract: unknown, input: typeof inputs[number]) => {
          inputs.push({ ...input });
          return { status: state };
        },
      },
      "../../shared/team/rpc": rpc, "./form": form, "./planning-feed": planningFeedStub,
    },
  });
  const h = mount(mod.useTeamRecords, "host-a");
  assert.equal(inputs.at(-1)?.reconnect, 0);
  state = "closed";
  h.update("host-a");
  await h.tree().refresh();
  assert.deepEqual(inputs.at(-1), { hostId: "host-a", reconnect: 1 });
  assert.equal(rpc.teamSnapshots.input.safeParse(inputs.at(-1)).success, true);
  state = "live";
  h.update("host-a");
  await h.tree().refresh();
  assert.equal(inputs.at(-1)?.reconnect, 1);
});

test("snapshots, overlapping refreshes and reconnects reject obsolete list and subscription results", async () => {
  const { mount, react } = createReact({ runEffects: true });
  const pending: Array<(result: rpc.TeamListResult) => void> = [];
  const list = () => new Promise<rpc.TeamListResult>(resolve => pending.push(resolve));
  let receive!: (result: rpc.TeamListResult) => void;
  let stream = "live";
  const mod = loadClient<typeof import("../client/team/use-team-records")>("client/team/use-team-records.ts", [], {
    react, modules: {
      "@getpaseo/plugin/client": {
        useRpc: () => list,
        useSubscription: (_contract: unknown, _input: unknown, callback: typeof receive) => {
          receive = callback;
          return { status: stream };
        },
      },
      "../../shared/team/rpc": rpc, "./form": form, "./planning-feed": planningFeedStub,
    },
  });
  const ready: rpc.TeamListResult = { status: "ready", collection: { version: 2, hostId: "a", teams: [] } };
  const failed: rpc.TeamListResult = { status: "error", code: "host-unavailable" };
  const view = mount<string>(mod.useTeamRecords, "a");
  receive(ready);
  pending.shift()!(failed);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(view.tree().status, "ready");

  const older = view.tree().refresh();
  const newer = view.tree().refresh();
  pending.pop()!(ready);
  await newer;
  pending.pop()!(failed);
  await older;
  assert.equal(view.tree().status, "ready");

  const beforeRetry = receive;
  const inFlight = view.tree().refresh();
  stream = "closed";
  view.update("a");
  await view.tree().refresh();
  stream = "live";
  view.update("a");
  assert.equal(view.tree().status, "loading");
  beforeRetry(ready);
  pending.shift()!(ready);
  await inFlight;
  assert.equal(view.tree().status, "loading");
  receive(ready);
  const stale = receive;
  view.update("b");
  view.update("a");
  stale(failed);
  assert.equal(view.tree().status, "loading");
  receive(ready);
  for (const finish of pending) finish(failed);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(view.tree().status, "ready");
});

test("going to another host and back before it answers still ends the wait, with the same teams as before", () => {
  const { mount, react } = createReact({ runEffects: true });
  let receive!: (event: unknown) => void;
  const list = () => new Promise(() => {});
  const mod = loadClient<typeof import("../client/team/use-team-records")>("client/team/use-team-records.ts", [], {
    react, modules: {
      "@getpaseo/plugin/client": {
        useRpc: () => list,
        useSubscription: (_contract: unknown, _input: unknown, callback: typeof receive) => { receive = callback; return { status: "live" }; },
      },
      "../../shared/team/rpc": rpc, "./form": form, "./planning-feed": planningFeedStub,
    },
  });
  const answer = (hostId: string) => ({ status: "ready", sequence: 1, collection: { version: 2, hostId, teams: [{ id: "one", hostId, revision: 1, updatedAt: "2026-12-26T00:00:00Z" }] } });
  const view = mount<string>(mod.useTeamRecords, "a");
  receive(answer("a"));
  const { records, status } = view.tree();
  assert.deepEqual([status, records.length], ["ready", 1]);
  view.update("b");
  view.update("a");
  assert.equal(view.tree().status, "loading");
  receive(answer("a"));
  assert.equal(view.tree().status, "ready");
  assert.equal(view.tree().records, records, "the same teams are not a reason to draw them again");
  const renders = view.renders();
  receive(answer("a"));
  assert.equal(view.renders(), renders);
});
