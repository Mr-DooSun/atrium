// Which connection to Paseo outlives a request. Up to Paseo 0.22 a plugin has one API for everything. From
// 0.23 a handler gets one that acts with its caller's permissions and ends with the reply (for a
// subscription: with the subscription), while `server.paseo` is the plugin's own and stays.
//
// What is done for the caller before the reply keeps the caller's connection, so that its permissions hold.
// Whatever goes on after the reply takes `lasting(context)`.
import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";

type Paseo = PluginHandlerContext["paseo"];

let own: Paseo | null = null;

/** Called when the plugin starts; the returned function forgets the connection when it stops. */
export function keepOwnPaseo(server: PluginServerContext): () => void {
  // The types this plugin builds with are older than the field.
  const paseo = (server as { paseo?: Paseo }).paseo ?? null;
  own = paseo;
  return () => { if (own === paseo) own = null; };
}

/** The same context with a connection that still works after the reply. */
export function lasting<T extends Pick<PluginHandlerContext, "paseo">>(context: T): T {
  return own && context.paseo !== own ? { ...context, paseo: own } : context;
}
