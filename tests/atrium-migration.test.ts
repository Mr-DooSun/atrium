import "./helpers/isolated-home.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getProjectOrder, setProjectOrder } from "../shared/project-order.ts";

const oldData = '{"order":["old"],"nodes":{"group":["child"]}}';
const newData = '{"order":["new"],"nodes":{}}';

for (const scenario of ["migrate", "existing", "empty"] as const) {
  test(`project order migration: ${scenario}`, async () => {
    const home = await mkdtemp(join(tmpdir(), "atrium-order-"));
    const previous = process.env.PASEO_HOME;
    process.env.PASEO_HOME = home;
    try {
      const legacy = join(home, "nested-agents", "project-order.json");
      const current = join(home, "atrium", "project-order.json");
      if (scenario !== "empty") {
        await mkdir(join(home, "nested-agents"));
        await writeFile(legacy, oldData);
      }
      if (scenario === "existing") {
        await mkdir(join(home, "atrium"));
        await writeFile(current, newData);
      }
      const { registerProjectOrder } = await import(`../server/project-order.ts?scenario=${scenario}`);
      const handlers = new Map();
      registerProjectOrder({ handle: (rpc: unknown, handler: unknown) => handlers.set(rpc, handler) } as never);
      const result = await handlers.get(getProjectOrder)({});
      assert.deepEqual(result, scenario === "migrate" ? { ...JSON.parse(oldData), hiddenProjects: [], groups: [], projectGroups: [], projectNames: {} } : scenario === "existing" ? { ...JSON.parse(newData), hiddenProjects: [], groups: [], projectGroups: [], projectNames: {} } : { order: [], nodes: {}, hiddenProjects: [], groups: [], projectGroups: [], projectNames: {} });
      if (scenario === "empty") {
        await assert.rejects(readFile(current), { code: "ENOENT" });
        await handlers.get(setProjectOrder)({ order: ["first"] });
        assert.deepEqual(JSON.parse(await readFile(current, "utf8")), { order: ["first"], nodes: {}, hiddenProjects: [], groups: [], projectGroups: [], projectNames: {} });
      } else {
        assert.equal(await readFile(current, "utf8"), scenario === "migrate" ? oldData : newData);
        assert.equal(await readFile(legacy, "utf8"), oldData);
      }
    } finally {
      if (previous === undefined) delete process.env.PASEO_HOME;
      else process.env.PASEO_HOME = previous;
      await rm(home, { recursive: true, force: true });
    }
  });
}

test("project order: a file with hiddenProjects keeps it through reads and order edits; files without it load as []", async () => {
  const home = await mkdtemp(join(tmpdir(), "atrium-order-hidden-"));
  const previous = process.env.PASEO_HOME;
  process.env.PASEO_HOME = home;
  try {
    const current = join(home, "atrium", "project-order.json");
    await mkdir(join(home, "atrium"));
    const hidden = [{ hostId: "srv_a", projectId: "p1", hiddenAt: 1 }];
    await writeFile(current, JSON.stringify({ order: ["o"], nodes: {}, hiddenProjects: hidden, groups: [] }));
    const { registerProjectOrder } = await import(`../server/project-order.ts?scenario=${"hidden"}`);
    const handlers = new Map();
    registerProjectOrder({ handle: (rpc: unknown, handler: unknown) => handlers.set(rpc, handler) } as never);
    assert.deepEqual(await handlers.get(getProjectOrder)({}), { order: ["o"], nodes: {}, hiddenProjects: hidden, groups: [], projectGroups: [], projectNames: {} });
    await handlers.get(setProjectOrder)({ order: ["n"] });
    assert.deepEqual(JSON.parse(await readFile(current, "utf8")), { order: ["n"], nodes: {}, hiddenProjects: hidden, groups: [], projectGroups: [], projectNames: {} });
    // An older client's schema default: output parsing fills in [] when the field is absent.
    assert.deepEqual(getProjectOrder.output.parse({ order: [], nodes: {} }).hiddenProjects, []);
    assert.deepEqual(getProjectOrder.output.parse({ order: [], nodes: {} }).groups, []);
    assert.deepEqual(getProjectOrder.output.parse({ order: [], nodes: {} }).projectGroups, []);
  } finally {
    if (previous === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = previous;
    await rm(home, { recursive: true, force: true });
  }
});

test("project order: projects hidden before the time was kept count as hidden from the first start on; a broken file is left alone", async () => {
  const home = await mkdtemp(join(tmpdir(), "atrium-order-stamp-"));
  const previous = process.env.PASEO_HOME;
  process.env.PASEO_HOME = home;
  try {
    const current = join(home, "atrium", "project-order.json");
    await mkdir(join(home, "atrium"));
    const start = async (scenario: string) => {
      const { registerProjectOrder } = await import(`../server/project-order.ts?scenario=${scenario}`);
      const handlers = new Map();
      registerProjectOrder({ handle: (rpc: unknown, handler: unknown) => handlers.set(rpc, handler) } as never);
      return handlers;
    };
    // An order edit waits for the start's own write, so the file is settled after it.
    const settle = (handlers: Map<unknown, (input: unknown) => Promise<unknown>>) => handlers.get(setProjectOrder)!({ order: ["n"] });
    const before = Date.now();
    await writeFile(current, JSON.stringify({ order: ["o"], nodes: {}, hiddenProjects: [
      { hostId: "srv_a", projectId: "old" }, { hostId: "srv_a", projectId: "timed", hiddenAt: 5 }, { hostId: "srv_a", projectId: "bad", hiddenAt: "x" },
    ] }));
    await settle(await start("stamp"));
    const stamped = JSON.parse(await readFile(current, "utf8")).hiddenProjects;
    assert.deepEqual(stamped.map((h: { projectId: string }) => h.projectId), ["old", "timed", "bad"]);
    assert.equal(stamped[1].hiddenAt, 5);
    for (const entry of [stamped[0], stamped[2]]) assert.ok(entry.hiddenAt >= before && entry.hiddenAt <= Date.now());
    await settle(await start("stamp-again"));
    assert.deepEqual(JSON.parse(await readFile(current, "utf8")).hiddenProjects, stamped, "a restart does not move the time");

    await writeFile(current, "{ broken");
    await (await start("stamp-broken")).get(getProjectOrder)({});
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(await readFile(current, "utf8"), "{ broken");
  } finally {
    if (previous === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = previous;
    await rm(home, { recursive: true, force: true });
  }
});

test("project aliases are host/root scoped, survive unrelated writes and reset independently", async () => {
  const home = await mkdtemp(join(tmpdir(), "atrium-project-alias-"));
  const previous = process.env.PASEO_HOME;
  process.env.PASEO_HOME = home;
  try {
    const { registerProjectOrder, pruneDeletedProject } = await import(`../server/project-order.ts?scenario=${"alias"}`);
    const { setProjectName, projectOrderKey } = await import("../shared/project-order.ts");
    const handlers = new Map();
    registerProjectOrder({ handle: (rpc: unknown, handler: unknown) => handlers.set(rpc, handler) } as never);
    const set = handlers.get(setProjectName);
    const rootPath = "/example/project";
    const a = projectOrderKey("host-a", rootPath), b = projectOrderKey("host-b", rootPath);
    await Promise.all([set({ hostId: "host-a", rootPath, name: "Alpha" }), set({ hostId: "host-b", rootPath, name: "Beta" })]);
    await handlers.get(setProjectOrder)({ order: [a, b] });
    assert.deepEqual((await handlers.get(getProjectOrder)({})).projectNames, { [a]: "Alpha", [b]: "Beta" });
    await set({ hostId: "host-a", rootPath, name: null });
    assert.deepEqual((await handlers.get(getProjectOrder)({})).projectNames, { [b]: "Beta" });
    await set({ hostId: "host-a", rootPath, name: "Again" });
    await pruneDeletedProject("host-a", "project", rootPath);
    assert.deepEqual((await handlers.get(getProjectOrder)({})).projectNames, { [b]: "Beta" });
    assert.equal(setProjectName.input.safeParse({ hostId: "host-a", rootPath, name: " ".repeat(3) }).success, false);
  } finally {
    if (previous === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = previous;
    await rm(home, { recursive: true, force: true });
  }
});
