import type { PluginServerContext } from "@getpaseo/plugin/server";
import { registerChat } from "./server/chat";
import { registerProject } from "./server/project";
import { registerProjectOrder } from "./server/project-order";
import { registerPaneLayout } from "./server/pane-layout";
import { registerSubagents } from "./server/subagents";

export default function contribute(server: PluginServerContext) {
  registerChat(server);
  registerProject(server);
  registerProjectOrder(server);
  registerPaneLayout(server);
  const stopSubagents = registerSubagents(server);
  return () => {
    stopSubagents();
  };
}
