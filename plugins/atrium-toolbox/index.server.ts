import type { PluginServerContext } from "@getpaseo/plugin/server";
import { registerToolbox } from "./server/toolbox";
import { registerUsage } from "./server/usage";

// The daemon refuses this plugin when another enabled plugin already registered claude-profiles or
// codex-profiles, as an Atrium release from before the split does. That check runs in the daemon
// after this function returns (PluginService.publishUsageSources in 0.19.2), so it cannot be caught
// here: Atrium has to be updated or disabled first.
export default function contribute(server: PluginServerContext) {
  registerToolbox(server);
  registerUsage(server);
  return () => {};
}
