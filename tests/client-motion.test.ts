import assert from "node:assert/strict";
import { test } from "node:test";
import * as graphLogic from "../client/team/dashboard-logic";
import { createReact, findAll, loadClient, plain } from "./helpers/client-sandbox";

type Played = { frames: { offset?: number; opacity?: number; transform?: string }[]; duration: number; iterations: number; stopped: boolean };

/** react-native on one platform, counting Animated loops; `element` stands in for what a ref points to. */
function setup(os: "web" | "ios", { canAnimate = true } = {}) {
  const played: Played[] = [];
  let loops = 0;
  const element = canAnimate ? {
    animate(frames: Played["frames"], options: { duration: number; iterations: number }) {
      const entry: Played = { frames: plain(frames), duration: options.duration, iterations: options.iterations, stopped: false };
      played.push(entry);
      return { cancel() { entry.stopped = true; } };
    },
  } : {};
  const { react, mount } = createReact({ runEffects: true });
  // The refs these marks make start at null and are filled by React; here every one holds the element.
  const withRefs = { ...react, useRef: (initial: unknown) => react.useRef(initial === null ? element : initial),
    useMemo: (factory: () => unknown, deps: unknown[]) => {
      const kept = react.useRef<{ deps?: unknown[]; value?: unknown }>({}).current;
      if (!kept.deps || deps.some((dep, i) => !Object.is(dep, kept.deps![i]))) { kept.value = factory(); kept.deps = deps; }
      return kept.value;
    } };
  const native = new Proxy({
    Animated: {
      Value: class { setValue() {} interpolate() { return 0; } }, View: "Animated.View",
      loop: () => ({ start() { loops++; }, stop() { loops--; } }), sequence: () => ({ start() {}, stop() {} }),
      timing: () => ({ start() {} }), delay: () => ({}),
    },
    Easing: { inOut: () => 0, out: () => 0 }, Platform: { OS: os },
  } as Record<string, unknown>, { get: (target, key) => key === "__esModule" ? true : typeof key === "string" ? target[key] ?? key : undefined });
  const motion = loadClient<typeof import("../client/motion")>("client/motion.ts", [], { react: withRefs, modules: { "react-native": native } });
  let allowed = true;
  const modules = { "react-native": native, "./motion": motion, "../motion": motion, "./dashboard-logic": graphLogic,
    "./reduced-motion": { useMotionAllowed: () => allowed }, "../reduced-motion": { useMotionAllowed: () => allowed } };
  const load = (file: string) => loadClient<any>(file, [], { react: withRefs, modules });
  return { played, loops: () => loops, mount, load, motion, allow(value: boolean) { allowed = value; } };
}
const segments = [{ x: 10, y: 0, width: 1, height: 20 }, { x: 10, y: 20, width: 30, height: 1 }];
const marks = [
  { name: "StatusRing", file: "client/marks.tsx", props: { color: "#0af" }, duration: 900 },
  { name: "CountRing", file: "client/team/count-ring.tsx", props: { color: "#0af", count: 3 }, duration: 1100 },
  { name: "LiveDot", file: "client/team/activity-indicator.tsx", props: { color: "#0af", running: true, animate: true }, duration: 900 },
  { name: "LiveEdge", file: "client/team/activity-indicator.tsx", props: { color: "#0af", running: true, animate: true, segments }, duration: 2400 },
  { name: "LivePulse", file: "client/team/activity-indicator.tsx", props: { animate: true }, duration: 1600 },
];

test("on the web the browser plays every looping mark, so none redraws through React, and unmounting stops it", () => {
  for (const mark of marks) {
    const app = setup("web");
    const mounted = app.mount(app.load(mark.file)[mark.name], mark.props);
    assert.equal(app.loops(), 0, mark.name + " must not run an Animated loop");
    assert.deepEqual(app.played.map(({ duration, iterations, stopped }) => [duration, iterations, stopped]), [[mark.duration, Infinity, false]], mark.name);
    mounted.update(mark.props);
    assert.equal(app.played.length, 1, mark.name + " keeps its turn when it is drawn again");
    mounted.unmount();
    assert.equal(app.played[0]!.stopped, true, mark.name);
  }
});

test("phones, and a browser without element.animate, keep the Animated loop", () => {
  for (const mark of marks) for (const app of [setup("ios"), setup("web", { canAnimate: false })]) {
    const mounted = app.mount(app.load(mark.file)[mark.name], mark.props);
    assert.deepEqual([app.played.length, app.loops()], [0, 1], mark.name);
    mounted.unmount();
    assert.equal(app.loops(), 0, mark.name);
  }
});

test("reduce motion stops the web rings where they stand upright, and they turn again after", () => {
  for (const { name, file, props } of marks.slice(0, 2)) {
    const app = setup("web");
    app.allow(false);
    const mounted = app.mount(app.load(file)[name], props);
    assert.equal(app.played.length, 0, name);
    app.allow(true);
    mounted.update(props);
    assert.deepEqual(app.played.map(entry => entry.stopped), [false], name);
    app.allow(false);
    mounted.update(props);
    assert.deepEqual(app.played.map(entry => entry.stopped), [true], name);
  }
});

test("the travelling dot passes every corner, never leaves the line, and rests unseen", () => {
  const { flowFrames } = setup("web").motion;
  const path = graphLogic.edgePath(segments);
  const frames = plain(flowFrames(path, graphLogic.pathStops(path), -1, 1800, 600));
  const points = frames.map(frame => frame.transform!.match(/-?[\d.]+(?:e-\d+)?(?=px)/g)!.map(Number) as [number, number]);
  const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;
  for (const corner of path) assert.ok(points.some(([x, y]) => near(x, corner.x - 1) && near(y, corner.y - 1)), JSON.stringify(corner));
  for (const [x, y] of points) assert.ok(near(x, path[0]!.x - 1) || near(y, path[1]!.y - 1), `${x},${y} is off the line`);
  const offsets = frames.map(frame => frame.offset!);
  assert.deepEqual(offsets, [...offsets].sort((a, b) => a - b));
  assert.deepEqual([offsets[0], offsets.at(-1)], [0, 1]);
  for (const frame of frames) if (frame.offset === 0 || frame.offset! >= 0.75) assert.equal(frame.opacity, 0);
  assert.equal(Math.max(...frames.map(frame => frame.opacity!)), 1);
});

test("on the web an arriving problem still blinks twice", () => {
  const app = setup("web");
  const { LivePulse } = app.load("client/team/activity-indicator.tsx");
  const mounted = app.mount<any>(LivePulse, { animate: false, flash: true, flashKey: "running" });
  assert.equal(app.played.length, 0);
  mounted.update({ animate: false, flash: true, flashKey: "failed" });
  assert.deepEqual(app.played.map(({ frames, duration, iterations }) => [frames.map(frame => frame.opacity), duration, iterations]), [[[1, 0.25, 1, 0.25, 1], 600, 1]]);
  assert.equal(findAll(mounted.tree(), el => el.type === "Animated.View").length, 1);
});
