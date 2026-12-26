import assert from "node:assert/strict";
import { splitTeamLaunchPrompt } from "../../shared/team/launch-prompt.ts";

/** Every point of the build output rule, in the common part of a prompt that was really sent. */
export function assertBuildOutputRule(prompt: string | undefined): string {
  const common = splitTeamLaunchPrompt(prompt ?? "")?.common;
  assert.ok(common, "the prompt has a common part");
  for (const point of [
    /before you report it, and whenever build output has grown large/,
    /delete the build output that you created yourself in the folder you work in or the team's temporary folder/,
    /can be regenerated and that is no longer needed/,
    /Keep installed dependencies that will be needed again soon/,
    /keep any output the user or the team is to receive/,
    /Never delete while a build, test or server, yours or anyone else's, is using it/,
    /Never touch source files, uncommitted work, user data such as \.env, other working folders or caches shared between projects/,
    /If the project has its own cleanup rules, follow those/,
  ]) assert.match(common, point);
  assert.doesNotMatch(common, /cargo|npm run|gradle/i);
  return common;
}
