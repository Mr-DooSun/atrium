// What Atrium Toolbox's server entry registers: the toolbox RPCs and the two usage sources whose
// ids Atrium used before the split (card order, hidden cards and pins are keyed by them).
import assert from "node:assert/strict";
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
  test("registers exactly the claude-profiles and codex-profiles usage sources and the 14 toolbox RPCs", () => {
    const { server, of, registrations } = fakeServer();
    contribute(server as never);
    assert.deepEqual(of("registerUsageSource"), ["claude-profiles", "codex-profiles"]);
    assert.deepEqual(of("handle"), TOOLBOX_RPCS);
    assert.deepEqual([...new Set(registrations.map((r) => r.method))].sort(), ["handle", "registerUsageSource"]);
  });
});
