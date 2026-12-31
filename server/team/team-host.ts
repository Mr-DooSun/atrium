// The host a team RPC names. Usually the daemon this plugin runs in; otherwise a host without
// Atrium that this daemon has as a connected host (`paseo host add`), driven through that
// connection. The team's records stay on this daemon's disk, under the other host's ID.
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type { ExecResult } from "../core/exec";
import { ownHostId } from "../core/host-id";
import { TeamStoreError } from "./store";

type Paseo = PluginHandlerContext["paseo"];

export interface TeamHost {
  hostId: string;
  paseo: Paseo;
  /** Another host, reached through this daemon's host connection. */
  remote: boolean;
}

/** Only HostLister and hosts.client are used here, so tests can pass a small fake. */
type HostConnector = Pick<Paseo, "hosts">;

/** By the connection they were opened through: Paseo 0.23 closes what a request opened when it has replied
 * (lasting.ts), so another request must not be handed it, nor lose its own when that one fails. */
let remotes = new WeakMap<HostConnector, Map<string, Promise<Paseo>>>();

/** The host must still be a host of this daemon, enabled and online, every time it is used: the
 * user can disable or remove it in Paseo while a connection to it is cached. */
async function checkRegistered(local: HostConnector, hostId: string): Promise<void> {
  let directory: Awaited<ReturnType<Paseo["hosts"]["list"]>>;
  try { directory = await local.hosts.list(); }
  catch { throw new TeamStoreError("host-mismatch"); }
  const entry = (Array.isArray(directory?.hosts) ? directory.hosts : []).find(host => host.serverId === hostId);
  if (!entry || !entry.enabled) throw new TeamStoreError("host-mismatch");
  if (entry.status !== "online") throw new TeamStoreError("host-unavailable");
}

async function connect(local: HostConnector, hostId: string): Promise<Paseo> {
  let api: Paseo;
  try { api = await local.hosts.client(hostId); }
  catch { throw new TeamStoreError("host-unavailable"); }
  // The other daemon names itself when it can. A daemon without connected hosts of its own
  // rejects hosts.list; the connection was opened by that exact server ID, so that is enough.
  const self = await api.hosts.list().then(other => other.self?.serverId, () => undefined);
  if (self !== undefined && self !== hostId) throw new TeamStoreError("host-mismatch");
  return api;
}

/** A connection is kept as long as the one it was opened through (Paseo owns its lifetime) and dropped if opening failed. */
async function remoteApi(local: HostConnector, hostId: string): Promise<Paseo> {
  let opened = remotes.get(local);
  if (!opened) remotes.set(local, opened = new Map());
  try { await checkRegistered(local, hostId); }
  catch (error) { opened.delete(hostId); throw error; }
  let pending = opened.get(hostId);
  if (!pending) {
    const opening = pending = connect(local, hostId);
    opened.set(hostId, opening);
    opening.catch(() => { if (opened.get(hostId) === opening) opened.delete(hostId); });
  }
  return pending;
}

/** Resolve the serving daemon, or a host it is connected to. Never a caller-provided path. */
export async function resolveTeamHost(context: Pick<PluginHandlerContext, "paseo">, expectedHostId?: string): Promise<TeamHost> {
  const own = await ownHostId(context?.paseo);
  if (!own) throw new TeamStoreError("host-unavailable");
  if (expectedHostId === undefined || expectedHostId === own) return { hostId: own, paseo: context.paseo, remote: false };
  return { hostId: expectedHostId, paseo: await remoteApi(context.paseo, expectedHostId), remote: true };
}

/** The same handler context with the team host's API in place of this daemon's. */
export function hostContext<T extends Pick<PluginHandlerContext, "paseo">>(context: T, host: TeamHost): T {
  return host.remote ? { ...context, paseo: host.paseo } : context;
}

const unreachable = (): ExecResult => ({ code: null, stdout: "", stderr: "", timedOut: false, spawnError: "remote-host", truncated: false });
function unreadable(): never {
  // Not ENOENT: nothing about another host's files may read as "removed".
  throw Object.assign(new Error("remote-host"), { code: "EREMOTE" });
}

/** Cleanup dependencies for another host: its ID is the verified connection's, and its files and
 * Git are unreadable from here, so every check that needs them fails closed (unknown, kept). */
export function remoteCleanupOverrides(hostId: string) {
  return {
    getOwnHostId: async () => hostId,
    runCommand: async () => unreachable(),
    realPath: async () => unreadable(),
    statPath: async () => unreadable(),
  };
}

/** For tests: forget opened connections. */
export function clearTeamHosts(): void {
  remotes = new WeakMap();
}
