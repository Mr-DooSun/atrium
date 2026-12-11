// Versioned structural markers for the common operating instructions in a team launch prompt.
// These literal ASCII delimiters are independent of the provider and the user's language.
const OPEN = "[atrium:team-operations:v1]\n";
const CLOSE = "\n[/atrium:team-operations:v1]\n\n";

/** The server wraps only its own common text; the role, goal, task, user instructions and
 * any following context stay outside the fold, unchanged. */
export function formatTeamLaunchPrompt(common: readonly string[], assignment: readonly string[]): string {
  return OPEN + common.join("\n\n") + CLOSE + assignment.join("\n\n");
}

/** Do not guess at unmarked historical records or match the words of an instruction. */
export function splitTeamLaunchPrompt(text: string): { common: string; assignment: string } | null {
  if (!text.startsWith(OPEN)) return null;
  const end = text.indexOf(CLOSE, OPEN.length);
  if (end < 0) return null;
  const common = text.slice(OPEN.length, end);
  const assignment = text.slice(end + CLOSE.length);
  return common.trim() && assignment.trim() ? { common, assignment } : null;
}
