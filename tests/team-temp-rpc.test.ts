import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import {
  cleanTeamTempFolder, knownTempOutcome, knownTempReason, knownTempState, listTeamTempFolders, MAX_TEMP_REPOSITORIES,
  TEAM_TEMP_OUTCOMES, TEAM_TEMP_REASONS, TEAM_TEMP_STATES, type TeamTempFolder,
} from "../shared/team/temp-rpc.ts";

const at = "2026-12-26T00:00:00.000Z";
const token = "a".repeat(64);
const repository = { path: "work/repo", commits: 3, lastCommitAt: at };
const folder: TeamTempFolder = {
  teamId: "team-a", state: "held", path: "/home/user/.atrium/t/0123456789ab",
  reasons: [{ code: "git-no-remote", count: 1, examples: ["work/repo"] }],
  bytes: 4096, sizeAt: at, checkedAt: at, noRemoteToken: token,
  noRemoteRepositories: { total: 1, items: [repository] }, interruptedToken: null, lastAttempt: { at, outcome: "held" },
};
const parse = (value: unknown) => listTeamTempFolders.output.safeParse({ status: "ready", folders: [value] });

test("a cleanup request carries at most one token and never a path or a bare yes", () => {
  const input = { hostId: "host-a", id: "team-a" };
  const accepts = (value: unknown) => cleanTeamTempFolder.input.safeParse(value).success;
  assert.equal(accepts(input), true);
  assert.equal(accepts({ ...input, confirmNoRemote: token }), true);
  assert.equal(accepts({ ...input, resumeInterrupted: token }), true);
  assert.equal(accepts({ ...input, confirmNoRemote: token, resumeInterrupted: token }), false);
  assert.equal(accepts({ ...input, confirmNoRemote: true }), false);
  assert.equal(accepts({ ...input, confirmNoRemote: "" }), false);
  assert.equal(accepts({ ...input, path: folder.path }), false);
  assert.equal(accepts({ ...input, id: "../team" }), false);
  assert.equal(listTeamTempFolders.input.safeParse({ hostId: "host-a", id: "team-a" }).success, false);
});

test("a value or field from a newer host is read as unknown instead of failing the list", () => {
  const result = parse({ ...folder, state: "later-state", later: true,
    reasons: [{ code: "later-reason", count: 1, examples: [], later: 1 }], lastAttempt: { at, outcome: "later-outcome" } });
  assert.equal(result.success, true);
  const [read] = result.success && result.data.status === "ready" ? result.data.folders : [];
  assert.equal("later" in read, false);
  assert.equal(knownTempState(read.state), "unknown");
  assert.equal(knownTempReason(read.reasons[0].code), "unknown");
  assert.equal(knownTempOutcome(read.lastAttempt!.outcome), "unknown");
  for (const state of TEAM_TEMP_STATES) assert.equal(knownTempState(state), state);
  for (const reason of TEAM_TEMP_REASONS) assert.equal(knownTempReason(reason), reason);
  for (const outcome of TEAM_TEMP_OUTCOMES) assert.equal(knownTempOutcome(outcome), outcome);
  assert.equal(knownTempReason("toString"), "unknown");
});

test("a cut repository list keeps the exact total", () => {
  const items = Array.from({ length: MAX_TEMP_REPOSITORIES }, (_, index) => ({ ...repository, path: `repo-${index}` }));
  assert.equal(parse({ ...folder, noRemoteRepositories: { total: 437, items } }).success, true);
  assert.equal(parse({ ...folder, noRemoteRepositories: { total: 437, items: [...items, repository] } }).success, false);
});

test("what a partial cleanup left is optional and capped like the repositories", () => {
  const item = { path: "work", reasons: ["git-uncommitted", "linked", "later"] };
  assert.equal(parse({ ...folder, kept: { total: 30, items: Array.from({ length: MAX_TEMP_REPOSITORIES }, () => item) }, reclaimableBytes: null, reclaimableEstimated: true }).success, true);
  assert.equal(parse({ ...folder, kept: { total: 30, items: Array.from({ length: MAX_TEMP_REPOSITORIES + 1 }, () => item) } }).success, false);
});

test("a folder not checked yet, an unfinished confirmed deletion and another host all have a shape", () => {
  assert.equal(parse({ ...folder, state: "active", reasons: [], bytes: null, sizeAt: null, checkedAt: null, noRemoteToken: null,
    noRemoteRepositories: { total: 0, items: [] }, lastAttempt: null }).success, true);
  assert.equal(parse({ ...folder, noRemoteToken: null, interruptedToken: token, lastAttempt: { at, outcome: "interrupted" } }).success, true);
  for (const output of [listTeamTempFolders.output, cleanTeamTempFolder.output]) {
    assert.equal(output.safeParse({ status: "remote" }).success, true);
    assert.equal(output.safeParse({ status: "error", code: "later-code" }).success, true);
  }
  assert.equal(cleanTeamTempFolder.output.safeParse({ status: "started", folder: { ...folder, state: "cleaning" } }).success, true);
});

test("the shared file imports nothing from the server", async () => {
  const source = await readFile(join(import.meta.dirname, "../shared/team/temp-rpc.ts"), "utf8");
  assert.deepEqual([...source.matchAll(/from "([^"]+)"/g)].map(match => match[1]), ["@getpaseo/plugin", "zod", "./model"]);
});
