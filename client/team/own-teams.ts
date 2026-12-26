import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { TeamRecord } from "../../shared/team/model";
import { keepSame } from "../keep-same";
import type { TeamHost } from "./host-registry";

const NONE: readonly TeamRecord[] = [];

/**
 * The teams of the sidebar's own host. The host registry already follows them, as it does every
 * other host's, so the sidebar opens no second subscription and draws once per change.
 *
 * `standby`: the registry has no source for this host (it has not named itself there yet), so the
 * sidebar asks by itself and hands the answer to `receive`.
 *
 * Between two answers (reconnecting, failing, offline) the last one stays: without it, team sessions
 * would show for a moment as ordinary rows. Another host, or none, starts empty.
 */
export function useOwnTeams(ownHost: string | null, hosts: readonly TeamHost[]) {
  const last = useRef({ hostId: ownHost, records: NONE });
  const [, redraw] = useState(0);
  // A source managed by another host's Atrium holds that Atrium's records for this host, not its own.
  const source = ownHost === null ? undefined : hosts.find(host => host.hostId === ownHost && !host.managedBy);
  const live = source?.status === "ready" ? source.records : null;
  const previous = last.current.hostId === ownHost ? last.current.records : NONE;
  const records = useMemo(() => live ? keepSame(previous, live) : previous, [live, previous]);
  useLayoutEffect(() => { last.current = { hostId: ownHost, records }; }, [ownHost, records]);
  const receive = useCallback((teams: readonly TeamRecord[]) => {
    if (last.current.hostId !== ownHost) return;
    const next = keepSame(last.current.records, teams.filter(team => team.hostId === ownHost));
    if (next === last.current.records) return;
    last.current = { hostId: ownHost, records: next };
    redraw(n => n + 1);
  }, [ownHost]);
  const standby = ownHost !== null && (!source || source.status === "unavailable" || source.status === "not-installed");
  return { records, standby, receive };
}
