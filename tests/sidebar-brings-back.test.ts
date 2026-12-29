// A project removed from the sidebar comes back with a workspace added to it later, whoever made it.
import "./helpers/isolated-home.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { makeBringsBack } from "../client/sidebar-visibility.ts";
import { mergeSettings } from "../client/project-order-hosts.ts";
import { hiddenProjectKey } from "../shared/project-rpc.ts";

const at = Date.parse("2026-12-30T00:00:00.000Z");
const iso = (offset: number) => new Date(at + offset).toISOString();
const workspace = (over: object = {}) => ({
  ref: { hostId: "a", id: "w" }, hostId: "a", projectId: "p" as string | null, createdAt: iso(1) as string | null,
  parentWorkspace: null as { key: string } | null, ...over,
});
const none = () => 0;

test("only a workspace added after the removal brings its project back", () => {
  const bringsBack = makeBringsBack([{ hostId: "a", projectId: "p", hiddenAt: at }], new Map(), none);
  assert.equal(bringsBack(workspace()), true);
  assert.equal(bringsBack(workspace({ createdAt: iso(0) })), false);
  assert.equal(bringsBack(workspace({ createdAt: iso(-1) })), false);
  assert.equal(bringsBack(workspace({ createdAt: null })), false, "an older host gives no time");
  assert.equal(bringsBack(workspace({ createdAt: "junk" })), false);
  assert.equal(bringsBack(workspace({ hostId: "b" })), false, "the same project id on another host");
  assert.equal(bringsBack(workspace({ projectId: "q" })), false, "a project that was not removed");
  assert.equal(bringsBack(workspace({ projectId: null })), false);
});

test("a removal without a time, from an older server, stays", () => {
  assert.equal(makeBringsBack([{ hostId: "a", projectId: "p" }], new Map(), none)(workspace()), false);
});

test("work going on inside the removed project does not bring it back; one started elsewhere does", () => {
  const hidden = [{ hostId: "a", projectId: "p", hiddenAt: at }];
  const projectOf = new Map([["inside", hiddenProjectKey("a", "p")], ["outside", hiddenProjectKey("a", "q")]]);
  const bringsBack = makeBringsBack(hidden, projectOf, none);
  assert.equal(bringsBack(workspace({ parentWorkspace: { key: "inside" } })), false);
  assert.equal(bringsBack(workspace({ parentWorkspace: { key: "outside" } })), true);
  assert.equal(bringsBack(workspace({ parentWorkspace: { key: "no project" } })), true);
  assert.equal(makeBringsBack(hidden, projectOf, (ref) => ref.id === "w")(workspace()), false, "a team's workspace");
});

test("with a removal kept by two daemons, the later one counts", () => {
  const file = (hiddenAt?: number) => ({ order: [], nodes: {}, hiddenProjects: [{ hostId: "a", projectId: "p", ...(hiddenAt === undefined ? {} : { hiddenAt }) }] });
  const merged = (own?: number, other?: number) => mergeSettings("a", new Map([["a", file(own)], ["b", file(other)]])).hiddenProjects;
  assert.deepEqual(merged(1, 2), [{ hostId: "a", projectId: "p", hiddenAt: 2 }]);
  assert.deepEqual(merged(3, 2), [{ hostId: "a", projectId: "p", hiddenAt: 3 }]);
  assert.deepEqual(merged(undefined, 2), [{ hostId: "a", projectId: "p", hiddenAt: 2 }]);
});
