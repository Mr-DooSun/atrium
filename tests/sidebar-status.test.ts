import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { join } from "node:path";
import ts from "typescript";
import { findAll, loadClient } from "./helpers/client-sandbox.ts";
import { backgroundCount } from "../client/subagent-rows-logic.ts";

// Node cannot parse React Native's Flow sources. Compile the actual module and stub its UI-only imports.
const source = readFileSync(join(process.cwd(), "client/marks.tsx"), "utf8");
const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
const exports: typeof import("../client/marks.tsx") = {} as never;
runInNewContext(js, { exports, require: (id: string) => id === "./subagent-rows-logic" ? { backgroundCount } : {}, Object });
const { agentBucket, isAgentTurnActive, isBusyBucket, mostUrgent, workspaceBucket } = exports;

test("permission waiting has priority over active status and propagates to folded marks", () => {
  const permission = { status: "running", requiresAttention: true, attentionReason: "permission" } as const;
  const bucket = agentBucket(permission);
  assert.equal(bucket, "needs_input");
  assert.equal(mostUrgent("running", bucket, "attention"), "needs_input");
  assert.equal([permission].filter((agent) => agentBucket(agent) === "running").length, 0);
  assert.equal(isAgentTurnActive(permission.status), true); // active turn remains ineligible for archive
  assert.equal(agentBucket({ ...permission, status: "error" }), "failed");
  assert.equal(agentBucket({ ...permission, requiresAttention: false }), "running");
  const subagent = { ...permission, requiresAttention: false };
  assert.equal(agentBucket(subagent, true), "needs_input");
  assert.equal(mostUrgent("running", agentBucket(subagent, true)), "needs_input");
  assert.equal(agentBucket(subagent, false), "running");
  assert.equal(isAgentTurnActive("initializing"), true);
  assert.equal(isAgentTurnActive("idle"), false);
});

test("work left behind after a turn is waiting, not running", () => {
  const idle = { status: "idle", requiresAttention: false, attentionReason: null, backgroundWork: { count: 1 } } as const;
  assert.equal(agentBucket(idle), "waiting");
  assert.equal(agentBucket({ ...idle, status: "running" }), "running");
  assert.equal(agentBucket({ ...idle, requiresAttention: true, attentionReason: "finished" }), "attention");
  assert.equal(agentBucket({ ...idle, backgroundWork: { count: 0 } }), "done");
  assert.equal(workspaceBucket("waiting"), "waiting");
  assert.equal(mostUrgent("waiting", "running"), "running");
  assert.equal(mostUrgent("attention", "waiting"), "waiting");
  // Still not offered for archiving or deletion.
  assert.deepEqual((["running", "waiting", "attention", "done"] as const).map(isBusyBucket), [true, true, false, false]);
});

test("background work and waiting on other agents have marks of their own", () => {
  const { StatusMark, BackgroundMark } = loadClient("client/marks.tsx", [], {
    modules: { "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string) => key }) } },
  });
  const p = { worktrees: ["#1", "#2"], muted: "#3", background: "#0", running: "#4" };
  const marks = (props: object) => findAll(StatusMark({ p, bucket: "waiting", ...props }), (el) => el.type === BackgroundMark).length;
  assert.equal(marks({}), 1);
  assert.equal(marks({ onAgents: true }), 0);
  assert.equal(marks({ bucket: "running" }), 0);
});

test("a session's state and its background work show side by side", () => {
  const { SessionMarks, StatusMark, BackgroundMark } = loadClient("client/marks.tsx", [], {
    modules: { "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string) => key }) } },
  });
  const read = (props: object) => {
    const tree = SessionMarks({ p: {}, ...props });
    return [findAll(tree, (el) => el.type === BackgroundMark).length, findAll(tree, (el) => el.type === StatusMark)[0]?.props.bucket];
  };
  assert.deepEqual(read({ bucket: "running", background: 2 }), [1, "running"]);
  assert.deepEqual(read({ bucket: "running", background: 0 }), [0, "running"]);
  assert.deepEqual(read({ bucket: "waiting", background: 1 }), [1, undefined], "one mark, no idle dot beside it");
  assert.deepEqual(read({ bucket: "waiting", background: 1, finished: true }), [1, "attention"]);
  assert.deepEqual(read({ bucket: "waiting", background: 0 }), [0, "waiting"], "waiting on other agents");
});
