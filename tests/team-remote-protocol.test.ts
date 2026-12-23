import { test } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { defineAgentTool } from "@getpaseo/plugin/server";
import { CALL_CLOSE, CALL_OPEN, MAX_CALLS_PER_TURN, extractTeamCalls, formatTeamCallResults, runTeamCalls, teamCallGuide } from "../server/team/remote-protocol.ts";

const block = (body: string) => CALL_OPEN + body + CALL_CLOSE;

test("calls are read in order from their own lines, text outside blocks ignored", () => {
  const text = "I will ask.\n" + block('{"tool":"team_roster","input":{}}') + "\nthen\n  " +
    block('{"tool":"team_message","input":{"sessionId":"s1","message":"hi","messageId":"m1"}}');
  assert.deepEqual(extractTeamCalls(text), [
    { tool: "team_roster", input: {} },
    { tool: "team_message", input: { sessionId: "s1", message: "hi", messageId: "m1" } },
  ]);
  assert.deepEqual(extractTeamCalls("no calls here"), []);
});

test("broken, missing-input and excess calls are reported, never guessed", () => {
  assert.deepEqual(extractTeamCalls(block("not json")), [{ error: "invalid-json" }]);
  assert.deepEqual(extractTeamCalls(block('{"input":{}}')), [{ error: "invalid-call" }]);
  assert.deepEqual(extractTeamCalls(block('{"tool":"team_roster"}')), [{ tool: "team_roster", input: {} }]);
  assert.deepEqual(extractTeamCalls(CALL_OPEN + '{"tool":"x"}'), [{ error: "unclosed-block" }]);
  const many = extractTeamCalls(Array.from({ length: MAX_CALLS_PER_TURN + 2 }, () => block('{"tool":"t"}')).join("\n"));
  assert.equal(many.length, MAX_CALLS_PER_TURN + 1);
  assert.deepEqual(many.at(-1), { error: "too-many-calls" });
});

test("calls run through the offered tools only, with input validated first", async () => {
  const seen: unknown[] = [];
  const tool = defineAgentTool({
    name: "team_message", description: "Send.",
    input: z.strictObject({ sessionId: z.string(), message: z.string().min(1) }),
    execute: (input) => { seen.push(input); return { structuredContent: { status: "saved" } }; },
  });
  const results = await runTeamCalls([
    { tool: "team_message", input: { sessionId: "s", message: "hello" } },
    { tool: "team_message", input: { sessionId: "s", message: "" } },
    { tool: "team_propose", input: {} },
    { error: "invalid-json" },
  ], [tool], {} as never);
  assert.deepEqual(seen, [{ sessionId: "s", message: "hello" }]);
  assert.deepEqual(results.map(entry => [entry.tool, entry.result.isError ?? false, (entry.result.structuredContent as { code?: string }).code]),
    [["team_message", false, undefined], ["team_message", true, "invalid-input"], ["team_propose", true, "unknown-tool"], [null, true, "invalid-json"]]);
  const message = formatTeamCallResults(results);
  assert.match(message, /^\[Atrium team tool results\]/);
  assert.match(message, /3\. team_propose failed: .*unknown-tool/);
});

test("a tool that throws reports a typed failure, not its error text", async () => {
  const tool = defineAgentTool({ name: "t", description: "d", input: z.strictObject({}), execute: () => { throw new Error("/secret/path"); } });
  const [result] = await runTeamCalls([{ tool: "t", input: {} }], [tool], {} as never);
  assert.doesNotMatch(JSON.stringify(result), /secret/);
});

test("the guide names every tool with its input schema and the block syntax", () => {
  const guide = teamCallGuide([defineAgentTool({ name: "team_roster", description: "Read the roster.", input: z.strictObject({}), execute: () => ({}) })]);
  assert.ok(guide.includes(CALL_OPEN) && guide.includes(CALL_CLOSE));
  assert.match(guide, /- team_roster: Read the roster\.\n {2}input: \{/);
  // The guide's example sits inside a sentence, so even quoted back it is not a call.
  assert.equal(extractTeamCalls(guide).length, 0);
});

test("a block inside a sentence, a quote or a code fence is not a call", () => {
  const call = block('{"tool":"team_roster","input":{}}');
  assert.deepEqual(extractTeamCalls("The member wrote " + call + " earlier."), []);
  assert.deepEqual(extractTeamCalls("> " + call), []);
  assert.deepEqual(extractTeamCalls("Example:\n```\n" + call + "\n```\n"), []);
  assert.deepEqual(extractTeamCalls("```\nopen fence\n" + call), []);
  assert.equal(extractTeamCalls("```\nx\n```\n" + call).length, 1);
});
