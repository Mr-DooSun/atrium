import "./helpers/isolated-home.ts";
import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { clearOwnHostId } from "../server/core/host-id";
import { registerTeam } from "../server/team/index";
import { executeTeamArchive, previewTeamArchive, type TeamArchivePlan } from "../shared/team/archive-rpc";

const hostId = "test-host";
type Row = { id: string; status: string; workspaceId: string; labels: Record<string, string>; archivedAt: string | null };
const row = (id: string, parent?: string): Row => ({ id, status: "idle", workspaceId: "ws", archivedAt: null,
  labels: parent ? { "paseo.parent-agent-id": parent } : {} });
const full = (value: Row) => ({ ...value, metadata: {}, pendingPermissions: [], activeTurn: null, waitingOn: 0 });

test("a preview uses the CLI's last session list; the archive itself always reads a new one", async t => {
  const home = await mkdtemp(join(tmpdir(), "atrium-archive-preview-"));
  const previous = { home: process.env.PASEO_HOME, bin: process.env.PASEO_BIN };
  const bin = join(home, "paseo"), rows = join(home, "rows.json"), log = join(home, "log");
  await writeFile(bin, `#!/bin/sh\necho call >> "${log}"\ncat "${rows}"\n`);
  await chmod(bin, 0o755);
  await writeFile(log, "");
  process.env.PASEO_HOME = home; process.env.PASEO_BIN = bin; clearOwnHostId();
  t.after(async () => {
    for (const [name, value] of [["PASEO_HOME", previous.home], ["PASEO_BIN", previous.bin]] as const) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
    clearOwnHostId(); await rm(home, { recursive: true, force: true });
  });
  const handlers = new Map<string, (input: never, context: never) => Promise<unknown>>();
  registerTeam({ handle(contract: { name: string }, handler: never) { handlers.set(contract.name, handler); }, addHook() { return () => {}; } } as never);
  const page = <T>(entries: T[]) => ({ entries, pageInfo: { hasMore: false, nextCursor: null } });
  // Sessions the CLI alone lists can still be read one by one, while they exist.
  const readable = new Map<string, Row>();
  const context = { paseo: { hosts: { list: async () => ({ self: { serverId: hostId } }) },
    agents: { list: async () => page([{ agent: full(row("listed")) }]), ref: (id: string) => ({
      refresh: async () => null,
      timeline: { refetch: async () => ({ agent: readable.has(id) ? full(readable.get(id)!) : null }) },
    }) },
    workspaces: { list: async () => page([{ id: "ws", projectId: "p", status: "done", labels: [] }]) } } };
  const cli = async (...sessions: Row[]) => {
    await writeFile(rows, JSON.stringify(sessions));
    readable.clear();
    for (const session of sessions) readable.set(session.id, session);
  };
  const reads = async () => (await readFile(log, "utf8")).split("\n").filter(Boolean).length;
  const preview = async (id: string) => {
    const result = previewTeamArchive.output.parse(await handlers.get(previewTeamArchive.name)!({ hostId, kind: "agent", id } as never, context as never));
    assert.ok(result.status === "ready");
    return result.plan;
  };
  const execute = async (id: string, plan: TeamArchivePlan) =>
    executeTeamArchive.output.parse(await handlers.get(executeTeamArchive.name)!({ hostId, kind: "agent", id, plan } as never, context as never));

  await cli(row("listed"));
  assert.deepEqual((await preview("listed")).agentIds, ["listed"]);
  assert.equal(await reads(), 1, "nothing remembered yet");
  const plan = await preview("listed");
  assert.equal(plan.blockedReason, null);
  assert.equal(await reads(), 1, "the second preview runs no CLI");
  assert.equal((await execute("listed", plan)).status, "ordinary");
  assert.equal(await reads(), 2);

  // A sub-session with no project that the remembered list misses is caught before archiving.
  await cli(row("listed"), row("child", "listed"));
  const stale = await preview("listed");
  assert.deepEqual(stale.agentIds, ["listed"]);
  assert.deepEqual(await execute("listed", stale), { status: "error", code: "request-conflict" });
  assert.deepEqual((await preview("listed")).agentIds, ["child", "listed"], "and the next preview knows it");

  // A remembered session that is gone must not leave the target blocked as busy.
  await cli(row("listed"));
  const before = await reads();
  assert.deepEqual(await preview("listed"), { ...plan, agentIds: ["listed"] });
  assert.equal(await reads(), before + 1);

  // A target only the CLI lists is always read from a new list.
  await cli(row("listed"), row("chat"), row("tab", "chat"));
  assert.deepEqual((await preview("chat")).agentIds, ["chat", "tab"]);
  assert.equal(await reads(), before + 2);
  await preview("chat");
  assert.equal(await reads(), before + 3);
});
