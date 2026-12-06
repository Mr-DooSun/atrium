import type { PluginServerContext } from "@getpaseo/plugin/server";
import { registerToolbox } from "./server/toolbox";
import { registerUsage } from "./server/usage";

export default function contribute(server: PluginServerContext) {
  registerToolbox(server);
  // The daemon refuses a usage source id that another plugin already registered, and a throw here
  // would refuse the whole plugin. An Atrium release from before the split still registers
  // claude-profiles and codex-profiles, so keep /mcp and /plugins running and only skip usage.
  try {
    registerUsage(server);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    console.warn(
      `Atrium Toolbox: usage limits are off (${reason}). Another plugin registered the same usage source, ` +
        "most likely an Atrium release that still includes usage limits. Update Atrium, then reload Atrium Toolbox " +
        "(Settings > Plugins, or paseo plugin reload) to turn usage limits on.",
    );
  }
  return () => {};
}
