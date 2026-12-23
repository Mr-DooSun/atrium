import type { PluginClientContext, PluginSubscriptionHandle } from "@getpaseo/plugin/client";
import type { z } from "zod";
import { projectWorktrees } from "../../shared/project-rpc";
import { sidebarSubagents } from "../../shared/subagents/rpc";
import type { TeamRecord } from "../../shared/team/model";
import { inspectTeamWorktrees, cleanTeamWorktree, deleteTeamRecord, auditArchive, repairArchive } from "../../shared/team/operations-rpc";
import { teamSnapshots } from "../../shared/team/rpc";
import { previewTeamArchive, executeTeamArchive } from "../../shared/team/archive-rpc";
import { deleteAgent, deleteProject } from "../../shared/delete-rpc";
import { getProjectOrder, projectOrderChanges, setNodeOrder, setProjectName, setProjectOrder } from "../../shared/project-order";
import { setProjectGroups } from "../../shared/project-groups";
import { hideProject, unhideProject } from "../../shared/project-rpc";
import type { SubagentEvent } from "../subagent-rows-logic";

type Call<C extends { input: z.ZodType; output: z.ZodType }> =
  (params: z.input<C["input"]>) => Promise<z.output<C["output"]>>;

export interface TeamHost {
  hostId: string;
  label: string;
  status: "ready" | "loading" | "error" | "offline" | "unavailable" | "not-installed";
  records: readonly TeamRecord[];
}

export interface TeamRoute {
  open(params: Record<string, string>): void;
  inspect: Call<typeof inspectTeamWorktrees>;
  clean: Call<typeof cleanTeamWorktree>;
  remove: Call<typeof deleteTeamRecord>;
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
  route: TeamRoute;
  setOnline(online: boolean): void;
  dispose(): void;
  state: Pick<TeamHost, "status" | "records">;
}
const retryMs = 10_000;
/** How long an online host may go without any Atrium identifying itself before it counts as not installed. */
export const notInstalledAfterMs = 20_000;

export function createHostRegistry(now: () => number = Date.now) {
  const sources = new Map<string, Source>();
  // When each online host came online, to tell "still identifying" from "no Atrium there".
  const onlineSince = new Map<string, number>();
  const waits = new Map<string, ReturnType<typeof setTimeout>>();
  const listeners = new Set<() => void>();
  let revision = 0;
  // An installation can still be waiting for its first successful identity RPC
  // when its replacement is already live. Installation order wins, not reply order.
  let serial = 0;
  const newest = new Map<string, number>();
  /** Redraw once the grace period ends, so a host without Atrium settles as not installed. A
   * function of its own: the phone runs loop `const`s as one variable, so a timer set in a loop
   * must not close over the loop's binding. */
  function settleLater(id: string) {
    const wait = setTimeout(() => { waits.delete(id); if (!sources.has(id)) notify(); }, notInstalledAfterMs);
    (wait as { unref?: () => void }).unref?.();
    waits.set(id, wait);
  }
  function notify() {
    revision++;
    for (const listener of listeners) listener();
  }

  function attach(client: PluginClientContext, hostId: string) {
    let generation = 0;
    let stream: PluginSubscriptionHandle | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let online = false;
    const current = () => sources.get(hostId) === source;
    function reset() {
      generation++;
      clearTimeout(retry);
      void stream?.release().catch(() => {});
      stream = undefined;
    }
    function connect() {
      if (!current() || !online) return;
      reset();
      const attempt = generation;
      const active = () => current() && generation === attempt;
      function fail() {
        if (!active()) return;
        reset();
        source.route = makeRoute();
        source.state = { status: "error", records: [] };
        retry = setTimeout(connect, retryMs);
        notify();
      }
      source.state = { status: "loading", records: [] };
      notify();
      // teamSnapshots starts with a complete, serialized snapshot. One stream replaces a
      // racing list + subscribe pair. Reconnect and refresh invalidate old callbacks first.
      retry = setTimeout(fail, 30_000);
      try {
        const handle = client.subscribe(teamSnapshots, { hostId }, result => {
          if (!active()) return;
          if (result.status !== "ready" || result.collection.hostId !== hostId ||
              result.collection.teams.some(team => team.hostId !== hostId)) return fail();
          clearTimeout(retry);
          source.state = { status: "ready", records: result.collection.teams };
          notify();
        }, { onClosed: fail });
        void handle.ready.catch(fail);
        if (active()) stream = handle;
        else void handle.release().catch(() => {});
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
      const route: TeamRoute = {
        open(params) {
          check(params.hostId);
          client.openScreen({ screenId: "team-create", params });
        },
        async inspect(input) { check(input.hostId); return client.rpc(inspectTeamWorktrees, input); },
        async clean(input) { check(input.hostId); return client.rpc(cleanTeamWorktree, input); },
        async remove(input) { check(input.hostId); return client.rpc(deleteTeamRecord, input); },
        async archivePreview(input) { check(input.hostId); return client.rpc(previewTeamArchive, input); },
        async archiveExecute(input) { check(input.hostId); return client.rpc(executeTeamArchive, input); },
        async deleteAgent(input) { check(input.hostId); return client.rpc(deleteAgent, input); },
        async deleteProject(input) { check(input.hostId); return client.rpc(deleteProject, input); },
        async audit(input) { check(input.hostId); return client.rpc(auditArchive, input); },
        async repair(input) { check(input.hostId); return client.rpc(repairArchive, input); },
        settings: {
          async get(input) { check(hostId); return client.rpc(getProjectOrder, input); },
          async setOrder(input) { check(hostId); return client.rpc(setProjectOrder, input); },
          async setNodes(input) { check(hostId); return client.rpc(setNodeOrder, input); },
          async setProjectGroups(input) { check(hostId); return client.rpc(setProjectGroups, input); },
          async setName(input) { check(hostId); return client.rpc(setProjectName, input); },
          async hide(input) { check(hostId); return client.rpc(hideProject, input); },
          async unhide(input) { check(hostId); return client.rpc(unhideProject, input); },
          observe(changed, lost) {
            check(hostId);
            return client.subscribe(projectOrderChanges, {}, () => { if (valid()) changed(); }, { onClosed: lost });
          },
        },
        refresh() { if (valid()) connect(); },
        observeSubagents(receive, lost) {
          check(hostId);
          return client.subscribe(sidebarSubagents, {}, event => {
            if (valid()) receive(event);
          }, { onClosed: lost });
        },
      };
      return route;
    }
    const source: Source = {
      state: { status: "offline", records: [] },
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
          detach = attach(client, hostId);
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

  return {
    install,
    selection: null as string | null,
    read: () => revision,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    setOnline(ids: ReadonlySet<string>) {
      for (const [id, source] of sources) source.setOnline(ids.has(id));
      for (const id of [...onlineSince.keys()]) if (!ids.has(id)) {
        onlineSince.delete(id);
        clearTimeout(waits.get(id));
        waits.delete(id);
      }
      for (const id of ids) if (!onlineSince.has(id)) {
        onlineSince.set(id, now());
        settleLater(id);
      }
    },
    route(hostId: string) {
      const source = sources.get(hostId);
      return source && source.state.status !== "offline" ? source.route : null;
    },
    /** Only a verified, live installation: its calls are checked again when they run. */
    readyRoute(hostId: string) {
      const source = sources.get(hostId);
      return source?.state.status === "ready" ? source.route : null;
    },
    snapshot(hostId: string, label: string, online: boolean): TeamHost {
      if (!online) return { hostId, label, status: "offline", records: [] };
      const state = sources.get(hostId)?.state;
      if (!state) {
        const since = onlineSince.get(hostId);
        const settled = since !== undefined && now() - since >= notInstalledAfterMs;
        return { hostId, label, status: settled ? "not-installed" : "unavailable", records: [] };
      }
      if (state.status === "offline") return { hostId, label, status: "loading", records: [] };
      return { hostId, label, ...state };
    },
  };
}
