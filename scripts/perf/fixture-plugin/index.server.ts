// Fake provider for scripts/perf. Every session lives in this one plugin process, so hundreds of
// sessions need no CLI and no account. Sessions act on fixed "perf:" prompts and on perf.emit.
import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const CAPS = ["prompt.message", "session.persistence", "session.subsession", "session.configure", "permission"];
const model = { id: "perf", label: "Perf", isDefault: true };
type Session = { id: string; cwd: string; title: string; mcp: Any; turn: number; seq: number; children: string[]; emit(event: Any): void };
const sessions = new Map<string, Session>();
let serial = 0;

function item(session: Session, text: string, type = "assistant_message") {
  session.emit({ type: "timeline.item", sessionId: session.id, item: { id: `i${session.seq++}`, type, text }, timestamp: new Date().toISOString() });
}
async function mcpCall(session: Session, name: string, args: Any) {
  const server = Object.values(session.mcp ?? {}).find((s: Any) => s.type === "http" && s.url.startsWith("http://127.0.0.1:")) as Any;
  if (!server) throw new Error("No local MCP server");
  const headers: Any = { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...server.headers };
  let id = 0;
  const call = async (method: string, params: Any, note = false) => {
    const response = await fetch(server.url, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", method, params, ...(note ? {} : { id: ++id }) }) });
    const sid = response.headers.get("mcp-session-id");
    if (sid) headers["mcp-session-id"] = sid;
    const text = await response.text();
    if (note || !text) return null;
    const line = text.split("\n").filter(l => l.startsWith("data:")).pop();
    return JSON.parse(line ? line.slice(5) : text);
  };
  await call("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "perf", version: "1" } });
  await call("notifications/initialized", {}, true);
  return (await call("tools/call", { name, arguments: args }))?.result;
}
function openChildren(session: Session, n: number) {
  for (let k = 0; k < n; k++) {
    const id = `${session.id}:c${serial++}`;
    const toolCallId = "tool-" + id;
    session.emit({ type: "timeline.item", sessionId: session.id, timestamp: new Date().toISOString(), item: { id: `i${session.seq++}`, type: "tool_call", callId: toolCallId, name: "Task",
      status: "running", error: null, detail: { type: "sub_agent", subAgentType: "explorer", description: `Synthetic subtask ${k + 1}`, log: "" } } });
    session.children.push(id);
    session.emit({ type: "session.opened", sessionId: id, parentSessionId: session.id, toolCallId, capabilities: CAPS, restoration: "parent", title: "explorer", description: `Synthetic subtask ${k + 1}`, cwd: session.cwd });
    session.emit({ type: "session.ready", sessionId: id });
    session.emit({ type: "session.turn", sessionId: id, turnId: "t0", state: "started" });
  }
}
const control = defineRpc({
  name: "perf.emit",
  input: z.object({ title: z.string(), kind: z.enum(["text", "stream", "exchange", "child-update", "child-finish", "open-children", "tool"]), count: z.number().int().positive().default(1), gapMs: z.number().default(0), tool: z.object({ name: z.string(), args: z.any() }).optional() }),
  output: z.object({ ok: z.boolean(), ms: z.number().optional(), result: z.any().optional() }),
});

export default function contribute(server: Any) {
  server.registerProvider({
    id: "perf", label: "Perf fixture", catalogRefresh: "on_demand",
    async status() { return { available: true }; },
    async connect({ capabilities }: Any) {
      const listeners = new Set<(event: Any) => void>();
      const emit = (event: Any) => { for (const listener of listeners) listener(event); };
      const own = new Set<string>();
      return {
        version: 1, capabilities: CAPS.filter(c => capabilities.includes(c)),
        onEvent(listener: Any) { listeners.add(listener); return () => { listeners.delete(listener); }; },
        async close() { for (const id of own) sessions.delete(id); },
        async send(input: Any) {
          if (input.type === "catalog") return emit({ type: "catalog", requestId: input.requestId, catalog: { models: [model], modes: [], defaultModel: "perf" } });
          if (input.type === "session.open") {
            const session: Session = { id: input.sessionId, cwd: input.config.cwd, title: input.config.title ?? "", mcp: input.config.mcpServers, turn: 0, seq: 0, children: [], emit };
            sessions.set(session.id, session); own.add(session.id);
            emit({ type: "session.opened", requestId: input.requestId, sessionId: session.id, capabilities: CAPS, restoration: "core", persistence: input.persistence ?? { version: 1, data: { id: session.id } }, title: session.title, cwd: session.cwd });
            emit({ type: "session.config", sessionId: session.id, config: { model: "perf", models: [model], modes: [], thinkingOptions: [] } });
            return emit({ type: "session.ready", requestId: input.requestId, sessionId: session.id });
          }
          const session = sessions.get(input.sessionId);
          if (input.type === "session.close") { sessions.delete(input.sessionId); emit({ type: "session.closed", sessionId: input.sessionId }); return emit({ type: "request.completed", requestId: input.requestId }); }
          if (input.type === "session.interrupt") {
            if (session) emit({ type: "session.turn", sessionId: session.id, turnId: `t${session.turn}`, state: "canceled" });
            return emit({ type: "request.completed", requestId: input.requestId });
          }
          if (input.type === "session.configure") return emit({ type: "request.completed", requestId: input.requestId });
          if (input.type !== "session.prompt" || !session) return;
          const text = (input.prompt.input.content ?? []).map((part: Any) => part.text ?? "").join("\n");
          const turnId = `t${++session.turn}`;
          emit({ type: "session.prompt_result", sessionId: session.id, clientMessageId: input.prompt.clientMessageId, result: { type: "turn", turnId } });
          emit({ type: "session.turn", sessionId: session.id, turnId, state: "started" });
          void (async () => {
            let failed: string | null = null;
            try {
              const [, command, arg] = /perf:([a-z-]+)(?: ([\s\S]*))?$/.exec(text) ?? [];
              if (command === "history") for (let i = 0; i < Number(arg); i++) item(session, `Synthetic reply ${i + 1}. ` + "Lorem ipsum dolor sit amet. ".repeat(6), i % 4 === 3 ? "reasoning" : "assistant_message");
              else if (command === "children") { openChildren(session, Number(arg)); item(session, "Subagents started."); }
              else if (command === "tool") { const { name, args } = JSON.parse(arg); const result = await mcpCall(session, name, args); if (!result || result.isError) failed = JSON.stringify(result ?? null).slice(0, 300); item(session, "Tool done."); }
              else if (command === "work") { // text pieces and tool runs together, like a session at work
                const end = Date.now() + Number(arg);
                for (let n = 0; Date.now() < end; n++) {
                  const id = `i${session.seq++}`;
                  let reply = "";
                  for (let i = 0; i < 12 && Date.now() < end; i++) { reply += `Piece ${i} of a reply with some ordinary words in it. `; emit({ type: "timeline.item", sessionId: session.id, timestamp: new Date().toISOString(), item: { id, type: "assistant_message", text: reply } }); await new Promise(resolve => setTimeout(resolve, 120)); }
                  const call = { id: `i${session.seq++}`, type: "tool_call", callId: `call-${session.id}-${session.seq}`, name: "Bash", error: null };
                  emit({ type: "timeline.item", sessionId: session.id, timestamp: new Date().toISOString(), item: { ...call, status: "running", detail: { type: "shell", command: `npm test -- part-${n}` } } });
                  await new Promise(resolve => setTimeout(resolve, 300));
                  emit({ type: "timeline.item", sessionId: session.id, timestamp: new Date().toISOString(), item: { ...call, status: "completed", detail: { type: "shell", command: `npm test -- part-${n}`, output: "ok 1 - synthetic line of output\n".repeat(60), exitCode: 0 } } });
                }
              }
              else if (command === "say") item(session, String(arg));
              else if (command === "hold") { await new Promise(resolve => setTimeout(resolve, Number(arg))); item(session, "Held."); }
              else item(session, "Synthetic reply.");
            } catch (error) { failed = String(error); }
            if (failed) console.error("perf fixture: " + failed);
            emit({ type: "session.turn", sessionId: session.id, turnId, state: failed ? "failed" : "completed", ...(failed ? { error: { message: failed } } : {}) });
          })();
        },
      };
    },
  });
  server.handle(control, async ({ title, kind, count, gapMs, tool }: Any) => {
    const session = [...sessions.values()].find(s => s.title === title);
    if (!session) return { ok: false };
    if (kind === "tool") { // a team tool, called as this session's AI would
      const start = performance.now(), result = await mcpCall(session, tool.name, tool.args);
      return { ok: !!result && !result.isError, ms: performance.now() - start, result: result?.structuredContent ?? null };
    }
    if (kind === "open-children") openChildren(session, count);
    // A turn with finished replies and tool runs, sent live: clients keep each piece as it came.
    else if (kind === "exchange") {
      for (let i = 0; i < count; i++) {
        for (let k = 0; k < 3; k++) session.emit({ type: "timeline.item", sessionId: session.id, timestamp: new Date().toISOString(), item: { id: `i${session.seq++}`, type: "tool_call", callId: `call-${session.id}-${session.seq}`, name: "Bash",
          status: "completed", error: null, detail: { type: "shell", command: `echo step ${k + 1}`, output: "done", exitCode: 0 } } });
        const id = `i${session.seq++}`;
        let text = "";
        for (const part of [`## Reply ${i + 1}\n\n`, "Some **bold** text with `code` and a list:\n\n- first\n- second\n\n", "Lorem ipsum dolor sit amet. ".repeat(8)]) {
          text += part;
          session.emit({ type: "timeline.item", sessionId: session.id, timestamp: new Date().toISOString(), item: { id, type: "assistant_message", text } });
          await new Promise(resolve => setTimeout(resolve, gapMs));
        }
      }
    }
    // One reply growing by one piece at a time, as a model streams it.
    else if (kind === "stream") {
      const id = `i${session.seq++}`;
      let text = "";
      for (let i = 0; i < count; i++) {
        text += i % 12 === 11 ? "end of line.\n\n" : `word${i} `;
        session.emit({ type: "timeline.item", sessionId: session.id, timestamp: new Date().toISOString(), item: { id, type: "assistant_message", text } });
        await new Promise(resolve => setTimeout(resolve, gapMs));
      }
    }
    else for (let i = 0; i < count; i++) {
      if (kind === "text") item(session, `Live ${i}. `);
      else {
        const child = session.children[i % session.children.length];
        if (!child) return { ok: false };
        session.emit({ type: "session.turn", sessionId: child, turnId: "t0", state: kind === "child-finish" ? "completed" : "started" });
      }
      if (gapMs) await new Promise(resolve => setTimeout(resolve, gapMs));
    }
    return { ok: true };
  });
  return () => {};
}
