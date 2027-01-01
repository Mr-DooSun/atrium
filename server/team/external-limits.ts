// Where usage limits meet the contract for other programs (docs/external-team-api.md, section 9).
// limit-runner.ts notices the limits and acts on them.
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type { ExternalLimit } from "../../shared/team/external-rpc";
import { externalLimit, isHeld } from "./limit-plan";
import { deleteLimitFile, readLimitFile } from "./limit-store";
import { canSwitchProfile } from "./sessions";

/** Null while no session of the team is held up by a usage limit. A start is not retried by itself
 * while there is one, because a retry replaces a failed lead with a new one. */
export async function readLimit(hostId: string, teamId: string): Promise<ExternalLimit | null> {
  const file = await readLimitFile(teamId);
  return file && file.hostId === hostId ? externalLimit(file) : null;
}

/** Whether this very session waits for a limit or is being moved, so a message would start it too early. */
export async function limitHolds(hostId: string, teamId: string, sessionId: string): Promise<boolean> {
  const file = await readLimitFile(teamId);
  return !!file && file.hostId === hostId && isHeld(file, sessionId);
}

/** Called before the sessions of a team are stopped or archived: nothing may continue them later. */
export async function clearLimits(_hostId: string, teamId: string): Promise<void> {
  await deleteLimitFile(teamId);
}

/** For `external.info`. */
export function limitFeatures(paseo: PluginHandlerContext["paseo"]): string[] {
  return ["limit-resume", "limit-retry", ...(canSwitchProfile(paseo) ? ["profile-switch"] : [])];
}
