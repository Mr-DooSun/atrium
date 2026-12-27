import { splitTeamLaunchPrompt } from "../../shared/team/launch-prompt";
import type { TeamRecord } from "../../shared/team/model";

export const ANSWERS_HEADING = "The user's answers while the team was designed:";
export const LEADER_INSTRUCTIONS_HEADING = "Leader instructions: ";

/**
 * What the user answered while the team was designed. The questions themselves leave the record with
 * the draft (server/team/store.ts), so afterwards a lead's launch prompt is the only copy. The
 * newest lead that has it wins; a replaced lead's copy is what its successor would otherwise lose.
 */
export function keptAnswers(team: Pick<TeamRecord, "leader" | "previousLeaders">): string | null {
  for (const session of [team.leader, ...[...team.previousLeaders].reverse()]) {
    const assignment = session?.launchPrompt && splitTeamLaunchPrompt(session.launchPrompt)?.assignment;
    if (!assignment) continue;
    const opening = "\n\n" + ANSWERS_HEADING + "\n";
    const start = assignment.indexOf(opening);
    const end = assignment.lastIndexOf("\n\n" + LEADER_INSTRUCTIONS_HEADING);
    if (start >= 0 && end > start) return assignment.slice(start + opening.length, end);
  }
  return null;
}
