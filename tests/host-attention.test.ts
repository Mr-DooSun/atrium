import assert from "node:assert/strict";
import test from "node:test";
import type { PluginHostSummary } from "@getpaseo/plugin/client";
import { summarizeHostAttention, type AgentAttention, type AgentAttentionState } from "../client/host-attention";
import type { TeamHost } from "../client/team/host-routes";
import type { TeamRecord } from "../shared/team/model";
import { createTeamDraft } from "../shared/team/lifecycle";
import { createReact, findAll, loadClient, plain, typeName } from "./helpers/client-sandbox";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const hosts: PluginHostSummary[] = [
  { serverId: "A", label: "Studio", status: "online" },
  { serverId: "B", label: "Studio", status: "online" },
];
const ai = { providerId: "fixture", modelId: null, thinkingOptionId: null, modeId: null };
const createdAt = "2026-12-09T00:00:00.000Z";
const session = (agentId: string, status: "idle" | "running" | "blocked" = "idle") =>
  ({ id: "lead", agentId, workspaceId: "work", ai, status, createdAt });
const draft = (hostId: string, id = "team"): TeamRecord => createTeamDraft({
  id, hostId, projectId: "project", workspaceId: "work", createdAt,
  composition: { name: "Delivery", goal: "Work", plannerAi: ai, leaderAi: ai, leaderInstructions: "Coordinate",
    limits: { concurrentMembers: 5, totalMembers: 20, delegationDepth: 3 }, roles: [] },
});
const active = { ...draft("A"), status: "active", leader: session("shared", "blocked") } as const;
const report = { ...draft("B"), status: "completion-pending", leader: session("shared"), completionReport: "Delivered" } as const;
const reply = (...requests: string[]): AgentAttention => ({ requests, reply: true, finished: false });
const finished: AgentAttention = { requests: [], reply: false, finished: true };
const idle: AgentAttention = { requests: [], reply: false, finished: false };
const ready = (agents: readonly (readonly [string, AgentAttention])[]): AgentAttentionState =>
  ({ status: "ready", agents: new Map(agents) });
const teamHosts = (a: readonly TeamRecord[], b: readonly TeamRecord[]): TeamHost[] => [
  { hostId: "A", label: "Studio", status: "ready", records: a },
  { hostId: "B", label: "Studio", status: "ready", records: b },
];

test("host counts deduplicate requests and reports within each host and keep same IDs separate across hosts", () => {
  const agentStates = new Map([
    ["A", ready([["shared", reply("request", "request")], ["chat", reply("request")], ["idle", idle]])],
    ["B", ready([["shared", finished], ["chat", reply()]])],
  ]);
  const attention = summarizeHostAttention(hosts, agentStates, teamHosts([active], [report, report, active]));
  assert.deepEqual(attention.byHost.get("A"), { reply: 2, finished: 0, issues: [] });
  assert.deepEqual(attention.byHost.get("B"), { reply: 1, finished: 1, issues: [] });
  assert.deepEqual(attention.all, { reply: 3, finished: 1, issues: [] });

  const { react, mount } = createReact();
  const { HostFilter } = loadClient<typeof import("../client/host-filter")>("client/host-filter.tsx", [], {
    react,
    modules: {
      "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string, params?: { n: number }) => params ? key + " " + params.n : key }) },
      "@getpaseo/plugin/client/ui": { Icon: "Icon", Modal: Object.assign(() => null, { Content: "ModalContent" }) },
    },
  });
  const selection: (string | null)[] = [];
  const initial = { hosts, attention, p: {} as never, selectedHostId: null as string | null, onSelect: (id: string | null) => selection.push(id) };
  const filter = mount(HostFilter, initial);
  const button = () => findAll(filter.tree(), el => el.props.accessibilityRole === "button")[0];
  const radios = () => findAll(filter.tree(), el => el.props.accessibilityRole === "radio");
  const radioLabels = () => radios().map(el => el.props.accessibilityLabel);
  button().props.onPress();
  assert.deepEqual(radioLabels(), [
    "hostFilterAll, hostReplyCount 3, hostFinishedCount 1", "Studio · A, hostReplyCount 2",
    "Studio · B, hostReplyCount 1, hostFinishedCount 1",
  ]);
  const labels = radioLabels();
  radios()[2].props.onPress();
  filter.update({ ...initial, selectedHostId: "B" });
  assert.deepEqual(selection, ["B"]);
  assert.match(button().props.accessibilityLabel, /Studio · B, hostReplyCount 1, hostFinishedCount 1/);
  assert.equal(radios()[2].props.accessibilityState.checked, true);
  button().props.onPress();
  assert.deepEqual(radioLabels(), labels);
  assert.deepEqual(findAll(radios()[2], el => typeName(el) === "HostAttentionMarks").map(el => el.props.attention), [attention.byHost.get("B")]);
});

test("responses, reviewed completions, approval and team closure update without counting stale sources", () => {
  const proposal = { ...draft("A", "proposal"), planner: session("planner") };
  const ended = { ...active, id: "ended", status: "closed" as const, leader: session("ended") };
  const a = ready([["planner", finished], ["ended", finished], ["shared", idle], ["chat", finished]]);
  const b = ready([["shared", finished]]);
  const agents = new Map([["A", a], ["B", b]]);
  const currentTeams = teamHosts([active, proposal, ended], [report]);
  assert.deepEqual(summarizeHostAttention(hosts, agents, currentTeams).all, { reply: 1, finished: 2, issues: [] });

  // User approves the draft, restarts the chat, and closes the reported team.
  const changed = teamHosts([active, { ...proposal, status: "active" }, ended], [{ ...report, status: "closed" }]);
  agents.set("A", ready([["chat", idle], ["ended", finished]]));
  assert.deepEqual(summarizeHostAttention(hosts, agents, changed).all, { reply: 0, finished: 0, issues: [] });

  agents.set("A", { status: "error" });
  const failed = [{ ...currentTeams[0], status: "not-installed" as const }, { ...currentTeams[1], status: "error" as const }];
  assert.deepEqual(summarizeHostAttention(hosts, agents, failed).byHost.get("A"),
    { reply: 0, finished: 0, issues: ["session-error", "team-not-installed"] });
  assert.deepEqual(summarizeHostAttention(hosts, agents, failed).byHost.get("B"),
    { reply: 0, finished: 1, issues: ["team-error"] });
  const offline = [hosts[0], { ...hosts[1], status: "offline" as const }];
  assert.deepEqual(summarizeHostAttention(offline, agents, currentTeams).all,
    { reply: 1, finished: 0, issues: ["session-error", "offline"] });
});

test("the marks display both nonzero counts and omit a zero count", () => {
  const { react } = createReact();
  const { HostAttentionMarks } = loadClient<typeof import("../client/marks")>("client/marks.tsx", [], {
    react, modules: { "@getpaseo/plugin/client/ui": { Icon: "Icon" } },
  });
  const p = {} as never;
  const ids = (el: unknown) => plain(findAll(el, item => item.props.testID).map(item => item.props.testID));
  assert.deepEqual(ids(HostAttentionMarks({ attention: { reply: 1, finished: 1, issues: [] }, p })),
    ["host-reply-count", "host-finished-count"]);
  assert.deepEqual(ids(HostAttentionMarks({ attention: { reply: 2, finished: 0, issues: [] }, p })), ["host-reply-count"]);
});

test("consumers share host attention, release it when unused, and ignore obsolete updates", async () => {
  type Snapshot = { entries: { agent: Record<string, unknown> }[]; pageInfo: { hasMore: boolean; nextCursor?: string } };
  type Observer = { snapshot(snapshot: Snapshot): void; update(message: unknown): void; error(): void };
  const observed = new Map<string, Observer>();
  const requests: string[] = [];
  const signals = new Map<string, AbortSignal>();
  const initialAgent = { id: "shared", status: "running", requiresAttention: true, attentionReason: null,
    pendingPermissions: [{ id: "one" }, { id: "two" }] };
  const initial = { entries: [{ agent: initialAgent }], pageInfo: { hasMore: false } };
  const { react, mount } = createReact({ runEffects: true });
  const { useHostAttentionStates } = loadClient<typeof import("../client/host-attention-feed")>("client/host-attention-feed.tsx", [], {
    react,
    modules: {
      "@getpaseo/plugin/client": { getPaseoClient: (id: string) => ({ agents: { list: async ({ signal }: { signal: AbortSignal }) => {
        requests.push(id);
        signals.set(id, signal);
        return { subscription: { subscribe: (observer: Observer) => {
          observed.set(id, observer);
          observer.snapshot(initial);
        } } };
      } } }) },
    },
    globals: { AbortController, setTimeout, clearTimeout },
  });
  const consumers = mount(({ sidebar, directory }: { sidebar: readonly string[]; directory: readonly string[] }) => ({
    sidebar: useHostAttentionStates(sidebar),
    directory: useHostAttentionStates(directory),
  }), { sidebar: ["A", "B"], directory: ["A"] });
  const flush = () => new Promise<void>(resolve => setImmediate(resolve));
  await flush();
  const observer = observed.get("A")!;
  const counts = () => summarizeHostAttention(hosts, consumers.tree().directory, teamHosts([], [])).byHost.get("A");
  const update = (agent: Record<string, unknown>) => observer.update({ type: "agent_update", payload: { kind: "upsert", agent } });

  assert.deepEqual(requests, ["A", "B"]);
  const aState = consumers.tree().directory.get("A");
  assert.equal(aState.agents.get("shared").reply, true, "an open permission suffices without an attention reason");
  assert.equal(consumers.tree().sidebar.get("A"), aState);
  assert.equal(counts()?.reply, 2);
  consumers.update({ sidebar: ["B"], directory: ["A"] });
  assert.equal(consumers.tree().sidebar.has("A"), false);
  assert.equal(signals.get("A")?.aborted, false);
  assert.equal(signals.get("B")?.aborted, false);
  assert.deepEqual(requests, ["A", "B"]);

  update({ ...initialAgent, pendingPermissions: [{ id: "two" }] });
  assert.equal(counts()?.reply, 1);
  update({ ...initialAgent, pendingPermissions: [], requiresAttention: false });
  assert.equal(counts()?.reply, 0);
  update({ ...initialAgent, status: "idle", pendingPermissions: [], attentionReason: "finished" });
  assert.equal(counts()?.finished, 1);
  update({ ...initialAgent, status: "idle", pendingPermissions: [], attentionReason: "finished", requiresAttention: false });
  assert.equal(counts()?.finished, 0);
  update({ ...initialAgent, pendingPermissions: [], attentionReason: "finished" });
  assert.equal(counts()?.finished, 0, "an active turn cannot retain an earlier finish");
  observer.error();
  assert.deepEqual(counts(), { reply: 0, finished: 0, issues: ["session-error"] });
  observer.snapshot(initial);
  assert.equal(counts()?.reply, 0);
  consumers.update({ sidebar: ["B"], directory: [] });
  assert.equal(signals.get("A")?.aborted, true);
  assert.equal(consumers.tree().directory.has("A"), false);
  assert.equal(signals.get("B")?.aborted, false);
  assert.deepEqual(requests, ["A", "B"]);

  consumers.update({ sidebar: ["B"], directory: ["A"] });
  await flush();
  assert.deepEqual(requests, ["A", "B", "A"]);
  assert.equal(counts()?.reply, 2);
  observer.update({ type: "agent_update", payload: { kind: "remove", agentId: "shared" } });
  assert.equal(counts()?.reply, 2);
  consumers.update({ sidebar: [], directory: [] });
  assert.equal(signals.get("A")?.aborted, true);
  assert.equal(signals.get("B")?.aborted, true);
});

test("directory snapshots are atomic across pages and sequence checks are per entity and stream", async () => {
  type Observer = { snapshot(page: unknown): void; update(message: unknown): void; error(): void };
  const streams: Observer[] = [];
  const released: number[] = [];
  const agent = (id: string) => ({ agent: { id, pendingPermissions: [] } });
  const page = (...ids: string[]) => ({ entries: ids.map(agent), pageInfo: { hasMore: false } });
  let finish!: (value: unknown) => void;
  const pending = new Promise(resolve => { finish = resolve; });
  const { react, mount } = createReact({ runEffects: true });
  const api = { agents: {
    async list(options: { scope: string; page: { cursor?: string }; sync?: object }) {
      assert.equal(options.scope, "active");
      if (options.page.cursor) return pending;
      assert.deepEqual(plain(options.sync), {});
      const index = streams.length;
      return { subscription: {
        subscribe(observer: Observer) { streams.push(observer); },
        async release() { released.push(index); },
      } };
    },
  } };
  const feed = loadClient<typeof import("../client/host-attention-feed")>("client/host-attention-feed.tsx", [], {
    react, modules: { "@getpaseo/plugin/client": { getPaseoClient: () => api } }, globals: { AbortController },
  });
  const mounted = mount((hosts: string[]) => feed.useHostAttentionStates(hosts), ["A"]);
  const flush = () => new Promise<void>(done => setImmediate(done));
  const members = () => [...(mounted.tree().get("A")?.ids ?? [])].sort();
  await flush();
  const first = streams[0];
  const update = (id: string, seq: number, exists: boolean, generation = "one") =>
    first.update({ type: "agent_update", payload: { generation, seq, ...(exists ?
      { kind: "upsert", ...agent(id) } : { kind: "remove", agentId: id }) } });
  first.snapshot({ ...page("a"), pageInfo: { hasMore: true, nextCursor: "next" }, sync: { generation: "one", headSeq: 10 } });
  update("a", 14, false);
  update("b", 12, false);
  update("a", 13, true);
  update("a", 14, true);
  update("c", 9, false);
  assert.equal(mounted.tree().get("A").status, "loading");
  finish(page("b", "c"));
  await flush();
  assert.deepEqual(members(), ["c"]);
  update("a", 15, true);
  assert.deepEqual(members(), ["a", "c"]);
  update("c", 1, false, "two");
  await flush();
  assert.deepEqual(released, [0]);
  streams[1].snapshot(page("b"));
  update("a", 16, true);
  assert.deepEqual(members(), ["b"]);
  mounted.update([]);
  assert.deepEqual(released, [0, 1]);
});

test("a workspace rename and reset survive stream failure and ignore late or foreign titles", async t => {
  type Observer = { snapshot(page: unknown): void; update(message: unknown): void; error(): void };
  const observers = new Map<string, Observer>();
  const { react, mount } = createReact({ runEffects: true });
  const sdk = {
    useHosts: () => hosts,
    useAgents: () => [],
    useWorkspaces: () => [],
    getPaseoClient: (id: string) => ({
      agents: { list: async () => ({ subscription: { subscribe() {}, async release() {} } }) },
      workspaces: { list: async () => ({ subscription: {
        async release() {},
        subscribe(o: Observer) {
          observers.set(id, o);
          o.snapshot({ entries: [{ id: "w", title: id, name: id }], pageInfo: { hasMore: false } });
        },
      } }) },
    }),
  };
  const opts = { react, globals: { AbortController }, modules: { "@getpaseo/plugin/client": sdk } };
  const feed = loadClient("client/host-attention-feed.tsx", [], opts);
  const sidebar = loadClient<typeof import("../client/sidebar-directory")>("client/sidebar-directory.ts", [], {
    ...opts, modules: { ...opts.modules, "./host-attention-feed": feed },
  });
  const mounted = mount(sidebar.useSidebarDirectory, undefined);
  t.after(() => mounted.unmount());
  await new Promise<void>(resolve => setImmediate(resolve));
  const read = (hostId: string) => plain(mounted.tree().workspaceName({ hostId, id: "w" }));
  const update = (seq: number, title: string | null) => observers.get("A")!.update({
    type: "workspace_update", payload: { kind: "upsert", seq, workspace: { id: "w", name: title ?? "main", title } },
  });
  update(2, "new");
  update(1, "old");
  assert.deepEqual(read("A"), { name: "new", title: "new" });
  update(3, null);
  assert.deepEqual(read("A"), { name: "main", title: null });
  observers.get("A")!.error();
  assert.deepEqual(read("A"), { name: "main", title: null });
  assert.deepEqual(read("B"), { name: "B", title: "B" });
});

test("a team leader offers team close wherever its host's Atrium is reachable, else a session archive", () => {
  const { archiveMenuKind } = loadClient("client/nested-sidebar.tsx", ["archiveMenuKind"]);
  const view = { team: { hostId: "A" }, kind: "leader" };
  // Own host, or another host whose verified installation is ready: the team is closed there.
  assert.equal(archiveMenuKind(view, (host: string) => host === "A"), "close");
  // No route to the team's host: only the idle session can be archived from here.
  assert.equal(archiveMenuKind(view, (host: string) => host === "B"), "member");
  assert.equal(archiveMenuKind({ team: { hostId: "A" }, kind: "member" }, () => true), "member");
  assert.equal(archiveMenuKind(undefined, () => true), undefined);
});

test("a stale directory re-reads once instead of hiding a new session and workspace forever", async t => {
  // The directory stream went quiet (a resumed phone, a relay that dropped updates): it never
  // receives the upsert for a session created afterwards, while Paseo's own snapshot lists it.
  const listed = { agents: ["old"], workspaces: ["old-ws"] };
  const calls = { agents: 0, workspaces: 0 };
  const timers: (() => void)[] = [];
  const { react, mount } = createReact({ runEffects: true });
  const page = (kind: "agents" | "workspaces") => {
    calls[kind]++;
    const entries = kind === "agents"
      ? listed.agents.map(id => ({ agent: { id, pendingPermissions: [] } }))
      : listed.workspaces.map(id => ({ id, name: id, title: null }));
    return { subscription: { async release() {}, subscribe(o: { snapshot(page: unknown): void }) {
      o.snapshot({ entries, pageInfo: { hasMore: false } });
    } } };
  };
  // Paseo's own snapshot of host A lists the old rows and the new ones.
  const group = (...ids: string[]) => [{ key: "A", items: ids.map(id => ({ hostId: "A", id })) }];
  const sdk = {
    useHosts: () => [hosts[0]],
    useAgents: () => group("old", "new", "ghost"),
    useWorkspaces: () => group("old-ws", "new-ws"),
    getPaseoClient: () => ({
      agents: { list: async () => page("agents") },
      workspaces: { list: async () => page("workspaces") },
    }),
  };
  const opts = { react, globals: { AbortController, setTimeout: (fn: () => void) => { timers.push(fn); return 0; }, clearTimeout() {} },
    modules: { "@getpaseo/plugin/client": sdk } };
  const feed = loadClient("client/host-attention-feed.tsx", [], opts);
  const sidebar = loadClient<typeof import("../client/sidebar-directory")>("client/sidebar-directory.ts", [], {
    ...opts, modules: { ...opts.modules, "./host-attention-feed": feed },
  });
  const mounted = mount(sidebar.useSidebarDirectory, undefined);
  t.after(() => mounted.unmount());
  const settle = () => new Promise<void>(resolve => setImmediate(resolve));
  await settle();
  const agent = { hostId: "A", id: "new" } as Any;
  const workspace = { hostId: "A", id: "new-ws" } as Any;
  assert.equal(mounted.tree().hasAgent({ hostId: "A", id: "old" } as Any), true);
  // Unknown to the complete directory: hidden at first, with one re-check scheduled per id.
  assert.equal(mounted.tree().hasAgent(agent), false);
  assert.equal(mounted.tree().hasWorkspace(workspace), false);
  mounted.tree().hasAgent(agent);
  assert.equal(timers.length, 2);
  listed.agents.push("new");
  listed.workspaces.push("new-ws");
  for (const run of timers.splice(0)) run();
  await settle();
  await settle();
  assert.deepEqual(calls, { agents: 2, workspaces: 2 });
  assert.equal(mounted.tree().hasAgent(agent), true);
  assert.equal(mounted.tree().hasWorkspace(workspace), true);
  // A real ghost stays hidden and is re-read only once.
  const ghost = { hostId: "A", id: "ghost" } as Any;
  assert.equal(mounted.tree().hasAgent(ghost), false);
  for (const run of timers.splice(0)) run();
  await settle();
  await settle();
  assert.equal(mounted.tree().hasAgent(ghost), false);
  mounted.tree().hasAgent(ghost);
  assert.equal(timers.length, 0);
  assert.equal(calls.agents, 3);
});

test("a failing directory keeps its last list but stops hiding rows it does not know", async t => {
  type Observer = { snapshot(page: unknown): void; update(message: unknown): void; error(): void };
  let observer: Observer | undefined;
  const timers: (() => void)[] = [];
  const { react, mount } = createReact({ runEffects: true });
  const list = async () => ({ subscription: { async release() {}, subscribe(o: Observer) {
    observer = o;
    o.snapshot({ entries: [{ agent: { id: "old", pendingPermissions: [] } }], pageInfo: { hasMore: false } });
  } } });
  const sdk = {
    useHosts: () => [hosts[0]],
    useAgents: () => [{ key: "A", items: [{ hostId: "A", id: "old" }, { hostId: "A", id: "fresh" }] }],
    useWorkspaces: () => [],
    getPaseoClient: () => ({ agents: { list }, workspaces: { list: async () => ({ subscription: { subscribe() {}, async release() {} } }) } }),
  };
  const opts = { react, globals: { AbortController, setTimeout: (fn: () => void) => { timers.push(fn); return 0; }, clearTimeout() {} },
    modules: { "@getpaseo/plugin/client": sdk } };
  const feed = loadClient("client/host-attention-feed.tsx", [], opts);
  const sidebar = loadClient<typeof import("../client/sidebar-directory")>("client/sidebar-directory.ts", [], {
    ...opts, modules: { ...opts.modules, "./host-attention-feed": feed },
  });
  const mounted = mount(sidebar.useSidebarDirectory, undefined);
  t.after(() => mounted.unmount());
  await new Promise<void>(resolve => setImmediate(resolve));
  const fresh = { hostId: "A", id: "fresh" } as Any;
  assert.equal(mounted.tree().hasAgent(fresh), false);
  observer!.error();
  assert.equal(mounted.tree().hasAgent({ hostId: "A", id: "old" } as Any), true);
  assert.equal(mounted.tree().hasAgent(fresh), true);
});

test("a directory answered by another host hides none of this host's rows", async t => {
  // iOS: the request for host A's list came back with host B's sessions. None of them is among
  // the rows Paseo lists for A, so the list says nothing about A and must not hide A's sessions.
  const { react, mount } = createReact({ runEffects: true });
  const list = async () => ({ subscription: { async release() {}, subscribe(o: { snapshot(page: unknown): void }) {
    o.snapshot({ entries: [{ agent: { id: "b-1", pendingPermissions: [] } }, { agent: { id: "b-2", pendingPermissions: [] } }], pageInfo: { hasMore: false } });
  } } });
  const sdk = {
    useHosts: () => [hosts[0]],
    useAgents: () => [{ key: "A", items: [{ hostId: "A", id: "a-1" }, { hostId: "A", id: "a-2" }] }],
    useWorkspaces: () => [],
    getPaseoClient: () => ({ agents: { list }, workspaces: { list: async () => ({ subscription: { subscribe() {}, async release() {} } }) } }),
  };
  const timers: (() => void)[] = [];
  const opts = { react, globals: { AbortController, setTimeout: (fn: () => void) => { timers.push(fn); return 0; }, clearTimeout() {} },
    modules: { "@getpaseo/plugin/client": sdk } };
  const feed = loadClient("client/host-attention-feed.tsx", [], opts);
  const sidebar = loadClient<typeof import("../client/sidebar-directory")>("client/sidebar-directory.ts", [], {
    ...opts, modules: { ...opts.modules, "./host-attention-feed": feed },
  });
  const mounted = mount(sidebar.useSidebarDirectory, undefined);
  t.after(() => mounted.unmount());
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(mounted.tree().hasAgent({ hostId: "A", id: "a-1" } as Any), true);
  assert.equal(mounted.tree().hasAgent({ hostId: "A", id: "a-2" } as Any), true);
  assert.equal(timers.length, 0, "an untrusted list schedules no re-reads either");
});
