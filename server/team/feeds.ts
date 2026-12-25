import type { TeamCollection } from "../../shared/team/model";
import type { TeamPlanningEvent } from "../../shared/team/planning-rpc";
import type { TeamChangesEvent } from "../../shared/team/rpc";
import { planningEvent } from "./planning";

/** Every saved change of a record raises its revision. The time tells apart two processes that share
 * this file and each saved a different change as the same revision. */
const stampOf = (team: TeamCollection["teams"][number]) => `${team.revision} ${team.updatedAt}`;

/** Sends one subscriber every team once, then only what each write changed (`teamChanges`). */
export function teamChangeSender(push: (event: TeamChangesEvent) => Promise<void>): (collection: TeamCollection) => void {
  /** What the subscriber holds; null while it needs the whole list. */
  let sent: ReadonlyMap<string, string> | null = null;
  let sequence = 0;
  return collection => {
    const known = sent;
    const stamps = new Map(collection.teams.map(team => [team.id, stampOf(team)]));
    const teams = known ? collection.teams.filter(team => known.get(team.id) !== stamps.get(team.id)) : collection.teams;
    const removed = known ? [...known.keys()].filter(id => !stamps.has(id)) : [];
    if (known && !teams.length && !removed.length) return;
    sent = stamps;
    const event: TeamChangesEvent = known
      ? { status: "changed", hostId: collection.hostId, sequence: ++sequence, teams, removed }
      : { status: "ready", collection, sequence: ++sequence };
    // An event that did not leave would be missing from every later one, so the next is whole.
    void push(event).catch(() => { sent = null; });
  };
}

/** Sends the planner questions of a host's drafts, and nothing while they stay the same: most writes
 * are about teams that have started, which have none. */
export function planningSender(push: (event: TeamPlanningEvent) => Promise<void>): (collection: TeamCollection) => void {
  let sent: string | null = null;
  return collection => {
    const event = planningEvent(collection);
    const text = JSON.stringify(event);
    if (text === sent) return;
    sent = text;
    void push(event).catch(() => { sent = null; });
  };
}
