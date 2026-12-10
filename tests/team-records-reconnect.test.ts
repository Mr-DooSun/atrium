import assert from "node:assert/strict";
import test from "node:test";
import { createReact, loadClient } from "./helpers/client-sandbox";
import * as rpc from "../shared/team/rpc";
import * as form from "../client/team/form";

test("manual refresh reopens a terminal subscription generation without changing host scope", async () => {
  const { mount, react } = createReact();
  let state = "live";
  const inputs: Array<{ hostId: string; reconnect: number }> = [];
  const mod = loadClient<typeof import("../client/team/use-team-records")>("client/team/use-team-records.ts", [], {
    react, modules: {
      "@getpaseo/plugin/client": {
        useRpc: () => async () => ({ status: "error" }),
        useSubscription: (_contract: unknown, input: typeof inputs[number]) => {
          inputs.push({ ...input });
          return { status: state };
        },
      },
      "../../shared/team/rpc": rpc, "./form": form,
    },
  });
  const h = mount(mod.useTeamRecords, "host-a");
  assert.equal(inputs.at(-1)?.reconnect, 0);
  state = "closed";
  h.update("host-a");
  await h.tree().refresh();
  assert.deepEqual(inputs.at(-1), { hostId: "host-a", reconnect: 1 });
  assert.equal(rpc.teamSnapshots.input.safeParse(inputs.at(-1)).success, true);
  state = "live";
  h.update("host-a");
  await h.tree().refresh();
  assert.equal(inputs.at(-1)?.reconnect, 1);
});
