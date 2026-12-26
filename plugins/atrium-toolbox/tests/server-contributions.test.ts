// What Atrium Toolbox's server entry registers: the toolbox RPCs and the two usage sources whose
// ids Atrium used before the split (card order, hidden cards and pins are keyed by them).
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { fakeServer } from "../../../tests/helpers/contributions.ts";
import contribute from "../index.server.ts";

const TOOLBOX_RPCS = [
  "toolbox.mcp.add", "toolbox.mcp.list", "toolbox.mcp.login", "toolbox.mcp.preview-add", "toolbox.mcp.remove",
  "toolbox.plugins.catalog", "toolbox.plugins.install-source", "toolbox.plugins.installed", "toolbox.plugins.marketplace",
  "toolbox.plugins.marketplace-preview", "toolbox.plugins.preview", "toolbox.plugins.preview-source", "toolbox.plugins.run",
  "toolbox.profiles.list",
];

describe("Atrium Toolbox server entry", () => {
  test("keeps the grouped usage sources and the 14 toolbox RPCs with an empty host configuration", () => {
    const { server, of, registrations } = fakeServer();
    const home = mkdtempSync(join(tmpdir(), "toolbox-contributions-"));
    const previousHome = process.env.PASEO_HOME;
    try {
      process.env.PASEO_HOME = home;
      contribute(server as never);
    } finally {
      if (previousHome === undefined) delete process.env.PASEO_HOME;
      else process.env.PASEO_HOME = previousHome;
      rmSync(home, { recursive: true, force: true });
    }
    assert.deepEqual(of("registerUsageSource"), ["claude-profiles", "codex-profiles"]);
    assert.deepEqual(of("handle"), TOOLBOX_RPCS);
    assert.deepEqual([...new Set(registrations.map((r) => r.method))].sort(), ["handle", "registerUsageSource"]);
  });
});
