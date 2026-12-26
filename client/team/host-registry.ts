import type { PluginClientContext, PluginSubscriptionHandle } from "@getpaseo/plugin/client";
import type { z } from "zod";
import { projectWorktrees } from "../../shared/project-rpc";
import { sidebarSubagents } from "../../shared/subagents/rpc";
import type { TeamRecord } from "../../shared/team/model";
import { inspectTeamWorktrees, cleanTeamWorktree, deleteTeamRecord, auditArchive, repairArchive } from "../../shared/team/operations-rpc";
import { listTeamTempFolders, cleanTeamTempFolder } from "../../shared/team/temp-rpc";
import { readTeamDiskUsage } from "../../shared/team/disk-rpc";
import { previewTeamArchive, executeTeamArchive } from "../../shared/team/archive-rpc";
import { deleteAgent, deleteProject } from "../../shared/delete-rpc";
import { getProjectOrder, projectOrderChanges, setNodeOrder, setProjectName, setProjectOrder } from "../../shared/project-order";
import { setProjectGroups } from "../../shared/project-groups";
import { hideProject, unhideProject } from "../../shared/project-rpc";
import { keepSame } from "../keep-same";
import type { SubagentEvent } from "../subagent-rows-logic";
import { newTeamRequest } from "./open-bus";
import { openTeamFeed } from "./team-feed";

type Call<C extends { input: z.ZodType; output: z.ZodType }> =
  (params: z.input<C["input"]>) => Promise<z.output<C["output"]>>;

export interface TeamHost {
  hostId: string;
  label: string;
  status: "ready" | "loading" | "error" | "offline" | "unavailable" | "not-installed";
  records: readonly TeamRecord[];
  /** Set when this host has no Atrium of its own and the Atrium on the named host runs its teams
   * (its records stay on that host, its sessions are driven through that host's daemon). */
  managedBy?: string;
}

export interface TeamRoute {
  open(params: Record<string, string>): void;
  inspect: Call<typeof inspectTeamWorktrees>;
  clean: Call<typeof cleanTeamWorktree>;
  remove: Call<typeof deleteTeamRecord>;
  /** Ended teams' temporary folders. Absent on a route an earlier Atrium installation built. */
  temp?: { list: Call<typeof listTeamTempFolders>; clean: Call<typeof cleanTeamTempFolder> };
  /** Build output of the current teams. Absent on a route an earlier Atrium installation built. */
  disk?: { read: Call<typeof readTeamDiskUsage> };
  /** Archive and delete run on the Atrium that owns the host, the same checks as its own sidebar. */
  archivePreview: Call<typeof previewTeamArchive>;
  archiveExecute: Call<typeof executeTeamArchive>;
  deleteAgent: Call<typeof deleteAgent>;
  deleteProject: Call<typeof deleteProject>;
  /** Archive state audit and its repair, run by the host's own Atrium. */
  audit: Call<typeof auditArchive>;
  repair: Call<typeof repairArchive>;
  /** Sidebar settings kept by that host's daemon (see project-order-hosts). */
  settings: {
    get: Call<typeof getProjectOrder>;
    setOrder: Call<typeof setProjectOrder>;
    setNodes: Call<typeof setNodeOrder>;
    setProjectGroups: Call<typeof setProjectGroups>;
    setName: Call<typeof setProjectName>;
    hide: Call<typeof hideProject>;
    unhide: Call<typeof unhideProject>;
    observe(changed: () => void, lost: () => void): PluginSubscriptionHandle;
  };
  refresh(): void;
  observeSubagents(receive: (event: SubagentEvent) => void, lost: () => void): PluginSubscriptionHandle;
}

// One installation owns one transport. Never export an SDK client, query cache or generic RPC
// dispatcher. Routes close over the verified installation and can only operate on their own host.
interface Source {
  client: PluginClientContext;
  route: TeamRoute;
  /** The installation host whose Atrium runs this host's teams; unset for a host's own Atrium. */
  managedBy?: string;
  setOnline(online: boolean): void;
  dispose(): void;
  state: Pick<TeamHost, "status" | "records">;
}
const retryMs = 10_000;
/** How long an online host may go without any Atrium identifying itself before it counts as not installed. */
export const notInstalledAfterMs = 20_000;
/** How often a host without Atrium asks again whether another host's Atrium can run its teams
 * (the user may register the host on that daemon later). */
export const managedRetryMs = 60_000;

export function createHostRegistry(now: () => number = Date.now) {
  const sources = new Map<string, Source>();
  // When each online host came online, to tell "still identifying" from "no Atrium there".
  const onlineSince = new Map<string, number>();
  const waits = new Map<string, ReturnType<typeof setTimeout>>();
  const listeners = new Set<() => void>();
  let onlineIds: ReadonlySet<string> = new Set();
  let revision = 0;
  // An installation can still be waiting for its first successful identity RPC
  // when its replacement is already live. Installation order wins, not reply order.
  let serial = 0;
  const newest = new Map<string, number>();
  /** Redraw once the grace period ends, so a host without Atrium settles as not installed (and
   * another host's Atrium may take its teams). A function of its own: the phone runs loop
   * `const`s as one variable, so a timer set in a loop must not close over the loop's binding. */
  function settleLater(id: string) {
    clearTimeout(waits.get(id));
    const wait = setTimeout(() => { waits.delete(id); if (!sources.has(id)) { reconcile(); notify(); } }, notInstalledAfterMs);
    (wait as { unref?: () => void }).unref?.();
    waits.set(id, wait);
  }
  function notify() {
    revision++;
    for (const listener of listeners) listener();
  }
  const settled = (id: string) => {
    const since = onlineSince.get(id);
    return since !== undefined && now() - since >= notInstalledAfterMs;
  };
  /** Hosts whose own Atrium is installed here and online, in a stable order: they can run the
   * teams of a host that has no Atrium, through their daemon's connection to it. */
  const managers = () => [...sources.entries()]
    .filter(([, source]) => !source.managedBy && source.state.status !== "offline")
    .map(([id]) => id).sort();
  const managing = (source: Source) => {
    const manager = source.managedBy === undefined ? undefined : sources.get(source.managedBy);
    return !!manager && manager.client === source.client && !manager.managedBy && manager.state.status !== "offline";
  };
  /** Drop managed sources whose managing installation went away, and give every settled online
   * host without any source to the first managing installation. A host's own Atrium always
   * replaces a managed source (see attach); a managed source never replaces anything. */
  function reconcile() {
    for (const source of [...sources.values()]) if (source.managedBy !== undefined && !managing(source)) source.dispose();
    const candidates = managers();
    if (!candidates.length) return;
    for (const id of onlineIds) if (!sources.has(id) && settled(id)) manage(id, candidates[0]);
  }
  function manage(hostId: string, managerId: string) {
    const manager = sources.get(managerId);
    if (!manager || sources.has(hostId)) return;
    attach(manager.client, hostId, managerId);
    sources.get(hostId)?.setOnline(onlineIds.has(hostId));
  }

  function attach(client: PluginClientContext, hostId: string, managedBy?: string) {
    let generation = 0;
    let stream: ReturnType<typeof openTeamFeed> | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let online = false;
    // A managed host counts as not installed until the managing Atrium has answered for it once.
    let answered = false;
    const current = () => sources.get(hostId) === source;
    function reset() {
      generation++;
      clearTimeout(retry);
      void stream?.release();
      stream = undefined;
    }
    /** After host-mismatch: another installation may have this host registered on its daemon. */
    function rotate() {
      if (!current() || managedBy === undefined) return;
      const candidates = managers();
      const next = candidates.find(id => id > managedBy) ?? candidates[0];
      if (next === undefined || next === managedBy) return connect();
      source.dispose();
      manage(hostId, next);
    }
    function connect() {
      if (!current() || !online) return;
      reset();
      const attempt = generation;
      const active = () => current() && generation === attempt;
      function wait(status: "not-installed" | "unavailable", ms: number) {
        if (!active()) return;
        reset();
        source.route = makeRoute();
        source.state = { status, records: [] };
        retry = setTimeout(status === "not-installed" ? rotate : connect, ms);
        (retry as { unref?: () => void }).unref?.();
        notify();
      }
      function fail() {
        if (!active()) return;
        if (managedBy !== undefined && !answered) return wait("not-installed", managedRetryMs);
        reset();
        source.route = makeRoute();
        source.state = { status: "error", records: [] };
        retry = setTimeout(connect, retryMs);
        notify();
      }
      const previous = source.state.status;
      source.state = { status: managedBy !== undefined && !answered
        ? previous === "unavailable" ? "unavailable" : "not-installed" : "loading", records: [] };
      notify();
      // The feed starts with a complete, serialized snapshot. One stream replaces a
      // racing list + subscribe pair. Reconnect and refresh invalidate old callbacks first.
      retry = setTimeout(fail, 30_000);
      try {
        const handle = openTeamFeed(client, hostId, result => {
          if (!active()) return;
          if (managedBy !== undefined && result.status === "error") {
            // Not a host of the managing daemon: still no Atrium for it. Registered but offline there.
            if (result.code === "host-mismatch") { answered = false; return wait("not-installed", managedRetryMs); }
            if (result.code === "host-unavailable") return wait("unavailable", retryMs);
          }
          if (result.status !== "ready" || result.collection.hostId !== hostId ||
              result.collection.teams.some(team => team.hostId !== hostId)) return fail();
          clearTimeout(retry);
          answered = true;
          const kept = keepSame<Source["state"]>(source.state, { status: "ready", records: result.collection.teams });
          if (kept === source.state) return;
          source.state = kept;
          notify();
        }, fail);
        if (active()) stream = handle;
        else void handle.release();
      } catch { fail(); }
    }
    // A confirmation or creation dialog holding an old route must not unlock after reconnect.
    function makeRoute(): TeamRoute {
      const valid = () => current() && online && source.route === route;
      function check(target: string) {
        if (target !== hostId || !valid() || source.state.status !== "ready") {
          throw new Error("Team host unavailable or mismatched");
        }
      }
      // Another host's Atrium runs only this host's teams. Agents, projects, sidebar settings,
      // subagents and archive repair would act on the managing host itself, so they are refused.
      function own(target: string) {
        if (managedBy !== undefined) throw new Error("Team host unavailable or mismatched");
        check(target);
      }
      const route: TeamRoute = {
        open(params) {
          check(params.hostId);
          // The caller may be another host's older Atrium, which sends no request of its own.
          client.openScreen({ screenId: "team-create",
            params: params.teamId || params.request ? params : { ...params, request: newTeamRequest() } });
        },
        async inspect(input) { check(input.hostId); return client.rpc(inspectTeamWorktrees, input); },
        async clean(input) { check(input.hostId); return client.rpc(cleanTeamWorktree, input); },
        async remove(input) { check(input.hostId); return client.rpc(deleteTeamRecord, input); },
        temp: {
          async list(input) { check(input.hostId); return client.rpc(listTeamTempFolders, input); },
          async clean(input) { check(input.hostId); return client.rpc(cleanTeamTempFolder, input); },
        },
        disk: { async read(input) { check(input.hostId); return client.rpc(readTeamDiskUsage, input); } },
        async archivePreview(input) { check(input.hostId); return client.rpc(previewTeamArchive, input); },
        async archiveExecute(input) { check(input.hostId); return client.rpc(executeTeamArchive, input); },
        async deleteAgent(input) { own(input.hostId); return client.rpc(deleteAgent, input); },
        async deleteProject(input) { own(input.hostId); return client.rpc(deleteProject, input); },
        async audit(input) { check(input.hostId); return client.rpc(auditArchive, input); },
        async repair(input) { own(input.hostId); return client.rpc(repairArchive, input); },
        settings: {
          async get(input) { own(hostId); return client.rpc(getProjectOrder, input); },
          async setOrder(input) { own(hostId); return client.rpc(setProjectOrder, input); },
          async setNodes(input) { own(hostId); return client.rpc(setNodeOrder, input); },
          async setProjectGroups(input) { own(hostId); return client.rpc(setProjectGroups, input); },
          async setName(input) { own(hostId); return client.rpc(setProjectName, input); },
          async hide(input) { own(hostId); return client.rpc(hideProject, input); },
          async unhide(input) { own(hostId); return client.rpc(unhideProject, input); },
          observe(changed, lost) {
            own(hostId);
            return client.subscribe(projectOrderChanges, {}, () => { if (valid()) changed(); }, { onClosed: lost });
          },
        },
        refresh() { if (valid()) connect(); },
        observeSubagents(receive, lost) {
          own(hostId);
          return client.subscribe(sidebarSubagents, {}, event => {
            if (valid()) receive(event);
          }, { onClosed: lost });
        },
      };
      return route;
    }
    const source: Source = {
      client,
      ...(managedBy !== undefined ? { managedBy } : {}),
      state: { status: managedBy !== undefined ? "not-installed" : "offline", records: [] },
      route: makeRoute(),
      setOnline(next) {
        if (online === next) return;
        online = next;
        if (online) connect();
        else {
          reset();
          source.route = makeRoute();
          source.state = { status: "offline", records: [] };
          notify();
        }
      },
      dispose() {
        reset();
        if (current()) {
          sources.delete(hostId);
          notify();
        }
      },
    };
    sources.get(hostId)?.dispose();
    sources.set(hostId, source);
    notify();
    // A replaced installation no longer runs the hosts it managed.
    if (managedBy === undefined) reconcile();
    return source.dispose;
  }

  function install(client: PluginClientContext) {
    const order = ++serial;
    let removed = false;
    let detach: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let attempts = 0;
    async function identify() {
      try {
        const { hostId } = await client.rpc(projectWorktrees, { cwds: [] });
        if (removed) return;
        if (hostId) {
          if ((newest.get(hostId) ?? 0) > order) return;
          newest.set(hostId, order);
          const dispose = attach(client, hostId);
          detach = () => { dispose(); released(hostId); };
          return;
        }
      } catch { /* Connection may be coming up. Never infer a route from app selection. */ }
      // Soon at first (a reload races the connection), then every retryMs.
      if (!removed) timer = setTimeout(identify, Math.min(retryMs, 1_000 * 2 ** attempts++));
    }
    void identify();
    return () => {
      removed = true;
      clearTimeout(timer);
      detach?.();
    };
  }
  /** The installation host whose Atrium runs this host's teams, while it answers for it. */
  function managedBy(hostId: string): string | null {
    const source = sources.get(hostId);
    const status = source?.state.status;
    return source?.managedBy !== undefined && (status === "ready" || status === "loading" || status === "error")
      ? source.managedBy : null;
  }
  /** A host's own Atrium went away (often a reload): its replacement gets the grace period again
   * before another host's Atrium may take its teams. */
  function released(hostId: string) {
    if (!sources.has(hostId) && onlineIds.has(hostId)) {
      onlineSince.set(hostId, now());
      settleLater(hostId);
    }
    reconcile();
  }

  return {
    install,
    selection: null as string | null,
    read: () => revision,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    setOnline(ids: ReadonlySet<string>) {
      onlineIds = new Set(ids);
      for (const [id, source] of sources) if (source.managedBy === undefined) source.setOnline(ids.has(id));
      for (const id of [...onlineSince.keys()]) if (!ids.has(id)) {
        onlineSince.delete(id);
        clearTimeout(waits.get(id));
        waits.delete(id);
      }
      for (const id of ids) if (!onlineSince.has(id)) {
        onlineSince.set(id, now());
        settleLater(id);
      }
      reconcile();
      for (const [id, source] of sources) if (source.managedBy !== undefined) source.setOnline(ids.has(id));
    },
    /** The host's own Atrium installation. Never a managed source: callers use it for agent,
     * project, settings and subagent calls too, which must not run on another host's Atrium. */
    route(hostId: string) {
      const source = sources.get(hostId);
      return source && source.managedBy === undefined && source.state.status !== "offline" ? source.route : null;
    },
    /** Only a verified, live installation of the host itself: its calls are checked again when they run. */
    readyRoute(hostId: string) {
      const source = sources.get(hostId);
      return source?.managedBy === undefined && source?.state.status === "ready" ? source.route : null;
    },
    /** Like route, and also a managed source (another host's Atrium running this host's teams), for
     * team operations only. A managed route refuses everything else. */
    teamRoute(hostId: string) {
      const source = sources.get(hostId);
      if (!source || source.managedBy === undefined) return source && source.state.status !== "offline" ? source.route : null;
      return managedBy(hostId) !== null ? source.route : null;
    },
    readyTeamRoute(hostId: string) {
      const source = sources.get(hostId);
      return source?.state.status === "ready" ? source.route : null;
    },
    managedBy,
    snapshot(hostId: string, label: string, online: boolean): TeamHost {
      if (!online) return { hostId, label, status: "offline", records: [] };
      const source = sources.get(hostId);
      const state = source?.state;
      if (!source || !state) {
        const since = onlineSince.get(hostId);
        const settled = since !== undefined && now() - since >= notInstalledAfterMs;
        return { hostId, label, status: settled ? "not-installed" : "unavailable", records: [] };
      }
      if (state.status === "offline") return { hostId, label, status: "loading", records: [] };
      const manager = managedBy(hostId);
      return { hostId, label, ...state, ...(manager !== null ? { managedBy: manager } : {}) };
    },
  };
}
