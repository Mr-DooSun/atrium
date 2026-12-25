// Sessions and workspaces the plugin SDK does not list. Since 0.22 Paseo sends a workspace with no
// project, and every session in it, only to clients that advertise `projectless_workspaces`. The
// app and the CLI do; the client Paseo gives a plugin server does not, and a plugin cannot turn it
// on. Without this, those chats look missing to the checks before an archive or a delete.
//
// The CLI list only adds rows the SDK left out; an SDK row always wins. A CLI row lacks what the
// checks need (a live turn, pending permissions), so each one about to be changed is read in full,
// and anything not read, unreadable or not clearly settled counts as busy.
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import { deleteIdSchema } from "../shared/delete-rpc.ts";
import { failure, run } from "./core/exec.ts";
import { paseoHomeArgs, resolvePaseoCommand } from "./core/paseo-bin.ts";

type Paseo = PluginHandlerContext["paseo"];
export type SdkAgent = Awaited<ReturnType<Paseo["agents"]["list"]>>["entries"][number]["agent"];

const SETTLED = new Set(["idle", "closed", "error"]);

/** Runs the CLI against this plugin's own daemon only. Throws on any failure or unexpected output. */
export async function paseoCli<T>(schema: z.ZodType<T>, ...args: string[]): Promise<T> {
  const home = paseoHomeArgs();
  // Without a home the CLI would pick a default daemon, which may be another one.
  if (!home.length) throw new Error("The plugin daemon home is unknown.");
  const result = await run(await resolvePaseoCommand(), [...home, ...args, "--json"], { timeoutMs: 30_000, maxOutputBytes: 16 * 1024 * 1024 });
  if (failure(result) !== null) throw new Error("A Paseo CLI command failed.");
  try { return schema.parse(JSON.parse(result.stdout)); }
  catch { throw new Error("Paseo returned an unexpected CLI response."); }
}

// Older CLIs print fewer fields; what is missing is read from the session itself.
const cliSessionsSchema = z.array(z.object({
  id: deleteIdSchema,
  status: z.string(),
  labels: z.record(z.string(), z.string()).optional(),
  workspaceId: z.string().nullish(),
  archivedAt: z.string().nullish(),
  lastUserMessageAt: z.string().nullish(),
}));
type CliSession = z.infer<typeof cliSessionsSchema>[number];

/** A live turn to every busy check, on a session whose real state has not been read. */
const UNVERIFIED = { turnId: "unverified", startedAt: null };
const unverified = (row: CliSession) => ({
  ...row, labels: row.labels ?? {}, pendingPermissions: [], activeTurn: UNVERIFIED,
}) as unknown as SdkAgent;

/**
 * The full session, for one the SDK does not list. The timeline read carries the same snapshot as
 * the list and is not held back for a session with no project. Null when it cannot be read.
 */
export async function readSession(paseo: Paseo, id: string): Promise<SdkAgent | null> {
  const page = await paseo.agents.ref(id).timeline.refetch({ direction: "tail", limit: 1, projection: "projected" }).catch(() => null);
  const agent = page?.agent;
  if (!agent || agent.id !== id) return null;
  // An archived session that is not loaded carries no count; a live one always does. An idle session
  // still sends a background summary, with zero in it; as in Paseo, only running work counts.
  const work = agent.backgroundWork;
  const background = !!work && (work.runningCount ?? work.count) !== 0;
  const waiting = agent.archivedAt ? !!agent.waitingOn : agent.waitingOn !== 0 || background;
  return SETTLED.has(agent.status) && !agent.activeTurn && waiting
    ? { ...agent, activeTurn: { turnId: "waiting", startedAt: null } }
    : agent;
}

/** The CLI's last list, by daemon home: starting the CLI and reading every session takes seconds. */
const lastSessions = new Map<string, readonly CliSession[]>();

/** Every session the CLI lists, read now and remembered for `rememberedCliSessions`. */
export async function readCliSessions(): Promise<readonly CliSession[]> {
  const home = paseoHomeArgs().join("\u0000");
  const rows = await paseoCli(cliSessionsSchema, "ls", "--all", "--global");
  lastSessions.set(home, rows);
  return rows;
}

/** The last list read, or null. Good enough to describe an archive, never to run one. */
export function rememberedCliSessions(): readonly CliSession[] | null {
  return lastSessions.get(paseoHomeArgs().join("\u0000")) ?? null;
}

/**
 * The SDK's sessions plus those only the CLI lists. The added ones carry their place (labels,
 * workspace, archived or not) but stay unverified, and so busy, until `verifySessions` reads them.
 * Throws when the CLI list is unavailable: the caller decides whether it can go on without.
 * `sessions` is a CLI list the caller already has.
 */
export async function withCliSessions(paseo: Paseo, listed: readonly SdkAgent[], sessions?: readonly CliSession[]): Promise<SdkAgent[]> {
  const known = new Set(listed.map((agent) => agent.id));
  const rows = (sessions ?? await readCliSessions()).filter((row) => !known.has(row.id));
  if (new Set(rows.map((row) => row.id)).size !== rows.length) throw new Error("Paseo repeated a session.");
  const added = await Promise.all(rows.map(async (row) => {
    if (row.labels && row.workspaceId) return unverified(row);
    // An older CLI leaves its place out. Unknown, it could belong to any family.
    const agent = await readSession(paseo, row.id);
    if (!agent) throw new Error("A session could not be read.");
    return agent;
  }));
  return [...listed, ...added];
}

/**
 * Reads the unverified sessions among `ids` in full. Work out the family again from the result:
 * a member that joined since is still unverified, so it blocks like a running one.
 */
export async function verifySessions(paseo: Paseo, agents: readonly SdkAgent[], ids: Iterable<string>): Promise<SdkAgent[]> {
  const wanted = new Set(ids);
  return Promise.all(agents.map(async (agent) =>
    agent.activeTurn === UNVERIFIED && wanted.has(agent.id) ? await readSession(paseo, agent.id) ?? agent : agent));
}

const cliWorkspacesSchema = z.array(z.object({
  workspaceId: deleteIdSchema, isolation: z.string().optional(), status: z.string().optional(), cwd: z.string().min(1),
}));

/** Active workspaces with no project, from the CLI: the ones the SDK's `listed` IDs leave out. */
export async function projectlessWorkspaces(listed: ReadonlySet<string>) {
  return (await paseoCli(cliWorkspacesSchema, "workspace", "ls", "--background"))
    .filter((workspace) => !listed.has(workspace.workspaceId) && workspace.isolation === "managed");
}

const archivedSchema = z.object({ workspaceId: deleteIdSchema, status: z.literal("archived") });

/** Never forced: Paseo refuses while the folder it would remove still holds files. */
export async function archiveProjectlessWorkspace(id: string): Promise<boolean> {
  return paseoCli(archivedSchema, "workspace", "archive", id).then((result) => result.workspaceId === id, () => false);
}
