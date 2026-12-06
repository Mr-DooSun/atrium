// The plugin a test run checks. Checks every plugin needs (runtime imports, listing, client sandbox)
// read files from `pluginRoot` instead of the working directory, so the same test runs for Atrium
// (the repository root) and for each plugin under plugins/. ATRIUM_PLUGIN names the plugin; the
// npm scripts set it (`npm run test:atrium`, `npm run test:toolbox`). Unset means Atrium.
import { PLUGIN_ROOTS, pluginRootPath, type PluginId } from "../../scripts/plugins.ts";

function selected(): PluginId {
  const id = process.env.ATRIUM_PLUGIN || "atrium";
  if (!(id in PLUGIN_ROOTS)) throw new Error(`ATRIUM_PLUGIN=${id} is not one of ${Object.keys(PLUGIN_ROOTS).join(", ")}`);
  return id as PluginId;
}

export const pluginId: PluginId = selected();
export const pluginRoot: string = pluginRootPath(pluginId);
