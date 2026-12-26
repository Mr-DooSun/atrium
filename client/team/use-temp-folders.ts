// The temporary folders of the ended teams the list shows, per host: read when the list opens,
// read again every two seconds only while a folder is being cleaned, and the two cleanups that
// need the user's word (repositories without a remote, an unfinished deletion). A token is only
// ever sent from the dialog that showed what it stands for.
import { useEffect, useRef, useState } from "react";
import { knownTempOutcome, knownTempState, type TeamTempFolder } from "../../shared/team/temp-rpc";
import { isCleaning, isTempUnsupported } from "./temp-folder-logic";
import type { TeamRoute } from "./host-routes";

export const TEMP_POLL_MS = 2_000;

export interface TempHostView {
  status: "loading" | "ready" | "remote" | "error" | "unsupported";
  folders: ReadonlyMap<string, TeamTempFolder>;
}
/** What happened to the cleanup the user ran on this screen. "failed": the request itself did. */
export type TempRun = "running" | "done" | "failed";
export interface TempDialog {
  kind: "no-remote" | "resume";
  hostId: string;
  teamId: string;
  token: string;
  /** What the dialog shows, as it was when `token` was read. */
  folder: TeamTempFolder;
  /** A confirmed run found different repositories and deleted nothing. */
  changed: boolean;
}

interface Host extends TempHostView {
  route: TeamRoute;
  folders: Map<string, TeamTempFolder>;
  /** The ended teams this host was last read for. */
  teams: string;
  /** Bumped around a cleanup request: an answer to an older list read is dropped. */
  epoch: number;
  reading: boolean;
  runs: Map<string, { state: TempRun; confirmed: boolean; requested: boolean }>;
}

export function useTempFolders(wanted: readonly { hostId: string; teamIds: readonly string[] }[], routeOf: (hostId: string) => TeamRoute | null) {
  const hosts = useRef(new Map<string, Host>());
  const dialog = useRef<(TempDialog & { route: TeamRoute }) | null>(null);
  const alive = useRef(true);
  const [version, setVersion] = useState(0);
  const bump = () => { if (alive.current) setVersion(value => value + 1); };
  const current = (hostId: string, host: Host) => alive.current && hosts.current.get(hostId) === host && routeOf(hostId) === host.route;

  /** A run is over once its folder stopped cleaning; then the dialog it calls for opens. */
  function settle(hostId: string, host: Host) {
    for (const [teamId, run] of [...host.runs]) {
      if (run.state !== "running" || run.requested) continue;
      const folder = host.folders.get(teamId);
      if (!folder) { host.runs.delete(teamId); continue; }
      if (isCleaning(folder)) continue;
      run.state = "done";
      const changed = !!folder.lastAttempt && knownTempOutcome(folder.lastAttempt.outcome) === "confirmation-changed";
      if (dialog.current || (run.confirmed && !changed) || !folder.noRemoteToken || folder.interruptedToken || knownTempState(folder.state) === "deleted") continue;
      dialog.current = { kind: "no-remote", hostId, teamId, token: folder.noRemoteToken, folder, changed, route: host.route };
    }
  }

  async function read(hostId: string, host: Host) {
    const list = host.route.temp?.list;
    if (!list || host.reading) return;
    host.reading = true;
    const epoch = host.epoch;
    try {
      const result = await list({ hostId });
      if (!current(hostId, host) || host.epoch !== epoch) return;
      if (result.status === "ready") {
        host.status = "ready";
        host.folders = new Map(result.folders.map(folder => [folder.teamId, folder]));
        settle(hostId, host);
      } else host.status = result.status === "remote" ? "remote" : "error";
    } catch (error) {
      if (current(hostId, host) && host.epoch === epoch) host.status = isTempUnsupported(error) ? "unsupported" : "error";
    } finally {
      host.reading = false;
      bump();
    }
  }

  // Every render: follow the hosts and teams on screen. A replaced route starts over.
  useEffect(() => {
    let changed = false;
    for (const [hostId] of hosts.current) if (!wanted.some(entry => entry.hostId === hostId)) { hosts.current.delete(hostId); changed = true; }
    wanted.forEach(({ hostId, teamIds }) => {
      const route = routeOf(hostId);
      // An installation loaded before this feature has routes without it: nothing to show.
      if (!route?.temp) return;
      const teams = JSON.stringify([...teamIds].sort());
      let host = hosts.current.get(hostId);
      if (host?.route === route && host.teams === teams) return;
      if (host?.route !== route) {
        host = { route, teams, epoch: 0, reading: false, status: "loading", folders: new Map(), runs: new Map() };
        hosts.current.set(hostId, host);
        changed = true;
      } else {
        host.teams = teams;
        // A read in flight may predate the team that just ended.
        if (host.reading) { host.teams = ""; return; }
      }
      void read(hostId, host);
    });
    if (dialog.current && hosts.current.get(dialog.current.hostId)?.route !== dialog.current.route) { dialog.current = null; changed = true; }
    if (changed) bump();
  });

  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  // Read again only while something is being cleaned; every answer schedules the next one.
  useEffect(() => {
    const busy = [...hosts.current].filter(([, host]) => [...host.folders.values()].some(isCleaning));
    if (!busy.length) return;
    const timer = setTimeout(() => busy.forEach(([hostId, host]) => { if (current(hostId, host)) void read(hostId, host); }), TEMP_POLL_MS);
    return () => clearTimeout(timer);
  }, [version]);

  async function clean(hostId: string, teamId: string, confirmation: { confirmNoRemote?: string; resumeInterrupted?: string } = {}) {
    const host = hosts.current.get(hostId);
    const request = host?.route.temp?.clean;
    if (!host || !request || !current(hostId, host) || host.runs.get(teamId)?.state === "running") return;
    const run = { state: "running" as TempRun, confirmed: !!(confirmation.confirmNoRemote || confirmation.resumeInterrupted), requested: true };
    host.runs.set(teamId, run);
    host.epoch++;
    bump();
    try {
      const result = await request({ hostId, id: teamId, ...confirmation });
      if (!current(hostId, host)) return;
      host.epoch++;
      run.requested = false;
      if (result.status === "started") {
        host.folders.set(teamId, result.folder);
        settle(hostId, host);
      } else {
        run.state = "failed";
        if (result.status === "remote") host.status = "remote";
      }
    } catch {
      host.epoch++;
      run.requested = false;
      run.state = "failed";
    } finally { bump(); }
  }

  const shown = dialog.current;
  const shownHost = shown ? hosts.current.get(shown.hostId) : undefined;
  const latest = shown ? shownHost?.folders.get(shown.teamId) : undefined;
  const dialogValid = !!shown && !!shownHost && current(shown.hostId, shownHost) && !!latest && !isCleaning(latest)
    && (shown.kind === "no-remote" ? latest.noRemoteToken : latest.interruptedToken) === shown.token;

  return {
    host(hostId: string): TempHostView | null {
      const host = hosts.current.get(hostId);
      return host && routeOf(hostId) === host.route ? host : null;
    },
    run(hostId: string, teamId: string): TempRun | null { return hosts.current.get(hostId)?.runs.get(teamId)?.state ?? null; },
    retry(hostId: string) {
      const host = hosts.current.get(hostId);
      if (!host) return;
      host.status = "loading";
      bump();
      void read(hostId, host);
    },
    /** Without a confirmation: the server checks again, and asks through a token if it must. */
    clean(hostId: string, teamId: string) { void clean(hostId, teamId); },
    /** Finishing a deletion that stopped partway is confirmed on its own. */
    askResume(hostId: string, teamId: string) {
      const host = hosts.current.get(hostId);
      const folder = host?.folders.get(teamId);
      if (!host || !folder?.interruptedToken) return;
      dialog.current = { kind: "resume", hostId, teamId, token: folder.interruptedToken, folder, changed: false, route: host.route };
      bump();
    },
    /** A deletion was asked for here: its question is open, it runs, or its outcome is on screen. */
    active: !!shown || [...hosts.current.values()].some(host => host.runs.size > 0),
    dialog: shown as TempDialog | null,
    dialogValid,
    closeDialog() { dialog.current = null; bump(); },
    confirm() {
      if (!shown || !dialogValid) return;
      dialog.current = null;
      void clean(shown.hostId, shown.teamId, shown.kind === "no-remote" ? { confirmNoRemote: shown.token } : { resumeInterrupted: shown.token });
    },
  };
}
export type TempFolders = ReturnType<typeof useTempFolders>;
