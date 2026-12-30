// What a program allowed Atrium to do by itself for a team it made. Read it again right before acting:
// the user can withdraw the program, pause the team or close it at any time.
import type { ExternalProfile } from "../../shared/team/external-rpc";
import { readExternalRecord, readPrograms } from "./external-store";
import { createTeamStore, teamStorePath } from "./store";

export interface ExternalTeamPolicy {
  /** In the order to use them, with the settings a session gets when it moves there. */
  profiles: ExternalProfile[];
  /** Whether Atrium may still switch profiles and continue sessions without asking. */
  automatic: boolean;
}

/** Null for a team no program made. Throws when what is stored about it cannot be read. */
export async function externalTeamPolicy(hostId: string, teamId: string): Promise<ExternalTeamPolicy | null> {
  const record = await readExternalRecord(teamId);
  if (!record || record.hostId !== hostId) return null;
  const { enabled, programs } = await readPrograms();
  const team = await createTeamStore(teamStorePath(process.env.PASEO_HOME!, hostId), hostId).get(teamId);
  const automatic = enabled && programs.some(program => program.id === record.programId) &&
    !record.cancel && !record.close && !!team && ["starting", "active"].includes(team.status);
  return { profiles: record.profiles, automatic };
}
