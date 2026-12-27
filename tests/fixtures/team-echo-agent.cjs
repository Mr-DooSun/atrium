// A deterministic ACP provider, not an AI agent. No real provider or credentials are used.
const readline = require("node:readline");
const { randomUUID } = require("node:crypto");
const { spawnSync } = require("node:child_process");
const { readFileSync, renameSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const port = process.argv[2];
const sessions = new Map();
const permissionRequests = new Map();
const send = value => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...value }) + "\n");

async function callMcp(servers, name, args) {
  const server = servers.find(candidate => candidate.name === "paseo" && candidate.type === "http");
  const url = new URL(server?.url);
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || url.port !== port || url.username || url.password) {
    throw new Error("Fixture MCP must remain on the isolated daemon");
  }
  // The daemon injects its own temporary MCP authorization header; keep it in memory only.
  const headers = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
  if (Array.isArray(server.headers)) {
    for (const header of server.headers) headers[header.name] = header.value;
  } else Object.assign(headers, server.headers ?? {});
  let sequence = 0;
  async function rpc(method, params, notification = false) {
    const id = ++sequence;
    const response = await fetch(url, {
      method: "POST", headers, redirect: "error",
      body: JSON.stringify({ jsonrpc: "2.0", method, ...(notification ? {} : { id }), params }),
      signal: AbortSignal.timeout(20_000),
    });
    const session = response.headers.get("mcp-session-id");
    if (session) headers["mcp-session-id"] = session;
    if (!response.ok) throw new Error("Fixture MCP HTTP failure");
    if (notification || response.status === 202) return;
    if (response.headers.get("content-type")?.includes("application/json")) return response.json();
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let pending = "";
    try {
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        pending += decoder.decode(chunk.value, { stream: true });
        const lines = pending.split(/\r?\n/);
        pending = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.startsWith("data:")) continue;
          const parsed = JSON.parse(line.slice(5).trim());
          if (parsed.id === id) return parsed;
        }
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
    throw new Error("Fixture MCP response missing");
  }
  await rpc("initialize", {
    protocolVersion: "2025-03-26", capabilities: {},
    clientInfo: { name: "atrium-fixture", version: "1" },
  });
  await rpc("notifications/initialized", {}, true);
  const list = await rpc("tools/list", {});
  if (!list?.result?.tools?.some(tool => tool.name === name)) throw new Error("Fixture tool missing");
  const result = await rpc("tools/call", { name, arguments: args });
  if (result?.error || result?.result?.isError) throw new Error("Fixture tool failed");
  return result.result.structuredContent;
}

/** What a session does that finds its packages gone (scripts/team-reclaim-smoke.mjs): reads the line in
 * the tool's answer, then the notice, and installs again. Only these two commands are ever run. */
async function restoreEnvironments(answer) {
  const folder = process.env.TMPDIR;
  const commands = [...readFileSync(join(folder, "ATRIUM-REMOVED.md"), "utf8").matchAll(/^- Install again: `cd (\S+) && (uv sync --frozen --python [\d.]+|npm ci)`/gm)].map(match => ({ cwd: match[1], command: match[2] }));
  const failed = commands.filter(({ cwd, command }) => !cwd.startsWith(folder + "/") ||
    spawnSync(command.split(" ")[0], [...command.split(" ").slice(1), "--offline"], { cwd, stdio: "ignore", timeout: 60_000 }).status !== 0);
  writeFileSync(join(folder, "restored.tmp"), JSON.stringify({ told: answer?.removedEnvironments, commands, failed }));
  renameSync(join(folder, "restored.tmp"), join(folder, "restored.json"));
}

async function prompt(sent, servers) {
  // Atrium adds its note about the team's temporary folder after the request (teamTempNote).
  const text = sent.replace(/\n\nTemporary files: this team's own temporary folder is [^\n]*$/, "");
  // Only fixed, harmless requests are accepted. Never interpret arbitrary prompt content.
  const isRevision = text === "fixture revise" || (text.startsWith("The user requests changes to the team draft for review (not execution).") &&
    text.endsWith("\n\nUser request:\n\nfixture revise"));
  const uiPlan = text.startsWith("You are a team composition planner for the user's authorized software project, not an implementation agent.") &&
    text.endsWith("\n\nGoal: Atrium UX browser fixture");
  // Give the browser smoke time to visit the directory and fold the project during planning.
  if (uiPlan) await new Promise(resolve => setTimeout(resolve, 12_000));
  const planner = text.startsWith("You are a team composition planner for the user's authorized software project, not an implementation agent.");
  // A goal that needs an answer first: ask when the prompt allows it, propose otherwise.
  const uiAsk = planner && text.endsWith("\n\nGoal: Atrium question fixture");
  const answered = text.startsWith("The user answered your questions.") || text.startsWith("The user chose to continue without answering your questions.");
  if (uiAsk && text.includes("team_ask_user")) {
    await callMcp(servers, "team_ask_user", { questions: [
      { question: "어느 화면까지 이번 작업에 넣을까요?", multiple: true, options: [
        { label: "웹", description: "데스크톱과 모바일 브라우저" }, { label: "iOS 앱", description: "TestFlight 배포까지" }, { label: "Android 앱" }] },
      { question: "기존 설정 화면의 동작을 바꿔도 되나요?", options: [
        { label: "그대로 유지", description: "새 화면만 추가합니다" }, { label: "바꿔도 됨", description: "정리하면서 기존 설정도 옮깁니다" }] },
      { question: "완료를 어떻게 확인하면 될까요?" },
    ] });
  } else if (text === "fixture propose" || isRevision || uiPlan || uiAsk || answered) {
    const roster = await callMcp(servers, "team_roster", {});
    const groups = roster?.result?.providerCatalog?.groups;
    if (roster?.result?.providerCatalog?.status !== "ready" || !groups?.some(group =>
      group.profiles.some(profile => profile.providerId === "fixture-a") &&
      group.models.some(model => model.id === "echo")) || !groups.some(group =>
      group.profiles.some(profile => profile.providerId === "fixture-b") &&
      group.models.some(model => model.id === "echo"))) throw new Error("Fixture provider catalog missing");
    await callMcp(servers, "team_propose", {
      // The lead must be chosen explicitly while the roster shows it unchosen (leaderAi null).
      ...(roster?.result?.leaderAi === null ? { leaderAi: { providerId: "fixture-a", modelId: "echo", thinkingOptionId: null, modeId: null } } : {}),
      leaderInstructions: "Coordinate fixture review",
      roles: [{
        id: "reviewer", name: "Reviewer", ...(uiPlan ? { staffing: "pool" } : {}), instructions: isRevision ? "Review fixture work and report test results" : "Review fixture work",
        ai: { providerId: "fixture-b", modelId: "echo", thinkingOptionId: null, modeId: null },
        permissions: { canDelegate: false, canCreateWorktree: false },
      }, ...(uiPlan ? [
        { id: "designer", name: "Product designer", instructions: "Design the fixture interface", ai: { providerId: "fixture-a", modelId: "echo", thinkingOptionId: null, modeId: null }, permissions: { canDelegate: true, canCreateWorktree: false } },
        { id: "engineer", name: "Frontend engineer", instructions: "Implement the fixture interface", ai: { providerId: "fixture-b", modelId: "echo", thinkingOptionId: null, modeId: null }, permissions: { canDelegate: false, canCreateWorktree: false } },
      ] : [])],
    });
  } else if (text === "fixture request member" || text === "fixture request member b" || text === "fixture request member c" || text === "fixture request member ui") {
    const suffix = text.endsWith(" b") ? "-b" : text.endsWith(" c") ? "-c" : text.endsWith(" ui") ? "-ui" : "";
    await callMcp(servers, "team_request_member", {
      requestId: "fixture-member" + suffix,
      roleId: "reviewer", task: "Review sample source",
      placement: { kind: "new-worktree", branch: "fixture/team-managed" + suffix, baseRef: "main" },
    });
  } else if (["fixture ui reviewer", "fixture ui designer", "fixture ui engineer"].includes(text)) {
    const role = text.split(" ").at(-1);
    await callMcp(servers, "team_request_member", {
      requestId: "browser-fixture-" + role, roleId: role, task: "Verify the synthetic " + role + " task",
      placement: { kind: "inherit" },
    });
  } else if (text === "fixture ui nested") {
    await callMcp(servers, "team_request_member", {
      requestId: "browser-fixture-nested", roleId: "reviewer", task: "Verify nested delegation",
      placement: { kind: "inherit" },
    });
  } else if (text === "fixture ui running") {
    await new Promise(resolve => setTimeout(resolve, 4500));
  } else if (text === "fixture restore environments") {
    await restoreEnvironments(await callMcp(servers, "team_tasks", {}));
  } else if (text === "fixture complete") {
    await callMcp(servers, "team_report_completion", { report: "Fixture team completed." });
  }
}

readline.createInterface({ input: process.stdin }).on("line", async line => {
  let id;
  try {
    const input = JSON.parse(line);
    ({ id } = input);
    const { method, params } = input;
    if (id === undefined) return;
    if (method === undefined && permissionRequests.has(id)) {
      const resolve = permissionRequests.get(id);
      permissionRequests.delete(id);
      resolve(input.result);
      return;
    }
    if (method === "initialize") {
      send({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true }, authMethods: [] } });
    } else if (method === "session/new") {
      const sessionId = randomUUID();
      sessions.set(sessionId, params.mcpServers ?? []);
      // Claude-style session modes so profile switches can be checked for mode retention.
      send({ id, result: { sessionId, models: {
        currentModelId: "echo", availableModels: [{ modelId: "echo", name: "Fixture echo" }, { modelId: "echo-large", name: "Fixture echo large" }],
      }, modes: {
        currentModeId: "default", availableModes: [
          { id: "plan", name: "Plan" }, { id: "default", name: "Always ask" }, { id: "bypassPermissions", name: "Bypass" },
        ],
      } } });
    } else if (method === "session/load") {
      sessions.set(params.sessionId, params.mcpServers ?? []);
      send({ id, result: {} });
    } else if (method === "session/prompt") {
      const text = (params.prompt ?? []).map(part => part.text ?? "").join("\n");
      if (text === "fixture permission") {
        const permissionId = "fixture-permission-" + randomUUID();
        await new Promise(resolve => {
          permissionRequests.set(permissionId, resolve);
          send({ id: permissionId, method: "session/request_permission", params: {
            sessionId: params.sessionId,
            toolCall: { toolCallId: permissionId, title: "Review fixture sample", kind: "read", status: "pending", rawInput: { path: "sample.txt" } },
            options: [
              { optionId: "allow", name: "Allow fixture review", kind: "allow_once" },
              { optionId: "deny", name: "Deny fixture review", kind: "reject_once" },
            ],
          } });
        });
      } else await prompt(text, sessions.get(params.sessionId) ?? []);
      send({ method: "session/update", params: { sessionId: params.sessionId, update: {
        sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Fixture response." },
      } } });
      send({ id, result: { stopReason: "end_turn" } });
    } else send({ id, result: {} });
  } catch {
    // Do not copy incoming authorization headers or arbitrary error details into ACP logs.
    if (id !== undefined) send({ id, error: { code: -32603, message: "Fixture request failed" } });
  }
});
