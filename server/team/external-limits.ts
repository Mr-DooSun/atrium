// Where usage limits meet the contract for other programs (docs/external-team-api.md, section 9).
// Detecting a limit, waiting and switching profiles come with a later change; until then nothing is
// ever limited and no feature is announced.
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type { ExternalLimit } from "../../shared/team/external-rpc";

/** Null while no session of the team is held up by a usage limit. A start is not retried by itself
 * while there is one, because a retry replaces a failed lead with a new one. */
export async function readLimit(_hostId: string, _teamId: string): Promise<ExternalLimit | null> {
  return null;
}

/** Whether this very session waits for its limit or is being moved to another profile, so that a message
 * would only meet the limit again. */
export async function limitHolds(_hostId: string, _teamId: string, _sessionId: string): Promise<boolean> { return false; }

/** Called before the sessions of a team are stopped or archived: nothing may continue them later. */
export async function clearLimits(_hostId: string, _teamId: string): Promise<void> {}

/** For `external.info`. */
export function limitFeatures(_paseo: PluginHandlerContext["paseo"]): string[] {
  return [];
}
