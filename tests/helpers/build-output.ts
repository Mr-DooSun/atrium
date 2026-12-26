import assert from "node:assert/strict";
import { splitTeamLaunchPrompt } from "../../shared/team/launch-prompt.ts";

/** Every point of the build output rule, in the common part of a prompt that was really sent. */
export function assertBuildOutputRule(prompt: string | undefined): string {
  const common = splitTeamLaunchPrompt(prompt ?? "")?.common;
  assert.ok(common, "the prompt has a common part");
  for (const point of [
    /before you report your work, and whenever build output has grown large/,
    /delete build output that you created yourself in the folder you work in or the team's temporary folder/,
    /if it can be regenerated and is no longer needed/,
    /Leave what was there before you started and what another session in the same folder still needs/,
    /Keep installed and compiled dependencies that will be needed again soon/,
    /keep any output the user or the team is to receive/,
    /Never delete while a build, test or server, yours or anyone else's, is using it/,
    /Never touch source files, files tracked by version control, uncommitted work, user data such as \.env, other working folders or caches shared between projects/,
    /Follow the project's own cleanup rules if it has any, but never beyond these limits/,
    /When unsure, keep it and say so in your report/,
  ]) assert.match(common, point);
  assert.doesNotMatch(common, /cargo|npm run|gradle/i);
  return common;
}
