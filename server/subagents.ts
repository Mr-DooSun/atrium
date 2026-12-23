// The `sidebar.subagents` subscription: every subscriber joins one hub for this daemon. The hub
// (stream lifetime, seeding, expiry) lives in shared/ so the client can run the same one for a
// remote host that has no Atrium to serve this subscription.
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { sidebarSubagents } from "../shared/subagents/rpc";
import { createSubagentHub } from "../shared/subagents/hub";

export { createSubagentHub, type SubagentHubOptions } from "../shared/subagents/hub";

export function registerSubagents(server: PluginServerContext) {
  const hub = createSubagentHub();
  server.handle(sidebarSubagents, (_input, context) => {
    hub.subscribe(context);
  });
  return hub.stop;
}
