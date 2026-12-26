// Runs in the page before the app. Counts React renders through the DevTools hook, live timers,
// long tasks and frames, and keeps the app's WebSockets so a test can drop the connection.
(() => {
  const perf = window.__perf = { renders: {}, mounts: {}, commits: 0, actual: null, longTasks: [], sockets: new Set(), frames: {}, sent: {}, big: { n: 0, bytes: 0 }, team: { n: 0, bytes: 0 }, binary: 0, received: 0, history: { pages: 0, bytes: 0, last: 0 } };
  const roots = new Set();
  const COMPONENT = new Set([0, 1, 11, 14, 15]); // function, class, forwardRef, memo, simple memo
  const nameOf = fiber => { const t = fiber.type; return fiber.elementType?.displayName || t?.displayName || t?.name || t?.render?.displayName || t?.render?.name || t?.type?.displayName || t?.type?.name || fiber.elementType?.type?.name || "Anonymous"; };
  const add = (map, fiber) => { if (COMPONENT.has(fiber.tag)) { const n = nameOf(fiber); map[n] = (map[n] ?? 0) + 1; } };
  // Same walk as React DevTools: only below fibers whose child pointer changed did anything run.
  function mounted(fiber) { for (let f = fiber; f; f = f.sibling) { add(perf.mounts, f); if (f.child) mounted(f.child); } }
  function updated(next, prev) {
    if (next === prev) return;
    if (next.flags & 1) add(perf.renders, next);
    if (next.child === prev.child) return;
    for (let c = next.child; c; c = c.sibling) {
      if (c.alternate) updated(c, c.alternate);
      else { add(perf.mounts, c); if (c.child) mounted(c.child); }
    }
  }
  let id = 0;
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true, renderers: new Map(), checkDCE() {}, onCommitFiberUnmount() {}, onPostCommitFiberRoot() {},
    inject(renderer) { this.renderers.set(++id, renderer); return id; },
    onCommitFiberRoot(_id, root) {
      perf.commits++; roots.add(root);
      if (root.current.actualDuration !== undefined) perf.actual = (perf.actual ?? 0) + root.current.actualDuration;
      if (root.current.alternate) updated(root.current, root.current.alternate); else mounted(root.current.child);
    },
  };
  const timers = new Set(), intervals = new Set();
  const { setTimeout: st, clearTimeout: ct, setInterval: si, clearInterval: ci } = window;
  window.setTimeout = (fn, ms, ...a) => { const h = st(typeof fn === "function" ? (...b) => { timers.delete(h); fn(...b); } : fn, ms, ...a); timers.add(h); return h; };
  window.clearTimeout = h => { timers.delete(h); intervals.delete(h); ct(h); };
  window.setInterval = (fn, ms, ...a) => { const h = si(fn, ms, ...a); intervals.add(h); return h; };
  window.clearInterval = h => { intervals.delete(h); timers.delete(h); ci(h); };
  const Native = window.WebSocket;
  window.WebSocket = class extends Native { constructor(url, ...a) { super(perf.offline ? "ws://127.0.0.1:1/" : url, ...a); perf.sockets.add(this); this.asked = new Set(); this.addEventListener("close", () => perf.sockets.delete(this));
    this.addEventListener("message", e => { { const size = e.data.length ?? e.data.byteLength ?? 0; perf.received += size; if (size > 200_000) { perf.big.n++; perf.big.bytes += size; } if (typeof e.data !== "string") perf.binary += size; else if (e.data.slice(0, 300).includes('"plugin.rpc.event"') && /"(teams|collection)":/.test(e.data)) { perf.team.n++; perf.team.bytes += size; } } if (typeof e.data === "string") { const id = /"requestId":"([^"]+)"/.exec(e.data.slice(0, 400) + e.data.slice(-400))?.[1]; if (id && this.asked.delete(id)) { perf.history.pages++; perf.history.bytes += e.data.length; perf.history.last = performance.now(); } const t = [...e.data.slice(0, 300).matchAll(/"type":"([^"]+)"/g)].map(m => m[1]); const k = t[1] ?? t[0]; if (k) perf.frames[k] = (perf.frames[k] ?? 0) + 1; } }); }
    // Session lists that include archived ones: what the completed-folders feed asks for.
    send(data) { const kind = typeof data === "string" && [...data.slice(0, 300).matchAll(/"type":"([^"]+)"/g)].map(m => m[1])[1]; if (kind) perf.sent[kind] = (perf.sent[kind] ?? 0) + 1; if (typeof data === "string" && data.includes('"includeArchived":true')) { const id = /"requestId":"([^"]+)"/.exec(data)?.[1]; if (id) this.asked.add(id); } return super.send(data); } };
  new PerformanceObserver(list => { for (const e of list.getEntries()) perf.longTasks.push(e.duration); }).observe({ type: "longtask" });
  let ticks = null;
  perf.startFrames = () => { ticks = []; let last = performance.now(); const tick = now => { if (!ticks) return; ticks.push(now - last); last = now; requestAnimationFrame(tick); }; requestAnimationFrame(tick); };
  perf.stopFrames = () => { const out = ticks ?? []; ticks = null; return out.slice(1); };
  perf.reset = () => { perf.renders = {}; perf.mounts = {}; perf.commits = 0; perf.actual = null; perf.longTasks = []; perf.frames = {}; perf.sent = {}; perf.big = { n: 0, bytes: 0 }; perf.team = { n: 0, bytes: 0 }; perf.binary = 0; perf.received = 0; perf.history = { pages: 0, bytes: 0, last: 0 }; perf.since = performance.now(); };
  perf.read = () => ({ renders: perf.renders, mounts: perf.mounts, commits: perf.commits, actual: perf.actual, longTasks: perf.longTasks, frames: perf.frames, sent: perf.sent, big: perf.big, team: perf.team, binary: perf.binary, received: perf.received, history: { ...perf.history, ms: perf.history.last ? perf.history.last - perf.since : 0 }, timers: timers.size, intervals: intervals.size, sockets: perf.sockets.size });
  /** Components on screen (or kept mounted off it) now, by name. */
  perf.roots = () => [...roots];
  perf.live = () => { const out = {}; const walk = fiber => { for (let f = fiber; f; f = f.sibling) { add(out, f); if (f.child) walk(f.child); } }; for (const root of roots) if (root.current.child) walk(root.current.child); return out; };
  perf.dropSockets = () => { for (const s of perf.sockets) s.close(4000, "perf"); };
})();
