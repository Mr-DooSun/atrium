// What Atrium Toolbox's server entry registers: the toolbox RPCs and the two usage sources whose
// ids Atrium used before the split (card order, hidden cards and pins are keyed by them), and
// that a refused usage source leaves /mcp and /plugins running.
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

  test("a refused usage source (an older Atrium registered it first) only warns; the toolbox RPCs stay", () => {
    const warnings: unknown[][] = [];
    const warn = console.warn;
    console.warn = (...args: unknown[]) => { warnings.push(args); };
    try {
      const { server, of } = fakeServer({ refuse: (method) => method === "registerUsageSource" });
      assert.doesNotThrow(() => contribute(server as never));
      assert.deepEqual(of("handle"), TOOLBOX_RPCS);
      assert.deepEqual(of("registerUsageSource"), []);
    } finally {
      console.warn = warn;
    }
    assert.equal(warnings.length, 1);
    const text = String(warnings[0][0]);
    assert.match(text, /refused registerUsageSource/, "names the cause");
    assert.match(text, /Update Atrium, then reload Atrium Toolbox/);
  });

  test("another failure in the toolbox RPCs is not swallowed", () => {
    const { server } = fakeServer({ refuse: (method) => method === "handle" });
    assert.throws(() => contribute(server as never), /refused handle/);
  });
});
