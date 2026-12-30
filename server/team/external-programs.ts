// Whether other programs may run teams (docs/external-team-api.md, section 3).
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { enableExternalPrograms, readExternalPrograms, type ExternalProgramsResult } from "../../shared/team/external-programs-rpc";
import { clearLimits } from "./external-limits";
import { allowExternalPrograms, externalProgramsAllowed, listExternalRecords } from "./external-store";

export function registerExternalPrograms(server: PluginServerContext): void {
  async function answer(work: () => Promise<boolean>): Promise<ExternalProgramsResult> {
    try { return { status: "ready", enabled: await work() }; }
    catch { return { status: "error", code: "storage-error" }; }
  }
  /** Any process that reaches the daemon can turn this on, so the user hears of it. */
  async function announce(): Promise<void> {
    try {
      await server.notifications.send({
        title: "Other programs can run agent teams now",
        body: "Programs on this computer can start agent teams without your approval. If you did not turn this on, turn it off in Settings, External programs.",
        open: { type: "screen", screenId: "external-programs" },
      });
    } catch (error) { console.warn("[atrium] external programs: no notification:", error instanceof Error ? error.message : String(error)); }
  }

  server.handle(readExternalPrograms, () => answer(externalProgramsAllowed));
  server.handle(enableExternalPrograms, ({ enabled }) => answer(async () => {
    const changed = await allowExternalPrograms(enabled);
    if (changed && enabled) void announce();
    // Atrium does nothing more by itself for teams of programs that may not run them any longer.
    if (!enabled) for (const { hostId, teamId } of await listExternalRecords().catch(() => [])) await clearLimits(hostId, teamId).catch(() => {});
    return enabled;
  }));
}
