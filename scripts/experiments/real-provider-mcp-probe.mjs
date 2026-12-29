// Experiment 2 with real providers: does an agent created with `config.mcpServers` (http + header)
// actually reach that MCP server? Runs a throwaway MCP server on 127.0.0.1, starts one hidden
// (background) agent per provider on the local daemon with a single fixed prompt, then archives them.
// Usage: node scripts/experiments/real-provider-mcp-probe.mjs claude/claude-sonnet-5-5:bypassPermissions codex/gpt-5.6-luna:full-access
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { createPaseoClient } from "@getpaseo/client";
import { markDisposable } from "../lib/disposable.mjs";

const token = randomUUID();
const seen = [];
const server = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const authorized = req.headers.authorization === `Bearer ${token}`;
  let msg; try { msg = JSON.parse(body); } catch { res.writeHead(400).end(); return; }
  seen.push({ path: req.url, method: msg.method, authorized, tool: msg.params?.name });
  if (!authorized) { res.writeHead(401).end(); return; }
  if (msg.id === undefined) { res.writeHead(202).end(); return; }
  const reply = result => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result })); };
  if (msg.method === "initialize") reply({ protocolVersion: msg.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "atrium-probe", version: "0" } });
  else if (msg.method === "tools/list") reply({ tools: [{ name: "probe_ping", description: "Returns a fixed word. Call it when asked to ping the probe.", inputSchema: { type: "object", properties: {} } }] });
  else if (msg.method === "tools/call") reply({ content: [{ type: "text", text: "pong" }] });
  else reply({});
});
await new Promise(ok => server.listen(0, "127.0.0.1", ok));
const url = `http://127.0.0.1:${server.address().port}/mcp`;

const sdk = createPaseoClient({ url: "ws://127.0.0.1:6767/ws", reconnect: { enabled: false } });
await sdk.connect();
const cwd = markDisposable(await mkdtemp(join(tmpdir(), "atrium-mcp-probe-")));
const results = {};
const created = [];
try {
  for (const spec of process.argv.slice(2)) {
    const [provider, modeId] = spec.split(":");
    const start = seen.length;
    try {
      const agent = await sdk.agents.create({
        cwd, title: "MCP probe", background: true, labels: { "atrium.probe": "mcp" },
        prompt: "Call the tool probe_ping (from the MCP server atrium-probe) exactly once, then reply with only its result. Do nothing else.",
        config: { provider, ...(modeId ? { modeId } : {}), mcpServers: { "atrium-probe": { type: "http", url, headers: { Authorization: `Bearer ${token}` } } } },
      });
      created.push(agent);
      for (let i = 0; i < 90 && !seen.slice(start).some(s => s.method === "tools/call"); i++) await delay(2000);
      const mine = seen.slice(start);
      results[provider] = { connected: mine.some(s => s.method === "initialize"), authorized: mine.length > 0 && mine.every(s => s.authorized),
        listed: mine.some(s => s.method === "tools/list"), called: mine.some(s => s.method === "tools/call" && s.tool === "probe_ping") };
    } catch (e) { results[provider] = { error: String(e?.message ?? e).slice(0, 200) }; }
  }
} finally {
  for (const agent of created) { try { await agent.archive(); } catch {} }
  await sdk.close?.();
  server.close();
  await rm(cwd, { recursive: true, force: true }).catch(() => {});
  console.log(JSON.stringify(results, null, 2));
  process.exit(0);
}
