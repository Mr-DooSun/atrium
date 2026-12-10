import { failure, run } from "../core/exec";
import { paseoHomeArgs, resolvePaseoCommand } from "../core/paseo-bin";

/** Read the daemon's existing quota cache via its public CLI. Never refresh credentials,
 * start agents, read account files, or expose raw reports beyond the catalog projector. */
export async function cachedProviderUsage(): Promise<unknown> {
  if (!process.env.PASEO_HOME) return null;
  try {
    const command = await resolvePaseoCommand();
    const result = await run(command, ["usage", "ls", "--json", ...paseoHomeArgs()], { timeoutMs: 4_000 });
    if (failure(result)) return null;
    return JSON.parse(result.stdout);
  } catch {
    return null;
  }
}
