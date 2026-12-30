// Usage limits of teams other programs made: one file per team, next to external-store.ts's records
// and apart from them, since the two are written independently.
import { readdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { ExternalStoreError, read, root, serializeExternal, write } from "./external-store";
import { emptyLimits, LimitFileSchema, type LimitFile } from "./limit-plan";
import { TeamIdSchema } from "../../shared/team/model";

const folder = () => join(root(), "limits");
const fileOf = (teamId: string) => join(folder(), TeamIdSchema.parse(teamId) + ".json");

/** Null when no session of the team was stopped. Throws when the file cannot be read. */
export async function readLimitFile(teamId: string): Promise<LimitFile | null> {
  const file = await read(fileOf(teamId), LimitFileSchema);
  if (file && file.teamId !== teamId) throw new ExternalStoreError();
  return file;
}

/** `change` returns the same object to leave the file alone, or null to refuse. Short: nothing in it
 * may wait for a team operation. */
export function changeLimitFile(hostId: string, teamId: string, change: (file: LimitFile) => LimitFile | null): Promise<LimitFile | null> {
  return serializeExternal("limits:" + teamId, async () => {
    const file = await readLimitFile(teamId) ?? emptyLimits(hostId, teamId);
    if (file.hostId !== hostId) throw new ExternalStoreError();
    const next = change(file);
    if (!next || next === file) return next;
    if (next.sessions.length || Object.keys(next.profiles).length) await write(fileOf(teamId), LimitFileSchema, next);
    else await removeFile(teamId);
    return next;
  });
}

export const deleteLimitFile = (teamId: string): Promise<void> => serializeExternal("limits:" + teamId, () => removeFile(teamId));

async function removeFile(teamId: string): Promise<void> {
  try { await unlink(fileOf(teamId)); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new ExternalStoreError(); }
}

export async function listLimitedTeams(): Promise<string[]> {
  try { return (await readdir(folder())).filter(name => /^[a-zA-Z0-9_-]+\.json$/.test(name)).map(name => name.slice(0, -".json".length)); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new ExternalStoreError();
  }
}
