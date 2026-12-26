import assert from "node:assert/strict";
import { test } from "node:test";
import { QueryClient, QueryObserver, type QueryObserverOptions } from "@tanstack/react-query";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { keepSame, sameContent } from "../client/keep-same";
import { createHostRegistry } from "../client/team/host-registry";
import { createPlanningRegistry } from "../client/team/planning-feed";
import { MAX_WORKTREE_CWDS, projectWorktrees, worktreeKey } from "../shared/project-rpc";
import { createTeamDraft } from "../shared/team/lifecycle";
import type { TeamRecord } from "../shared/team/model";
import { createReact, loadClient } from "./helpers/client-sandbox";

const flush = () => new Promise<void>(resolve => setImmediate(resolve));
const copy = <T>(value: T): T => structuredClone(value);

/** Every way to change one value somewhere inside `value`: each field changed, removed, and one added. */
function changes(value: unknown): unknown[] {
  if (Array.isArray(value)) return [[...value, "added"], ...value.flatMap((item, i) => [value.filter((_, k) => k !== i), ...changes(item).map(next => value.map((old, k) => k === i ? next : old))])];
  if (value && typeof value === "object") return [{ ...value, addedLater: 1 }, ...Object.entries(value).flatMap(([key, item]) => {
    const { [key]: _removed, ...rest } = value as Record<string, unknown>;
    return [rest, ...changes(item).map(next => ({ ...value, [key]: next }))];
  })];
  return [typeof value === "string" ? value + "!" : typeof value === "number" ? value + 1 : typeof value === "boolean" ? !value : "set"];
}

test("equal content keeps the earlier object; a change anywhere, or a field nobody named, takes the new one", () => {
  const value = () => ({ list: [{ a: 1 }, { a: 2 }], map: new Map([["k", { deep: ["x"] }]]), set: new Set(["s", "t"]), none: null, missing: undefined as unknown, text: "" });
  const first = value();
  assert.equal(keepSame(first, value()), first);
  assert.equal(sameContent(new Map([["a", 1], ["b", 2]]), new Map([["b", 2], ["a", 1]])), true);
  assert.equal(sameContent(new Set([1, 2]), new Set([2, 1])), true);
  const different: [unknown, unknown][] = [
    [[1, 2], [2, 1]], [[1], [1, undefined]], [{ a: undefined }, {}], [{ a: undefined }, { b: undefined }], [null, {}], [[], {}], [0, null], ["1", 1],
    [new Map([["a", undefined]]), new Map([["b", undefined]])], [new Set([1]), new Set([2])], [new Map(), new Set()], [new Map(), {}],
    [new Date(0), new Date(0)], [() => 1, () => 1],
  ];
  for (const [a, b] of different) for (const [x, y] of [[a, b], [b, a]]) assert.equal(sameContent(x, y), false, String(a) + " / " + String(b));
  const plain = { list: [{ a: 1 }], nested: { on: true, none: null } };
  for (const next of changes(plain)) assert.equal(keepSame<unknown>(plain, next), next, JSON.stringify(next));
});

const info = { kind: "git", worktreePath: "/w/review", mainWorktreePath: "/w/main", isMain: false, branch: "review", defaultBranch: "main", head: "abc1234", detached: false } as const;

test("a worktree refresh with the same answer keeps the map and wakes no one; any changed field replaces it", async () => {
  const hostId = "host";
  const client = new QueryClient();
  const observer = new QueryObserver<any>(client, { queryKey: ["initial"], enabled: false });
  let answer: Record<string, unknown> = info;
  const { react, mount } = createReact();
  const { useWorktrees } = loadClient("client/worktrees.ts", [], { react, modules: {
    "@getpaseo/plugin/client": {
      useAgents: () => [], useRpc: () => async () => ({ hostId, worktrees: { "/w/review": copy(answer) } }),
      useWorkspaces: ({ where }: { where: (workspace: { hostId: string }) => boolean }) => where({ hostId }) ? [{ key: "/w/review" }] : [],
    },
    "@tanstack/react-query": {
      useQueryClient: () => client,
      useQuery: (options: QueryObserverOptions<any>) => { observer.setOptions(options); return observer.getCurrentResult(); },
    },
    "../shared/project-rpc": { MAX_WORKTREE_CWDS, projectWorktrees, worktreeKey },
    "./own-host": { useOwnHost: () => hostId, OWN_HOST_REFRESH_MS: 20_000 },
    "./remote-worktrees": { remoteWorktreeEntries: () => [] },
  } });
  const data: unknown[] = [];
  const stop = observer.subscribe(result => { if (result.data !== data.at(-1)) data.push(result.data); });
  try {
    mount(useWorktrees, {});
    await observer.refetch({ cancelRefetch: false });
    const first = observer.getCurrentResult().data;
    assert.deepEqual(first.get(worktreeKey(hostId, "/w/review")), info);
    await observer.refetch();
    assert.equal(observer.getCurrentResult().data, first);
    assert.equal(data.filter(Boolean).length, 1);
    let previous = first;
    for (const field of Object.keys(info).filter(key => key !== "kind")) {
      answer = { ...info, [field]: "changed" };
      await observer.refetch();
      const next = observer.getCurrentResult().data;
      assert.notEqual(next, previous, field);
      assert.equal(next.get(worktreeKey(hostId, "/w/review"))[field], "changed");
      previous = next;
    }
  } finally { stop(); client.clear(); }
});

function directories() {
  type Observer = { snapshot(value: unknown): void; update(value: unknown): void; error(): void };
  const live: Observer[] = [];
  let entries: { agent: Record<string, unknown> }[] = [];
  const page = () => ({ entries: copy(entries), pageInfo: { hasMore: false } });
  const { react, mount } = createReact({ runEffects: true });
  const feed = loadClient<typeof import("../client/host-attention-feed")>("client/host-attention-feed.tsx", [], { react, modules: {
    "@getpaseo/plugin/client": { getPaseoClient: () => ({ agents: { list: async () => ({ ...page(), subscription: {
      release: async () => {}, subscribe(observer: Observer) { live.push(observer); observer.snapshot(page()); },
    } }) }, workspaces: { list: async () => ({ ...page(), subscription: { release: async () => {}, subscribe() {} } }) } }) },
  }, globals: { AbortController } });
  return { feed, mount, live, set(next: typeof entries) { entries = next; } };
}
const agent = (id: string, workspaceId: string, archived: boolean) =>
  ({ id, workspaceId, archivedAt: archived ? "today" : null, status: "idle", requiresAttention: false, attentionReason: null, pendingPermissions: [] });
const upsert = (value: ReturnType<typeof agent>) => ({ type: "agent_update", payload: { kind: "upsert", agent: value } });

test("history redraws only when the finished workspaces change, not on every archive or re-read", async () => {
  const app = directories();
  app.set([{ agent: agent("a", "one", true) }, { agent: agent("b", "two", true) }, { agent: agent("c", "two", false) }]);
  const history = app.mount(() => app.feed.useWorktreeHistory(["A"]), undefined);
  await flush();
  const ids = () => [...history.tree().get("A").ids].sort();
  assert.deepEqual(ids(), ["one"]);
  const draws = history.renders();
  // Another archived session in a workspace that still has a live one: same finished workspaces.
  app.live[0]!.update(upsert(agent("d", "two", true)));
  app.live[0]!.update(upsert(agent("e", "one", true)));
  app.set([{ agent: agent("a", "one", true) }, { agent: agent("c", "two", false) }]);
  app.feed.refreshHostDirectories("A");
  await flush();
  assert.equal(app.live.length, 2, "it was read again");
  assert.equal(history.renders(), draws);
  app.live[1]!.update(upsert(agent("c", "two", true)));
  assert.deepEqual(ids(), ["one", "two"]);
  app.live[1]!.update(upsert(agent("a", "one", false)));
  assert.deepEqual(ids(), ["two"]);
  assert.equal(history.renders(), draws + 2);
  history.unmount();
});

test("a failed and then recovered directory is still announced though its rows are the same", async () => {
  const app = directories();
  app.set([{ agent: agent("a", "one", false) }]);
  const agents = app.mount(() => app.feed.useHostAttentionStates(["A"]), undefined);
  await flush();
  assert.equal(agents.tree().get("A").status, "ready");
  app.live[0]!.error();
  assert.equal(agents.tree().get("A").status, "error");
  app.feed.refreshHostDirectories("A");
  await flush();
  assert.equal(agents.tree().get("A").status, "ready");
  agents.unmount();
});

const ai = { providerId: "fixture", modelId: null, thinkingOptionId: null, modeId: null };
const createdAt = "2026-12-20T00:00:00.000Z";
const session = { id: "lead", agentId: "agent", workspaceId: "work", ai, status: "running" as const, createdAt };
const record = (): TeamRecord => ({
  ...createTeamDraft({ id: "team", hostId: "A", projectId: "project", workspaceId: "work", createdAt, composition: { name: "Team", goal: "Work", plannerAi: ai, leaderAi: ai,
    leaderInstructions: "Lead", limits: { concurrentMembers: 2, totalMembers: 3, delegationDepth: 1 },
    roles: [{ id: "role", name: "Role", instructions: "Do", ai, permissions: { canDelegate: false, canCreateWorktree: false } }] } }),
  status: "active", leader: session, members: [{ ...session, id: "member", roleId: "role", task: "task", parentMemberId: null }],
  tasks: [{ id: "task-1", title: "Title", assigneeId: null, createdBy: "lead", status: "todo", doneCriteria: "", notes: [{ at: createdAt, by: "lead", text: "note" }], artifacts: ["a"], createdAt, updatedAt: createdAt }],
} as TeamRecord);

function installation(hostId: string) {
  const feeds: { receive(value: unknown): void; close(value?: unknown): void }[] = [];
  const client = { rpc: async () => ({ hostId }), openScreen() {},
    subscribe(_: unknown, __: unknown, receive: (value: unknown) => void, options: { onClosed(value?: unknown): void }) {
      feeds.push({ receive, close: options.onClosed });
      return { ready: Promise.resolve(), async release() {} };
    } } as unknown as PluginClientContext;
  return { client, feeds };
}

test("the team registry announces a snapshot only when something in it changed, and always after a reconnect", async t => {
  const registry = createHostRegistry();
  const a = installation("A");
  t.after(registry.install(a.client));
  await Promise.resolve();
  registry.setOnline(new Set(["A"]));
  const teams = (value: unknown) => ({ status: "ready", collection: { version: 2, hostId: "A", teams: [value] } });
  const read = () => registry.snapshot("A", "Mac", true);
  let seen = 0;
  registry.subscribe(() => { seen++; });
  a.feeds[0]!.receive(teams(record()));
  assert.deepEqual([seen, read().status], [1, "ready"]);
  const kept = read().records;
  a.feeds[0]!.receive(teams(record()));
  assert.equal(seen, 1);
  assert.equal(read().records, kept);
  const different = (changes(record()) as TeamRecord[]).filter(team => team.hostId === "A");
  assert.ok(different.length > 100);
  for (const team of different) {
    a.feeds[0]!.receive(teams(record()));
    const before: number = seen;
    a.feeds[0]!.receive(teams(team));
    assert.equal(seen, before + 1);
    assert.equal(read().records[0], team);
  }
  a.feeds[0]!.receive(teams(record()));
  registry.setOnline(new Set());
  registry.setOnline(new Set(["A"]));
  assert.equal(read().status, "loading");
  const reconnecting = seen;
  a.feeds[1]!.receive(teams(record()));
  assert.deepEqual([seen, read().status, read().records.length], [reconnecting + 1, "ready", 1]);
});

test("planner questions are announced only when they change or their host becomes known", t => {
  const registry = createPlanningRegistry();
  const a = installation("A");
  t.after(registry.install(a.client));
  let seen = 0;
  registry.subscribe(() => { seen++; });
  const questions = (...ids: string[]) => ({ status: "ready", hostId: "A", teams: ids.map(id => ({ id, planning: { round: 1, questions: [{ id: "q" }] } })) });
  a.feeds[0]!.receive(questions());
  assert.deepEqual([seen, registry.feed("A")?.status], [1, "ready"]);
  a.feeds[0]!.receive(questions());
  assert.equal(seen, 1);
  a.feeds[0]!.receive(questions("team"));
  assert.deepEqual([seen, registry.feed("A")?.teams.size], [2, 1]);
  a.feeds[0]!.receive(questions("team"));
  assert.equal(seen, 2);
});

/** TerminalList with a host whose answer the test gives when it likes. */
function terminalList() {
  const { react, mount } = createReact({ runEffects: true });
  const state = { open: [] as string[], online: true };
  const asked: { resolve(ids: string[]): void; reject(): void }[] = [];
  const published: (string[] | null)[] = [];
  const { TerminalList } = loadClient("client/completed-worktrees.tsx", ["TerminalList"], { react: { ...react, Component: class {} }, modules: {
    "@getpaseo/plugin/client": {
      useTerminals: () => state.open.map(key => ({ key })), useHosts: () => [{ serverId: "A", status: state.online ? "online" : "offline" }, { serverId: "B", status: "online" }],
      getPaseoClient: () => ({ terminals: { list: () => new Promise((resolve, reject) => asked.push({
        resolve: ids => resolve({ entries: ids.map(workspaceId => ({ workspaceId })) }), reject: () => reject(new Error("offline")) })) } }),
    },
  } });
  const onChange = (_host: string, ids: ReadonlySet<string> | null) => { published.push(ids && [...ids].sort()); };
  const props = { hostId: "A", onChange };
  const list = mount(TerminalList as (value: typeof props) => unknown, props);
  return { asked, published, unmount: list.unmount, draw(next: Partial<typeof state>) { Object.assign(state, next); list.update(props); } };
}

test("a terminal opening or closing never empties what is known, and an open one counts at once", async () => {
  const app = terminalList();
  assert.deepEqual(app.published, [], "nothing is known before the host answers");
  app.asked[0]!.resolve([]);
  await flush();
  assert.deepEqual(app.published, [[]]);
  app.draw({ open: ["one"] });
  assert.deepEqual(app.published.at(-1), ["one"], "before the host confirms it");
  app.asked[1]!.resolve(["one", "two"]);
  await flush();
  app.draw({ open: [] });
  assert.deepEqual(app.published.at(-1), ["one", "two"], "a closed one counts until the host confirms");
  app.asked[2]!.resolve([]);
  await flush();
  assert.deepEqual(app.published.at(-1), []);
  assert.equal(app.published.filter(ids => ids === null).length, 0);
});

test("terminals are asked again after a reconnect, and nothing stays of a host that failed or left", async () => {
  const app = terminalList();
  app.asked[0]!.resolve(["one"]);
  await flush();
  app.draw({ online: false });
  assert.equal(app.asked.length, 1);
  app.draw({ online: true });
  assert.equal(app.asked.length, 2);
  app.asked[1]!.resolve(["two"]);
  await flush();
  assert.deepEqual(app.published.at(-1), ["two"], "the answer from before the disconnect is replaced");
  app.draw({ open: ["three"] });
  app.asked[2]!.reject();
  await flush();
  assert.equal(app.published.at(-1), null, "a host that cannot be read says nothing about its terminals");
  app.draw({ open: ["three", "four"] });
  assert.equal(app.published.at(-1), null, "open terminals alone do not prove the rest are absent");
  app.asked[3]!.resolve(["three", "four"]);
  await flush();
  app.draw({ open: ["three"] });
  app.unmount();
  assert.equal(app.published.at(-1), null);
  const count = app.published.length;
  app.asked[4]!.resolve(["three"]);
  await flush();
  assert.equal(app.published.length, count, "an answer after it left is ignored");
});
