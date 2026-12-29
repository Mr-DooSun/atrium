import assert from "node:assert/strict";
import { test } from "node:test";
import { createReact, findAll, loadClient, plain, textOf, typeName } from "./helpers/client-sandbox";
import * as rpc from "../shared/team/disk-rpc";
import * as logic from "../client/team/disk-usage-logic";
import * as tempLogic from "../client/team/temp-folder-logic";
import * as keep from "../client/keep-same";
import type { TeamDiskUsage } from "../shared/team/disk-rpc";
import type { useDiskUsage } from "../client/team/use-disk-usage";
import type { TeamRoute } from "../client/team/host-routes";

const flush = async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve)); };
const usage = (state: string, free = 50): TeamDiskUsage => ({ disk: { free, total: 100, low: false },
  folders: [{ path: "/a", branch: null, teamIds: ["team"], state, directories: null, measuredAt: null }] });

function setup(answer: () => unknown) {
  const { react, mount } = createReact({ runEffects: true });
  const timers = new Map<number, { run: () => void; ms: number }>();
  let timer = 0, renders = 0;
  const reads: unknown[] = [];
  const mod = loadClient<{ useDiskUsage: typeof useDiskUsage }>("client/team/use-disk-usage.ts", [], {
    react, modules: { "../../shared/team/disk-rpc": rpc, "./disk-usage-logic": logic, "../keep-same": keep },
    globals: { setTimeout: (run: () => void, ms: number) => { timers.set(++timer, { run, ms }); return timer; }, clearTimeout: (id: number) => { timers.delete(id); } },
  });
  const route = { disk: { async read(input: unknown) { reads.push(plain(input)); return answer(); } } } as unknown as TeamRoute;
  let view!: ReturnType<typeof useDiskUsage>;
  const routes = new Map([["host", route], ["old", {} as TeamRoute]]);
  const screen = mount((props: { wanted: string[] }) => { renders++; view = mod.useDiskUsage(props.wanted, id => routes.get(id) ?? null); return null; }, { wanted: ["host", "old"] });
  const tick = async (ms: number) => {
    const pending = [...timers.values()];
    timers.clear();
    for (const item of pending) { assert.equal(item.ms, ms); item.run(); }
    await flush();
  };
  return { screen, timers, tick, reads, renders: () => renders, view: (id = "host") => view(id) };
}

test("the size is read again every two seconds while it is measured, then once a minute, and an equal answer draws nothing", async () => {
  let answer = usage("measuring");
  const h = setup(() => ({ status: "ready", usage: structuredClone(answer) }));
  await flush();
  assert.deepEqual(h.reads, [{ hostId: "host" }]);
  assert.equal(h.view("old"), null);
  assert.equal(h.view()?.status, "ready");
  answer = usage("ready");
  await h.tick(2_000);
  assert.equal(h.view()?.usage?.folders[0].state, "ready");
  const drawn = h.renders();
  await h.tick(60_000);
  await h.tick(60_000);
  assert.equal(h.reads.length, 4);
  assert.equal(h.renders(), drawn);
  h.screen.update({ wanted: [] });
  assert.equal(h.timers.size, 0);
  assert.equal(h.view(), null);
});

test("closing the screen, another host's team and an older Atrium stop the reading; a failure keeps the last size", async () => {
  let answer: () => unknown = () => ({ status: "ready", usage: usage("ready") });
  const h = setup(() => answer());
  await flush();
  answer = () => { throw new Error("connection lost"); };
  await h.tick(60_000);
  assert.equal(h.view()?.status, "error");
  assert.equal(h.view()?.usage?.disk?.free, 50);
  assert.equal(h.timers.size, 1);
  h.screen.unmount();
  assert.equal(h.timers.size, 0);
  for (const [last, status] of [[() => ({ status: "remote" }), "remote"], [() => { throw new Error("Unknown RPC method: " + rpc.readTeamDiskUsage.name); }, "unsupported"]] as const) {
    const other = setup(last);
    await flush();
    assert.equal(other.view()?.status, status);
    assert.equal(other.timers.size, 0);
  }
});

test("the section says how much is left and used, marks a large folder, and opens to each folder's sizes", () => {
  const large: TeamDiskUsage = { disk: { free: 8.7e9, total: 245e9, low: true }, folders: [
    { path: "/work/a", branch: "feat/a", teamIds: ["one"], state: "ready", directories: [{ path: "target", kind: "output", bytes: 6e9 }, { path: "node_modules", kind: "dependencies", bytes: 2e9 }], measuredAt: "2026-12-26T00:00:00.000Z" },
    { path: "/work/b", branch: null, teamIds: ["gone"], state: "failed", directories: null, measuredAt: null }] };
  const { react } = createReact();
  const show = (value: TeamDiskUsage | null, open: boolean) => loadClient<typeof import("../client/team/disk-usage-view")>("client/team/disk-usage-view.tsx", [], {
    react, modules: {
      "@getpaseo/plugin/client": { useTranslation: () => ({ locale: "en", t: (key: string, vars?: object) => vars ? key + JSON.stringify(vars) : key }) },
      "@getpaseo/plugin/client/ui": { Icon: "Icon" }, "../screen-stack": { useScreenState: () => [open, () => {}] },
      "./controls": { Note: "Note" }, "./disk-usage-logic": logic, "./temp-folder-logic": tempLogic,
    },
  }).DiskUsageSection({ hostId: "host", hostLabel: "Laptop", view: { status: "ready", usage: value }, teamName: id => id === "one" ? "First team" : "", p: {} as never });
  const closed = textOf(show(large, false));
  assert.match(closed, /diskTitle · Laptop.*diskFree\{"free":"8.7 GB","total":"245 GB"\} · diskOutput\{"size":"6 GB"\} · diskLarge\{"n":1\}.*diskLow/);
  assert.doesNotMatch(closed, /target/);
  const tree = show(large, true);
  assert.match(textOf(tree), /First team · feat\/a.*6 GB.*target 6 GB, node_modules 2 GB \(diskDependencies\).*\/work\/b.*diskUnknown.*diskHint/);
  const cloned: TeamDiskUsage = { disk: null, reclaimableBytes: 1.3e9, reclaimableEstimated: true, folders: [{ ...large.folders[0],
    directories: [{ path: "target", kind: "output", bytes: 6e9, reclaimableBytes: 0, reclaimableEstimated: false, kept: "shared" }, { path: "node_modules", kind: "dependencies", bytes: 2e9, reclaimableBytes: null }],
    removed: [{ path: "old/target", at: "2026-12-26T00:00:00.000Z", bytes: 12e9 }] }] };
  const text = textOf(show(cloned, true));
  assert.match(text, /diskOutput\{"size":"6 GB"\}, diskFreesAbout\{"size":"1.3 GB"\}/);
  assert.match(text, /target 6 GB \(diskFrees\{"size":"0 KB"\}\), node_modules 2 GB \(diskFreesUnknown\{"size":""\}, diskDependencies\)/);
  assert.match(text, /diskKept\{"path":"target","reason":"diskKeptShared"\}/);
  assert.match(text, /diskRemoved\{"path":"old\/target","size":"12 GB"/);
  // It only shows: the one thing to press opens and closes it.
  assert.equal(findAll(tree, el => typeName(el) === "Pressable").length, 1);
  assert.equal(show({ disk: null, folders: [] }, true), null);
  assert.equal(show(null, true), null);
});
