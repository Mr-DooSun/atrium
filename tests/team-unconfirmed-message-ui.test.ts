// What the user sees and can do when a message to a session at rest may or may not have arrived.
import assert from "node:assert/strict";
import { test } from "node:test";
import * as logic from "../client/team/management-logic.ts";
import * as status from "../client/team/status.ts";
import * as form from "../client/team/form.ts";
import { createTeamDraft } from "../shared/team/lifecycle.ts";
import * as model from "../shared/team/model.ts";
import * as operations from "../shared/team/operations-rpc.ts";
import * as view from "../shared/team/view.ts";
import { createReact, findAll, loadClient, plain, textOf, typeName } from "./helpers/client-sandbox.ts";

const ai = { providerId: "profile", modelId: "model", thinkingOptionId: null, modeId: null };
const now = "2026-12-09T00:00:00.000Z";
const p = { foreground: "#fff", muted: "#888", hover: "#222", warning: "#fa0", danger: "#f00", running: "#0af", success: "#0f0" };
const lost = { id: "lost", digest: "a".repeat(64), acknowledged: false };
const session = (id: string, extra: Partial<model.TeamSession> = {}): model.TeamSession => ({ id, workspaceId: "w", agentId: "agent-" + id, status: "idle", ai, createdAt: now, ...extra });
function team(leader: Partial<model.TeamSession> = {}, extra: Partial<model.TeamRecord> = {}): model.TeamRecord {
  return { ...createTeamDraft({ id: "team", hostId: "host", workspaceId: "w", projectId: "project", createdAt: now,
    composition: { name: "Team", goal: "Build", plannerAi: ai, leaderAi: ai, leaderInstructions: "Lead", limits: { ...model.DEFAULT_TEAM_LIMITS },
      roles: [{ id: "review", name: "Reviewer", instructions: "Review", ai, permissions: { canDelegate: false, canCreateWorktree: false } }] } }),
    status: "active", leader: session("lead", leader), members: [{ ...session("member"), roleId: "review", task: "Review", parentMemberId: null }], ...extra };
}
const t = (key: string, values?: object) => values ? key + JSON.stringify(values) : key;

function notice(record: model.TeamRecord, extra: { disabled?: boolean } = {}) {
  const { react, mount } = createReact({ runEffects: true });
  const calls: unknown[] = [], opened: unknown[] = [];
  const { UnconfirmedMessages } = loadClient<typeof import("../client/team/unconfirmed-message.tsx")>("client/team/unconfirmed-message.tsx", [], { react, modules: {
    "@getpaseo/plugin/client": { useTranslation: () => ({ t }), useRpc: (contract: { name: string }) => async (input: unknown) => { calls.push({ name: contract.name, input: plain(input) }); return { status: "error", code: "sdk-failed" }; } },
    "@getpaseo/plugin/client/ui": { Modal: Object.assign("Modal", { Content: "ModalContent" }), Icon: "Icon" },
    "../../shared/team/operations-rpc": operations, "../../shared/team/model": model, "./management-logic": logic, "./strings": { teamText: {} },
  } });
  const props = { team: record, p, disabled: false, navigation: { openAgent: (value: unknown) => opened.push(plain(value)) }, run: async (action: () => Promise<unknown>) => { await action(); }, ...extra };
  const mounted = mount(UnconfirmedMessages as unknown as (props: unknown) => unknown, props as unknown);
  const all = (name: string, label?: string) => findAll(mounted.tree(), el => typeName(el) === name && (label === undefined || el.props.label === label)).map(el => el.props);
  const boxes = () => findAll(mounted.tree(), el => el.props?.testID === "team-unconfirmed-message");
  return { calls, opened, all, boxes, modal: () => findAll(mounted.tree(), el => el.props?.title === "releaseMessageTitle")[0].props, update: (next: model.TeamRecord, more = {}) => mounted.update({ ...props, team: next, ...more }) };
}

test("the notice names each session, and releasing takes a confirmation for that very message", () => {
  const stuck = team({ pendingMessage: lost });
  const h = notice(stuck);
  assert.equal(h.boxes().length, 1);
  assert.match(textOf(h.boxes()[0]), /unconfirmedTitle.*unconfirmedMessageId · lost/);
  assert.ok(h.all("Note").some(note => note.children === 'unconfirmedHint{"session":"leader"}'));
  h.all("Action", "openConversation")[0].onPress();
  assert.deepEqual(h.opened, [{ agentId: "agent-lead", serverId: "host" }]);
  h.all("Action", "releaseMessage")[0].onPress();
  assert.equal(h.modal().open, true);
  assert.equal(h.calls.length, 0, "the first press only asks");
  // It says that a queued message may still arrive, and that nothing is sent again.
  for (const text of ["releaseMessageHint", "releaseMessageEffect"]) assert.ok(h.all("Note").some(note => note.children === text), text);
  h.all("Action", "cancel")[0].onPress();
  assert.deepEqual([h.modal().open, h.calls.length], [false, 0]);
  h.all("Action", "releaseMessage")[0].onPress();
  h.all("Action", "releaseMessage").at(-1)!.onPress();
  assert.deepEqual(h.calls, [{ name: "team.message.release", input: { hostId: "host", id: "team", sessionId: "lead", messageId: "lost", digest: lost.digest, expectedRevision: 0 } }]);
  assert.equal(h.modal().open, false);
  // A member is named by its role.
  h.update(team({}, { members: [{ ...stuck.members[0], pendingMessage: lost }] }));
  assert.ok(h.all("Note").some(note => note.children === 'unconfirmedHint{"session":"Reviewer"}'));
});

test("a confirmation left open closes once its message changed, settled or its session works", () => {
  for (const leader of [{ pendingMessage: { ...lost, digest: "b".repeat(64) } }, { pendingMessage: null }, { pendingMessage: lost, status: "running" }, { pendingMessage: { ...lost, acknowledged: true } }] as const) {
    const h = notice(team({ pendingMessage: lost }));
    h.all("Action", "releaseMessage")[0].onPress();
    h.update(team(leader, { revision: 1 }));
    assert.equal(h.modal().open, false);
    h.all("Action", "releaseMessage").at(-1)!.onPress();
    // The same message again is a new attempt: the dialog does not come back by itself.
    h.update(team({ pendingMessage: lost }, { revision: 2 }));
    assert.equal(h.modal().open, false);
    assert.equal(h.calls.length, 0);
  }
});

test("a confirmation is about the revision it was opened with", () => {
  const h = notice(team({ pendingMessage: lost }, { revision: 3 }));
  h.all("Action", "releaseMessage")[0].onPress();
  // Released and sent again meanwhile, as far as this screen can tell: the host refuses revision 3.
  h.update(team({ pendingMessage: lost }, { revision: 5 }));
  assert.equal(h.modal().open, true);
  const confirm = () => h.all("Action", "releaseMessage").at(-1)!.onPress();
  confirm();
  assert.equal(h.modal().open, false);
  h.all("Action", "releaseMessage")[0].onPress();
  confirm();
  assert.deepEqual(h.calls.map(call => (call as { input: { expectedRevision: number } }).input.expectedRevision), [3, 5]);
  // Locked while another action runs.
  h.all("Action", "releaseMessage")[0].onPress();
  h.update(team({ pendingMessage: lost }, { revision: 5 }), { disabled: true });
  assert.equal(h.all("Action", "releaseMessage").at(-1)!.disabled, true);
  confirm();
  assert.equal(h.calls.length, 2);
});

test("no notice for a session at work, a message Paseo took, a session that is gone, or an ended team", () => {
  for (const record of [team(), team({ pendingMessage: lost, status: "running" }), team({ pendingMessage: { ...lost, acknowledged: true } }), team({ pendingMessage: lost, status: "missing" }),
    team({ pendingMessage: lost }, { status: "closing" }), team({ pendingMessage: lost }, { status: "closed" })]) assert.equal(notice(record).boxes().length, 0);
  assert.equal(notice(team({ pendingMessage: lost }, { status: "paused" })).boxes().length, 1);
});

test("a team held up only by such a message says so instead of working", () => {
  const stuck = team({ pendingMessage: lost });
  assert.equal(status.teamStatusLabel(stuck), "statusUnconfirmed");
  assert.equal(status.teamActivity(stuck), "unconfirmed");
  assert.equal(status.teamStatusLabel({ ...stuck, status: "completion-pending", completionReport: "Done" }), "statusUnconfirmed");
  assert.equal(logic.teamControlAvailability({ ...stuck, status: "completion-pending" }).close, false);
  // Work elsewhere in the team comes first, and a message Paseo took still counts as work.
  const busy = { ...stuck, members: [{ ...stuck.members[0], status: "running" as const }] };
  assert.equal(view.teamDisplayState(busy), "running");
  assert.equal(view.completionActivity({ ...busy, status: "completion-pending" }), "running");
  assert.equal(view.completionActivity({ ...team({ pendingMessage: { ...lost, acknowledged: true } }), status: "completion-pending" }), "running");
});

test("a draft whose planner may not have got a message says so and does not offer the start", () => {
  const draft = team({}, { status: "draft", leader: null, members: [], planner: session("planner", { pendingMessage: lost }) });
  assert.equal(form.proposalState(draft), "proposalUnconfirmed");
  assert.equal(status.teamCreationStatus(draft)?.label, "statusUnconfirmed");
  assert.equal(form.proposalState({ ...draft, planner: { ...draft.planner!, status: "running" } }), "proposalAnalyzing");
  assert.equal(form.proposalState({ ...draft, planner: { ...draft.planner!, pendingMessage: { ...lost, acknowledged: true } } }), "proposalAnalyzing");
});

test("the archive dialog tells an unconfirmed message from work", () => {
  const { react } = createReact();
  const { ArchiveModal } = loadClient<{ ArchiveModal(props: unknown): unknown }>("client/archive.tsx", [], { react, modules: {
    "@getpaseo/plugin/client": { useTranslation: () => ({ t }) }, "@getpaseo/plugin/client/ui": { Modal: Object.assign("Modal", { Content: "ModalContent" }), Icon: "Icon" }, "../shared/team/view": view,
  } });
  const said = (record: model.TeamRecord | undefined, sessionId: string | null = null) => JSON.stringify(ArchiveModal({ title: "Team", danger: true, p, warning: "", team: record,
    state: { open: true, plan: { kind: sessionId ? "member" : "close", teamId: "team", sessionId, revision: 0, agentIds: [], blockedReason: "busy" } } }));
  const stuck = team({ pendingMessage: lost });
  assert.match(said(stuck), /archiveBlockedUnconfirmed/);
  assert.match(said(stuck, "lead"), /archiveBlockedUnconfirmed/);
  for (const text of [said(stuck, "member"), said(undefined), said({ ...stuck, id: "other" }), said(team({ pendingMessage: lost, status: "running" })), said({ ...stuck, members: [{ ...stuck.members[0], status: "running" }] })])
    assert.match(text, /archiveBlockedBusy/);
});
