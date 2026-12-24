// Opens Paseo's own New workspace screen on a host with "No project" chosen, the one Paseo's + beside
// its "No project" group opens. The plugin API opens that screen only for a project
// (`navigation.openProject`), so this goes through the app's address for it instead. Everything that
// depends on how Paseo routes is in this file.
import { Linking } from "react-native";
import { openExternalUrl } from "@getpaseo/plugin/client";

const PATH = "/new";
/** The app's link to the screen. Links the app opens itself take no parameters. */
const PLAIN_LINK = "paseo://new";
const ARRIVE_MS = 1_000;
const POLL_MS = 16;

/** The part of a browser window this needs; tests pass a fake one. */
export interface RouterWindow {
  readonly location: { readonly pathname: string; readonly search: string; readonly href: string };
  readonly history: { readonly state: unknown; replaceState(state: unknown, unused: string, url: string): void };
  announce(): void;
}

export function newChatPath(hostId: string): string {
  return `${PATH}?serverId=${encodeURIComponent(hostId)}&noProject=1`;
}

type Browser = Omit<RouterWindow, "announce"> & {
  dispatchEvent(event: unknown): boolean;
  PopStateEvent: new (type: string, init: { state: unknown }) => unknown;
};

function browserWindow(): RouterWindow {
  // The plugin compiles without the DOM library, as phones have none.
  const w = globalThis as unknown as Browser;
  return {
    location: w.location,
    history: w.history,
    announce: () => { w.dispatchEvent(new w.PopStateEvent("popstate", { state: w.history.state })); },
  };
}

let latest = 0;

/**
 * Web and Electron. The app follows the address bar when it hears `popstate`, so the address is set,
 * announced, and put back at once: the router then records the screen as its own history entry.
 * It rebuilds the whole app, sidebar included, unless its history has grown since the last
 * `popstate`. Hence the first announcement, which changes nothing, and the plain link after it.
 * If a later Paseo ignores the address, the user is still on the New workspace screen.
 */
export async function openNewChatOnWeb(hostId: string, w: RouterWindow = browserWindow()): Promise<void> {
  const mine = ++latest;
  if (w.location.pathname !== PATH) {
    w.announce();
    await openExternalUrl(PLAIN_LINK);
    for (let waited = 0; w.location.pathname !== PATH; waited += POLL_MS) {
      if (waited >= ARRIVE_MS) return;
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
    // A later press owns the screen now.
    if (mine !== latest) return;
  }
  const path = newChatPath(hostId);
  if (w.location.pathname + w.location.search === path) return;
  const { state } = w.history;
  const { href } = w.location;
  w.history.replaceState(state, "", path);
  try {
    w.announce();
  } finally {
    w.history.replaceState(state, "", href);
  }
}

export async function openNewChatScreen(hostId: string, platform: "ios" | "android" | "web"): Promise<void> {
  if (platform === "web") return openNewChatOnWeb(hostId);
  try {
    await Linking.openURL(`paseo:/${newChatPath(hostId)}`);
  } catch (error: unknown) {
    console.warn("Atrium: could not open a new chat on the chosen host; opening the New workspace screen.", error);
    await openExternalUrl(PLAIN_LINK);
  }
}
