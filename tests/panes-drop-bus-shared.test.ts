import { test, afterEach } from "node:test";
import assert from "node:assert/strict";

type Bus = typeof import("../client/panes/drop-bus.ts");
type Rect = import("../client/panes/drop-bus.ts").Rect;
let seq = 0;
// Each installation is its own bundle: its own copy of the module, in one JS realm.
const bundle = () => import(`../client/panes/drop-bus.ts?bundle=${seq++}`) as Promise<Bus>;
const payload = { kind: "atrium.session", agent: { kind: "agent", key: "a", hostId: "h", id: "a" } } as import("../client/panes/drop-bus.ts").SessionDragPayload;
const rect = (x: number) => async () => ({ x, y: 0, width: 100, height: 100 });

afterEach(async () => { (await bundle()).resetDropBus(); });

test("a drag begun in one installation's sidebar drops into another installation's panes screen", async () => {
  const sidebar = await bundle();
  const screen = await bundle();
  const drops: unknown[] = [];
  const hovers: unknown[] = [];
  screen.registerDropZone({ id: "atrium.panes.1", measure: rect(0), onHover: (p) => { hovers.push(p === null ? null : "over"); }, onDrop: (p, at) => drops.push([p.agent.key, at]) });
  let seen = 0;
  screen.subscribeSessionDrag(() => seen++);

  sidebar.beginSessionDrag(payload);
  assert.equal(screen.getSessionDrag(), payload, "the drag is one drag for every installation");
  assert.ok(seen > 0, "the other installation's listeners are told");
  sidebar.moveSessionDrag(10, 10);
  await new Promise((resolve) => setTimeout(resolve, 20));
  sidebar.moveSessionDrag(10, 10);
  assert.deepEqual(screen.getSessionDragPoint(), { x: 10, y: 10, overZone: true });
  assert.equal(await sidebar.endSessionDrag(10, 10), true);
  assert.deepEqual(drops, [["a", { x: 10, y: 10 }]]);
  assert.equal(screen.getSessionDrag(), null);
});

test("zones with the same id in two installations are both live, and one leaving keeps the other", async () => {
  const first = await bundle();
  const second = await bundle();
  const drops: string[] = [];
  const offFirst = first.registerDropZone({ id: "atrium.panes.1", measure: rect(0), onDrop: () => drops.push("first") });
  second.registerDropZone({ id: "atrium.panes.1", measure: rect(200), onDrop: () => drops.push("second") });

  first.beginSessionDrag(payload);
  assert.equal(await first.endSessionDrag(10, 10), true);
  first.beginSessionDrag(payload);
  assert.equal(await first.endSessionDrag(210, 10), true);
  assert.deepEqual(drops, ["first", "second"]);

  offFirst();
  first.beginSessionDrag(payload);
  assert.equal(await first.endSessionDrag(10, 10), false, "the removed zone takes nothing");
  second.beginSessionDrag(payload);
  assert.equal(await second.endSessionDrag(210, 10), true, "the other installation's zone with the same id stays");
});

test("a zone that leaves while the drop is measured does not take the drop", async () => {
  const sidebar = await bundle();
  const screen = await bundle();
  let release!: (value: Rect) => void;
  const measurement = new Promise<Rect>((resolve) => { release = resolve; });
  let drops = 0;
  const off = screen.registerDropZone({ id: "late", measure: () => measurement, onDrop: () => { drops++; } });
  sidebar.beginSessionDrag(payload);
  const ended = sidebar.endSessionDrag(10, 10);
  off();
  release({ x: 0, y: 0, width: 100, height: 100 });
  assert.equal(await ended, false);
  assert.equal(drops, 0, "a zone that is gone is not dropped on");
});

test("a drop is not delivered once another installation began a new drag while this one measured", async () => {
  const sidebar = await bundle();
  const other = await bundle();
  // Every measurement, the new drag's included, waits on this one promise.
  let release!: (value: Rect) => void;
  const measurement = new Promise<Rect>((resolve) => { release = resolve; });
  let drops = 0;
  other.registerDropZone({ id: "slow", measure: () => measurement, onDrop: () => { drops++; } });
  sidebar.beginSessionDrag(payload);
  const ended = sidebar.endSessionDrag(10, 10);
  const next = { ...payload, title: "next" };
  other.beginSessionDrag(next);
  release({ x: 0, y: 0, width: 100, height: 100 });
  assert.equal(await ended, false);
  assert.equal(drops, 0, "the earlier drag must not drop");
  assert.equal(sidebar.getSessionDrag(), next, "the newer drag is left alone");
});
