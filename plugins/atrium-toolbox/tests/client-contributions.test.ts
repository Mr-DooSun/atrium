// R-1 for Atrium Toolbox's client entry: every screen, slash command and Command Center item it
// registers passes the app's id rule (tests/helpers/contributions.ts), none throws, and the cleanup
// removes them all. A throw while registering would leave the whole entry, so /mcp and /plugins, out.
import assert from "node:assert/strict";
import { join } from "node:path";
import { describe, test } from "node:test";
import { createReact, loadClient } from "../../../tests/helpers/client-sandbox.ts";
import { APP_ID_RULE, fakeClient, message } from "../../../tests/helpers/contributions.ts";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const root = join(import.meta.dirname, "..");

function loadEntry() {
  const { react } = createReact();
  const globals = { console: { warn() {}, error() {}, log() {} } };
  const toolbox = loadClient<Any>("client/toolbox/index.tsx", [], { root, react, globals, modules: { "./strings": { toolboxText: message } } });
  const entry = loadClient<Any>("index.client.tsx", [], { root, react, globals, modules: { "./client/toolbox": toolbox } });
  return entry.default as (client: unknown) => () => void;
}

describe("Atrium Toolbox: contributed ids follow the app's rule (R-1)", () => {
  test("every screen, slash command and Command Center item passes it, and none throws", () => {
    const { client, contributions } = fakeClient();
    assert.doesNotThrow(() => loadEntry()(client));
    assert.ok(contributions.length >= 7, `only ${contributions.length} contributions were seen`);
    for (const { method, field, value } of contributions) {
      assert.match(String(value), APP_ID_RULE, `${method}.${field} = ${JSON.stringify(value)}`);
    }
  });

  test("the whole surface is there: /mcp and /plugins screens, slash commands and Command Center items", () => {
    const { client, contributions } = fakeClient();
    loadEntry()(client);
    const idsOf = (method: string) => contributions.filter((c) => c.method === method).map((c) => c.value).sort();
    assert.deepEqual(idsOf("addScreen"), ["mcp", "plugins"]);
    assert.deepEqual(idsOf("addSlashCommand"), ["mcp", "plugin", "plugins"]);
    assert.deepEqual(idsOf("addCommandCenterItem"), ["toolbox-mcp", "toolbox-plugins"]);
  });

  test("ids are unique within each kind of contribution", () => {
    const { client, contributions } = fakeClient();
    loadEntry()(client);
    const keys = contributions.map((c) => `${c.method}:${c.value}`);
    assert.equal(new Set(keys).size, keys.length);
  });

  test("the cleanup removes every contribution", () => {
    const { client, contributions, removed } = fakeClient();
    loadEntry()(client)();
    assert.deepEqual([...removed].sort(), contributions.map((c) => `${c.method}:${c.value}`).sort());
  });

  test("no contribution method outside the ones audited here slips in unchecked", () => {
    const { client, contributions } = fakeClient();
    loadEntry()(client);
    const audited = new Set(["addScreen", "addSlashCommand", "addCommandCenterItem"]);
    for (const { method } of contributions) assert.ok(audited.has(method), `${method} is new: check its id rule`);
  });

  test("a refused registration fails loudly instead of leaving half a toolbox", () => {
    const { client } = fakeClient({ refuse: (method) => method === "addScreen" });
    assert.throws(() => loadEntry()(client), /refused addScreen/);
  });
});
