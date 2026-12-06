import "./helpers/isolated-home.ts";
// What Atrium's server entry registers: its own RPCs, and none of Atrium Toolbox's. Usage limits and
// toolbox.* RPCs moved to Atrium Toolbox; registering a usage source here again would make the
// daemon refuse whichever of the two plugins starts second ("Duplicate usage source").
import assert from "node:assert/strict";
import { test } from "node:test";
import { fakeServer } from "./helpers/contributions.ts";
import contribute from "../index.server.ts";

test("Atrium registers no usage source and no toolbox.* RPC", () => {
  const { server, of } = fakeServer();
  const stop = contribute(server as never);
  try {
    assert.deepEqual(of("registerUsageSource"), []);
    assert.deepEqual(of("handle").filter((name) => name.startsWith("toolbox.")), []);
    assert.ok(of("handle").length >= 10, `only ${of("handle").length} RPCs`);
  } finally {
    stop?.();
  }
});
