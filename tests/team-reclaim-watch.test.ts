import "./helpers/isolated-home.ts";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { AgentToolDefinition } from "@getpaseo/plugin/server";
import { chosenBase, teamTempNote } from "../server/team/temp-folder.ts";
import { cargoOptions, reclaimPlaces, withRemovedEnvironments } from "../server/team/temp-reclaim-watch.ts";
import { plannedAgentId } from "../server/team/sessions.ts";
import { endedTeam, hostId, teamId } from "./helpers/team-temp.ts";

test("the user's own daemon ignores the variable that moves the team folders, whatever it says", async () => {
  const top = realpathSync(mkdtempSync(join(tmpdir(), "atrium-base-"))), uid = process.getuid!();
  try {
    const user = join(top, "user"), own = join(user, ".paseo"), other = join(top, "other"), inner = join(other, "teams");
    for (const path of [own, inner]) mkdirSync(path, { recursive: true });
    symlinkSync(own, join(top, "alias"));
    symlinkSync(user, join(other, "out"));
    const chosen = (PASEO_HOME: string | undefined, ATRIUM_TEAM_TEMP_BASE?: string) => chosenBase({ PASEO_HOME, ATRIUM_TEAM_TEMP_BASE }, user, uid);
    // undefined: the user's home, as always.
    for (const home of [own, join(top, "alias"), undefined, join(top, "gone")]) for (const value of [own, inner, other, "relative", ""]) assert.equal(await chosen(home, value), undefined);
    assert.equal(await chosen(other), undefined);
    assert.equal(await chosen(other, other), other);
    assert.equal(await chosen(other, inner), inner);
    // null: no team folders at all, and never the user's home instead.
    for (const value of [user, own, "", "teams", "/", join(other, "gone"), join(other, "out"), other + "-2"]) assert.equal(await chosen(other, value), null, value);
    assert.equal(await chosenBase({ PASEO_HOME: other, ATRIUM_TEAM_TEMP_BASE: inner }, user, uid + 1), null);
  } finally { rmSync(top, { recursive: true, force: true }); }
});
test("this machine's own daemon home counts as the user's", async () => {
  const home = userInfo().homedir;
  assert.equal(await chosenBase({ PASEO_HOME: join(home, ".paseo"), ATRIUM_TEAM_TEMP_BASE: tmpdir() }, home, process.getuid!()), undefined);
});

const agent = (id: string, cwd: unknown, archivedAt: string | null = null) => ({ agent: { id, cwd, archivedAt, title: id, status: "idle", labels: {} } });
const paseo = (entries: object[], terminals: unknown = []) => ({ agents: { list: async () => ({ entries, pageInfo: { hasMore: false, nextCursor: null } }) }, terminals: { list: async () => ({ entries: terminals }) } }) as unknown as Parameters<typeof reclaimPlaces>[0];
test("every open session and terminal counts as a place in use, only the team's own as its working folders", async () => {
  const lead = plannedAgentId(hostId, teamId, "lead");
  const team = endedTeam({ status: "active" });
  const places = await reclaimPlaces(paseo([agent(lead, "/work"), agent("other", "/other"), agent("old", "/old", "2026-12-26T00:00:00.000Z")], [{ id: "t", name: "t", cwd: "/terminal" }]), team);
  assert.deepEqual(places, { used: ["/work", "/other", "/terminal"], team: ["/work"] });
  await assert.rejects(reclaimPlaces(paseo([agent(lead, undefined)]), team), /sessions unreadable/);
  await assert.rejects(reclaimPlaces(paseo([], [{ id: "t" }]), team), /terminals unreadable/);
  await assert.rejects(reclaimPlaces(paseo([], null), team), /terminals unreadable/);
});

test("Cargo targets are looked for in the temporary folders of teams at work, never in a project's own folder", async () => {
  const teams = { one: endedTeam({ status: "active" }), two: endedTeam() };
  let team = teams.one;
  const store = { get: async () => team, list: async () => ({ version: 2 as const, hostId, teams: [team] }) };
  const daemon = { ...paseo([agent("idle", "/idle"), { agent: { ...agent("busy", "/busy").agent, status: "running" } }, { agent: { ...agent("asks", "/asks").agent, pendingPermissions: [{}] } }, { agent: { ...agent("old", "/old", "2026-12-26T00:00:00.000Z").agent, status: "running" } }].map(({ agent }) => ({ agent: { pendingPermissions: [], ...agent } }))),
    projects: { list: async () => ({ projects: [{ projectId: "project", projectRootPath: "/project" }, { projectId: "chat", projectRootPath: null }] }) },
    workspaces: { ref: () => ({ refresh: async () => ({ workspaceDirectory: "/given" }) }) } };
  const options = cargoOptions({ paseo: daemon, store, hostId, adapter: {} } as unknown as Parameters<typeof cargoOptions>[0], { live: async () => "/temp" });
  const place = { path: "/temp", kind: "temporary" as const, teamId };
  assert.deepEqual(await options.places(), [place]);
  assert.equal(await options.still(place), true);
  assert.equal(await options.still({ ...place, path: "/other" }), false);
  assert.deepEqual(await options.others(), ["/project", "/given"]);
  assert.deepEqual(await options.working(), ["/busy", "/asks"]);
  team = teams.two;
  assert.deepEqual([await options.places(), await options.still(place)], [[], false]);
});

test("team_tasks and team_roster say in one line that something was removed", async () => {
  const tool = (name: string, isError = false) => ({ name, execute: async () => ({ isError, structuredContent: { status: "saved" } }) }) as unknown as AgentToolDefinition;
  const answers = async (missing: () => Promise<number>) => Promise.all(withRemovedEnvironments([tool("team_tasks"), tool("team_roster"), tool("team_message"), tool("team_tasks", true)], missing)
    .map(async item => ((await item.execute({}, {} as never)).structuredContent as { removedEnvironments?: string }).removedEnvironments));
  const [tasks, roster, message, failed] = await answers(async () => 2);
  assert.equal(tasks, "2 unused .venv or node_modules folders were removed from TMPDIR. $TMPDIR/ATRIUM-REMOVED.md says which and how to install again.");
  assert.equal(roster, tasks);
  assert.deepEqual([message, failed], [undefined, undefined]);
  assert.match((await answers(async () => 1))[0]!, /^1 unused .venv or node_modules folder was removed/);
  assert.deepEqual(await answers(async () => 0), [undefined, undefined, undefined, undefined]);
  assert.deepEqual(await answers(async () => { throw new Error("damaged"); }), [undefined, undefined, undefined, undefined]);
  const [both] = await Promise.all(withRemovedEnvironments([tool("team_tasks")], async () => 0, async () => ["/w/target", "/v/target"]).map(async item => (await item.execute({}, {} as never)).structuredContent as Record<string, string>));
  assert.match(both.removedTargets, /\/w\/target, \/v\/target\. Build again/);
  assert.equal(both.removedEnvironments, undefined);
  assert.match(teamTempNote("/t"), /ATRIUM-REMOVED\.md/);
});
