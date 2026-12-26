import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { openTeamFeed } from "../client/team/team-feed.ts";
import { planningSender, teamChangeSender } from "../server/team/feeds.ts";
import { createTeamStore, type TeamStore } from "../server/team/store.ts";
import { DEFAULT_TEAM_LIMITS, type TeamCollection, type TeamComposition, type TeamRecord } from "../shared/team/model.ts";
import { teamChanges, teamSnapshots, type TeamChangesEvent, type TeamListResult } from "../shared/team/rpc.ts";
import { createReact, loadClient, plain } from "./helpers/client-sandbox.ts";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const hostId = "host-a";
const settle = () => new Promise<void>(resolve => setImmediate(resolve));
const ai = { providerId: "claude", modelId: null, thinkingOptionId: null, modeId: null };
const composition: TeamComposition = { name: "Team", goal: "Ship", plannerAi: ai, leaderAi: ai, leaderInstructions: "", limits: { ...DEFAULT_TEAM_LIMITS }, roles: [] };
const team = (id: string, revision = 0, extra: object = {}) => ({ id, hostId, revision, updatedAt: "2026-12-26T00:00:00Z", ...extra }) as TeamRecord;
const list = (...teams: TeamRecord[]): TeamCollection => ({ version: 2, hostId, teams });
const whole = (sequence: number, ...teams: TeamRecord[]) => ({ status: "ready", collection: list(...teams), sequence });
const changed = (sequence: number, teams: TeamRecord[], removed: string[] = []) => ({ status: "changed", hostId, sequence, teams, removed });
const unknown = (name: string) => new Error(`Request failed: Plugin atrium does not contribute subscription ${name} requestType=plugin.rpc.subscribe.request`);

/** An installation's client whose subscriptions the test answers by hand. */
function byHand() {
  const opened: { name: string; send(event: unknown): void; close(error?: Error): void; released: boolean }[] = [];
  const client = { subscribe(contract: Any, input: Any, send: Any, options: Any) {
    contract.input.parse(input);
    const entry = { name: contract.name as string, send, close: (error?: Error) => options.onClosed(error ? { error } : {}), released: false };
    opened.push(entry);
    return Object.assign(() => {}, { ready: Promise.resolve(), release: async () => { entry.released = true; } });
  } } as unknown as PluginClientContext;
  const seen: TeamListResult[] = [];
  let closed = 0;
  const feed = openTeamFeed(client, hostId, result => { seen.push(result); }, () => { closed++; });
  const shown = () => { const last = seen.at(-1); return last?.status === "ready" ? last.collection.teams.map(t => `${t.id}${t.revision}`).join(" ") : last?.status; };
  return { opened, seen, feed, shown, closed: () => closed, open: () => opened.filter(entry => !entry.released).map(entry => entry.name) };
}
/** Text that fills the received amount of one subscription: five of these are over the limit. */
const heavy = { composition: { name: "x".repeat(4_000_000) } };

test("changes are laid over the first list, and untouched teams stay the same objects", () => {
  const f = byHand();
  f.opened[0].send(whole(1, team("a"), team("b"), team("c")));
  const [a, , c] = (f.seen[0] as Any).collection.teams;
  f.opened[0].send(changed(2, [team("b", 1), team("d")], ["c"]));
  assert.equal(f.shown(), "a0 b1 d0");
  assert.equal((f.seen[1] as Any).collection.teams[0], a);
  // The whole list again, as after the daemon restarts: the same content is the same object.
  f.opened[0].send(whole(1, team("a"), team("b", 2), structuredClone(c)));
  assert.equal(f.shown(), "a0 b2 c0");
  assert.equal((f.seen[2] as Any).collection.teams[0], a);
  assert.deepEqual([f.opened.length, f.closed()], [1, 0]);
});

test("only a host that does not know the subscription is asked for whole lists; other failures end the feed", () => {
  const old = byHand();
  old.opened[0].close(unknown(teamChanges.name));
  assert.deepEqual([old.open(), old.closed()], [[teamSnapshots.name], 0]);
  old.opened[1].send({ status: "ready", collection: list(team("a")) });
  old.opened[1].send({ status: "ready", collection: list(team("a", 1)) });
  assert.equal(old.shown(), "a1");
  for (const error of [new Error("Transport closed"), new Error("Plugin is not available: atrium"), unknown("team.changes.more"), undefined]) {
    const f = byHand();
    f.opened[0].close(error);
    assert.deepEqual([f.open(), f.opened.length, f.closed()], [[], 1, 1], String(error));
  }
  const refused = byHand();
  refused.opened[0].send({ status: "error", code: "host-mismatch" });
  assert.deepEqual([refused.seen, refused.closed()], [[{ status: "error", code: "host-mismatch" }], 0], "the caller decides what a refusal means");
});

test("a full subscription is replaced without a gap, and its late events change nothing", () => {
  const f = byHand();
  const [first] = f.opened;
  first.send(whole(1, team("a"), team("b"), team("gone")));
  for (let i = 1; i <= 4; i++) first.send(changed(1 + i, [team("a", i, heavy)]));
  assert.deepEqual(f.open(), [teamChanges.name, teamChanges.name]);
  first.send(changed(6, [team("b", 1)], ["gone"]));
  assert.equal(f.shown(), "a4 b1", "the old one goes on until the new list is here");
  const second = f.opened[1];
  second.send(whole(1, team("a", 4, heavy), team("b", 2), team("new")));
  assert.deepEqual([f.shown(), first.released, f.opened.length], ["a4 b2 new0", true, 2]);
  const count = f.seen.length;
  first.send(changed(7, [team("gone", 9)], ["new"]));
  first.send(whole(8, team("gone", 9)));
  first.send({ status: "error", code: "storage-unavailable" });
  first.close(new Error("Transport closed"));
  assert.deepEqual([f.seen.length, f.shown(), f.closed()], [count, "a4 b2 new0", 0]);
  second.send(changed(2, [], ["new"]));
  assert.equal(f.shown(), "a4 b2");
});

test("an older host's whole lists are bounded too, and an updated host is asked for changes again", () => {
  const f = byHand();
  f.opened[0].close(unknown(teamChanges.name));
  const send = (at: number, revision: number) => f.opened[at].send({ status: "ready", collection: list(team("a", revision, heavy)) });
  for (let i = 0; i < 3; i++) send(1, i);
  assert.equal(f.opened.length, 2);
  send(1, 3);
  assert.deepEqual(f.opened.map(entry => entry.name), [teamChanges.name, teamSnapshots.name, teamChanges.name]);
  f.opened[2].close(unknown(teamChanges.name));
  assert.equal(f.opened[3].name, teamSnapshots.name);
  assert.equal(f.opened[1].released, false);
  send(3, 5);
  assert.deepEqual([f.open(), f.shown()], [[teamSnapshots.name], "a5"]);
});

test("a list over the limit by itself does not open a subscription per event", () => {
  const f = byHand();
  const huge = { composition: { name: "x".repeat(17_000_000) } };
  for (let i = 0; i < 3; i++) f.opened[0].send(whole(i + 1, team("a", i, huge)));
  assert.equal(f.opened.length, 1);
  f.opened[0].send(whole(4, team("a", 3, huge)));
  assert.equal(f.opened.length, 2);
});

test("a replacement that fails or never answers leaves the working one; after a missed event it ends the feed", t => {
  mock.timers.enable({ apis: ["setTimeout"] });
  t.after(() => mock.timers.reset());
  for (const fail of [(f: ReturnType<typeof byHand>) => f.opened[1].close(new Error("Transport closed")),
    (f: ReturnType<typeof byHand>) => f.opened[1].send({ status: "error", code: "storage-unavailable" }), () => mock.timers.tick(30_000)]) {
    const f = byHand();
    f.opened[0].send(whole(1, team("a")));
    for (let i = 1; i <= 4; i++) f.opened[0].send(changed(1 + i, [team("a", i, heavy)]));
    fail(f);
    assert.deepEqual([f.open().length, f.closed(), f.seen.every(result => result.status === "ready")], [1, 0, true]);
    f.opened[0].send(changed(6, [team("b")]));
    assert.deepEqual([f.shown(), f.opened.length], ["a4 b0", 2], "tried again only after as much again");

    const gap = byHand();
    gap.opened[0].send(whole(1, team("a")));
    gap.opened[0].send(changed(3, [team("a", 2)]));
    assert.deepEqual([gap.shown(), gap.opened.length], ["a0", 2]);
    gap.opened[0].send(changed(4, [team("a", 3)]));
    assert.equal(gap.shown(), "a0", "nothing is built on a list with a hole");
    fail(gap);
    assert.deepEqual([gap.open(), gap.closed()], [[], 1]);
  }
});

test("releasing the feed ends both subscriptions and everything after it", async () => {
  const f = byHand();
  for (let i = 0; i < 5; i++) f.opened[0].send(whole(i + 1, team("a", i, heavy)));
  await f.feed.release();
  const count = f.seen.length;
  f.opened[0].send(changed(6, [], ["a"]));
  f.opened[1].send(whole(1));
  f.opened[1].close(unknown(teamChanges.name));
  assert.deepEqual([f.open(), f.seen.length, f.closed(), f.opened.length], [[], count, 0, 2]);
});

test("the server sends a whole list again after one that could not be sent, and nothing for no change", async () => {
  const events: TeamChangesEvent[] = [];
  let fail = false;
  const send = teamChangeSender(async event => { if (fail) throw new Error("gone"); events.push(event); });
  send(list(team("a"), team("b")));
  send(list(team("a"), team("b")));
  send(list(team("a", 1)));
  fail = true;
  send(list(team("a", 2)));
  await settle();
  fail = false;
  send(list(team("a", 2), team("c")));
  // Another process sharing the file saved something else as the same revision.
  send(list(team("a", 2, { updatedAt: "2026-12-26T00:00:01Z" }), team("c")));
  assert.deepEqual(events.map(event => event.status === "ready" ? ["ready", event.sequence, event.collection.teams.map(t => t.id)]
    : event.status === "changed" ? ["changed", event.sequence, event.teams.map(t => t.id), event.removed] : []),
  [["ready", 1, ["a", "b"]], ["changed", 2, ["a"], ["b"]], ["ready", 4, ["a", "c"]], ["changed", 5, ["a"], []]]);
  events.forEach(event => assert.notEqual(event.status, "error"));

  const planning: unknown[] = [];
  const ask = planningSender(async event => { planning.push(event); });
  const draft = (revision: number, question: string) => list(team("a", revision, { planning: { rounds: [{ question }] } }), team("b", revision));
  ask(draft(1, "A?")); ask(draft(2, "A?")); ask(draft(3, "B?")); ask(list());
  assert.equal(planning.length, 3);
});

/** The daemon side of an installation, over a real store: what Paseo does between push and client,
 * with the connection, the host's version and the delivery in the test's hands. */
function daemon(stores: () => TeamStore) {
  const state = { knowsChanges: true, online: true, dropNext: false, unsent: false };
  const live = new Set<{ start(): void; stop(): void; closed(error?: Error): void }>();
  const queue: (() => void)[] = [];
  let starting = Promise.resolve();
  const client = { subscribe(contract: typeof teamChanges, _input: unknown, receive: (event: unknown) => void, options: { onClosed(closed: { error?: Error }): void }) {
    let abort = new AbortController();
    let released = false;
    const wire = (event: unknown) => {
      if (state.dropNext) { state.dropNext = false; state.unsent = true; return Promise.reject(new Error("not sent")); }
      const { signal } = abort;
      const text = JSON.stringify(event);
      queue.push(() => { if (!released && !signal.aborted) receive(contract.event.parse(JSON.parse(text))); });
      return Promise.resolve();
    };
    const entry = {
      start() {
        abort = new AbortController();
        if (contract.name === teamChanges.name && !state.knowsChanges) return void queue.push(() => entry.closed(unknown(contract.name)));
        starting = stores().subscribe(contract.name === teamChanges.name ? teamChangeSender(wire) : collection => { void wire({ status: "ready", collection }).catch(() => {}); }, abort.signal);
      },
      stop() { abort.abort(); },
      closed(error?: Error) { if (released) return; released = true; abort.abort(); live.delete(entry); options.onClosed(error ? { error } : {}); },
    };
    live.add(entry);
    if (state.online) entry.start();
    return Object.assign(() => {}, { ready: Promise.resolve(), release: async () => { released = true; abort.abort(); live.delete(entry); } });
  } } as unknown as PluginClientContext;
  return { state, client, live,
    /** Until the subscriptions asked for so far have their first event on its way. */
    async settle() { let last; do { last = starting; await last; await settle(); } while (last !== starting); },
    /** Delivers up to `count` events; the rest are still on their way. */
    deliver(count = Infinity) { for (let i = 0; i < count && queue.length; i++) queue.shift()!(); return queue.length; },
    offline() { state.online = false; for (const entry of live) entry.stop(); },
    // Paseo opens every subscription again by itself.
    back() { state.online = true; for (const entry of [...live]) entry.start(); } };
}

test("whatever the order of writes, deletions, lost connections, updates and new subscriptions, the list equals one read anew", async () => {
  const home = await mkdtemp(join(tmpdir(), "atrium-team-feed-"));
  try {
    let compared = 0, replacing = 0;
    const kinds = new Set<string>();
    const runs = await Promise.allSettled(Array.from({ length: 6 }, async (_, seed) => {
      let value = seed * 7919 + 1;
      const random = (below: number) => { value = (value * 1103515245 + 12345) % 2147483648; return Math.floor(value / 65536) % below; };
      let clock = 0;
      const store = createTeamStore(join(home, `${seed}.json`), hostId, () => new Date(1_800_000_000_000 + clock++ * 1000).toISOString());
      const d = daemon(() => store);
      d.state.knowsChanges = random(2) === 0;
      let shown: TeamListResult | null = null;
      let ended = false;
      const connect = () => { ended = false; return openTeamFeed(d.client, hostId, result => { shown = result; }, () => { ended = true; }); };
      let feed = connect();
      let serial = 0;
      const steps: [string, () => Promise<void> | void][] = [
        ["create", async () => { await store.create({ id: `t${serial++}`, projectId: "p", workspaceId: null, composition }); }],
        ["change", async () => { const { teams } = await store.list(); if (teams.length) await store.mutate(teams[random(teams.length)].id, null, team => ({ ...team, composition: { ...team.composition, goal: `goal ${serial++}` } })); }],
        ["large", async () => { const { teams } = await store.list(); if (teams.length) await store.mutate(teams[random(teams.length)].id, null, team => ({ ...team, composition: { ...team.composition, leaderInstructions: "x".repeat(6_000_000) } })); }],
        ["delete", async () => { const { teams } = await store.list(); if (!teams.length) return; const { id } = teams[random(teams.length)];
          const saved = await store.mutate(id, null, team => ({ ...team, status: "cancelled" as const })).catch(() => null);
          if (saved?.status === "saved") await store.deleteRecord(id, saved.team.revision, async () => true); }],
        ["offline", () => { d.offline(); }],
        ["online", () => { if (!d.state.online) d.back(); }],
        ["version", () => { d.offline(); d.state.knowsChanges = !d.state.knowsChanges; d.back(); }],
        ["reload", () => { for (const entry of [...d.live]) entry.closed(new Error("Plugin is not available: atrium")); }],
        ["reopen", async () => { await feed.release(); feed = connect(); }],
        ["unsent", () => { d.state.dropNext = true; }],
      ];
      const weights = [0, 0, 1, 1, 1, 1, 1, 1, 2, 3, 3, 4, 5, 5, 6, 7, 8, 9];
      for (let step = 0; step < 45; step++) {
        const [name, run] = steps[weights[random(weights.length)]];
        kinds.add(name);
        await run();
        await d.settle();
        if (d.live.size === 2) replacing++;
        d.deliver(random(4));
        // From time to time everything arrives; only then can the two be compared.
        if (random(3)) continue;
        if (!d.state.online) d.back();
        d.state.dropNext = false;
        for (let quiet = 0; quiet < 3;) { await d.settle(); if (ended) { feed = connect(); quiet = 0; continue; } d.deliver(); quiet++; }
        // An event that could not be sent is made up for by the next write, as it always was.
        if (d.state.unsent) {
          d.state.unsent = false;
          await store.create({ id: `t${serial++}`, projectId: "p", workspaceId: null, composition });
          for (let quiet = 0; quiet < 4; quiet++) { await d.settle(); d.deliver(); }
        }
        const fresh = await store.list();
        assert.ok(shown && (shown as TeamListResult).status === "ready", `seed ${seed}, step ${step}, ${name}`);
        assert.deepEqual((shown as Any).collection, plain(fresh), `seed ${seed}, step ${step}, ${name}`);
        compared++;
      }
      await feed.release();
      assert.equal(d.live.size, 0);
    }));
    for (const run of runs) if (run.status === "rejected") throw run.reason;
    assert.equal(kinds.size, 10);
    assert.ok(compared > 40 && replacing > 3, `${compared} compared, ${replacing} steps during a replacement`);
  } finally { await rm(home, { recursive: true, force: true }); }
});

test("a component's feed asks an unknowing host for whole lists, and asks for changes again on a new attempt", () => {
  const { react, mount } = createReact({ runEffects: true });
  const inputs: [string, number][] = [];
  let receive: (event: unknown) => void = () => {};
  let stream: Any = { status: "live" };
  const seen: TeamListResult[] = [];
  const mod = loadClient<typeof import("../client/team/team-feed.ts")>("client/team/team-feed.ts", [], { react, modules: {
    "../../shared/team/rpc": { teamChanges, teamSnapshots },
    "@getpaseo/plugin/client": { useSubscription: (contract: { name: string }, input: { reconnect: number }, callback: typeof receive) => {
      const next: [string, number] = [contract.name, input.reconnect];
      if (inputs.at(-1)?.join() !== next.join()) { inputs.push(next); if (contract.name === teamSnapshots.name) stream = { status: "live" }; }
      receive = callback;
      return stream;
    } },
  } });
  const onList = (result: TeamListResult) => { seen.push(result); };
  const view = mount(({ host, attempt }: { host: string; attempt: number }) => mod.useTeamFeed(host, attempt, onList), { host: hostId, attempt: 0 });
  const shown = () => (seen.at(-1) as Any).collection.teams.map((t: TeamRecord) => `${t.id}${t.revision}`).join(" ");
  receive(whole(1, team("a"), team("b")));
  const late = receive;
  for (let i = 1; i <= 4; i++) receive(changed(1 + i, [team("a", i, heavy)]));
  assert.deepEqual(inputs, [[teamChanges.name, 0], [teamChanges.name, 1]]);
  const count = seen.length;
  receive(changed(6, [team("b", 7)]));
  assert.equal(seen.length, count, "a change left over from the earlier subscription waits for the new list");
  receive(whole(1, team("a", 4), team("b", 1)));
  receive(changed(3, [team("b", 3)]));
  assert.deepEqual([shown(), inputs.length], ["a4 b1", 3], "a missing event opens a new one");
  assert.notEqual(late, receive);

  stream = { status: "error", error: unknown(teamChanges.name) };
  view.update({ host: hostId, attempt: 1 });
  assert.equal(inputs.at(-1)![0], teamSnapshots.name);
  assert.equal(view.tree().status, "live");
  receive({ status: "ready", collection: list(team("a", 5)) });
  assert.equal(shown(), "a5");
  stream = { status: "error", error: new Error("Transport closed") };
  view.update({ host: hostId, attempt: 1 });
  assert.equal(view.tree().status, "error");
  stream = { status: "live" };
  view.update({ host: hostId, attempt: 2 });
  assert.equal(inputs.at(-1)![0], teamChanges.name);
  view.update({ host: "host-b", attempt: 2 });
  receive({ status: "changed", hostId: "host-b", sequence: 2, teams: [], removed: ["a"] });
  assert.equal(shown(), "a5", "nothing of another host is changed before its own list");
});
