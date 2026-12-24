import assert from "node:assert/strict";
import { test } from "node:test";
import * as settings from "../shared/chat/settings.ts";
import * as sidebarVisibility from "../client/sidebar-visibility.ts";
import { createReact, findAll, loadClient, popupStub, typeName } from "./helpers/client-sandbox.ts";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const NEW_ON_STUDIO = "/new?serverId=studio&noProject=1";

/** An app window at `at`; its router follows the address when told, as Paseo's does. */
function appWindow(at: string) {
  const log: string[] = [];
  let address = new URL(at, "http://app");
  let route = at;
  const w = {
    get location() { return address; },
    history: { state: { id: "entry" }, replaceState: (_state: unknown, _unused: string, url: string) => { address = new URL(url, "http://app"); } },
    announce: () => { route = address.pathname + address.search; log.push(`announce ${route}`); },
  };
  return {
    w, log,
    route: () => route,
    address: () => address.pathname + address.search,
    /** The app's own navigation: the router moves, then the address bar. */
    go: (url: string) => { route = url; address = new URL(url, "http://app"); log.push(`link ${url}`); },
  };
}

function loadScreen(openExternalUrl: (url: string) => Promise<void>, openURL: (url: string) => Promise<void> = async () => {}) {
  return loadClient<Any>("client/new-chat-screen.ts", [], {
    modules: { "@getpaseo/plugin/client": { openExternalUrl }, "react-native": { Linking: { openURL } } },
  });
}

test("on the web a new chat opens Paseo's New workspace screen on the host with no project", async () => {
  const app = appWindow("/h/mini/workspace/w1");
  const { openNewChatOnWeb } = loadScreen(async () => app.go("/new"));
  await openNewChatOnWeb("studio", app.w);
  // The first announcement is of the address as it is, so the router has nothing to change.
  assert.deepEqual(app.log, ["announce /h/mini/workspace/w1", "link /new", `announce ${NEW_ON_STUDIO}`]);
  assert.equal(app.route(), NEW_ON_STUDIO);
  assert.equal(app.address(), "/new", "the address is put back; the router writes its own");
});

test("a new chat pressed again on the same screen changes nothing", async () => {
  const app = appWindow(NEW_ON_STUDIO);
  const { openNewChatOnWeb } = loadScreen(async () => assert.fail("already there"));
  await openNewChatOnWeb("studio", app.w);
  assert.deepEqual(app.log, []);
});

test("the address is left alone when the app never reaches the New workspace screen", async () => {
  const app = appWindow("/h/mini/workspace/w1");
  const { openNewChatOnWeb } = loadScreen(async () => {});
  await openNewChatOnWeb("studio", app.w);
  assert.equal(app.address(), "/h/mini/workspace/w1");
  assert.deepEqual(app.log, ["announce /h/mini/workspace/w1"]);
});

test("of two quick presses the later host wins", async () => {
  const app = appWindow("/h/mini/workspace/w1");
  const { openNewChatOnWeb } = loadScreen(async () => { setTimeout(() => app.go("/new"), 5); });
  await Promise.all([openNewChatOnWeb("mini", app.w), openNewChatOnWeb("studio", app.w)]);
  assert.equal(app.route(), NEW_ON_STUDIO);
  assert.ok(!app.log.some((line) => line.includes("serverId=mini")));
});

test("on a phone a new chat opens the app's link, and the plain screen when that fails", async () => {
  const opened: string[] = [];
  const ok = loadScreen(async () => assert.fail("not needed"), async (url) => { opened.push(url); });
  await ok.openNewChatScreen("srv a", "ios");
  assert.deepEqual(opened, ["paseo://new?serverId=srv%20a&noProject=1"]);
  const refused = loadScreen(async (url) => { opened.push(url); }, () => Promise.reject(new Error("no handler")));
  await refused.openNewChatScreen("studio", "android");
  assert.equal(opened.at(-1), "paseo://new");
});

function mountHeader(hosts: { serverId: string; label: string; status: string }[], open = false) {
  const { react, mount } = createReact();
  const started: string[] = [];
  const { ChatSection } = loadClient<Any>("client/chat.tsx", [], {
    react,
    modules: {
      "./popup-menu": popupStub(react as Any),
      "./sidebar-visibility": sidebarVisibility,
      "@getpaseo/plugin/client": {
        useAgents: () => [], useWorkspaces: () => [], useHosts: () => hosts,
        useSettings: () => ({ status: "loading" }),
        useTranslation: () => ({ t: (key: string) => key }),
      },
      "../shared/chat/settings": settings,
      "./own-host": { useOwnHost: () => "mini" },
      "./collapsed-store": { useCollapsed: () => [new Set<string>(open ? [] : ["atrium:general"]), () => {}] },
      "./sidebar-directory": { useSidebarDirectory: () => ({ hasAgent: () => true, hasWorkspace: () => true }) },
      "./marks": { URGENT: ["running"], isAgentTurnActive: () => false, mostUrgent: () => "done" },
      "./look": { ROW: { minHeight: 36, paddingVertical: 4, gap: 2 }, TITLE_LINE: 18 },
    },
  });
  const section = mount(ChatSection, {
    view: { layout: { compact: false }, navigation: {} }, p: {}, chatDir: null,
    launcher: { start: async (id: string) => { started.push(id); } }, showPanes: false,
  });
  const menu = () => findAll(section.tree(), (el) => typeName(el) === "PopupMenu" && el.props.label === "newChatHost")[0];
  const press = () => findAll(section.tree(), (el) => el.props.accessibilityLabel === "newChat")[0].props.onPress();
  return { section, started, menu, press };
}

test("with one host, new chat starts there at once", () => {
  const { started, menu, press } = mountHeader([{ serverId: "mini", label: "Mini", status: "online" }]);
  press();
  assert.deepEqual(started, ["mini"]);
  assert.equal(menu().props.open, false);
});

test("with several hosts, new chat asks which one; a host that is offline cannot be picked", () => {
  const { section, started, menu, press } = mountHeader([
    { serverId: "mini", label: "Mini", status: "online" },
    { serverId: "studio", label: "Studio", status: "online" },
    { serverId: "old", label: "Old", status: "offline" },
  ]);
  press();
  assert.deepEqual(started, [], "nothing starts before a host is chosen");
  assert.equal(menu().props.open, true);
  const items = findAll(section.tree(), (el) => el.props.accessibilityRole === "menuitem");
  assert.deepEqual(items.map((el) => [el.props.accessibilityLabel, el.props.disabled]),
    [["Mini", false], ["Studio", false], ["Old, hostOffline", true]]);
  items[1].props.onPress();
  assert.deepEqual(started, ["studio"]);
  assert.equal(menu().props.open, false);
});

test("each host's line starts a new chat there without asking, unless the host is offline", () => {
  const { section, started, menu } = mountHeader([
    { serverId: "mini", label: "Mini", status: "online" },
    { serverId: "studio", label: "Studio", status: "online" },
    { serverId: "old", label: "Old", status: "offline" },
  ], true);
  const buttons = findAll(section.tree(), (el) => typeName(el) === "HostNewChatButton");
  assert.deepEqual(buttons.map((el) => [el.props.label, el.props.online]),
    [["newChat · Mini", true], ["newChat · Studio", true], ["newChat · Old", false]]);
  for (const button of buttons.slice(0, 2)) button.props.onPress();
  assert.deepEqual(started, ["mini", "studio"]);
  assert.equal(menu().props.open, false);
});

test("with one host there is no host line, so only the header's button", () => {
  const { section } = mountHeader([{ serverId: "mini", label: "Mini", status: "online" }], true);
  assert.equal(findAll(section.tree(), (el) => typeName(el) === "HostNewChatButton").length, 0);
});

test("the header's button shows only where no host line has one", () => {
  const two = [{ serverId: "mini", label: "Mini", status: "online" }, { serverId: "studio", label: "Studio", status: "online" }];
  const header = (hosts: typeof two, open: boolean) =>
    findAll(mountHeader(hosts, open).section.tree(), (el) => el.props.accessibilityLabel === "newChat").length;
  assert.equal(header(two, true), 0);
  assert.equal(header(two, false), 1);
  assert.equal(header(two.slice(0, 1), true), 1);
});
