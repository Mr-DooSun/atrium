// Team tools for sessions on a host without Atrium. Plugin tools reach only this daemon's agents,
// so a remote session writes its calls as tagged JSON in its reply. When the turn has ended,
// Atrium reads that session's own timeline, runs each call through the same scoped tool (and the
// same checks), and sends the results back as the session's next message. Only the session's own
// reply is read, so a call always acts as the session that wrote it.
import { z } from "zod";
import type { AgentToolContext, AgentToolDefinition, AgentToolResult } from "@getpaseo/plugin/server";

export const CALL_OPEN = "<atrium-team-call>";
export const CALL_CLOSE = "</atrium-team-call>";
export const MAX_CALLS_PER_TURN = 8;
const MAX_CALL_BYTES = 64 * 1024;
const MAX_RESULT_CHARS = 12_000;
/** A briefing comes as one message here, because every further page would cost another turn. */
export const MAX_BRIEFING_CHARS = 40_000;
const BRIEFING = "team_briefing";
/** Prefix of the message carrying call results. Deterministic per turn, so a retry is the same message. */
export const CALL_RESULTS_PREFIX = "atrium-team-calls-";

export type TeamCall = { tool: string; input: unknown } | { error: string };

function schemaText(tool: AgentToolDefinition): string {
  try { return JSON.stringify(z.toJSONSchema(tool.input, { io: "input", unrepresentable: "any" })); }
  catch { return "{}"; }
}

/** Appended to a remote session's launch prompt. */
export function teamCallGuide(tools: readonly AgentToolDefinition[]): string {
  return [
    "[Atrium team tools on this host]",
    "This session runs on a host without Atrium, so the team tools named in these instructions are not in your tool list. " +
      `Call one by writing a block on its own line in your reply, exactly like ${CALL_OPEN}{"tool":"team_roster","input":{}}${CALL_CLOSE} ` +
      `with one plain JSON object per block (no code fence) and at most ${MAX_CALLS_PER_TURN} blocks per turn. ` +
      "Atrium runs them in order after your turn ends and sends the results as your next message, so write your calls, then end your turn and wait for the results before relying on them. " +
      "Write these blocks only to call a team tool, never in examples or quotes. Other tools you have work as usual. " +
      "File paths of goal images in these instructions are on another computer and cannot be opened here; when the images were sent, they are attached to your first message.",
    "Team tools (name, description, input JSON schema):",
    ...tools.map(tool => `- ${tool.name}: ${tool.description}\n  input: ${schemaText(tool)}`),
  ].join("\n");
}

/** The same after a compaction, when the session has used the tools before: what each is for in one sentence. */
export function shortTeamCallGuide(tools: readonly AgentToolDefinition[]): string {
  return [
    `[Atrium team tools on this host] Call a team tool by writing a block on its own line in your reply, like ${CALL_OPEN}{"tool":"team_tasks","input":{}}${CALL_CLOSE} (plain JSON, no code fence, at most ${MAX_CALLS_PER_TURN} per turn), then end your turn. The results are your next message.`,
    ...tools.map(tool => `- ${tool.name}: ${/^.*?\.(?= |$)/.exec(tool.description)?.[0] ?? tool.description} input: ${schemaText(tool).replace(/"\$schema":"[^"]*",?|,?"additionalProperties":false/g, "")}`),
  ].join("\n");
}

/** The calls in a reply, in order. Text outside the blocks is ignored. */
/** Where code fences are open, so a block shown inside one is never run. */
function fencedRanges(text: string): [number, number][] {
  const ranges: [number, number][] = [];
  const fence = /^[ \t]*```.*$/gm;
  let open: number | null = null;
  for (let match = fence.exec(text); match; match = fence.exec(text)) {
    if (open === null) open = match.index;
    else { ranges.push([open, match.index + match[0].length]); open = null; }
  }
  if (open !== null) ranges.push([open, text.length]);
  return ranges;
}

/** A call opens its own line (after optional spaces), outside code fences: a block quoted inside
 * a sentence, a "> " quote or a fenced example is text, not a call. */
function isCallStart(text: string, index: number, fences: readonly [number, number][]): boolean {
  const lineStart = text.lastIndexOf("\n", index - 1) + 1;
  if (text.slice(lineStart, index).trim() !== "") return false;
  return !fences.some(([from, to]) => index > from && index < to);
}

export function extractTeamCalls(text: string): TeamCall[] {
  const calls: TeamCall[] = [];
  const fences = fencedRanges(text);
  let from = 0;
  for (;;) {
    const start = text.indexOf(CALL_OPEN, from);
    if (start < 0) break;
    if (!isCallStart(text, start, fences)) { from = start + CALL_OPEN.length; continue; }
    const end = text.indexOf(CALL_CLOSE, start + CALL_OPEN.length);
    if (end < 0) { calls.push({ error: "unclosed-block" }); break; }
    from = end + CALL_CLOSE.length;
    if (calls.length >= MAX_CALLS_PER_TURN) { calls.push({ error: "too-many-calls" }); break; }
    const body = text.slice(start + CALL_OPEN.length, end).trim();
    if (body.length > MAX_CALL_BYTES) { calls.push({ error: "call-too-large" }); continue; }
    let parsed: unknown;
    try { parsed = JSON.parse(body); }
    catch { calls.push({ error: "invalid-json" }); continue; }
    const call = z.object({ tool: z.string().min(1), input: z.unknown().optional() }).safeParse(parsed);
    calls.push(call.success ? { tool: call.data.tool, input: call.data.input ?? {} } : { error: "invalid-call" });
  }
  return calls;
}

export interface TeamCallResult { tool: string | null; result: AgentToolResult }

/** Runs each call through its scoped tool. A tool that is not offered to this session is refused. */
export async function runTeamCalls(calls: readonly TeamCall[], tools: readonly AgentToolDefinition[], context: AgentToolContext): Promise<TeamCallResult[]> {
  const results: TeamCallResult[] = [];
  for (const call of calls) {
    if ("error" in call) { results.push({ tool: null, result: { isError: true, structuredContent: { status: "error", code: call.error } } }); continue; }
    const tool = tools.find(candidate => candidate.name === call.tool);
    if (!tool) { results.push({ tool: call.tool, result: { isError: true, structuredContent: { status: "error", code: "unknown-tool" } } }); continue; }
    const input = tool.input.safeParse(call.input);
    if (!input.success) {
      const issues = input.error.issues.slice(0, 5).map(issue => `${issue.path.join(".") || "input"}: ${issue.message}`);
      results.push({ tool: call.tool, result: { isError: true, structuredContent: { status: "error", code: "invalid-input", issues } } });
      continue;
    }
    try { results.push({ tool: call.tool, result: await tool.execute(input.data, context) }); }
    catch { results.push({ tool: call.tool, result: { isError: true, structuredContent: { status: "error", code: "invalid-team" } } }); }
  }
  return results;
}

/** The message that answers a turn's calls. */
export function formatTeamCallResults(results: readonly TeamCallResult[]): string {
  const lines = results.map((entry, index) => {
    let body = JSON.stringify(entry.result.structuredContent ?? entry.result.text ?? null);
    const max = entry.tool === BRIEFING ? MAX_BRIEFING_CHARS : MAX_RESULT_CHARS;
    if (body.length > max) body = body.slice(0, max) + "…(cut)";
    return `${index + 1}. ${entry.tool ?? "(unreadable call)"}${entry.result.isError ? " failed" : ""}: ${body}`;
  });
  return ["[Atrium team tool results]", ...lines,
    "Continue from these results. To call team tools again, write new blocks and end your turn."].join("\n");
}
