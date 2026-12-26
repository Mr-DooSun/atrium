import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRpc } from "@getpaseo/plugin/client";
import { listTeams, type TeamListResult } from "../../shared/team/rpc";
import type { TeamRecord } from "../../shared/team/model";
import { keepSame } from "../keep-same";
import { useKeptState } from "../kept-state";
import { mergeTeamRecords } from "./form";
import { useTeamFeed } from "./team-feed";
import { usePlanningFeed, withPlanning } from "./planning-feed";

const NO_RECORDS: readonly TeamRecord[] = [];
type RecordState = { hostId: string; status: "loading" | "ready" | "error"; records: TeamRecord[] };

/** Mount only in a component whose host is known to match the RPC route. Both the fetched list
 * and live snapshots carry daemon identity; a foreign response is not displayed. */
export function useTeamRecords(hostId: string) {
  const list = useRpc(listTeams);
  const [attempt, setAttempt] = useState(0);
  // A new subscription is a distinct route even on A → B → A or a retry on A. Do not
  // unlock changes with the previous route's ready state before the new snapshot arrives.
  const route = useRef({ hostId, attempt, sequence: 0, removed: new Set<string>() });
  if (route.current.hostId !== hostId || route.current.attempt !== attempt) {
    route.current = { hostId, attempt, sequence: 0, removed: route.current.hostId === hostId ? route.current.removed : new Set() };
  }
  const generation = route.current;
  const mounted = useRef(true);
  const [state, changeState] = useKeptState<RecordState & { generation: typeof generation }>(() => ({ hostId, generation, status: "loading", records: [] }));
  const current = useCallback(() => mounted.current && route.current === generation, [generation]);
  const accept = useCallback((result: TeamListResult | null) => {
    if (!current()) return;
    if (result?.status !== "ready" || result.collection.hostId !== hostId || result.collection.teams.some(team => team.hostId !== hostId)) {
      changeState(previous => ({ hostId, generation, status: "error", records: previous.hostId === hostId ? previous.records : [] }));
      return;
    }
    // Collections are complete snapshots, not deltas. Missing IDs are deleted records.
    // A deleted local ID also stays absent if an in-flight older snapshot arrives.
    const incoming = result.collection.teams.filter(team => !generation.removed.has(team.id));
    const incomingIds = new Set(incoming.map(team => team.id));
    changeState(previous => {
      const records = keepSame(previous.records, mergeTeamRecords(previous.records.filter(team => incomingIds.has(team.id)), incoming, hostId));
      // A generation is told apart by its object: a new one that says the same still ends its own wait.
      return records === previous.records && previous.status === "ready" && previous.generation === generation
        ? previous : { hostId, generation, status: "ready", records };
    });
  }, [hostId, generation, current, changeState]);
  const receive = useCallback((result: TeamListResult) => {
    generation.sequence++;
    accept(result);
  }, [accept, generation]);
  const fetchRecords = useCallback(async () => {
    if (!current()) return;
    // A later refresh, subscription event or mutation supersedes this request, even on failure.
    const request = ++generation.sequence;
    let result: TeamListResult | null;
    try { result = await list({ hostId }); } catch { result = null; }
    if (request === generation.sequence) accept(result);
  }, [accept, hostId, list, generation, current]);
  const stream = useTeamFeed(hostId, attempt, receive);
  const status = state.generation === generation ? state.status : "loading";
  const disconnected = stream.status === "closed" || stream.status === "error" || status === "error";
  // A terminal SDK subscription does not automatically reconnect. Retain the last known records
  // while we reopen it on a bounded interval; a new generation receives an authoritative snapshot.
  useEffect(() => {
    if (!disconnected) return;
    const timer = setTimeout(() => setAttempt(value => value + 1), 10_000);
    return () => clearTimeout(timer);
  }, [disconnected, attempt, hostId]);
  const refresh = useCallback(async () => {
    if (!current()) return;
    if (disconnected) setAttempt(value => value + 1);
    else await fetchRecords();
  }, [disconnected, fetchRecords, current]);
  useEffect(() => {
    mounted.current = true;
    void fetchRecords();
    return () => { mounted.current = false; };
  }, [hostId, list, generation]);
  const applyRecord = useCallback((team: TeamRecord) => {
    if (!current() || team.hostId !== hostId || generation.removed.has(team.id)) return;
    generation.sequence++;
    changeState(previous => ({ ...previous, records: mergeTeamRecords(previous.records, [team], hostId) }));
  }, [hostId, generation, current, changeState]);
  const removeRecord = useCallback((id: string) => {
    if (!current()) return;
    generation.sequence++;
    generation.removed.add(id);
    changeState(previous => ({ ...previous, records: previous.records.filter(team => team.id !== id) }));
  }, [generation, current, changeState]);
  const planning = usePlanningFeed(hostId);
  const own = state.hostId === hostId ? state.records : NO_RECORDS;
  const records = useMemo(() => withPlanning(own, planning), [own, planning.status, planning.teams]);
  return { hostId, status, records, planning: planning.status, stream: stream.status, refresh, applyRecord, removeRecord };
}
