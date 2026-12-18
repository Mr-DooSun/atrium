import assert from "node:assert/strict";
import { test } from "node:test";
import { createReact, loadClient } from "./helpers/client-sandbox.ts";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

// The panes screen reads every agent's parent to group families and to offer a pane's children.
// It must read them through the host directory: an agent archived from another client can still
// be in the SDK's rows.
test("the panes screen's family rows leave out agents the host directory no longer lists", () => {
  const { react, mount } = createReact();
  const stop = new Error("stop after the family query");
  let where: ((agent: Any) => boolean) | undefined;
  const { PanesScreen } = loadClient<Any>("client/panes/screen.tsx", [], {
    react,
    modules: {
      "@getpaseo/plugin/client": {
        useAgents: (query: { where: (agent: Any) => boolean }) => { where = query.where; throw stop; },
        useTranslation: () => ({ t: (key: string) => key }),
      },
      "./persistence": { usePanePersistence: () => ({ ready: true, failed: false }) },
      "./store": { usePanes: () => [], useFocusedKey: () => null, useReturnHistory: () => [], useTiles: () => null },
      "../pending-permissions": { usePermissionRequests: () => new Map() },
      "../look": { palette: () => ({}) },
      "../sidebar-directory": { useSidebarDirectory: () => ({ hasAgent: (ref: { id: string }) => ref.id !== "archived" }) },
    },
  });
  assert.throws(() => mount(PanesScreen, { theme: { colors: {} }, host: { id: "h" }, params: {}, layout: { compact: false } }), stop);
  assert.ok(where, "the screen queried the family rows");
  const row = (id: string, background = false) => ({ id, ref: { id, hostId: "h", key: `h:${id}` }, background });
  assert.equal(where!(row("live")), true);
  assert.equal(where!(row("archived")), false, "the SDK still holds it, the directory does not");
  assert.equal(where!(row("bg", true)), false);
});
