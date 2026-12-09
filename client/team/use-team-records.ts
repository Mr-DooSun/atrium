import { useCallback, useEffect, useRef, useState } from "react";
import { useRpc, useSubscription } from "@getpaseo/plugin/client";
import { listTeams, teamSnapshots, type TeamListResult } from "../../shared/team/rpc";
import type { TeamRecord } from "../../shared/team/model";
import { mergeTeamRecords } from "./form";

type RecordState = { hostId: string; status: "loading" | "ready" | "error"; records: TeamRecord[] };

/** Mount only in a component whose host is known to match the RPC route. Both the fetched list
 * and live snapshots carry daemon identity; a foreign response is not displayed. */
export function useTeamRecords(hostId: string) {
  const list = useRpc(listTeams);
  const [state, setState] = useState<RecordState>({ hostId, status: "loading", records: [] });
  const events = useRef(0);
  const mounted = useRef(false);
  const route = useRef(hostId);
  route.current = hostId;
  const accept = useCallback((result: TeamListResult) => {
    if (route.current !== hostId) return;
    if (result.status !== "ready" || result.collection.hostId !== hostId) {
      setState((current) => ({ hostId, status: "error", records: current.hostId === hostId ? current.records : [] }));
      return;
    }
    setState((current) => ({ hostId, status: "ready", records: mergeTeamRecords(current.records, result.collection.teams, hostId) }));
  }, [hostId]);
  const receive = useCallback((result: TeamListResult) => {
    if (route.current !== hostId) return;
    events.current++;
    accept(result);
  }, [accept, hostId]);
  const refresh = useCallback(async () => {
    const snapshotEvent = events.current;
    try {
      const result = await list({ hostId });
      if (!mounted.current || route.current !== hostId) return;
      // A snapshot delivered after this fetch began is newer authority for the loading/error state.
      if (snapshotEvent !== events.current) return;
      accept(result);
    } catch {
      if (mounted.current && route.current === hostId && snapshotEvent === events.current) {
        setState((current) => ({ hostId, status: "error", records: current.hostId === hostId ? current.records : [] }));
      }
    }
  }, [accept, hostId, list]);
  const stream = useSubscription(teamSnapshots, { hostId }, receive);
  useEffect(() => {
    mounted.current = true;
    void refresh();
    return () => { mounted.current = false; };
  }, [refresh]);
  const applyRecord = useCallback((team: TeamRecord) => {
    if (team.hostId !== hostId || route.current !== hostId) return;
    setState((current) => ({ hostId, status: "ready", records: mergeTeamRecords(current.records, [team], hostId) }));
  }, [hostId]);
  const current: RecordState = state.hostId === hostId ? state : { hostId, status: "loading", records: [] };
  return { ...current, stream: stream.status, refresh, applyRecord };
}
