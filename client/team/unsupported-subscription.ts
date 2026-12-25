/** Whether this host's Atrium has no subscription of that name. Paseo has no error code for this,
 * only text. The daemon answers "Plugin <id> does not contribute subscription <name>" from the
 * installed plugin's catalog; its plugin process, if ever asked, says "Unknown subscription: <name>".
 * Anything else ("Plugin is not available", a lost connection) is a failure. */
export function isUnsupportedSubscription(error: unknown, name: string): boolean {
  const message = (error as { message?: unknown } | null | undefined)?.message;
  return typeof message === "string" && ["does not contribute subscription ", "Unknown subscription: "].some(text => {
    const at = message.indexOf(text + name);
    // The name must end there: another subscription's may only begin with it.
    return at >= 0 && !/^\.?[a-z0-9_-]/.test(message.slice(at + text.length + name.length));
  });
}
