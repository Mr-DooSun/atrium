import "./helpers/isolated-home.ts";
import assert from "node:assert/strict";
import { beforeEach, describe, test } from "node:test";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { computeChatLinks } from "../shared/chat/convert.ts";
import { clearOwnHostId } from "../server/core/host-id.ts";
import { registerChat } from "../server/chat.ts";
import { chatLinks } from "../shared/chat/rpc.ts";

type Agent = { id: string; labels: Record<string, string> };
const agent = (id: string, parent?: string, server?: string): Agent => ({
  id,
  labels: { ...(parent ? { "paseo.parent-agent-id": parent } : {}), ...(server ? { "paseo.parent-server-id": server } : {}) },
});

describe("computeChatLinks and a parent on another host", () => {
  test("a parent label naming another server is not this daemon's same-id agent", () => {
    // `root` exists here too, but the child's parent is srv_b's `root`.
    const agents = [agent("root"), agent("child", "root", "srv_b")];
    assert.deepEqual(computeChatLinks(["child", "root"], agents, "srv_a"), [
      { agentId: "child", parentAgentId: null, rootAgentId: "child", childAgentIds: [] },
      { agentId: "root", parentAgentId: null, rootAgentId: "root", childAgentIds: [] },
    ]);
  });

  test("an absent server label, or this daemon's own id, links as before", () => {
    const agents = [agent("root"), agent("a", "root"), agent("b", "root", "srv_a"), agent("c", "root", " srv_a "), agent("d", "root", "  ")];
    const links = computeChatLinks(["root"], agents, "srv_a");
    assert.deepEqual(links[0].childAgentIds, ["a", "b", "c", "d"]);
    assert.equal(computeChatLinks(["a"], agents, null)[0].parentAgentId, "root");
  });

  test("with the daemon's own id unknown, a server label cannot be matched and is left unlinked", () => {
    const agents = [agent("root"), agent("child", "root", "srv_a")];
    assert.equal(computeChatLinks(["child"], agents, null)[0].parentAgentId, null);
  });
});

describe("chat.links handler", () => {
  const handlers = new Map<string, (input: unknown, context: unknown) => Promise<unknown>>();
  registerChat({ handle(contract: { name: string }, h: never) { handlers.set(contract.name, h); } } as unknown as PluginServerContext);
  beforeEach(clearOwnHostId);
  const ask = (self: string | null, agents: Agent[]) => handlers.get(chatLinks.name)!(
    chatLinks.input.parse({ agentIds: ["child"] }),
    { paseo: {
      hosts: { list: async () => (self === null ? {} : { self: { serverId: self } }) },
      agents: { list: async () => ({ entries: agents.map((a) => ({ agent: a })), pageInfo: { nextCursor: null } }) },
    } },
  ) as Promise<{ links: { parentAgentId: string | null }[] }>;

  test("uses the daemon's own host id to tell a remote parent from a local one", async () => {
    const agents = [agent("root"), agent("child", "root", "srv_b")];
    assert.equal((await ask("srv_a", agents)).links[0].parentAgentId, null);
    clearOwnHostId();
    assert.equal((await ask("srv_b", agents)).links[0].parentAgentId, "root");
  });
});
