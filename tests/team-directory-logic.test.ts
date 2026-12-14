// Team list rows: status words only when they matter, and a meta line without zero counts
// (docs/design/ui-ux-standards.md §2.2, §5.1).
import assert from "node:assert/strict";
import { test } from "node:test";
import { directoryMeta, directoryStatusNeedsWords, directoryStatusWord, relativeTime } from "../client/team/directory-logic.ts";
import { teamText } from "../client/team/strings.ts";

test("quiet states keep to their mark; attention states and cancelled teams get words", () => {
  assert.equal(directoryStatusNeedsWords("idle", false, false), false);
  assert.equal(directoryStatusNeedsWords("working", false, false), false);
  assert.equal(directoryStatusNeedsWords(null, false, false), false);
  for (const activity of ["reply", "approval", "error", "generating", "paused", "closing"] as const) {
    assert.equal(directoryStatusNeedsWords(activity, false, false), true, activity);
  }
  assert.equal(directoryStatusNeedsWords(null, true, false), false);
  assert.equal(directoryStatusNeedsWords(null, true, true), true);
});

test("the meta line leaves out a zero running count", () => {
  assert.deepEqual(directoryMeta("repo", "3 min. ago", 0, "0 running"), ["repo", "3 min. ago"]);
  assert.deepEqual(directoryMeta("repo", "3 min. ago", 2, "2 running"), ["repo", "3 min. ago", "2 running"]);
  assert.deepEqual(directoryMeta("repo", "", 0, ""), ["repo"]);
});

test("relative time picks the largest sensible unit in the reader's language", () => {
  const now = Date.parse("2026-12-11T12:00:00.000Z");
  assert.equal(relativeTime("2026-12-11T11:57:00.000Z", now, "en"), "3 min. ago");
  assert.equal(relativeTime("2026-12-10T12:00:00.000Z", now, "en"), "yesterday");
  assert.equal(relativeTime("2026-12-11T11:57:00.000Z", now, "ko"), "3분 전");
  assert.equal(relativeTime("not a date", now, "en"), "");
});

test("without Intl.RelativeTimeFormat (Hermes) the row shows a short date instead of throwing", () => {
  const now = Date.parse("2026-12-11T12:00:00.000Z");
  const at = "2026-12-11T11:57:00.000Z";
  // Hermes -Xintl: DateTimeFormat exists, RelativeTimeFormat does not.
  const hermes = { DateTimeFormat: Intl.DateTimeFormat };
  assert.equal(relativeTime(at, now, "en", hermes), new Intl.DateTimeFormat("en", { month: "short", day: "numeric" }).format(new Date(at)));
  assert.equal(relativeTime(at, now, "ko", hermes), "12월 11일");
  // No Intl at all: the ISO date, still no throw.
  assert.equal(relativeTime(at, now, "en", {}), "2026-12-11");
  // undefined means "use the global Intl", which has the API under Node.
  assert.equal(relativeTime(at, now, "en", undefined), "3 min. ago");
  // A broken implementation falls back too.
  const broken = { RelativeTimeFormat: function () { throw new RangeError("bad locale"); } as unknown as typeof Intl.RelativeTimeFormat };
  assert.equal(relativeTime(at, now, "xx", broken), "2026-12-11");
});

test("list rows use short status words for planner states; the sentence stays for the team screen", () => {
  assert.equal(directoryStatusWord("proposalAnalyzing"), "statusGenerating");
  assert.equal(directoryStatusWord("proposalStarting"), "statusGenerating");
  assert.equal(directoryStatusWord("proposalBlocked"), "statusAwaitingReply");
  assert.equal(directoryStatusWord("proposalReady"), "statusAwaitingApproval");
  assert.equal(directoryStatusWord("proposalFailed"), "sessionFailed");
  assert.equal(directoryStatusWord("proposalMissing"), null);
  assert.equal(directoryStatusWord(null), null);
});

test("every status a list row can show is short in every language (QA-2-04, standards §9)", () => {
  const shown = ["statusGenerating", "statusAwaitingReply", "statusAwaitingApproval", "sessionFailed", "proposalMissing", "statusDraft",
    "sessionRunning", "waitingRole", "sessionIdle", "sessionBlocked", "statusPaused", "statusCompletionPending", "statusClosing", "statusClosed", "statusCancelled"];
  const long: string[] = [];
  for (const [lang, table] of Object.entries(teamText.resources as Record<string, Record<string, string>>)) {
    for (const key of shown) if (Array.from(table[key] ?? "").length > 25) long.push(`${lang}.${key} = ${table[key]}`);
  }
  assert.deepEqual(long, []);
});

// ── Team cards ──
import { DIRECTORY_DOT_CAP, animatedTeamIds, summarizeTeamCard } from "../client/team/directory-logic.ts";
import { createTeamDraft } from "../shared/team/lifecycle.ts";
import { DEFAULT_TEAM_LIMITS, type TeamMember, type TeamRecord, type TeamSession, type TeamTask } from "../shared/team/model.ts";

const cardAi = { providerId: "codex", modelId: "model", thinkingOptionId: null, modeId: null };
const stamp = (minute: number) => new Date(Date.UTC(2026, 11, 9, 0, minute)).toISOString();
const cardRole = { id: "review", name: "Reviewer", instructions: "Review", ai: cardAi, permissions: { canDelegate: false, canCreateWorktree: false } };
const cardSession = (id: string, status: TeamSession["status"] = "idle"): TeamSession => ({ id, workspaceId: "w", agentId: "a-" + id, status, ai: cardAi, createdAt: stamp(0) });
const cardMember = (id: string, status: TeamMember["status"] = "idle", task = "Do " + id): TeamMember => ({
  ...cardSession(id), roleId: "review", parentMemberId: null, task, status,
  ...(status === "queued" ? { agentId: null, workspaceId: null } : {}),
});
const cardTask = (id: string, patch: Partial<TeamTask> = {}): TeamTask => ({
  id, title: "Task " + id, assigneeId: null, createdBy: "lead", status: "todo", doneCriteria: "", notes: [], artifacts: [],
  createdAt: stamp(0), updatedAt: stamp(0), ...patch,
});
const cardTeam = (members: TeamMember[], tasks: TeamTask[] = [], leader: TeamSession | null = cardSession("lead", "running")): TeamRecord => ({
  ...createTeamDraft({ id: "t", hostId: "h", workspaceId: "w", projectId: "p", createdAt: stamp(0),
    composition: { name: "T", goal: "g", plannerAi: cardAi, leaderAi: cardAi, leaderInstructions: "c", limits: { ...DEFAULT_TEAM_LIMITS }, roles: [cardRole] } }),
  status: "active", leader, members, tasks,
});

test("dots: the cap folds the quiet ones into +N and never hides a failure", () => {
  const eight = cardTeam(Array.from({ length: 7 }, (_, i) => cardMember("m" + i)));
  assert.equal(summarizeTeamCard(eight).dots.length, DIRECTORY_DOT_CAP);
  assert.equal(summarizeTeamCard(eight).hidden, 0);
  const many = cardTeam([...Array.from({ length: 12 }, (_, i) => cardMember("m" + i)), cardMember("bad", "failed"), cardMember("wait", "blocked")]);
  const summary = summarizeTeamCard(many);
  assert.equal(summary.memberCount, 15);
  assert.deepEqual(summary.dots.slice(0, 3), ["error", "blocked", "running"]);
  assert.equal(summary.dots.length, DIRECTORY_DOT_CAP - 1);
  assert.equal(summary.hidden, 15 - (DIRECTORY_DOT_CAP - 1));
  assert.deepEqual(summary.counts, { error: 1, blocked: 1, running: 1, idle: 12 });
});

test("dots: queued, ended and missing sessions are not members; no members means no dots", () => {
  const summary = summarizeTeamCard(cardTeam([cardMember("a", "queued"), cardMember("b", "archived"), cardMember("c", "missing"), cardMember("d", "running")]));
  assert.deepEqual(summary.dots, ["running", "running"]);
  assert.equal(summarizeTeamCard(cardTeam([], [], null)).dots.length, 0);
  assert.equal(summarizeTeamCard(cardTeam([], [], null)).memberCount, 0);
});

test("recent activity: newest ledger entry, its last note if newer, else a running member's task, else nothing", () => {
  const members = [cardMember("a", "running", "Build\nthe   screen")];
  const noted = cardTeam(members, [
    cardTask("1", { updatedAt: stamp(5), title: "Old" }),
    cardTask("2", { updatedAt: stamp(9), title: "Fix login", assigneeId: "a" }),
  ]);
  assert.deepEqual(summarizeTeamCard(noted).recent, { role: "Reviewer", text: "Fix login", kind: "task", at: stamp(9) });
  const withNote = cardTeam(members, [cardTask("2", { updatedAt: stamp(9), notes: [{ at: stamp(9), by: "a", text: "Added two tests" }] })]);
  assert.deepEqual(summarizeTeamCard(withNote).recent, { role: "Reviewer", text: "Added two tests", kind: "note", at: stamp(9) });
  assert.deepEqual(summarizeTeamCard(cardTeam(members)).recent, { role: "Reviewer", text: "Build the screen", kind: "assignment", at: stamp(0) });
  assert.equal(summarizeTeamCard(cardTeam([cardMember("a", "idle")])).recent, null);
  // An assignee whose session is gone leaves the line without a name, not without text.
  assert.equal(summarizeTeamCard(cardTeam([], [cardTask("1", { assigneeId: "gone", updatedAt: stamp(1) })])).recent?.role, null);
  assert.ok((summarizeTeamCard(cardTeam([], [cardTask("1", { title: "x".repeat(500), updatedAt: stamp(1) })])).recent?.text.length ?? 999) <= 120);
});

test("progress counts real ledger work only: dropped tasks are left out, no ledger shows nothing", () => {
  assert.equal(summarizeTeamCard(cardTeam([])).progress, null);
  assert.equal(summarizeTeamCard(cardTeam([], [cardTask("1", { status: "dropped", dropReason: "no" })])).progress, null);
  const tasks = [cardTask("1", { status: "done" }), cardTask("2", { status: "done" }), cardTask("3"), cardTask("4", { status: "blocked" }), cardTask("5", { status: "dropped", dropReason: "no" })];
  assert.deepEqual(summarizeTeamCard(cardTeam([], tasks)).progress, { done: 2, total: 4 });
});

test("animatedTeamIds gives the first running teams the budget in list order", () => {
  const teams = [{ id: "a", animates: true }, { id: "b", animates: false }, { id: "c", animates: true }, { id: "d", animates: true }];
  assert.deepEqual([...animatedTeamIds(teams, 2)], ["a", "c"]);
  assert.deepEqual([...animatedTeamIds(teams, 0)], []);
  assert.deepEqual([...animatedTeamIds(teams, 10)], ["a", "c", "d"]);
});
