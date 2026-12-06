import type { PluginServerContext } from "@getpaseo/plugin/server";
import { registerToolbox } from "./server/toolbox";
import { registerUsage } from "./server/usage";

export default function contribute(server: PluginServerContext) {
  registerToolbox(server);
  registerUsage(server);
  return () => {};
}
