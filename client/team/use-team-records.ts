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
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<RecordState>({ hostId, status: "loading", records: [] });
  const events = useRef(0);
  const mounted = useRef(false);
  const removed = useRef<{ hostId: string; ids: Set<string> }>({ hostId, ids: new Set() });
  if (removed.current.hostId !== hostId) removed.current = { hostId, ids: new Set() };
  const route = useRef(hostId);
  route.current = hostId;
  const accept = useCallback((result: TeamListResult) => {
    if (route.current !== hostId) return;
    if (result.status !== "ready" || result.collection.hostId !== hostId) {
      setState((current) => ({ hostId, status: "error", records: current.hostId === hostId ? current.records : [] }));
      return;
    }
    // Collections are complete snapshots, not deltas. Missing IDs are deleted records.
    // A deleted local ID also stays absent if an in-flight older snapshot arrives.
    const incoming = result.collection.teams.filter(team => team.hostId === hostId && !removed.current.ids.has(team.id));
    const incomingIds = new Set(incoming.map(team => team.id));
    setState(current => ({ hostId, status: "ready", records: mergeTeamRecords(
      current.records.filter(team => incomingIds.has(team.id)), incoming, hostId,
    ) }));
  }, [hostId]);
  const receive = useCallback((result: TeamListResult) => {
    if (route.current !== hostId) return;
    events.current++;
    accept(result);
  }, [accept, hostId]);
  const fetchRecords = useCallback(async () => {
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
  const stream = useSubscription(teamSnapshots, { hostId, reconnect: attempt }, receive);
  const disconnected = stream.status === "closed" || stream.status === "error" || state.status === "error";
  // A terminal SDK subscription does not automatically reconnect. Retain the last known records
  // while we reopen it on a bounded interval; a new generation receives an authoritative snapshot.
  useEffect(() => {
    if (!disconnected) return;
    const timer = setTimeout(() => setAttempt(value => value + 1), 10_000);
    return () => clearTimeout(timer);
  }, [disconnected, attempt, hostId]);
  const refresh = useCallback(async () => {
    if (disconnected) setAttempt(value => value + 1);
    await fetchRecords();
  }, [disconnected, fetchRecords]);
  useEffect(() => {
    mounted.current = true;
    void fetchRecords();
    return () => { mounted.current = false; };
  }, [fetchRecords]);
  const applyRecord = useCallback((team: TeamRecord) => {
    if (team.hostId !== hostId || route.current !== hostId || removed.current.ids.has(team.id)) return;
    events.current++;
    setState((current) => ({ hostId, status: "ready", records: mergeTeamRecords(current.records, [team], hostId) }));
  }, [hostId]);
  const removeRecord = useCallback((id: string) => {
    if (route.current !== hostId) return;
    events.current++;
    removed.current.ids.add(id);
    setState(current => ({ ...current, records: current.records.filter(team => team.id !== id) }));
  }, [hostId]);
  const current: RecordState = state.hostId === hostId ? state : { hostId, status: "loading", records: [] };
  return { ...current, stream: stream.status, refresh, applyRecord, removeRecord };
}
