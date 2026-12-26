import type { TeamCollection, TeamRecord } from "../../shared/team/model";
import type { TeamPlanningEvent } from "../../shared/team/planning-rpc";

/** What the planning subscription carries: only drafts that have something to say. */
export function planningEvent(collection: TeamCollection): TeamPlanningEvent {
  return { status: "ready", hostId: collection.hostId,
    teams: collection.teams.flatMap((team: TeamRecord) => team.planning ? [{ id: team.id, planning: team.planning }] : []) };
}
