// Input checks of the /mcp screen (moved from Atrium's client-sidebar-logic test with the toolbox).
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { loadClient } from "../../../tests/helpers/client-sandbox.ts";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const root = join(import.meta.dirname, "..");

test("mcpNameOk: one plain word, the Codex rule, at most 64 characters (U-17)", () => {
  const { mcpNameOk } = loadClient<Any>("client/toolbox/mcp-screen.tsx", [], { root });
  for (const ok of ["github", "my_server", "a.b-c", "@scope/pkg", "ns:tool", "a".repeat(64), "  padded  "]) assert.equal(mcpNameOk(ok), true, ok);
  for (const bad of ["", "   ", "-lead", ".lead", "has space", "semi;colon", "a$b", "x".repeat(65), "한글", "--flag", "a\nb"]) assert.equal(mcpNameOk(bad), false, JSON.stringify(bad));
});
