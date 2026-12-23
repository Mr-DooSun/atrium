// A deterministic ACP provider for scripts/experiments/remote-team-e2e.mjs, not an AI agent. It runs
// on a daemon without Atrium, so it calls team tools the way Atrium tells remote sessions to: as
// tagged JSON in its reply. Every prompt it receives is logged (shortened) for the script to read.
const readline = require("node:readline");
const { randomUUID } = require("node:crypto");
const { appendFileSync } = require("node:fs");
const log = process.argv[2];
const send = value => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...value }) + "\n");
const call = (tool, input) => `<atrium-team-call>${JSON.stringify({ tool, input })}</atrium-team-call>`;
const ai = { providerId: "remote-echo", modelId: "echo", thinkingOptionId: null, modeId: null };

function reply(text) {
  if (text.includes("[Atrium team tool results]")) return "Noted the results.";
  if (text.startsWith("You are a team composition planner")) {
    if (!text.includes("[Atrium team tools on this host]")) return "No call guide was given.";
    return "Reading the roster, then proposing.\n" + call("team_roster", {}) + "\n" + call("team_propose", {
      leaderInstructions: "Coordinate the fixture work.", leaderAi: ai, singleFamilyReason: "Only one provider exists in this fixture.",
      roles: [{ id: "worker", name: "Worker", instructions: "Do the fixture task.", ai, permissions: { canDelegate: false, canCreateWorktree: false } }],
    });
  }
  if (text.startsWith("[atrium:team-operations:v1]") && text.includes("[Atrium team tools on this host]")) {
    return "Work is done.\n" + call("team_report_completion", { report: "Fixture work finished." });
  }
  return "ok";
}

readline.createInterface({ input: process.stdin }).on("line", line => {
  let msg; try { msg = JSON.parse(line); } catch { return; }
  const { id, method, params } = msg;
  if (id === undefined) return;
  if (method === "initialize") send({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true }, authMethods: [] } });
  else if (method === "session/new" || method === "session/load") send({ id, result: { sessionId: params.sessionId ?? randomUUID() } });
  else if (method === "session/prompt") {
    const text = (params.prompt ?? []).filter(part => part.type === "text").map(part => part.text).join("\n");
    const images = (params.prompt ?? []).filter(part => part.type === "image").length;
    const answer = reply(text);
    appendFileSync(log, JSON.stringify({ head: text.slice(0, 80), guide: text.includes("[Atrium team tools on this host]"), images, answer: answer.slice(0, 60) }) + "\n");
    send({ method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: answer } } } });
    send({ id, result: { stopReason: "end_turn" } });
  } else send({ id, result: {} });
});
