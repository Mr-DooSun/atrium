import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, URL } from "node:url";

const runner = fileURLToPath(new URL("../scripts/team-browser-smoke.mjs", import.meta.url));

for (const marker of ["missing", "without-archive-rpc"] as const) {
  test(`browser smoke rejects ${marker} UI fixture before opening the browser`, t => {
    const home = mkdtempSync(join(tmpdir(), "atrium-team-smoke-"));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    const host = "127.0.0.1:49123";
    const provider = { command: ["node", "team-echo-agent.cjs"] };
    writeFileSync(join(home, "config.json"), JSON.stringify({
      daemon: { listen: host, relay: { enabled: false } },
      agents: { providers: { claude: { enabled: false }, codex: { enabled: false },
        "fixture-a": provider, "fixture-b": provider } },
    }));
    writeFileSync(join(home, "server-id"), "synthetic-test-host");
    if (marker === "without-archive-rpc") {
      writeFileSync(join(home, "ui-fixture.json"), JSON.stringify({ archiveRpc: false }));
    }
    const artifacts = join(home, "artifacts");
    // No daemon or browser is launched by this test. Even a missing Playwright
    // installation must not hide the more fundamental fixture requirement.
    const result = spawnSync(process.execPath, [runner, `http://${host}/`, home, artifacts], {
      env: { ...process.env, ATRIUM_PLAYWRIGHT_DIR: join(home, "missing-playwright") },
      encoding: "utf8", timeout: 15_000,
    });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /--archive-rpc --hold-ui/);
    assert.equal(existsSync(artifacts), false);
  });
}
