import type { PluginClientContext } from "@getpaseo/plugin/client";
import { registerToolbox } from "./client/toolbox";

export default function contribute(client: PluginClientContext) {
  return registerToolbox(client);
}
