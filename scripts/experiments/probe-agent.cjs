// A deterministic ACP provider for the remote-team probe: records the MCP servers each session gets.
const readline = require("node:readline");
const { randomUUID } = require("node:crypto");
const { appendFileSync } = require("node:fs");
const out = process.argv[2];
const send = value => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...value }) + "\n");
const servers = new Map();
readline.createInterface({ input: process.stdin }).on("line", line => {
  let msg; try { msg = JSON.parse(line); } catch { return; }
  const { id, method, params } = msg;
  if (id === undefined) return;
  if (method === "initialize") send({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true }, authMethods: [] } });
  else if (method === "session/new" || method === "session/load") {
    const sessionId = params.sessionId ?? randomUUID();
    const list = (params.mcpServers ?? []).map(s => ({ name: s.name, type: s.type ?? (s.command ? "stdio" : "?"), url: s.url ?? null,
      headerNames: Array.isArray(s.headers) ? s.headers.map(h => h.name) : Object.keys(s.headers ?? {}) }));
    servers.set(sessionId, list);
    appendFileSync(out, JSON.stringify({ method, sessionId, mcpServers: list }) + "\n");
    send({ id, result: { sessionId } });
  } else if (method === "session/prompt") {
    send({ method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "probe ok" } } } });
    send({ id, result: { stopReason: "end_turn" } });
  } else send({ id, result: {} });
});
