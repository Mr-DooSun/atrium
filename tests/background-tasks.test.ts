import assert from "node:assert/strict";
import { test } from "node:test";
import { createReact, findAll, loadClient, textOf, typeName } from "./helpers/client-sandbox";
import * as work from "../client/team/background-work-logic";

const item = (id: string, over: Partial<work.PaseoBackgroundItem> = {}): work.PaseoBackgroundItem =>
  ({ id, kind: "shell", description: null, command: "npm run dev", startedAt: "2026-12-26T00:00:00Z", canStop: true, stopToken: id, ...over });

test("commands that only wait for something are told from ones that do work", () => {
  const watch = (command: string) => work.isWatchLoop(item("a", { command }));
  for (const command of [
    "while :; do gh pr view 1; sleep 180; done", "until curl -s localhost:3000; do sleep 1; done",
    "tail -f app.log", "tail -n 20 -F app.log", "gh run watch 12", "gh pr checks 3 --watch", "gh event listen --resource x",
  ]) assert.equal(watch(command), true, command);
  for (const command of ["npm run dev", "sleep 110; tail -3 a.log", "node --test tests/while.test.ts", "tail -n 20 a-f.log"]) {
    assert.equal(watch(command), false, command);
  }
  const named = (description: string) => work.isWatchLoop(item("a", { command: "exec ./all.sh", description }));
  assert.deepEqual(["Watch merges and checks", "Wait until main moves", "Start the preview server"].map(named), [true, true, false]);
  assert.equal(work.isWatchLoop(item("m", { kind: "monitor", command: undefined })), true);
});

function setup(items: work.PaseoBackgroundItem[]) {
  const { react, mount } = createReact({ runEffects: true });
  let live = items;
  let unsubscribed = 0;
  const stopped: string[] = [];
  const backgroundWork = {
    list: async () => live,
    stop: async (target: work.PaseoBackgroundItem) => { stopped.push(target.id); },
    subscribe: (listener: (next: typeof live) => void) => { listener(live); return () => { unsubscribed++; }; },
  };
  const { BackgroundTasksModal } = loadClient("client/background-tasks.tsx", [], {
    react,
    globals: { setInterval: () => 1, clearInterval: () => undefined },
    modules: {
      "./team/background-work-logic": work,
      "@getpaseo/plugin/client": {
        getPaseoClient: () => ({ agents: { ref: () => ({ backgroundWork }) } }),
        useTranslation: () => ({ t: (key: string, args?: Record<string, unknown>) => args ? [key, ...Object.values(args)].join(":") : key }),
      },
      "@getpaseo/plugin/client/ui": { Icon: "Icon", ScrollView: "ScrollView", Modal: Object.assign(() => null, { Content: "ModalContent" }) },
    },
  });
  const view = mount(BackgroundTasksModal, { agent: { hostId: "h", id: "a", key: "h:a" }, name: "QA", p: {}, onClose() {}, onOpenParent() {} });
  const actions = (label: string) => findAll(view.tree(), (el) => typeName(el) === "Action" && el.props.label === label);
  return { view, actions, stopped, replace: (next: typeof live) => { live = next; }, unsubscribed: () => unsubscribed };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));

test("the list shows the oldest first and stops only the task that was confirmed", async () => {
  const f = setup([item("new", { startedAt: "2026-12-26T02:00:00Z" }), item("old", { command: "while :; do sleep 9; done" }), item("beat", { kind: "heartbeat" })]);
  const text = textOf(f.view.tree());
  assert.ok(text.indexOf("sleep 9") >= 0 && text.indexOf("sleep 9") < text.indexOf("npm run dev"));
  assert.equal(f.actions("backgroundStopShort").length, 2, "a heartbeat is not listed");
  f.actions("backgroundStopShort")[0].props.onPress();
  assert.deepEqual(f.stopped, [], "the first press only asks");
  f.actions("backgroundStopShort").find((el) => el.props.danger)!.props.onPress();
  await settle();
  assert.deepEqual(f.stopped, ["old"]);
  assert.equal(textOf(f.view.tree()).includes("sleep 9"), false);
});

test("a task that changed since it was shown is not stopped", async () => {
  const f = setup([item("one")]);
  f.replace([item("one", { stopToken: "other" })]);
  f.actions("backgroundStopShort")[0].props.onPress();
  f.actions("backgroundStopShort").find((el) => el.props.danger)!.props.onPress();
  await settle();
  assert.deepEqual(f.stopped, []);
  assert.ok(textOf(f.view.tree()).includes("backgroundStopFailed"));
});
