import { isolatedHome } from "./helpers/isolated-home.ts";
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerTeam } from "../server/team/index";
import { clearOwnHostId } from "../server/core/host-id";
import { previewTeamArchive, executeTeamArchive } from "../shared/team/archive-rpc";

// Paseo leaves sessions with no project out of the plugin SDK's list; only the CLI names them.
type Row = { id: string; hidden?: boolean; status?: string; workspaceId?: string; archivedAt?: string | null; labels?: Record<string, string>; activeTurn?: unknown };
const hostId = "host-1";
const dir = mkdtempSync(join(tmpdir(), "atrium-archive-projectless-"));
process.once("exit", () => rmSync(dir, { recursive: true, force: true }));
const listFile = join(dir, "ls.json"), bin = join(dir, "paseo-fake");
writeFileSync(bin, `#!${process.execPath}\nif (process.argv[4] !== "ls") process.exit(2);\nprocess.stdout.write(require("node:fs").readFileSync(${JSON.stringify(listFile)}, "utf8"));\n`);
chmodSync(bin, 0o755);
process.env.PASEO_BIN = bin;

let rows: Row[] = [];
const full = (row: Row) => ({ status: "idle", workspaceId: "w", archivedAt: null, labels: {}, activeTurn: null, pendingPermissions: [], waitingOn: 0, lastUserMessageAt: null, ...row });
function seed(next: Row[], list?: string) {
  rows = next;
  writeFileSync(listFile, list ?? JSON.stringify(next.map(full).map(({ id, status, workspaceId, archivedAt, labels }) => ({ id, status, workspaceId, archivedAt, labels }))));
}
const page = <T>(entries: T[]) => ({ entries, pageInfo: { hasMore: false, nextCursor: null } });
const context = { paseo: {
  hosts: { list: async () => ({ self: { serverId: hostId } }) },
  agents: {
    list: async () => page(rows.filter((row) => !row.hidden).map((row) => ({ agent: full(row) }))),
    ref: (id: string) => ({ timeline: { refetch: async () => ({ agent: rows.filter((row) => row.id === id).map(full)[0] ?? null }) } }),
  },
  workspaces: { list: async () => page([]) },
} };
const handlers = new Map<string, (input: never, context: never) => Promise<unknown>>();
registerTeam({ handle(contract: { name: string }, handler: never) { handlers.set(contract.name, handler); }, addHook() { return () => {}; } } as never);
const target = (id: string, host = hostId) => ({ hostId: host, kind: "agent" as const, id });
const call = (name: string, input: unknown) => handlers.get(name)!(input as never, context as never);
const preview = async (id: string) => {
  const result = previewTeamArchive.output.parse(await call(previewTeamArchive.name, target(id)));
  assert.ok(result.status === "ready");
  return result.plan;
};
const kid = (parent: string, extra: Partial<Row> = {}): Row => ({ id: "kid", workspaceId: "w2", labels: { "paseo.parent-agent-id": parent }, ...extra });

beforeEach(() => { process.env.PASEO_HOME = isolatedHome; clearOwnHostId(); });

test("a chat with no project can be archived, alone, beside others in its workspace", async () => {
  seed([{ id: "a", hidden: true }, { id: "b", hidden: true }]);
  const plan = await preview("a");
  assert.deepEqual([plan.kind, plan.blockedReason, plan.agentIds], ["ordinary", null, ["a"]]);
  assert.equal(executeTeamArchive.output.parse(await call(executeTeamArchive.name, { ...target("a"), plan })).status, "ordinary");
});

test("the plan names sub-sessions in either direction between a project and none", async () => {
  seed([{ id: "p", hidden: true }, kid("p")]);
  assert.deepEqual((await preview("p")).agentIds, ["kid", "p"]);
  seed([{ id: "p" }, kid("p", { hidden: true })]);
  assert.deepEqual((await preview("p")).agentIds, ["kid", "p"]);
});

test("busy, team-owned, foreign and archived chats stay blocked", async () => {
  for (const extra of [{ status: "running" }, { activeTurn: { turnId: "t" } }]) {
    seed([{ id: "a", hidden: true, ...extra }]);
    assert.equal((await preview("a")).blockedReason, "busy");
    seed([{ id: "p" }, kid("p", { hidden: true, ...extra })]);
    assert.equal((await preview("p")).blockedReason, "busy");
  }
  seed([{ id: "a", hidden: true, labels: { "atrium.team-id": "t" } }]);
  assert.equal((await preview("a")).blockedReason, "foreign-descendants");
  seed([{ id: "p", hidden: true }, kid("p", { hidden: true, labels: { "paseo.parent-agent-id": "p", "paseo.parent-server-id": "host-2" } })]);
  assert.equal((await preview("p")).blockedReason, "foreign-descendants");
  const other = await call(previewTeamArchive.name, target("p", "host-2")) as { status: string };
  assert.equal(other.status, "error");
});

test("without the CLI list a project session still archives and an unknown one is refused", async () => {
  seed([{ id: "a", hidden: true }, { id: "p" }], "not json");
  assert.deepEqual((await preview("p")).agentIds, ["p"]);
  assert.equal((await preview("p")).blockedReason, null);
  assert.equal((await preview("a")).blockedReason, "unavailable");
});
