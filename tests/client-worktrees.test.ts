import assert from "node:assert/strict";
import { test } from "node:test";
import { QueryClient, QueryObserver, type QueryObserverOptions } from "@tanstack/react-query";
import { MAX_WORKTREE_CWDS, projectWorktrees, worktreeKey, type WorktreeInfo } from "../shared/project-rpc.ts";
import { createReact, loadClient } from "./helpers/client-sandbox.ts";

type Worktrees = ReadonlyMap<string, Extract<WorktreeInfo, { kind: "git" }>>;

test("the worktree lookup stops and hides cached results while disabled, and returns on re-enable", async () => {
  const cwd = "/fixture/review";
  const hostId = "fixture-host";
  const info = { kind: "git", worktreePath: cwd, mainWorktreePath: "/fixture/main", isMain: false,
    branch: "review", defaultBranch: "main", head: "abc1234", detached: false } as const;
  const client = new QueryClient();
  const observer = new QueryObserver<Worktrees>(client, { queryKey: ["initial"], enabled: false });
  const queries: string[][] = [];
  const { react, mount } = createReact();
  const { useWorktrees } = loadClient("client/worktrees.ts", [], {
    react,
    modules: {
      "@getpaseo/plugin/client": {
        useAgents: () => [],
        useWorkspaces: ({ where }: { where: (workspace: { hostId: string }) => boolean }) =>
          where({ hostId }) ? [{ key: cwd }] : [],
        useRpc: () => async ({ cwds }: { cwds: string[] }) => {
          queries.push(cwds);
          return { hostId, worktrees: { [cwd]: info } };
        },
      },
      "@tanstack/react-query": {
        useQueryClient: () => client,
        useQuery: (options: QueryObserverOptions<Worktrees>) => {
          observer.setOptions(options);
          return observer.getCurrentResult();
        },
      },
      "../shared/project-rpc": { MAX_WORKTREE_CWDS, projectWorktrees, worktreeKey },
      "./own-host": { useOwnHost: () => hostId, OWN_HOST_REFRESH_MS: 20_000 },
      "./remote-worktrees": { remoteWorktreeEntries: () => [] },
    },
  });
  const stop = observer.subscribe(() => {});
  try {
    const hook = mount(useWorktrees, { enabled: false });
    assert.equal(hook.tree().size, 0);
    assert.equal(observer.getCurrentResult().fetchStatus, "idle");
    assert.deepEqual(queries, []);

    hook.update({ enabled: true });
    await observer.refetch({ cancelRefetch: false });
    assert.deepEqual(hook.update({ enabled: true }).get(worktreeKey(hostId, cwd)), info);
    assert.deepEqual(queries.map((paths) => [...paths]), [[cwd]]);

    assert.equal(hook.update({ enabled: false }).size, 0);
    assert.equal(observer.getCurrentResult().fetchStatus, "idle");
    await client.invalidateQueries({ queryKey: ["atrium", "worktrees"] });
    assert.equal(queries.length, 1);

    hook.update({ enabled: true });
    await observer.refetch({ cancelRefetch: false });
    assert.deepEqual(hook.update({ enabled: true }).get(worktreeKey(hostId, cwd)), info);
    assert.equal(queries.length, 2);
  } finally {
    stop();
    client.clear();
  }
});

test("other hosts' worktrees come from Paseo's workspace facts, without guessing a default branch", async () => {
  const { remoteWorktreeEntries } = await import("../client/remote-worktrees.ts");
  const workspaces = [
    { hostId: "mbp", id: "w1", kind: "worktree" as const, directory: "/r/wt/feature", projectRootPath: "/r/app", branch: "feature" },
    { hostId: "mbp", id: "w2", kind: "local_checkout" as const, directory: "/r/app", projectRootPath: "/r/app", branch: "main" },
    { hostId: "mbp", id: "w3", kind: "directory" as const, directory: "/tmp/x", projectRootPath: "/tmp/x", branch: null },
    { hostId: "mbp", id: "w4", kind: "worktree" as const, directory: "/r/app", projectRootPath: "/r/app", branch: "odd" },
    { hostId: "mbp", id: "w5", kind: "worktree" as const, directory: "/r/wt/none", projectRootPath: null, branch: "x" },
  ];
  const agents = [
    { hostId: "mbp", cwd: "/r/wt/feature", workspaceId: "w1" },
    { hostId: "mbp", cwd: "/r/wt/feature/sub", workspaceId: "w1" },
    { hostId: "studio", cwd: "/r/wt/feature", workspaceId: "w1" },
  ];
  const map = new Map(remoteWorktreeEntries(workspaces, agents));
  assert.deepEqual([...map.keys()].sort(), [worktreeKey("mbp", "/r/app"), worktreeKey("mbp", "/r/wt/feature")].sort());
  assert.deepEqual(map.get(worktreeKey("mbp", "/r/wt/feature")), { kind: "git", worktreePath: "/r/wt/feature",
    mainWorktreePath: "/r/app", isMain: false, branch: "feature", defaultBranch: null, head: null, detached: false });
  assert.equal(map.get(worktreeKey("mbp", "/r/app"))?.isMain, true);
  assert.equal(map.has(worktreeKey("studio", "/r/wt/feature")), false);
});
