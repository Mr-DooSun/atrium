import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { getPaneLayout, setPaneLayout } from "../shared/panes/layout-rpc";
import { ownHostId } from "./core/host-id";
import { createPaneLayoutStore } from "./core/pane-layout";

export function registerPaneLayout(server: PluginServerContext) {
  async function store(context: PluginHandlerContext) {
    const hostId = await ownHostId(context?.paseo);
    if (!hostId) throw new Error("Cannot identify the daemon for pane layout persistence");
    const home = process.env.PASEO_HOME ?? join(homedir(), ".paseo");
    // Host ID is never used as a raw path component. Even if a daemon home is reused,
    // the old host's layout must not be returned.
    const hash = createHash("sha256").update(hostId).digest("hex");
    return createPaneLayoutStore(join(home, "atrium", "pane-layout", hash + ".json"), hostId);
  }
  server.handle(getPaneLayout, async (_input, context) => (await store(context)).get());
  server.handle(setPaneLayout, async ({ expectedRevision, layout }, context) => (await store(context)).set(expectedRevision, layout));
}
