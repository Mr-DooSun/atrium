// Guards against Atrium Toolbox tests writing to the developer's real Paseo home. The detection
// tests inject `home` and `env` instead; none may name ~/.paseo as a write target.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const dir = import.meta.dirname;
const files = readdirSync(dir).filter((name) => name.endsWith(".test.ts") && name !== "home-guard.test.ts");

test("Atrium Toolbox tests never hard-code the real home as a write target", () => {
  assert.ok(files.length >= 10, `found only ${files.length} tests`);
  const offenders = files.filter((name) => /homedir\(\)\s*,\s*["']\.paseo["']/.test(readFileSync(join(dir, name), "utf8")));
  assert.deepEqual(offenders, []);
});
