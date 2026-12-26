import assert from "node:assert/strict";
import { test } from "node:test";
import { createCollectionQuery } from "../node_modules/@getpaseo/plugin/dist/client/query.js";
import { hasTeamOwnershipHint } from "../shared/team/archive-rpc";
import { workspacesEmptiedBy, type TreeNode } from "../shared/tree";
import * as subagentRows from "../client/subagent-rows-logic";
import { createReact, loadClient } from "./helpers/client-sandbox";
import type * as Facts from "../client/session-facts";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const { descendantAgents } = subagentRows;
const marks = loadClient<typeof import("../client/marks")>("client/marks.tsx", [], { modules: { "./subagent-rows-logic": subagentRows } });
const facts = loadClient<typeof Facts>("client/session-facts.tsx", [], { modules: { "./marks": marks, "../shared/team/archive-rpc": { hasTeamOwnershipHint } } });
const { agentBucket, isAgentTurnActive, workspaceBucket, URGENT } = marks;

/** Repeatable random numbers, so a failure names the seed that shows it. */
function random(seed: number) {
  let state = seed;
  const next = () => { state = (state + 0x6d2b79f5) | 0; let t = Math.imul(state ^ (state >>> 15), 1 | state); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32; };
  const chance = (p: number) => next() < p;
  const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!;
  return { chance, pick, int: (max: number) => Math.floor(next() * max) };
}
const ref = (kind: string, hostId: string, id: string) => ({ kind, hostId, id, key: JSON.stringify([kind, hostId, id]) }) as Any;

/** Hosts that share every id; sessions nested to any depth, under archived parents and in other workspaces. */
function world(seed: number) {
  const r = random(seed);
  const hosts = ["A", "B", "C"].slice(0, 1 + r.int(3));
  const labels = () => r.chance(0.15) ? r.pick<unknown>([{ "atrium.team-id": "t" }, ["atrium.team-id"]]) : r.pick<unknown>([undefined, {}, { other: "x" }, ["mine"]]);
  const metadata = () => r.chance(0.08) ? { "atrium.team.role": "x" } : r.pick<unknown>([undefined, {}, { note: 1 }]);
  const workspaces: Any[] = [], agents: Any[] = [], archived: Any[] = [];
  for (const hostId of hosts) for (let i = 0; i < 2 + r.int(7); i++) workspaces.push({
    ref: ref("workspace", hostId, "w" + i), id: "w" + i, hostId, project: r.chance(0.1) ? null : ref("project", hostId, "p" + r.int(3)),
    indicator: r.pick(["done", "running", "waiting", "needs_input", "failed", "attention"]), background: r.chance(0.1), archivingAt: r.chance(0.1) ? "now" : null,
    kind: r.pick(["worktree", "checkout"]), labels: labels(), metadata: metadata(),
  });
  for (const hostId of hosts) {
    const own = workspaces.filter(w => w.hostId === hostId), nodes: Any[] = [];
    for (let i = 0; i < 3 + r.int(22); i++) {
      const agent = {
        ref: ref("agent", hostId, "a" + i), id: "a" + i, hostId, title: r.pick([null, "", "Same title", "Title " + i]), workspace: null as Any, workspaceId: "",
        status: r.pick(["idle", "running", "initializing", "error", "closed"]), background: r.chance(0.12),
        backgroundWork: r.pick([undefined, { count: 0 }, { count: 1 }, { count: 3 }]),
        requiresAttention: r.chance(0.35), attentionReason: r.pick([null, "finished", "permission", "error"]), labels: labels(), metadata: metadata(),
        parentAgent: nodes.length && r.chance(0.6) ? r.pick(nodes).ref : null, archived: r.chance(0.12),
      };
      const workspace = r.pick(own);
      agent.workspace = workspace.ref; agent.workspaceId = workspace.id;
      nodes.push(agent);
      (agent.archived ? archived : agents).push(agent);
    }
  }
  const pendingKeys = new Set(agents.filter(() => r.chance(0.15)).map(a => a.ref.key));
  const goneKeys = new Set(workspaces.filter(() => r.chance(0.15)).map(w => w.ref.key));
  // Every session as a row with those opened under it; an archived parent stays in the way, as in a stale tree.
  const all = [...agents, ...archived];
  const node = (agent: Any): TreeNode => {
    const children = all.filter(child => child.parentAgent?.key === agent.ref.key).map(node);
    return r.chance(0.4) ? { kind: "workspace", key: agent.workspace.key, agentKey: agent.ref.key, children } as TreeNode
      : { kind: "agent", key: agent.ref.key, ownsWorkspace: r.chance(0.5), children } as TreeNode;
  };
  return { r, agents, workspaces, all, node, pending: (a: Any) => pendingKeys.has(a.key), live: (w: Any) => !goneKeys.has(w.key), agentWorkspace: new Map(agents.map(a => [a.ref.key, a.workspace.key])) };
}

/** The questions as each row asked them before: a filter over every session or workspace. */
const before = {
  running: (w: Any, keys: ReadonlySet<string>) => w.agents.filter((a: Any) => keys.has(a.ref.key) && agentBucket(a, w.pending(a.ref)) === "running").length,
  busy: (w: Any, keys: ReadonlySet<string>) => w.agents.filter((a: Any) => keys.has(a.ref.key) && (isAgentTurnActive(a.status) || a.backgroundWork?.count > 0)).length > 0,
  urgent: (w: Any, keys: ReadonlySet<string>) =>
    URGENT[URGENT.map(level => w.agents.filter((a: Any) => keys.has(a.ref.key) && !a.background && agentBucket(a, w.pending(a.ref)) === level).length).findIndex(n => n > 0)] ?? "done",
  projects: (w: Any, keys: ReadonlySet<string>) => URGENT[URGENT.map(level => w.workspaces.filter((s: Any) =>
    !!s.project && keys.has(s.project.key) && !s.background && !s.archivingAt && workspaceBucket(s.indicator) === level && w.live(s.ref)).length).findIndex(n => n > 0)] ?? "done",
  emptied: (w: Any, keys: ReadonlySet<string>) => ({ refs: w.workspaces.filter((s: Any) => keys.has(s.ref.key)).map((s: Any) => s.ref.key).sort(),
    worktrees: w.workspaces.filter((s: Any) => keys.has(s.ref.key) && s.kind === "worktree").length }),
  owned: (w: Any, target: Any, affected?: ReadonlySet<string>) => w.agents.some((a: Any) => !!target && a.hostId === target.ref.hostId && (
    (target.kind === "agent" && a.id === target.ref.id) || (target.kind === "workspace" && a.workspaceId === target.ref.id) || affected?.has(a.ref.key) === true) && hasTeamOwnershipHint(a))
    || w.workspaces.some((s: Any) => !!target && s.hostId === target.ref.hostId &&
      ((target.kind === "workspace" && s.id === target.ref.id) || target.emptied.refs.some((e: Any) => e.key === s.ref.key)) && hasTeamOwnershipHint(s)),
  shown: (w: Any, target: Any, affected: ReadonlySet<string>) => w.agents.filter((a: Any) => a.hostId === target.ref.hostId && affected.has(a.ref.key)).map((a: Any) => a.id).sort(),
};
const collect = (w: Any) => facts.sessionFacts(createCollectionQuery()(w.agents, { groupBy: facts.agentFactKey } as Any) as Any, createCollectionQuery()(w.workspaces, { groupBy: facts.workspaceFactKey } as Any) as Any);

test("the shared facts give every row the answer its own search gave, over random trees on several hosts", () => {
  const seen = { running: 0, busy: 0, owned: 0, clean: 0, worktrees: 0, foreign: 0, urgent: new Set<string>(), projects: new Set<string>() };
  for (let seed = 1; seed <= 400; seed++) {
    const w = world(seed);
    const known = collect(w);
    const projects = [...new Set(w.workspaces.flatMap(s => s.project ? [s.project.key] : []))];
    for (const agent of w.all) {
      const at = `seed ${seed}, ${agent.ref.key}`;
      const node = w.node(agent);
      const keys = descendantAgents(node);
      assert.equal(facts.runningAmong(known, keys, w.pending), before.running(w, keys), at);
      assert.equal(facts.anyBusy(known, keys), before.busy(w, keys), at);
      assert.equal(facts.urgentAmong(known, keys, w.pending), before.urgent(w, keys), at);
      const emptiedKeys = new Set(workspacesEmptiedBy(node, w.agentWorkspace));
      const emptied = facts.workspacesAmong(known, emptiedKeys);
      assert.deepEqual({ refs: [...emptied.refs].map(e => e.key).sort(), worktrees: emptied.worktrees }, before.emptied(w, emptiedKeys), at);
      // The row's own archive, and one whose sessions are on another host too.
      const elsewhere = new Set([...keys, ...w.all.filter(() => w.r.chance(0.1)).map(a => a.ref.key)]);
      for (const target of [{ kind: "agent", ref: agent.ref, emptied }, { kind: "workspace", ref: agent.workspace, emptied }, { kind: "team", ref: { hostId: agent.hostId, id: agent.id }, emptied: { refs: [], worktrees: 0 } }] as Any[]) {
        for (const affected of [keys, elsewhere, undefined]) {
          const owned = before.owned(w, target, affected);
          assert.equal(facts.teamOwned(known, target, affected), owned, `${at} ${target.kind}`);
          if (owned) seen.owned++; else seen.clean++;
        }
        assert.deepEqual([...facts.agentsOnHost(known, target.ref.hostId, elsewhere)].map(a => a.ref.id).sort(), before.shown(w, target, elsewhere), at);
      }
      seen.running += before.running(w, keys); seen.busy += Number(before.busy(w, keys)); seen.urgent.add(before.urgent(w, keys)); seen.worktrees += emptied.worktrees;
      seen.foreign += [...elsewhere].filter(key => JSON.parse(key)[1] !== agent.hostId).length;
    }
    for (const keys of [new Set<string>(), ...projects.map(key => new Set([key])), new Set(projects.filter(() => w.r.chance(0.5)))]) {
      assert.equal(facts.urgentInProjects(known, keys, w.live), before.projects(w, keys), `seed ${seed}`);
      seen.projects.add(before.projects(w, keys));
    }
    for (const agent of w.agents) assert.equal(known.agents.get(agent.ref.key)?.title || agent.id, agent.title || agent.id);
    assert.equal(known.agents.size, w.agents.length);
    assert.equal(facts.teamOwned(known, null), false);
  }
  // The comparison means something only if every answer came up.
  assert.deepEqual([...seen.urgent].sort(), [...URGENT, "done"].sort());
  assert.deepEqual([...seen.projects].sort(), [...URGENT, "done"].sort());
  for (const count of [seen.running, seen.busy, seen.owned, seen.clean, seen.worktrees, seen.foreign]) assert.ok(count > 200, JSON.stringify(seen, (_, v) => v instanceof Set ? [...v] : v));
});

test("a sign of life changes no fact; each thing a row shows does", () => {
  const agent = { ref: ref("agent", "A", "a"), id: "a", hostId: "A", workspaceId: "w", title: "T", status: "idle", background: false, requiresAttention: false, attentionReason: null, labels: {}, lastActivityAt: "1", updatedAt: "1" };
  const project = createCollectionQuery();
  const read = (change: object) => project([{ ...agent, ...change }] as Any, { groupBy: facts.agentFactKey } as Any);
  const first = read({});
  assert.equal(read({ lastActivityAt: "2", updatedAt: "2", model: "other" }), first);
  // Paseo makes the background work object anew with every update: only going to or from none is a change.
  const working = read({ backgroundWork: { count: 1 } });
  assert.equal(read({ backgroundWork: { count: 1 } }), working);
  assert.equal(read({ backgroundWork: { count: 2 } }), working);
  for (const change of [{ status: "running" }, { status: "error" }, { backgroundWork: { count: 1 } }, { background: true }, { title: "U" }, { workspaceId: "x" }, { requiresAttention: true, attentionReason: "finished" }, { labels: { "atrium.team-id": "t" } }]) {
    const kept = read({});
    assert.notEqual(read(change), kept, JSON.stringify(change));
  }
  const workspace = { ref: ref("workspace", "A", "w"), project: ref("project", "A", "p"), indicator: "done", background: false, archivingAt: null, kind: "checkout" };
  assert.equal(facts.workspaceFactKey({ ...workspace, diffStat: { additions: 1 } } as Any), facts.workspaceFactKey(workspace as Any));
  for (const change of [{ indicator: "failed" }, { indicator: "waiting" }, { archivingAt: "now" }, { background: true }, { kind: "worktree" }, { project: null }, { labels: ["atrium.team-id"] }])
    assert.notEqual(facts.workspaceFactKey({ ...workspace, ...change } as Any), facts.workspaceFactKey(workspace as Any), JSON.stringify(change));
});

test("background work alone, started and ended, moves the marks above it and nothing else", () => {
  const agent = { ref: ref("agent", "A", "a"), id: "a", hostId: "A", workspaceId: "w", title: "T", status: "idle", background: false, requiresAttention: false, attentionReason: null, labels: {} };
  const workspace = { ref: ref("workspace", "A", "w"), project: ref("project", "A", "p"), indicator: "done", background: false, archivingAt: null, kind: "checkout" };
  const agents = createCollectionQuery(), workspaces = createCollectionQuery();
  // The refs stay the same objects throughout, as in the app: only the group a ref is in can tell.
  const read = (change: object, indicator: string) => facts.sessionFacts(agents([{ ...agent, ...change }] as Any, { groupBy: facts.agentFactKey } as Any) as Any, workspaces([{ ...workspace, indicator }] as Any, { groupBy: facts.workspaceFactKey } as Any) as Any);
  const store = facts.createFactsStore(read({}, "done"));
  const says = () => [facts.urgentAmong(store.read(), [agent.ref.key], () => false), facts.urgentInProjects(store.read(), new Set([workspace.project.key]), () => true),
    facts.runningAmong(store.read(), [agent.ref.key], () => false), facts.anyBusy(store.read(), [agent.ref.key])];
  assert.deepEqual(says(), ["done", "done", 0, false]);
  store.set(read({ backgroundWork: { count: 1 } }, "waiting"));
  assert.deepEqual(says(), ["waiting", "waiting", 0, true], "left behind, not at a turn");
  store.set(read({ backgroundWork: { count: 0 } }, "done"));
  assert.deepEqual(says(), ["done", "done", 0, false]);
  // Its own state still comes first, and the background work shows again once that is over.
  store.set(read({ backgroundWork: { count: 1 }, status: "running" }, "running"));
  assert.deepEqual(says(), ["running", "running", 1, true]);
  store.set(read({ backgroundWork: { count: 1 } }, "waiting"));
  assert.deepEqual(says(), ["waiting", "waiting", 0, true]);
});

test("the store tells its rows once per change and none after they leave", () => {
  const empty = () => ({ agents: new Map(), workspaces: new Map() });
  const first = empty(), store = facts.createFactsStore(first);
  let told = 0;
  const leave = store.subscribe(() => { told++; });
  store.set(first);
  assert.equal(told, 0);
  const next = empty();
  store.set(next);
  assert.deepEqual([told, store.read() === next], [1, true]);
  leave();
  store.set(empty());
  assert.equal(told, 1);
});
