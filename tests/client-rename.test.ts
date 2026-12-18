import assert from "node:assert/strict";
import { test } from "node:test";
import type { WorkspaceRef } from "@getpaseo/plugin/client";
import type { useRename } from "../client/rename";
import { createReact, loadClient } from "./helpers/client-sandbox";

const a: WorkspaceRef = { kind: "workspace", key: "a/x", hostId: "a", id: "x" };
const b: WorkspaceRef = { ...a, key: "b/x", hostId: "b" };

function rename(disconnected = false) {
  const { react, mount } = createReact();
  const calls: unknown[] = [];
  const { useRename: edit } = loadClient<{ useRename: typeof useRename }>("client/rename.tsx", [], {
    react,
    modules: {
      "@getpaseo/plugin/client": {
        useTranslation: () => ({ t: (key: string) => key }),
        usePaseo: () => ({ workspaces: { ref: (ref: WorkspaceRef) => {
          if (disconnected) throw new Error("offline");
          return { setTitle: async (title: string) => calls.push(["rename", ref, title]) };
        } } }),
      },
      "@getpaseo/plugin/client/ui": { useToast: () => ({ error: (message: string) => calls.push(message) }) },
      "./sidebar-directory": { refreshSidebarDirectory: (host: string) => calls.push(["refresh", host]) },
    },
  });
  const state = mount((ref: WorkspaceRef) => edit(ref, "old"), b);
  state.tree().begin();
  state.tree().setDraft(" new ");
  return { state, calls };
}

test("rename dispatches once and reconciles only the selected host after a delayed reply", async () => {
  const { state, calls } = rename();
  const save = state.tree().save;
  const first = save();
  const second = save();
  state.update(a);
  await Promise.all([first, second]);
  assert.deepEqual(calls, [["rename", b, "new"], ["refresh", "b"]]);
});

test("a draft cannot follow an identical workspace ID across hosts", async () => {
  const { state, calls } = rename();
  const stale = state.tree().save;
  state.update(a);
  await stale();
  await state.tree().save();
  assert.deepEqual(calls, []);
  assert.equal(state.tree().editing, false);
});

test("synchronous host loss releases the pending rename and allows retry", async () => {
  const { state, calls } = rename(true);
  await state.tree().save();
  assert.deepEqual(calls, ["offline", ["refresh", "b"]]);
  assert.equal(state.tree().pending, false);
  assert.equal(state.tree().editing, true);
});
